import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { assertCompiler, exportModel, likec4, listDiffs, validModel } from './likec4.js';
import type { ComputedModel } from './model.js';
import { InputError, isObject } from './process.js';
import {
  commit, committedModelDirectory, git, hasModel, modelPatch, modelSnapshot,
  relativeModel, resolveWorkspace, scratch,
} from './workspace.js';

export const PR_DIFF_MARKER = '<!-- c4spec-native-likec4-diff-review -->';
export const DEFAULT_MAX_COMMENT_BYTES = 60_000;
const MAX_NODES = 40;
const MAX_EDGES = 80;

const NODE_STYLE = /^ +classDef (\w+) fill:(#[0-9a-fA-F]{3,8}),stroke:(#[0-9a-fA-F]{3,8}),color:(#[0-9a-fA-F]{3,8})$/gm;
const EDGE_STYLE = /^ +linkStyle (\d+(?:,\d+)*) (stroke:#[0-9a-fA-F]{3,8}(?:,stroke-dasharray:[\d ]+)?)$/gm;
const MERMAID_FENCE = /^(`{3,})mermaid\n([\s\S]*?)^\1\n/gm;

class UnsupportedOverlay extends Error {}

interface ViewRecord {
  id: string;
  _type?: string;
  title?: string;
  autoLayout?: { direction?: string };
  nodes: Record<string, unknown>[];
  edges: Record<string, unknown>[];
}

interface DiagramSnapshot {
  mermaid: string;
  view: ViewRecord;
  relations?: Record<string, Record<string, unknown>>;
  elements?: Record<string, Record<string, unknown>>;
}

interface UnderlyingRelation {
  key: string;
  source: string;
  target: string;
  title: string;
  sourceTitle: string;
  targetTitle: string;
}

interface OverlayNode extends Record<string, unknown> {
  id: string;
  state: 'unchanged' | 'added' | 'removed' | 'modified';
}

interface OverlayEdge extends Record<string, unknown> {
  id: string;
  source: string;
  target: string;
  state: 'unchanged' | 'added' | 'removed' | 'modified';
  asisId?: string;
}

interface OverlayCounts {
  nodes: { added: number; removed: number; modified: number };
  edges: { added: number; removed: number; modified: number };
}

interface Overlay {
  viewId: string;
  title: string;
  nodes: OverlayNode[];
  edges: OverlayEdge[];
  counts: OverlayCounts;
  children: Record<string, string[]>;
}

interface OutlineStyle {
  nodeColors: Record<string, [string, string, string]>;
  edgeStyles: Record<string, string>;
  direction: string;
}

export type ViewChangeKind = 'added' | 'modified' | 'removed';

export interface ChangedViewBlock {
  viewId: string;
  title: string;
  kind: ViewChangeKind;
  isEntry: boolean;
  block: string;
}

export interface PrDiffOptions {
  repo?: string;
  base: string;
  head?: string;
  modelDir?: string[];
  project?: string;
  out: string;
  githubRepo?: string;
  pr?: number;
  runId?: number;
  maxBytes?: number;
  collapsible?: boolean;
}

export interface RenderedPrComment {
  comment: string;
  full: string;
  counts: { added: number; modified: number; removed: number };
  totalViews: number;
  inlineViews: number;
  omittedViews: string[];
  commentBytes: number;
}

function asText(value: unknown): string {
  if (isObject(value)) return typeof value.txt === 'string' ? value.txt : '';
  return value == null ? '' : String(value);
}

function nodeSignature(node: Record<string, unknown>): string {
  return JSON.stringify([
    node.title ?? null,
    node.kind ?? null,
    node.notation ?? null,
    Array.isArray(node.tags) ? node.tags : [],
    asText(node.description),
    node.shape ?? null,
    node.color ?? null,
  ]);
}

function edgeSignature(edge: Record<string, unknown>): string {
  return JSON.stringify([
    edge.label ?? null,
    edge.line ?? null,
    edge.head ?? null,
    edge.color ?? null,
    asText(edge.description),
  ]);
}

function uniformEdges(edges: Record<string, unknown>[]): boolean {
  return new Set(edges.map(edgeSignature)).size === 1;
}

function checkedChildren(nodes: OverlayNode[], children: Record<string, string[]>): [Record<string, string[]>, string[]] {
  const order = nodes.map(node => node.id);
  const known = new Set(order);
  const kids: Record<string, string[]> = {};
  for (const id of order) {
    kids[id] = (children[id] ?? []).filter(child => known.has(child));
  }
  const parents = new Map<string, string>();
  for (const [parentId, members] of Object.entries(kids)) {
    for (const child of members) {
      const existing = parents.get(child);
      if (existing !== undefined && existing !== parentId) {
        throw new UnsupportedOverlay(`contradictory containment for ${child}`);
      }
      parents.set(child, parentId);
    }
  }
  for (const id of order) {
    const seen = new Set<string>();
    let cur: string | undefined = id;
    while (cur !== undefined && parents.has(cur)) {
      if (seen.has(cur)) throw new UnsupportedOverlay(`cyclic containment through ${cur}`);
      seen.add(cur);
      cur = parents.get(cur);
    }
  }
  const roots = order.filter(id => !parents.has(id));
  if (!roots.length) throw new UnsupportedOverlay('containment has no root element');
  return [kids, roots];
}

function classifyView(asis: ViewRecord, tobe: ViewRecord): [OverlayNode[], OverlayEdge[], OverlayCounts] {
  const asisNodes = new Map(asis.nodes.map(n => [String(n.id), n]));
  const tobeNodes = new Map(tobe.nodes.map(n => [String(n.id), n]));
  const nodeOrder = [...asisNodes.keys(), ...[...tobeNodes.keys()].filter(id => !asisNodes.has(id))];
  const nodes: OverlayNode[] = nodeOrder.map(id => {
    const left = asisNodes.get(id);
    const right = tobeNodes.get(id);
    if (left && right) {
      const state = nodeSignature(left) === nodeSignature(right) ? 'unchanged' : 'modified';
      return { ...right, id, state };
    }
    if (left) return { ...left, id, state: 'removed' };
    return { ...right!, id, state: 'added' };
  });

  const groupEdges = (view: ViewRecord) => {
    const map = new Map<string, Record<string, unknown>[]>();
    for (const edge of view.edges) {
      const key = `${String(edge.source)}\0${String(edge.target)}`;
      const list = map.get(key) ?? [];
      list.push(edge);
      map.set(key, list);
    }
    return map;
  };
  const asisEdges = groupEdges(asis);
  const tobeEdges = groupEdges(tobe);
  const keys = [...new Set([...asisEdges.keys(), ...tobeEdges.keys()])].sort();
  const edges: OverlayEdge[] = [];

  for (const key of keys) {
    const left = [...(asisEdges.get(key) ?? [])];
    const right = [...(tobeEdges.get(key) ?? [])];

    for (const edge of [...left]) {
      const matchIdx = right.findIndex(c => c.label === edge.label);
      if (matchIdx === -1) continue;
      const match = right[matchIdx];
      const state = edgeSignature(edge) === edgeSignature(match) ? 'unchanged' : 'modified';
      edges.push({
        ...match,
        id: String(match.id),
        source: String(match.source),
        target: String(match.target),
        state,
        asisId: String(edge.id),
      });
      left.splice(left.indexOf(edge), 1);
      right.splice(matchIdx, 1);
    }

    if (left.length && right.length) {
      let pairs: [Record<string, unknown>, Record<string, unknown>][];
      if (left.length === 1 && right.length === 1) {
        pairs = [[left[0], right[0]]];
      } else if (uniformEdges(left) && uniformEdges(right)) {
        const count = Math.min(left.length, right.length);
        pairs = Array.from({ length: count }, (_, i) => [left[i], right[i]]);
      } else {
        throw new UnsupportedOverlay('ambiguous parallel relationships');
      }
      for (const [edge, match] of pairs) {
        edges.push({
          ...match,
          id: String(match.id),
          source: String(match.source),
          target: String(match.target),
          state: 'modified',
          asisId: String(edge.id),
        });
        left.splice(left.indexOf(edge), 1);
        right.splice(right.indexOf(match), 1);
      }
    }

    for (const edge of left) {
      edges.push({ ...edge, id: String(edge.id), source: String(edge.source), target: String(edge.target), state: 'removed' });
    }
    for (const edge of right) {
      edges.push({ ...edge, id: String(edge.id), source: String(edge.source), target: String(edge.target), state: 'added' });
    }
  }

  const count = (items: { state: string }[], state: string) => items.filter(i => i.state === state).length;
  const counts: OverlayCounts = {
    nodes: { added: count(nodes, 'added'), removed: count(nodes, 'removed'), modified: count(nodes, 'modified') },
    edges: { added: count(edges, 'added'), removed: count(edges, 'removed'), modified: count(edges, 'modified') },
  };
  return [nodes, edges, counts];
}

function buildViewOverlay(
  asis: ViewRecord,
  tobe: ViewRecord,
  viewId: string,
  title: string,
  allowUnchanged = false,
): Overlay {
  const [nodes, edges, counts] = classifyView(asis, tobe);
  const changed = counts.nodes.added + counts.nodes.removed + counts.nodes.modified +
    counts.edges.added + counts.edges.removed + counts.edges.modified;
  if (!changed && !allowUnchanged) throw new UnsupportedOverlay(`${viewId}: no visible change to overlay`);
  if (nodes.length > MAX_NODES || edges.length > MAX_EDGES) {
    throw new UnsupportedOverlay(`${viewId}: exceeds inline node/edge bound`);
  }
  const known = new Set(nodes.map(n => n.id));
  const children: Record<string, string[]> = Object.fromEntries([...known].map(id => [id, []]));
  for (const view of [asis, tobe]) {
    for (const node of view.nodes) {
      const id = String(node.id);
      if (!known.has(id) || !Array.isArray(node.children)) continue;
      for (const rawChild of node.children) {
        const child = String(rawChild);
        if (known.has(child) && !children[id].includes(child)) children[id].push(child);
      }
    }
  }
  const [validated] = checkedChildren(nodes, children);
  return { viewId, title, nodes, edges, counts, children: validated };
}

function mermaidLabel(value: unknown): string {
  return String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll('`', "'")
    .replaceAll('|', '&#124;')
    .slice(0, 120);
}

export function escapeHeading(value: unknown): string {
  let text = String(value ?? '').replace(/\s+/g, ' ').trim();
  text = text.replaceAll('\\', '\\\\');
  for (const ch of ['`', '*', '_', '~', '|', '[', ']', '<', '>', '#']) {
    text = text.replaceAll(ch, '\\' + ch);
  }
  return text.replaceAll('&', '&amp;').replaceAll('@', '＠').slice(0, 160);
}

export function mermaidBlock(source: string): string {
  let longest = 0;
  for (const match of source.matchAll(/`+/g)) {
    if (match[0].length > longest) longest = match[0].length;
  }
  const fence = '`'.repeat(Math.max(3, longest + 1));
  return `${fence}mermaid\n${source}\n${fence}\n`;
}

function renderOverlay(overlay: Overlay, outline: OutlineStyle): string {
  const order = new Map(overlay.nodes.map((node, i) => [node.id, `n${i}`]));
  const byId = new Map(overlay.nodes.map(node => [node.id, node]));
  const [children, roots] = checkedChildren(overlay.nodes, overlay.children);
  const lines = [`flowchart ${outline.direction}`];
  const changedBoxes: [string, string][] = [];
  const nodeStyles: string[] = [];
  const accents: Record<string, string> = { added: '#3fb950', removed: '#f85149', modified: '#ea580c' };
  const signs: Record<string, string> = { added: '+', removed: '−', modified: '~' };

  const changeStyle = (state: string) => {
    if (!(state in accents)) return [];
    const res = [`stroke:${accents[state]}`, 'stroke-width:3px'];
    if (state === 'removed') res.push('stroke-dasharray:5 3');
    return res;
  };

  const emit = (nodeId: string, depth: number) => {
    const node = byId.get(nodeId)!;
    const state = node.state;
    const pad = '  '.repeat(depth + 1);
    let label = mermaidLabel(node.title ?? nodeId);
    if (state in signs) label = `${signs[state]} ${label}`;
    const kids = children[nodeId] ?? [];
    const name = order.get(nodeId)!;
    if (kids.length) {
      lines.push(`${pad}subgraph ${name}["${label}"]`);
      for (const child of kids) emit(child, depth + 1);
      lines.push(`${pad}end`);
      if (state !== 'unchanged') changedBoxes.push([name, state]);
    } else {
      lines.push(`${pad}${name}["${label}"]`);
      const styles: string[] = [];
      if (nodeId in outline.nodeColors) {
        const [fill, stroke, color] = outline.nodeColors[nodeId];
        styles.push(`fill:${fill}`, `color:${color}`);
        if (state === 'unchanged') styles.push(`stroke:${stroke}`);
      }
      styles.push(...changeStyle(state));
      if (styles.length) nodeStyles.push(`  style ${name} ${styles.join(',')}`);
    }
  };

  for (const rootId of roots) emit(rootId, 0);

  const edgeBuckets: Record<string, number[]> = { added: [], removed: [], modified: [] };
  for (const [index, edge] of overlay.edges.entries()) {
    const state = edge.state;
    const dashed = edge.line === 'dashed' || state === 'removed';
    const arrow = dashed ? '-.->' : '-->';
    let label = edge.label ? mermaidLabel(edge.label) : '';
    if (state in signs) label = `${signs[state]} ${label}`.trim();
    const text = label ? `|"${label}"|` : '';
    lines.push(`  ${order.get(edge.source)} ${arrow}${text} ${order.get(edge.target)}`);
    if (state !== 'unchanged') edgeBuckets[state].push(index);
  }

  lines.push(...nodeStyles);
  for (const [boxId, state] of changedBoxes) {
    lines.push(`  style ${boxId} fill:transparent,${changeStyle(state).join(',')}`);
  }
  const changedBoxSet = new Set(changedBoxes.map(([id]) => id));
  for (const [nodeId, name] of order) {
    if ((children[nodeId]?.length ?? 0) > 0 && !changedBoxSet.has(name)) {
      lines.push(`  style ${name} fill:transparent,stroke:#94a3b8`);
    }
  }
  for (const [index, edge] of overlay.edges.entries()) {
    if (edge.state === 'unchanged' && edge.id in outline.edgeStyles) {
      lines.push(`  linkStyle ${index} ${outline.edgeStyles[edge.id]}`);
    }
  }
  for (const state of ['added', 'removed', 'modified'] as const) {
    if (edgeBuckets[state].length) {
      lines.push(`  linkStyle ${edgeBuckets[state].join(',')} ${changeStyle(state).join(',')}`);
    }
  }
  return lines.join('\n');
}

function extractNodeColors(diagram?: DiagramSnapshot): Record<string, [string, string, string]> {
  if (!diagram) return {};
  const nodes = diagram.view.nodes.filter(n => (!Array.isArray(n.children) || !n.children.length) && n.shape !== 'person');
  const colors = [...new Set(nodes.map(n => String(n.color ?? '')))];
  const defs = [...diagram.mermaid.matchAll(NODE_STYLE)].map(m => [m[1], m[2], m[3], m[4]] as const);
  if (colors.length !== defs.length) throw new UnsupportedOverlay('Mermaid color definitions mismatch');
  const palette = new Map<string, [string, string, string]>();
  for (let i = 0; i < colors.length; i++) {
    const token = colors[i];
    const [name, fill, stroke, text] = defs[i];
    const base = token.replace(/[^A-Za-z0-9_]/g, '_');
    const safe = base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (!new RegExp(`^${safe}(?:_\\d+)?$`).test(name)) {
      throw new UnsupportedOverlay(`Unexpected Mermaid class ${name}`);
    }
    palette.set(token, [fill, stroke, text]);
  }
  return Object.fromEntries(nodes.map(n => [String(n.id), palette.get(String(n.color ?? ''))!]));
}

function renderOutlined(overlay: Overlay, before?: DiagramSnapshot, after?: DiagramSnapshot): string {
  const displayed = after ?? before!;
  const edgeStyles: Record<string, string> = {};
  for (const match of displayed.mermaid.matchAll(EDGE_STYLE)) {
    for (const rawIdx of match[1].split(',')) {
      const idx = Number(rawIdx);
      if (idx < displayed.view.edges.length) {
        edgeStyles[String(displayed.view.edges[idx].id)] = match[2];
      }
    }
  }
  const dir = displayed.view.autoLayout?.direction;
  const direction = dir && ['TB', 'BT', 'LR', 'RL'].includes(dir) ? dir : 'TB';
  const outline: OutlineStyle = {
    nodeColors: { ...extractNodeColors(before), ...extractNodeColors(after) },
    edgeStyles,
    direction,
  };
  return mermaidBlock(renderOverlay(overlay, outline));
}

function visibleGraph(view: ViewRecord): ViewRecord {
  const stripDesc = (item: Record<string, unknown>) =>
    Object.fromEntries(Object.entries(item).filter(([k]) => k !== 'description'));
  return { ...view, nodes: view.nodes.map(stripDesc), edges: view.edges.map(stripDesc) };
}

const COLLAPSED_LABEL = '[...]';

function endpointRef(value: unknown): string {
  if (typeof value === 'string') return value;
  if (isObject(value)) {
    if (typeof value.model === 'string') return value.model;
    if (typeof value.deployment === 'string') return value.deployment;
    if (typeof value.id === 'string') return value.id;
  }
  return '';
}

function elementTitle(id: string, elements?: Record<string, Record<string, unknown>>): string {
  const title = elements?.[id]?.title;
  return typeof title === 'string' && title.trim() ? title.trim() : id;
}

function resolveEdgeRelations(
  edge: Record<string, unknown>,
  snapshot?: DiagramSnapshot,
): UnderlyingRelation[] | undefined {
  if (!Array.isArray(edge.relations) || !edge.relations.length || !snapshot?.relations) return undefined;
  const resolved: UnderlyingRelation[] = [];
  for (const rawId of edge.relations) {
    const rel = snapshot.relations[String(rawId)];
    if (!rel) return undefined;
    const source = endpointRef(rel.source);
    const target = endpointRef(rel.target);
    const title = typeof rel.title === 'string' ? rel.title.trim() : '';
    resolved.push({
      key: JSON.stringify([source, target, title]),
      source,
      target,
      title,
      sourceTitle: elementTitle(source, snapshot.elements),
      targetTitle: elementTitle(target, snapshot.elements),
    });
  }
  return resolved;
}

function diffUnderlyingRelations(beforeRels: UnderlyingRelation[], afterRels: UnderlyingRelation[]) {
  const remaining = [...afterRels];
  const unchanged: UnderlyingRelation[] = [];
  const removed: UnderlyingRelation[] = [];
  for (const rel of beforeRels) {
    const idx = remaining.findIndex(candidate => candidate.key === rel.key);
    if (idx !== -1) {
      unchanged.push(remaining[idx]);
      remaining.splice(idx, 1);
    } else {
      removed.push(rel);
    }
  }
  return { unchanged, removed, added: remaining };
}

function duplicateRelationTitles(rels: UnderlyingRelation[]): Set<string> {
  const counts = new Map<string, number>();
  for (const rel of rels) {
    if (!rel.title) continue;
    counts.set(rel.title, (counts.get(rel.title) ?? 0) + 1);
  }
  return new Set([...counts.entries()].filter(([, n]) => n > 1).map(([title]) => title));
}

function formatUnderlyingLabel(
  rel: UnderlyingRelation,
  edgeSource: string,
  edgeTarget: string,
  duplicates: Set<string>,
): string {
  if (!rel.title) return `${rel.sourceTitle} → ${rel.targetTitle}`;
  if (!duplicates.has(rel.title)) return rel.title;
  if (rel.source !== edgeSource && rel.target === edgeTarget) return `${rel.sourceTitle}: ${rel.title}`;
  if (rel.target !== edgeTarget && rel.source === edgeSource) return `${rel.targetTitle}: ${rel.title}`;
  return `${rel.sourceTitle} → ${rel.targetTitle}: ${rel.title}`;
}

function expandCollapsedPair(
  oldEdge: Record<string, unknown>,
  newEdge: OverlayEdge,
  before: DiagramSnapshot,
  after: DiagramSnapshot,
): OverlayEdge[] | undefined {
  const beforeRels = resolveEdgeRelations(oldEdge, before);
  const afterRels = resolveEdgeRelations(newEdge, after);
  if (!beforeRels || !afterRels) return undefined;
  const { unchanged, removed, added } = diffUnderlyingRelations(beforeRels, afterRels);
  if (!removed.length && !added.length) {
    return [{ ...newEdge, state: 'unchanged' }];
  }
  const duplicates = duplicateRelationTitles([...unchanged, ...removed, ...added]);
  const out: OverlayEdge[] = [];
  if (unchanged.length === 1) {
    out.push({
      ...newEdge,
      state: 'unchanged',
      label: formatUnderlyingLabel(unchanged[0], newEdge.source, newEdge.target, duplicates),
    });
  } else if (unchanged.length > 1) {
    out.push({ ...newEdge, state: 'unchanged', label: COLLAPSED_LABEL });
  }
  const oldSource = String(oldEdge.source);
  const oldTarget = String(oldEdge.target);
  for (const rel of removed) {
    out.push({
      ...oldEdge,
      id: String(oldEdge.id),
      source: oldSource,
      target: oldTarget,
      state: 'removed',
      label: formatUnderlyingLabel(rel, oldSource, oldTarget, duplicates),
    });
  }
  for (const rel of added) {
    out.push({
      ...newEdge,
      state: 'added',
      label: formatUnderlyingLabel(rel, newEdge.source, newEdge.target, duplicates),
    });
  }
  return out;
}

function hasCollapsedEdgeChange(before: DiagramSnapshot, after: DiagramSnapshot): boolean {
  if (before.view._type !== 'element' || after.view._type !== 'element') return false;
  const collapsedKeys = (snap: DiagramSnapshot) => {
    const map = new Map<string, string[]>();
    for (const edge of snap.view.edges) {
      if (edge.label !== COLLAPSED_LABEL) continue;
      const rels = resolveEdgeRelations(edge, snap);
      if (!rels) continue;
      const key = `${String(edge.source)}\0${String(edge.target)}`;
      const list = map.get(key) ?? [];
      list.push(...rels.map(r => r.key));
      map.set(key, list);
    }
    for (const list of map.values()) list.sort();
    return map;
  };
  const left = collapsedKeys(before);
  const right = collapsedKeys(after);
  if (left.size !== right.size) return true;
  for (const [key, lvals] of left) {
    const rvals = right.get(key);
    if (!rvals || rvals.length !== lvals.length || lvals.some((v, i) => v !== rvals[i])) return true;
  }
  return false;
}

function buildModifiedOverlay(before: DiagramSnapshot, after: DiagramSnapshot, viewId: string, title: string): Overlay {
  const oldView = visibleGraph(before.view);
  const overlay = buildViewOverlay(oldView, visibleGraph(after.view), viewId, title, true);
  if (overlay.counts.nodes.modified) throw new UnsupportedOverlay('Cannot overlay modified node properties');
  const oldEdges = new Map(oldView.edges.map(e => [String(e.id), e]));
  const edges: OverlayEdge[] = [];
  for (const edge of overlay.edges) {
    if (edge.state === 'unchanged') {
      const old = edge.asisId ? oldEdges.get(edge.asisId) : undefined;
      if (old && edge.label === COLLAPSED_LABEL) {
        const expanded = expandCollapsedPair(old, edge, before, after);
        if (expanded) {
          edges.push(...expanded);
          continue;
        }
      }
      edges.push(edge);
      continue;
    }
    if (edge.state === 'added' && edge.label === COLLAPSED_LABEL) {
      const rels = resolveEdgeRelations(edge, after);
      if (rels) {
        const duplicates = duplicateRelationTitles(rels);
        for (const rel of rels) {
          edges.push({ ...edge, label: formatUnderlyingLabel(rel, edge.source, edge.target, duplicates) });
        }
        continue;
      }
    }
    if (edge.state === 'removed' && edge.label === COLLAPSED_LABEL) {
      const rels = resolveEdgeRelations(edge, before);
      if (rels) {
        const duplicates = duplicateRelationTitles(rels);
        for (const rel of rels) {
          edges.push({ ...edge, label: formatUnderlyingLabel(rel, edge.source, edge.target, duplicates) });
        }
        continue;
      }
    }
    if (edge.state !== 'modified') {
      edges.push(edge);
      continue;
    }
    const old = edge.asisId ? oldEdges.get(edge.asisId) : undefined;
    if (!old || ['parent', 'line', 'head', 'tail', 'color'].some(k => old[k] !== edge[k])) {
      throw new UnsupportedOverlay('Cannot overlay non-label edge modification');
    }
    if (old.label === COLLAPSED_LABEL || edge.label === COLLAPSED_LABEL) {
      const expanded = expandCollapsedPair(old, edge, before, after);
      if (expanded) {
        edges.push(...expanded);
        continue;
      }
    }
    if (old.label === edge.label) {
      throw new UnsupportedOverlay('Cannot overlay non-label edge modification');
    }
    edges.push(
      { ...old, id: String(old.id), source: String(old.source), target: String(old.target), state: 'removed' },
      { ...edge, state: 'added' },
    );
  }
  const hasVisibleChange = overlay.nodes.some(n => n.state !== 'unchanged') ||
    edges.some(e => e.state !== 'unchanged');
  if (!hasVisibleChange) throw new UnsupportedOverlay(`${viewId}: no visible change to overlay`);
  if (edges.length > MAX_EDGES) throw new UnsupportedOverlay('Modified edge pairs exceed inline bound');
  return { ...overlay, edges };
}

function isEntryView(viewId: string, rawTitle: string): boolean {
  if (viewId === 'index') return true;
  const leaf = rawTitle.split('/').pop()?.trim() ?? '';
  return /^L1\s*[—–-]/.test(leaf);
}

function renderSingleChange(
  before: DiagramSnapshot | undefined,
  after: DiagramSnapshot | undefined,
  viewId: string,
  rawTitle: string,
  labelPrefix = '',
): ChangedViewBlock | undefined {
  const safeTitle = labelPrefix
    ? `${escapeHeading(rawTitle)} · ${escapeHeading(labelPrefix)}`
    : escapeHeading(rawTitle);
  const entry = isEntryView(viewId, rawTitle);

  if (!before && after) {
    if (after.view._type === 'element') {
      try {
        const empty: ViewRecord = { id: viewId, _type: 'element', nodes: [], edges: [] };
        const overlay = buildViewOverlay(empty, after.view, viewId, safeTitle);
        const rendered = renderOutlined(overlay, undefined, after);
        return { viewId, title: safeTitle, kind: 'added', isEntry: entry, block: `**Added · ${safeTitle}**\n\n${rendered}` };
      } catch (error) {
        if (!(error instanceof UnsupportedOverlay)) throw error;
      }
    }
    return {
      viewId, title: safeTitle, kind: 'added', isEntry: entry,
      block: `🟩 **Added · ${safeTitle}**\n\n${mermaidBlock(after.mermaid)}`,
    };
  }

  if (before && !after) {
    if (before.view._type === 'element') {
      try {
        const empty: ViewRecord = { id: viewId, _type: 'element', nodes: [], edges: [] };
        const overlay = buildViewOverlay(before.view, empty, viewId, safeTitle);
        const rendered = renderOutlined(overlay, before, undefined);
        return { viewId, title: safeTitle, kind: 'removed', isEntry: entry, block: `**Removed · ${safeTitle}**\n\n${rendered}` };
      } catch (error) {
        if (!(error instanceof UnsupportedOverlay)) throw error;
      }
    }
    return {
      viewId, title: safeTitle, kind: 'removed', isEntry: entry,
      block: `🟥 **Removed · ${safeTitle}**\n\n${mermaidBlock(before.mermaid)}`,
    };
  }

  if (!before || !after || (before.mermaid === after.mermaid && !hasCollapsedEdgeChange(before, after))) return undefined;

  if (before.view._type === 'element' && after.view._type === 'element' &&
      before.view.title === after.view.title &&
      JSON.stringify(before.view.autoLayout ?? null) === JSON.stringify(after.view.autoLayout ?? null)) {
    try {
      const overlay = buildModifiedOverlay(before, after, viewId, safeTitle);
      const states = new Set([...overlay.nodes.map(n => n.state), ...overlay.edges.map(e => e.state)]);
      const legendParts: string[] = [];
      if (states.has('added')) legendParts.push('+ Green outlines show additions');
      if (states.has('removed')) legendParts.push('− Red dashed outlines show removals');
      const legend = legendParts.join(' · ');
      const heading = legend ? `**${safeTitle}** · ${legend}` : `**${safeTitle}**`;
      return {
        viewId, title: safeTitle, kind: 'modified', isEntry: entry,
        block: `${heading}\n\n${renderOutlined(overlay, before, after)}`,
      };
    } catch (error) {
      if (!(error instanceof UnsupportedOverlay)) throw error;
    }
  }

  return {
    viewId, title: safeTitle, kind: 'modified', isEntry: entry,
    block: `**${safeTitle} · Before**\n\n${mermaidBlock(before.mermaid)}\n**${safeTitle} · After**\n\n${mermaidBlock(after.mermaid)}`,
  };
}

function collectDiagramMap(dir: string, output: string, project?: string): Map<string, DiagramSnapshot> {
  mkdirSync(output, { recursive: true });
  likec4(dir, ['gen', 'mermaid', '-o', output, '.']);
  const computed: ComputedModel = exportModel(dir, join(output, 'computed.json'), project);
  const views = computed.views;
  const relations: Record<string, Record<string, unknown>> = {
    ...computed.relations,
    ...(computed.deployments?.relations ?? {}),
  };
  const elements: Record<string, Record<string, unknown>> = {
    ...computed.elements,
    ...(computed.deployments?.elements ?? {}),
  };
  const result = new Map<string, DiagramSnapshot>();

  const walk = (folder: string) => {
    for (const entry of readdirSync(folder, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const full = join(folder, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile() && entry.name.endsWith('.mmd')) {
        const stem = basename(entry.name, '.mmd');
        const rawView = views[stem];
        if (!isObject(rawView)) continue;
        const view: ViewRecord = {
          id: stem,
          _type: typeof rawView._type === 'string' ? rawView._type : undefined,
          title: typeof rawView.title === 'string' ? rawView.title : undefined,
          autoLayout: isObject(rawView.autoLayout) ? rawView.autoLayout as { direction?: string } : undefined,
          nodes: Array.isArray(rawView.nodes) ? rawView.nodes.filter(isObject) : [],
          edges: Array.isArray(rawView.edges) ? rawView.edges.filter(isObject) : [],
        };
        result.set(stem, { mermaid: readFileSync(full, 'utf8').trim(), view, relations, elements });
      }
    }
  };
  walk(output);
  return result;
}

function collectStates(dir: string, work: string, project?: string) {
  if (!hasModel(dir)) {
    return { current: new Map<string, DiagramSnapshot>(), proposals: new Map<string, Map<string, DiagramSnapshot>>() };
  }
  validModel(dir);
  const current = collectDiagramMap(dir, join(work, 'current'), project);
  const proposals = new Map<string, Map<string, DiagramSnapshot>>();
  const diffs = listDiffs(dir);
  for (const [index, diff] of diffs.entries()) {
    const name = diff.id;
    if (name.startsWith('-') || proposals.has(name)) {
      throw new InputError(`Invalid or duplicate native diff ${name}`);
    }
    const diffWork = join(work, `diff-${index}`);
    const applied = join(diffWork, 'model');
    cpSync(dir, applied, { recursive: true });
    likec4(applied, ['diff', 'apply', name, '.']);
    validModel(applied);
    proposals.set(name, collectDiagramMap(applied, join(diffWork, 'diagrams'), project ?? diff.projectId));
  }
  return { current, proposals };
}

function diffMaps(
  before: Map<string, DiagramSnapshot>,
  after: Map<string, DiagramSnapshot>,
  labelPrefix = '',
): ChangedViewBlock[] {
  const ids = [...new Set([...before.keys(), ...after.keys()])].sort();
  const blocks: ChangedViewBlock[] = [];
  for (const id of ids) {
    const left = before.get(id);
    const right = after.get(id);
    const rawTitle = (right ?? left)!.view.title || id;
    const change = renderSingleChange(left, right, id, rawTitle, labelPrefix);
    if (change) blocks.push(change);
  }
  return blocks;
}

export function prioritizeBlocks(blocks: ChangedViewBlock[]): ChangedViewBlock[] {
  const kindRank: Record<ViewChangeKind, number> = { modified: 0, added: 1, removed: 2 };
  return [...blocks].sort((a, b) => {
    if (a.isEntry !== b.isEntry) return a.isEntry ? -1 : 1;
    if (kindRank[a.kind] !== kindRank[b.kind]) return kindRank[a.kind] - kindRank[b.kind];
    return a.viewId.localeCompare(b.viewId);
  });
}

function wrapBlock(item: ChangedViewBlock, collapsible: boolean): string {
  if (!collapsible) return item.block + '\n';
  const badge = item.kind === 'added' ? 'Added' : item.kind === 'removed' ? 'Removed' : 'Modified';
  return `<details>\n<summary>${badge} · ${item.title}</summary>\n\n${item.block}\n</details>\n\n`;
}

export function renderPrComment(
  blocks: ChangedViewBlock[],
  opts: {
    githubRepo?: string;
    runId?: number;
    mergeBase: string;
    head: string;
    maxBytes?: number;
    collapsible?: boolean;
  },
): RenderedPrComment {
  const counts = {
    added: blocks.filter(b => b.kind === 'added').length,
    modified: blocks.filter(b => b.kind === 'modified').length,
    removed: blocks.filter(b => b.kind === 'removed').length,
  };
  if (!blocks.length) {
    return { comment: '', full: '', counts, totalViews: 0, inlineViews: 0, omittedViews: [], commentBytes: 0 };
  }

  const ordered = prioritizeBlocks(blocks);
  const maxBytes = opts.maxBytes ?? DEFAULT_MAX_COMMENT_BYTES;
  const collapsible = opts.collapsible ?? ordered.length > 3;
  const headerBase = `${PR_DIFF_MARKER}\n### LikeC4 diagram changes\n\nMerge base: \`${opts.mergeBase}\` · PR head: \`${opts.head}\`\n\n`;
  const summaryParts = [
    counts.added ? `+${counts.added} added` : null,
    counts.modified ? `~${counts.modified} modified` : null,
    counts.removed ? `−${counts.removed} removed` : null,
  ].filter(Boolean).join(' · ');
  const artifactLine = opts.githubRepo && opts.runId
    ? `[Download rendered diagrams](https://github.com/${opts.githubRepo}/actions/runs/${opts.runId}#artifacts)\n\n`
    : '';
  const full = headerBase + `Summary: ${summaryParts} (${ordered.length} total)\n\n` + ordered.map(b => b.block).join('\n');

  const buildComment = (included: ChangedViewBlock[], omitted: ChangedViewBlock[]) => {
    const shownLine = omitted.length
      ? `Summary: ${summaryParts} · Showing **${included.length} of ${ordered.length}** diagrams inline (${omitted.length} omitted to stay within GitHub's comment size limit; see artifact for all diagrams).\n\n`
      : `Summary: ${summaryParts} · Showing **${included.length} of ${ordered.length}** diagrams inline.\n\n`;
    const body = included.map(item => wrapBlock(item, collapsible)).join('');
    let omittedSection = '';
    if (omitted.length) {
      const prefix = included.length === 0
        ? '_All changed diagrams exceed the inline comment size limit. Download the rendered diagrams artifact to inspect them._\n\n**Omitted views:**\n'
        : '**Omitted views (in full artifact):**\n';
      const lines = omitted.map(item => `- ${item.kind}: ${item.title}\n`);
      omittedSection = prefix + lines.join('');
    }
    return headerBase + artifactLine + shownLine + body + omittedSection;
  };

  const included: ChangedViewBlock[] = [];
  const omitted: ChangedViewBlock[] = [];
  for (let i = 0; i < ordered.length; i++) {
    const candidate = ordered[i];
    const remaining = [...omitted, ...ordered.slice(i + 1)];
    const trial = buildComment([...included, candidate], remaining);
    if (Buffer.byteLength(trial, 'utf8') <= maxBytes) {
      included.push(candidate);
    } else {
      omitted.push(candidate);
    }
  }

  let comment = buildComment(included, omitted);
  // If even the omitted list itself exceeds maxBytes (extreme first-model PR with hundreds of views), trim the bullet list cleanly.
  if (Buffer.byteLength(comment, 'utf8') > maxBytes) {
    const shownLine = `Summary: ${summaryParts} · Showing **${included.length} of ${ordered.length}** diagrams inline (${omitted.length} omitted; see artifact for all diagrams).\n\n`;
    const body = included.map(item => wrapBlock(item, collapsible)).join('');
    const base = headerBase + artifactLine + shownLine + body;
    const note = `_Omitted ${omitted.length} diagram(s); download the artifact for the full set._\n`;
    comment = Buffer.byteLength(base + note, 'utf8') <= maxBytes ? base + note : base;
  }

  return {
    comment,
    full,
    counts,
    totalViews: ordered.length,
    inlineViews: included.length,
    omittedViews: omitted.map(item => item.viewId),
    commentBytes: Buffer.byteLength(comment, 'utf8'),
  };
}

export function writePngInputs(document: string, outputDir: string): string[] {
  const names: string[] = [];
  const index = document.replace(MERMAID_FENCE, (_full, _fence: string, body: string) => {
    const name = `diagram-${names.length + 1}`;
    names.push(name);
    writeFileSync(join(outputDir, `${name}.mmd`), body, 'utf8');
    return `![Diagram ${names.length}](./${name}.png)\n`;
  });
  writeFileSync(join(outputDir, 'diagrams.md'), index, 'utf8');
  writeFileSync(join(outputDir, 'diagram-names.txt'), names.join('\n') + '\n', 'utf8');
  return names;
}

export function prDiffCommand(options: PrDiffOptions) {
  const { root } = resolveWorkspace(options.repo, true);
  const requestedBase = commit(root, options.base);
  const head = commit(root, options.head ?? 'HEAD');
  const mergeBase = git(root, ['merge-base', requestedBase, head]).trim();

  const rawDirs = options.modelDir?.length ? options.modelDir : undefined;
  const modelDirs = rawDirs
    ? rawDirs.map(dir => relativeModel(root, committedModelDirectory(root, mergeBase, head, dir)))
    : [relativeModel(root, committedModelDirectory(root, mergeBase, head, undefined))];

  const outDir = resolve(options.out);
  mkdirSync(outDir, { recursive: true });

  const blocks = scratch(temp => {
    assertCompiler(root);
    const collected: ChangedViewBlock[] = [];
    for (const [index, modelDir] of modelDirs.entries()) {
      if (!modelPatch(root, mergeBase, head, modelDir)) continue;
      const work = join(temp, String(index));
      mkdirSync(work, { recursive: true });
      const baseSnap = modelSnapshot(root, mergeBase, modelDir, join(work, 'base'));
      const headSnap = modelSnapshot(root, head, modelDir, join(work, 'head'));
      const before = collectStates(baseSnap, join(work, 'base-views'), options.project);
      const after = collectStates(headSnap, join(work, 'head-views'), options.project);
      collected.push(...diffMaps(before.current, after.current));
      const proposalNames = [...new Set([...before.proposals.keys(), ...after.proposals.keys()])].sort();
      for (const name of proposalNames) {
        collected.push(...diffMaps(
          before.proposals.get(name) ?? after.current,
          after.proposals.get(name) ?? after.current,
          `Proposal ${name}`,
        ));
      }
    }
    return collected;
  });

  const githubRepo = options.githubRepo ?? process.env.GITHUB_REPOSITORY;
  const runId = options.runId ?? (process.env.GITHUB_RUN_ID ? Number(process.env.GITHUB_RUN_ID) : undefined);
  const rendered = renderPrComment(blocks, {
    githubRepo,
    runId: runId && Number.isInteger(runId) && runId > 0 ? runId : undefined,
    mergeBase,
    head,
    maxBytes: options.maxBytes,
    collapsible: options.collapsible,
  });

  writeFileSync(join(outDir, 'comment.md'), Buffer.from(rendered.comment, 'utf8'));
  const diagramsPath = join(outDir, 'diagrams.md');
  let diagramNames: string[] = [];
  if (rendered.full) {
    diagramNames = writePngInputs(rendered.full, outDir);
  } else if (existsSync(diagramsPath)) {
    rmSync(diagramsPath);
  }

  const metadata = {
    repo: githubRepo ?? null,
    pr: options.pr ?? null,
    runId: runId && Number.isInteger(runId) && runId > 0 ? runId : null,
    base: requestedBase,
    mergeBase,
    head,
    commentBytes: rendered.commentBytes,
    totalViews: rendered.totalViews,
    inlineViews: rendered.inlineViews,
    omittedViews: rendered.omittedViews,
    counts: rendered.counts,
  };
  writeFileSync(join(outDir, 'metadata.json'), JSON.stringify(metadata, null, 2) + '\n', 'utf8');

  return {
    outDir,
    mergeBase,
    head,
    modelDirs,
    hasDiagrams: diagramNames.length > 0,
    diagramCount: diagramNames.length,
    ...rendered,
    comment: undefined,
    full: undefined,
  };
}
