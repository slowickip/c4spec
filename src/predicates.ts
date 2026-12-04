import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve, sep } from 'node:path';
import { canonical } from './model.js';
import type { ComputedModel } from './model.js';
import { isObject } from './process.js';
import type { Finding } from './validation.js';
import { adviseLandingPageInclude } from './validation.js';

interface LikeC4Document {
  uri: { fsPath: string };
  parseResult?: { value?: { views?: AstNode[] } };
}

interface LikeC4ProjectConfig {
  landingPage?: {
    redirect?: boolean;
    include?: string[];
    exclude?: string[];
  };
}

interface LikeC4Workspace {
  projects(): string[];
  syncComputedModel(projectId?: string): { $data: { views: Record<string, unknown> } };
  languageServices?: {
    project?(id: string): { config?: LikeC4ProjectConfig };
  };
  LangiumDocuments: { all: { toArray(): LikeC4Document[] } };
  dispose(): Promise<void>;
}

interface LikeC4LoadOptions {
  printErrors?: boolean;
  throwIfInvalid?: boolean;
  logger?: false | 'console' | 'default';
}

interface LikeC4Static {
  fromWorkspace(path: string, opts?: LikeC4LoadOptions): Promise<LikeC4Workspace>;
  fromSource(source: string, opts?: LikeC4LoadOptions): Promise<LikeC4Workspace>;
}

async function loadLikeC4(): Promise<LikeC4Static> {
  const specifier = 'likec4';
  const mod = (await import(specifier)) as { LikeC4: LikeC4Static };
  return mod.LikeC4;
}

interface AstCstNode {
  offset: number;
  end: number;
  text: string;
  range: { start: { line: number; character: number } };
}

interface AstNode {
  $type?: string;
  $cstNode?: AstCstNode;
  [key: string]: unknown;
}

interface PredicateCandidate {
  viewId: string;
  isDeploymentView: boolean;
  isInclude: boolean;
  filePath: string;
  relativeLocation: string;
  ruleOffset: number;
  ruleEnd: number;
  predicateText: string;
  replacement: string;
  predicateType: string;
}

function flattenExprList(node: unknown): AstNode[] {
  if (!isObject(node)) return [];
  if (Array.isArray(node)) return node.filter(isObject) as AstNode[];
  const out: AstNode[] = [];
  let cur: unknown = node;
  while (isObject(cur)) {
    if (isObject(cur.value)) out.unshift(cur.value as AstNode);
    cur = cur.prev;
  }
  return out;
}

function isCustomizePredicate(node: AstNode): boolean {
  const type = node.$type ?? '';
  if (/Custom/i.test(type)) return true;
  if (isObject(node.custom)) return true;
  const text = node.$cstNode?.text ?? '';
  return /\bwith\s*\{/.test(text);
}

function viewGraphSignature(view: unknown): string {
  if (!isObject(view)) return '';
  const nodes = Array.isArray(view.nodes)
    ? view.nodes.filter(isObject).map(node => String(node.id ?? '')).sort()
    : [];
  const edges = Array.isArray(view.edges)
    ? view.edges.filter(isObject).map(edge =>
      `${String(edge.source ?? '')}->${String(edge.target ?? '')}|${String(edge.label ?? '')}|${String(edge.kind ?? '')}`,
    ).sort()
    : [];
  return canonical({ nodes, edges });
}

function collectRuleCandidates(
  rules: unknown[],
  viewId: string,
  isDeploymentView: boolean,
  filePath: string,
  relFile: string,
  out: PredicateCandidate[],
) {
  for (const raw of rules) {
    if (!isObject(raw)) continue;
    const rule = raw as AstNode;
    if (rule.$type === 'ViewRuleGroup' || rule.$type === 'DeploymentViewRuleGroup') {
      if (Array.isArray(rule.groupRules)) {
        collectRuleCandidates(rule.groupRules, viewId, isDeploymentView, filePath, relFile, out);
      }
      continue;
    }
    if (rule.$type !== 'ViewRulePredicate' && rule.$type !== 'DeploymentViewRulePredicate') continue;
    const ruleCst = rule.$cstNode;
    if (!ruleCst) continue;
    const isInclude = Boolean(rule.isInclude);
    const keyword = isInclude ? 'include' : 'exclude';
    const exprs = flattenExprList(rule.exprs ?? rule.expr);
    if (!exprs.length) continue;

    for (let i = 0; i < exprs.length; i++) {
      const expr = exprs[i];
      const exprCst = expr.$cstNode;
      if (!exprCst) continue;
      if (isCustomizePredicate(expr)) continue;
      const remaining = exprs.filter((_, idx) => idx !== i).map(item => item.$cstNode?.text ?? '').filter(Boolean);
      const replacement = remaining.length > 0 ? `${keyword} ${remaining.join(', ')}` : '';
      const line = exprCst.range.start.line + 1;
      const column = exprCst.range.start.character + 1;
      out.push({
        viewId,
        isDeploymentView,
        isInclude,
        filePath,
        relativeLocation: `${relFile}:${line}:${column}`,
        ruleOffset: ruleCst.offset,
        ruleEnd: ruleCst.end,
        predicateText: exprCst.text.trim(),
        replacement,
        predicateType: expr.$type ?? '',
      });
    }
  }
}

function deploymentAncestorHint(candidate: PredicateCandidate, model: ComputedModel): string | undefined {
  if (!candidate.isDeploymentView) return undefined;
  const match = /^([A-Za-z0-9_.-]+(?:\.\*\*|\.\*|\._)?)\s*(?:<->|->)\s*([A-Za-z0-9_.-]+(?:\.\*\*|\.\*|\._)?)$/.exec(
    candidate.predicateText.replace(/\s+where\b[\s\S]*$/i, '').trim(),
  );
  if (!match) return undefined;
  const depElements = model.deployments?.elements ?? {};
  const depIds = Object.keys(depElements);
  const endpoints = [match[1], match[2]];
  for (const endpoint of endpoints) {
    if (endpoint.endsWith('.**') || endpoint.endsWith('.*') || endpoint.endsWith('._')) continue;
    if (depIds.some(id => id.startsWith(endpoint + '.'))) {
      return `Ancestor deployment node "${endpoint}" does not match inherited edges from nested instances; use "${endpoint}.**" or the exact instance path.`;
    }
  }
  return undefined;
}

function workspaceHasConfig(dir: string): boolean {
  const candidates = [
    'likec4.config.json', 'likec4.config.json5', 'likec4.config.mjs',
    'likec4.config.js', 'likec4.config.ts', '.likec4rc', '.likec4rc.json',
  ];
  return candidates.some(name => existsSync(join(dir, name)));
}

function selectWorkspaceProject(lc4: LikeC4Workspace, preferred?: string): string | undefined {
  const ids = lc4.projects();
  if (preferred && ids.includes(preferred)) return preferred;
  const nonDefault = ids.filter(id => id !== 'default');
  if (nonDefault.length === 1) return nonDefault[0];
  return ids[0];
}

export async function adviseNoopPredicates(
  root: string,
  modelDir: string,
  model: ComputedModel,
  project?: string,
): Promise<Finding[]> {
  const findings: Finding[] = [];
  const LikeC4 = await loadLikeC4();
  const loadOpts: LikeC4LoadOptions = { printErrors: false, throwIfInvalid: false, logger: false };
  const lc4 = await LikeC4.fromWorkspace(modelDir, loadOpts);
  try {
    const projectId = selectWorkspaceProject(lc4, project ?? model.projectId);
    if (!projectId) return findings;
    const projectConfig = lc4.languageServices?.project?.(projectId)?.config;
    const includePatterns = projectConfig?.landingPage?.include;
    if (Array.isArray(includePatterns)) {
      findings.push(...adviseLandingPageInclude(model.projectId, includePatterns, model.views));
    }
    const baselineModel = lc4.syncComputedModel(projectId);
    const baselineViews = baselineModel.$data.views;

    const resolvedModelDir = resolve(modelDir);
    const docs = lc4.LangiumDocuments.all.toArray().filter(doc => {
      const fsPath = doc.uri.fsPath;
      if (!fsPath || fsPath.startsWith('/likec4/lib/')) return false;
      const rel = relative(resolvedModelDir, fsPath);
      return !rel.startsWith('..') && !rel.startsWith(sep) && existsSync(fsPath);
    });

    const sourceFiles = new Map<string, string>();
    const candidates: PredicateCandidate[] = [];
    for (const doc of docs) {
      const fsPath = doc.uri.fsPath;
      const text = readFileSync(fsPath, 'utf8');
      sourceFiles.set(fsPath, text);
      const relFile = relative(root, fsPath).split(sep).join('/');
      const parsed = doc.parseResult?.value;
      for (const viewBlock of parsed?.views ?? []) {
        const views = Array.isArray(viewBlock.views) ? viewBlock.views.filter(isObject) as AstNode[] : [];
        for (const view of views) {
          if (view.$type !== 'ElementView' && view.$type !== 'DeploymentView') continue;
          const viewId = typeof view.name === 'string' && view.name ? view.name : 'index';
          if (!Object.hasOwn(baselineViews, viewId)) continue;
          const body = isObject(view.body) ? view.body as AstNode : undefined;
          const rules = Array.isArray(body?.rules) ? body.rules : [];
          collectRuleCandidates(rules, viewId, view.$type === 'DeploymentView', fsPath, relFile, candidates);
        }
      }
    }

    if (!candidates.length) return findings;

    const useScratchWorkspace = workspaceHasConfig(modelDir) || sourceFiles.size > 1;
    const evaluateWithout = async (candidate: PredicateCandidate, scratchDir?: string): Promise<string | undefined> => {
      const original = sourceFiles.get(candidate.filePath);
      if (original === undefined) return undefined;
      const edited = original.slice(0, candidate.ruleOffset) + candidate.replacement + original.slice(candidate.ruleEnd);
      if (useScratchWorkspace && scratchDir) {
        const relToModel = relative(resolvedModelDir, candidate.filePath);
        const targetFile = join(scratchDir, relToModel);
        writeFileSync(targetFile, edited, 'utf8');
        try {
          const alt = await LikeC4.fromWorkspace(scratchDir, loadOpts);
          try {
            const altProject = selectWorkspaceProject(alt, projectId);
            if (!altProject) return undefined;
            const comp = alt.syncComputedModel(altProject);
            return viewGraphSignature(comp.$data.views[candidate.viewId]);
          } finally {
            await alt.dispose();
          }
        } finally {
          writeFileSync(targetFile, original, 'utf8');
        }
      } else {
        const alt = await LikeC4.fromSource(edited, loadOpts);
        try {
          const altProject = selectWorkspaceProject(alt, projectId);
          if (!altProject) return undefined;
          const comp = alt.syncComputedModel(altProject);
          return viewGraphSignature(comp.$data.views[candidate.viewId]);
        } finally {
          await alt.dispose();
        }
      }
    };

    const runChecks = async (scratchDir?: string) => {
      for (const candidate of candidates) {
        const baselineSig = viewGraphSignature(baselineViews[candidate.viewId]);
        let withoutSig: string | undefined;
        try {
          withoutSig = await evaluateWithout(candidate, scratchDir);
        } catch {
          // If removing the predicate produces an invalid view, it clearly mattered.
          continue;
        }
        if (withoutSig !== undefined && withoutSig === baselineSig) {
          const keyword = candidate.isInclude ? 'include' : 'exclude';
          const hint = deploymentAncestorHint(candidate, model);
          findings.push({
            severity: 'warning',
            code: 'noop_predicate',
            location: candidate.relativeLocation,
            view: candidate.viewId,
            message: `Predicate "${keyword} ${candidate.predicateText}" in view "${candidate.viewId}" changes neither nodes nor edges`,
            ...(hint ? { hint } : {}),
          });
        }
      }
    };

    if (useScratchWorkspace) {
      const temp = mkdtempSync(join(tmpdir(), 'c4spec-pred-'));
      try {
        const copy = join(temp, 'model');
        cpSync(modelDir, copy, { recursive: true });
        await runChecks(copy);
      } finally {
        rmSync(temp, { recursive: true, force: true });
      }
    } else {
      await runChecks();
    }
  } finally {
    await lc4.dispose();
  }
  return findings;
}
