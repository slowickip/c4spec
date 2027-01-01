import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { assertCompiler, exportModel, likec4, listDiffs, validModel } from './likec4.js';
import { COLLAPSED_LABEL, endpointRef, escapeHeading, hiddenChanges, renderHiddenChanges } from './hidden-changes.js';
import type { HiddenChanges } from './hidden-changes.js';
import { emptyModel } from './model.js';
import type { ComputedModel } from './model.js';
import { InputError, errorMessage, isObject } from './process.js';
import {
  commit, committedModelDirectory, git, hasCommittedModel, hasModel, modelPatch, modelSnapshot,
  relativeModel, resolveWorkspace, scratch,
} from './workspace.js';

export const PR_DIFF_MARKER = '<!-- c4spec-native-likec4-diff-review -->';
export const DEFAULT_MAX_COMMENT_BYTES = 60_000;
export const MAX_INLINE_DELTA_ITEMS = 12;
// Room for the note that the publisher puts above the context, and for the list of missing elements.
const CONTEXT_RESERVED_BYTES = 3_000;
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
  flow?: unknown[];
}

interface DiagramSnapshot {
  mermaid: string;
  view: ViewRecord;
  relations?: Record<string, Record<string, unknown>>;
  elements?: Record<string, Record<string, unknown>>;
}

interface ModelState {
  model: ComputedModel;
  diagrams: Map<string, DiagramSnapshot>;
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
  // 'touched' marks an unchanged element that a change record names in its scope.
  state: 'unchanged' | 'added' | 'removed' | 'modified' | 'touched';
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
  fullBlock?: string;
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
  const accents: Record<string, string> = { added: '#3fb950', removed: '#f85149', modified: '#ea580c', touched: '#a855f7' };
  const signs: Record<string, string> = { added: '+', removed: '−', modified: '~', touched: '◆' };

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

interface ViewDelta {
  presentation: string[];
  changes: string[];
  layoutChanged: boolean;
  titleChanged: boolean;
}

interface DynamicStep {
  context: string;
  source: string;
  target: string;
  dir: string;
  label: string;
  notes: string;
  key: string;
}

function layoutLabel(autoLayout?: { direction?: string }): string {
  const dir = autoLayout?.direction;
  if (!dir) return 'default';
  const names: Record<string, string> = {
    TB: 'TopBottom',
    BT: 'BottomTop',
    LR: 'LeftRight',
    RL: 'RightLeft',
  };
  return names[dir] ?? dir;
}

function nodeDisplayName(node: Record<string, unknown>, fallbackId: string): string {
  const title = typeof node.title === 'string' && node.title.trim() ? node.title.trim() : fallbackId;
  return escapeHeading(title);
}

function nodeChangedFields(left: Record<string, unknown>, right: Record<string, unknown>): string[] {
  const fields: string[] = [];
  if (left.title !== right.title) fields.push('title');
  if (left.kind !== right.kind) fields.push('kind');
  if (left.notation !== right.notation) fields.push('notation');
  if (JSON.stringify(Array.isArray(left.tags) ? left.tags : []) !== JSON.stringify(Array.isArray(right.tags) ? right.tags : [])) {
    fields.push('tags');
  }
  if (asText(left.description) !== asText(right.description)) fields.push('description');
  if (left.shape !== right.shape || left.color !== right.color) fields.push('style');
  return fields;
}

function formatEdgeDelta(
  prefix: '+' | '−' | '~',
  srcTitle: string,
  tgtTitle: string,
  label: string,
  extra = '',
): string {
  const cleanLabel = label.trim() ? `: ${escapeHeading(label.trim())}` : '';
  return `${prefix} ${escapeHeading(srcTitle)} → ${escapeHeading(tgtTitle)}${cleanLabel}${extra}`;
}

function describeEdgeListChanges(
  leftEdges: Record<string, unknown>[],
  rightEdges: Record<string, unknown>[],
  before: DiagramSnapshot,
  after: DiagramSnapshot,
  nodeTitle: (id: string) => string,
  sourceMap?: Map<string, string>,
): string[] {
  const changes: string[] = [];
  const normalizeId = (id: string) => sourceMap?.get(id) ?? id;
  const group = (edges: Record<string, unknown>[], mapIds: boolean) => {
    const out = new Map<string, Record<string, unknown>[]>();
    for (const edge of edges) {
      const src = mapIds ? normalizeId(String(edge.source)) : String(edge.source);
      const tgt = mapIds ? normalizeId(String(edge.target)) : String(edge.target);
      const key = `${src}\0${tgt}`;
      const list = out.get(key) ?? [];
      list.push(edge);
      out.set(key, list);
    }
    return out;
  };
  const leftMap = group(leftEdges, true);
  const rightMap = group(rightEdges, false);
  const keys = [...new Set([...leftMap.keys(), ...rightMap.keys()])].sort();

  for (const key of keys) {
    const [srcId, tgtId] = key.split('\0');
    const srcTitle = nodeTitle(srcId);
    const tgtTitle = nodeTitle(tgtId);
    const left = [...(leftMap.get(key) ?? [])];
    const right = [...(rightMap.get(key) ?? [])];

    // Expand collapsed [...] edges when present on either side.
    if (left.length === 1 && right.length === 1 &&
        (left[0].label === COLLAPSED_LABEL || right[0].label === COLLAPSED_LABEL)) {
      const beforeRels = resolveEdgeRelations(left[0], before);
      const afterRels = resolveEdgeRelations(right[0], after);
      if (beforeRels && afterRels) {
        const { unchanged, removed, added } = diffUnderlyingRelations(beforeRels, afterRels);
        const dupes = duplicateRelationTitles([...unchanged, ...removed, ...added]);
        for (const rel of removed) {
          changes.push(formatEdgeDelta('−', srcTitle, tgtTitle, formatUnderlyingLabel(rel, String(left[0].source), String(left[0].target), dupes)));
        }
        for (const rel of added) {
          changes.push(formatEdgeDelta('+', srcTitle, tgtTitle, formatUnderlyingLabel(rel, String(right[0].source), String(right[0].target), dupes)));
        }
        continue;
      }
    }

    for (const edge of [...left]) {
      const idx = right.findIndex(c => (c.label ?? '') === (edge.label ?? ''));
      if (idx === -1) continue;
      const match = right[idx];
      if (edgeSignature(edge) !== edgeSignature(match)) {
        const label = typeof match.label === 'string' ? match.label : '';
        changes.push(formatEdgeDelta('~', srcTitle, tgtTitle, label, ' (style/details updated)'));
      }
      left.splice(left.indexOf(edge), 1);
      right.splice(idx, 1);
    }

    if (left.length === 1 && right.length === 1) {
      const oldLabel = typeof left[0].label === 'string' && left[0].label.trim() ? left[0].label.trim() : '(unlabeled)';
      const newLabel = typeof right[0].label === 'string' && right[0].label.trim() ? right[0].label.trim() : '(unlabeled)';
      changes.push(`~ ${escapeHeading(srcTitle)} → ${escapeHeading(tgtTitle)}: ${escapeHeading(oldLabel)} → ${escapeHeading(newLabel)}`);
      continue;
    }

    for (const edge of left) {
      if (edge.label === COLLAPSED_LABEL) {
        const rels = resolveEdgeRelations(edge, before);
        if (rels) {
          const dupes = duplicateRelationTitles(rels);
          for (const rel of rels) {
            changes.push(formatEdgeDelta('−', srcTitle, tgtTitle, formatUnderlyingLabel(rel, String(edge.source), String(edge.target), dupes)));
          }
          continue;
        }
      }
      changes.push(formatEdgeDelta('−', srcTitle, tgtTitle, typeof edge.label === 'string' ? edge.label : ''));
    }
    for (const edge of right) {
      if (edge.label === COLLAPSED_LABEL) {
        const rels = resolveEdgeRelations(edge, after);
        if (rels) {
          const dupes = duplicateRelationTitles(rels);
          for (const rel of rels) {
            changes.push(formatEdgeDelta('+', srcTitle, tgtTitle, formatUnderlyingLabel(rel, String(edge.source), String(edge.target), dupes)));
          }
          continue;
        }
      }
      changes.push(formatEdgeDelta('+', srcTitle, tgtTitle, typeof edge.label === 'string' ? edge.label : ''));
    }
  }
  return changes;
}

function flattenDynamicSteps(view: ViewRecord): DynamicStep[] {
  const edgeById = new Map(view.edges.map(e => [String(e.id), e]));
  const makeStep = (edge: Record<string, unknown>, context: string): DynamicStep => {
    const source = String(edge.source ?? '');
    const target = String(edge.target ?? '');
    const dir = typeof edge.dir === 'string' ? edge.dir : '';
    const label = typeof edge.label === 'string' ? edge.label.trim() : '';
    const notes = asText(edge.notes).trim();
    const key = JSON.stringify([context, source, target, dir, label, notes]);
    return { context, source, target, dir, label, notes, key };
  };
  const steps: DynamicStep[] = [];
  if (Array.isArray(view.flow) && view.flow.length > 0) {
    const visit = (items: unknown[], contextParts: string[]) => {
      for (const item of items) {
        if (typeof item === 'string') {
          const edge = edgeById.get(item);
          if (edge) steps.push(makeStep(edge, contextParts.join(' / ')));
        } else if (isObject(item) && Array.isArray(item.flow)) {
          const blockType = typeof item._type === 'string' ? item._type : 'block';
          const blockTitle = typeof item.title === 'string' && item.title.trim() ? `: ${item.title.trim()}` : '';
          visit(item.flow, [...contextParts, `${blockType}${blockTitle}`]);
        }
      }
    };
    visit(view.flow, []);
  }
  if (!steps.length) {
    for (const edge of view.edges) steps.push(makeStep(edge, ''));
  }
  return steps;
}

function lcsMatches<T extends { key: string }>(left: T[], right: T[]): [number, number][] {
  const m = left.length;
  const n = right.length;
  if (m === 0 || n === 0) return [];
  if (m * n > 250_000) {
    // Greedy fallback for very large sequences to keep memory/time bounded.
    const pairs: [number, number][] = [];
    let j = 0;
    for (let i = 0; i < m && j < n; i++) {
      const found = right.findIndex((item, idx) => idx >= j && item.key === left[i].key);
      if (found !== -1) {
        pairs.push([i, found]);
        j = found + 1;
      }
    }
    return pairs;
  }
  const dp: Uint32Array[] = Array.from({ length: m + 1 }, () => new Uint32Array(n + 1));
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      dp[i][j] = left[i].key === right[j].key
        ? dp[i + 1][j + 1] + 1
        : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const pairs: [number, number][] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (left[i].key === right[j].key) {
      pairs.push([i, j]);
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      i++;
    } else {
      j++;
    }
  }
  return pairs;
}

function describeDynamicDelta(before: DiagramSnapshot, after: DiagramSnapshot): string[] {
  const changes: string[] = [];
  const beforeNodes = new Map(before.view.nodes.map(n => [String(n.id), n]));
  const afterNodes = new Map(after.view.nodes.map(n => [String(n.id), n]));
  const titleOf = (id: string) => {
    const node = afterNodes.get(id) ?? beforeNodes.get(id);
    return typeof node?.title === 'string' && node.title.trim() ? node.title.trim() : id;
  };
  for (const [id, node] of beforeNodes) {
    if (!afterNodes.has(id)) changes.push(`− Participant: ${nodeDisplayName(node, id)}`);
  }
  for (const [id, node] of afterNodes) {
    if (!beforeNodes.has(id)) changes.push(`+ Participant: ${nodeDisplayName(node, id)}`);
  }

  const leftSteps = flattenDynamicSteps(before.view);
  const rightSteps = flattenDynamicSteps(after.view);
  const matches = [...lcsMatches(leftSteps, rightSteps), [leftSteps.length, rightSteps.length] as [number, number]];
  const formatStep = (prefix: '+' | '−', step: DynamicStep) => {
    const ctx = step.context ? `[${escapeHeading(step.context)}] ` : '';
    return `${prefix} ${ctx}${escapeHeading(titleOf(step.source))} → ${escapeHeading(titleOf(step.target))}${step.label ? `: ${escapeHeading(step.label)}` : ''}`;
  };

  let prevL = 0;
  let prevR = 0;
  for (const [matchL, matchR] of matches) {
    const removed = leftSteps.slice(prevL, matchL);
    const added = rightSteps.slice(prevR, matchR);
    if (removed.length === 1 && added.length === 1 &&
        removed[0].context === added[0].context &&
        removed[0].source === added[0].source &&
        removed[0].target === added[0].target &&
        removed[0].dir === added[0].dir) {
      const ctx = added[0].context ? `[${escapeHeading(added[0].context)}] ` : '';
      const src = escapeHeading(titleOf(added[0].source));
      const tgt = escapeHeading(titleOf(added[0].target));
      if (removed[0].label !== added[0].label) {
        const oldL = escapeHeading(removed[0].label || '(unlabeled)');
        const newL = escapeHeading(added[0].label || '(unlabeled)');
        changes.push(`~ ${ctx}${src} → ${tgt}: ${oldL} → ${newL}`);
      } else {
        changes.push(`~ ${ctx}${src} → ${tgt}${added[0].label ? `: ${escapeHeading(added[0].label)}` : ''} (notes updated)`);
      }
    } else {
      for (const step of removed) changes.push(formatStep('−', step));
      for (const step of added) changes.push(formatStep('+', step));
    }
    prevL = matchL + 1;
    prevR = matchR + 1;
  }
  return changes;
}

function describeDeploymentDelta(before: DiagramSnapshot, after: DiagramSnapshot): string[] {
  const changes: string[] = [];
  const beforeNodes = new Map(before.view.nodes.map(n => [String(n.id), n]));
  const afterNodes = new Map(after.view.nodes.map(n => [String(n.id), n]));
  const rawTitle = (map: Map<string, Record<string, unknown>>, snap: DiagramSnapshot, id: string) => {
    const node = map.get(id) ?? snap.elements?.[id];
    return typeof node?.title === 'string' && node.title.trim() ? node.title.trim() : id;
  };
  const resolvedParentId = (id: string, node: Record<string, unknown>): string | undefined => {
    if (typeof node.parent === 'string' && node.parent) return node.parent;
    const dot = id.lastIndexOf('.');
    return dot > 0 ? id.slice(0, dot) : undefined;
  };
  const parentTitle = (map: Map<string, Record<string, unknown>>, snap: DiagramSnapshot, id: string, node: Record<string, unknown>) => {
    const parentId = resolvedParentId(id, node);
    return parentId ? rawTitle(map, snap, parentId) : undefined;
  };

  const removedNodes: [string, Record<string, unknown>][] = [];
  const addedNodes: [string, Record<string, unknown>][] = [];
  for (const [id, left] of beforeNodes) {
    const right = afterNodes.get(id);
    if (!right) {
      removedNodes.push([id, left]);
    } else if (nodeSignature(left) !== nodeSignature(right) || left.parent !== right.parent) {
      if (left.title !== right.title) {
        changes.push(`~ ${nodeDisplayName(left, id)} → ${nodeDisplayName(right, id)}`);
      } else {
        const fields = nodeChangedFields(left, right);
        if (left.parent !== right.parent) fields.push('parent');
        changes.push(`~ ${nodeDisplayName(right, id)}${fields.length ? ` (${fields.join(', ')})` : ''}`);
      }
    }
  }
  for (const [id, right] of afterNodes) {
    if (!beforeNodes.has(id)) addedNodes.push([id, right]);
  }

  const isInstance = (node: Record<string, unknown>) =>
    node.kind === 'instance' && typeof node.modelRef === 'string' && node.modelRef.length > 0;

  const removedByRef = new Map<string, [string, Record<string, unknown>][]>();
  const addedByRef = new Map<string, [string, Record<string, unknown>][]>();
  const removedNonInstance: [string, Record<string, unknown>][] = [];
  const addedNonInstance: [string, Record<string, unknown>][] = [];

  for (const entry of removedNodes) {
    if (isInstance(entry[1])) {
      const ref = String(entry[1].modelRef);
      const list = removedByRef.get(ref) ?? [];
      list.push(entry);
      removedByRef.set(ref, list);
    } else {
      removedNonInstance.push(entry);
    }
  }
  for (const entry of addedNodes) {
    if (isInstance(entry[1])) {
      const ref = String(entry[1].modelRef);
      const list = addedByRef.get(ref) ?? [];
      list.push(entry);
      addedByRef.set(ref, list);
    } else {
      addedNonInstance.push(entry);
    }
  }

  const movedIds = new Map<string, string>();
  const allRefs = [...new Set([...removedByRef.keys(), ...addedByRef.keys()])].sort();
  for (const ref of allRefs) {
    const rem = removedByRef.get(ref) ?? [];
    const add = addedByRef.get(ref) ?? [];
    // Report a move ONLY when identity is unambiguous (exactly 1 removed and 1 added for this modelRef).
    if (rem.length === 1 && add.length === 1 &&
        resolvedParentId(rem[0][0], rem[0][1]) !== resolvedParentId(add[0][0], add[0][1])) {
      const [oldId, oldNode] = rem[0];
      const [newId, newNode] = add[0];
      const oldParent = parentTitle(beforeNodes, before, oldId, oldNode) ?? '(root)';
      const newParent = parentTitle(afterNodes, after, newId, newNode) ?? '(root)';
      changes.push(`~ Moved ${nodeDisplayName(newNode, newId)}: ${escapeHeading(oldParent)} → ${escapeHeading(newParent)}`);
      movedIds.set(oldId, newId);
    } else {
      for (const [id, node] of rem) {
        const parent = parentTitle(beforeNodes, before, id, node);
        changes.push(`− ${nodeDisplayName(node, id)}${parent ? ` (in ${escapeHeading(parent)})` : ''}`);
      }
      for (const [id, node] of add) {
        const parent = parentTitle(afterNodes, after, id, node);
        changes.push(`+ ${nodeDisplayName(node, id)}${parent ? ` (in ${escapeHeading(parent)})` : ''}`);
      }
    }
  }

  for (const [id, node] of removedNonInstance) {
    const parent = parentTitle(beforeNodes, before, id, node);
    changes.push(`− ${nodeDisplayName(node, id)}${parent ? ` (in ${escapeHeading(parent)})` : ''}`);
  }
  for (const [id, node] of addedNonInstance) {
    const parent = parentTitle(afterNodes, after, id, node);
    changes.push(`+ ${nodeDisplayName(node, id)}${parent ? ` (in ${escapeHeading(parent)})` : ''}`);
  }

  const nodeTitle = (id: string) => afterNodes.has(id)
    ? rawTitle(afterNodes, after, id)
    : rawTitle(beforeNodes, before, id);
  changes.push(...describeEdgeListChanges(before.view.edges, after.view.edges, before, after, nodeTitle, movedIds));
  return changes;
}

function describeElementDelta(before: DiagramSnapshot, after: DiagramSnapshot): string[] {
  const changes: string[] = [];
  const oldView = visibleGraph(before.view);
  const newView = visibleGraph(after.view);
  const beforeNodes = new Map(oldView.nodes.map(n => [String(n.id), n]));
  const afterNodes = new Map(newView.nodes.map(n => [String(n.id), n]));
  const rawTitle = (id: string) => {
    const node = afterNodes.get(id) ?? beforeNodes.get(id);
    return typeof node?.title === 'string' && node.title.trim() ? node.title.trim() : id;
  };

  for (const [id, left] of beforeNodes) {
    const right = afterNodes.get(id);
    if (!right) {
      changes.push(`− ${nodeDisplayName(left, id)}`);
    } else if (nodeSignature(left) !== nodeSignature(right)) {
      if (left.title !== right.title) {
        const extra = nodeChangedFields(left, right).filter(f => f !== 'title');
        changes.push(`~ ${nodeDisplayName(left, id)} → ${nodeDisplayName(right, id)}${extra.length ? ` (${extra.join(', ')})` : ''}`);
      } else {
        const fields = nodeChangedFields(left, right);
        changes.push(`~ ${nodeDisplayName(right, id)}${fields.length ? ` (${fields.join(', ')})` : ''}`);
      }
    }
  }
  for (const [id, right] of afterNodes) {
    if (!beforeNodes.has(id)) changes.push(`+ ${nodeDisplayName(right, id)}`);
  }

  changes.push(...describeEdgeListChanges(oldView.edges, newView.edges, before, after, rawTitle));
  return changes;
}

function describeViewDelta(before: DiagramSnapshot, after: DiagramSnapshot): ViewDelta {
  const presentation: string[] = [];
  const beforeTitle = before.view.title || before.view.id;
  const afterTitle = after.view.title || after.view.id;
  const titleChanged = beforeTitle !== afterTitle;
  if (titleChanged) {
    presentation.push(`~ Title: ${escapeHeading(beforeTitle)} → ${escapeHeading(afterTitle)}`);
  }
  const layoutChanged = JSON.stringify(before.view.autoLayout ?? null) !== JSON.stringify(after.view.autoLayout ?? null);
  if (layoutChanged) {
    presentation.push(`~ Layout: ${escapeHeading(layoutLabel(before.view.autoLayout))} → ${escapeHeading(layoutLabel(after.view.autoLayout))}`);
  }
  const viewType = after.view._type ?? before.view._type ?? 'element';
  const changes = viewType === 'dynamic'
    ? describeDynamicDelta(before, after)
    : viewType === 'deployment'
      ? describeDeploymentDelta(before, after)
      : describeElementDelta(before, after);
  return { presentation, changes, layoutChanged, titleChanged };
}

function formatDeltaSection(delta: ViewDelta, maxItems?: number, artifactUrl?: string): string {
  const all = [...delta.presentation, ...delta.changes];
  if (!all.length) return '';
  const presentationOnly = delta.changes.length === 0 && delta.presentation.length > 0;
  const header = presentationOnly ? '_Presentation change only (no topology change):_\n' : '**Changes in this view:**\n';
  if (maxItems !== undefined && all.length > maxItems) {
    const shown = all.slice(0, maxItems).map(item => `- ${item}`).join('\n');
    const remaining = all.length - maxItems;
    const more = artifactUrl
      ? `see [full delta in artifact](${artifactUrl})`
      : 'see full delta in artifact';
    return `${header}${shown}\n- … and ${remaining} more ${remaining === 1 ? 'change' : 'changes'} (${more})`;
  }
  return `${header}${all.map(item => `- ${item}`).join('\n')}`;
}

function renderSingleChange(
  before: DiagramSnapshot | undefined,
  after: DiagramSnapshot | undefined,
  viewId: string,
  rawTitle: string,
  labelPrefix = '',
  artifactUrl?: string,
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

  const delta = describeViewDelta(before, after);
  const inlineDelta = formatDeltaSection(delta, MAX_INLINE_DELTA_ITEMS, artifactUrl);
  const fullDelta = formatDeltaSection(delta);

  // Explicit presentation-only edits (title rename or layout direction change without topology changes).
  if (delta.changes.length === 0 && delta.presentation.length > 0) {
    if (!delta.layoutChanged) {
      return {
        viewId, title: safeTitle, kind: 'modified', isEntry: entry,
        block: `**${safeTitle}**\n\n${inlineDelta}\n\n${mermaidBlock(after.mermaid)}`,
        fullBlock: `**${safeTitle}**\n\n${fullDelta}\n\n${mermaidBlock(after.mermaid)}`,
      };
    }
    const snapshots = `**${safeTitle} · Before**\n\n${mermaidBlock(before.mermaid)}\n**${safeTitle} · After**\n\n${mermaidBlock(after.mermaid)}`;
    return {
      viewId, title: safeTitle, kind: 'modified', isEntry: entry,
      block: `${inlineDelta}\n\n${snapshots}`,
      fullBlock: `${fullDelta}\n\n${snapshots}`,
    };
  }

  // Element views with unchanged layout keep visual marks even when the view title changed.
  if (before.view._type === 'element' && after.view._type === 'element' && !delta.layoutChanged) {
    try {
      const overlay = buildModifiedOverlay(before, after, viewId, safeTitle);
      const states = new Set([...overlay.nodes.map(n => n.state), ...overlay.edges.map(e => e.state)]);
      const legendParts: string[] = [];
      if (states.has('added')) legendParts.push('+ Green outlines show additions');
      if (states.has('removed')) legendParts.push('− Red dashed outlines show removals');
      const legend = legendParts.join(' · ');
      const heading = legend ? `**${safeTitle}** · ${legend}` : `**${safeTitle}**`;
      const diagram = renderOutlined(overlay, before, after);
      if (delta.titleChanged) {
        return {
          viewId, title: safeTitle, kind: 'modified', isEntry: entry,
          block: `${heading}\n\n${inlineDelta}\n\n${diagram}`,
          fullBlock: `${heading}\n\n${fullDelta}\n\n${diagram}`,
        };
      }
      return {
        viewId, title: safeTitle, kind: 'modified', isEntry: entry,
        block: `${heading}\n\n${diagram}`,
      };
    } catch (error) {
      if (!(error instanceof UnsupportedOverlay)) throw error;
    }
  }

  const snapshots = `**${safeTitle} · Before**\n\n${mermaidBlock(before.mermaid)}\n**${safeTitle} · After**\n\n${mermaidBlock(after.mermaid)}`;
  return {
    viewId, title: safeTitle, kind: 'modified', isEntry: entry,
    block: inlineDelta ? `${inlineDelta}\n\n${snapshots}` : snapshots,
    fullBlock: fullDelta ? `${fullDelta}\n\n${snapshots}` : snapshots,
  };
}

function collectDiagramMap(dir: string, output: string, project?: string): ModelState {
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
          flow: Array.isArray(rawView.flow) ? rawView.flow : undefined,
        };
        result.set(stem, { mermaid: readFileSync(full, 'utf8').trim(), view, relations, elements });
      }
    }
  };
  walk(output);
  return { model: computed, diagrams: result };
}

function collectStates(dir: string, work: string, project?: string) {
  if (!hasModel(dir)) {
    return { current: { model: emptyModel(''), diagrams: new Map() } as ModelState, proposals: new Map<string, ModelState>() };
  }
  validModel(dir);
  const current = collectDiagramMap(dir, join(work, 'current'), project);
  const proposals = new Map<string, ModelState>();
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
  artifactUrl?: string,
): ChangedViewBlock[] {
  const ids = [...new Set([...before.keys(), ...after.keys()])].sort();
  const blocks: ChangedViewBlock[] = [];
  for (const id of ids) {
    const left = before.get(id);
    const right = after.get(id);
    const rawTitle = (right ?? left)!.view.title || id;
    const change = renderSingleChange(left, right, id, rawTitle, labelPrefix, artifactUrl);
    if (change) blocks.push(change);
  }
  return blocks;
}

/** Render the changed diagrams, and list the model changes that they do not show. */
function compareStates(
  before: ModelState, after: ModelState, labelPrefix = '', artifactUrl?: string,
): { blocks: ChangedViewBlock[]; hidden: string[] } {
  const blocks = diffMaps(before.diagrams, after.diagrams, labelPrefix, artifactUrl);
  const view = (state: ModelState, id: string) => {
    const shown = state.diagrams.get(id)?.view;
    return shown && { ...shown };
  };
  const views = blocks.map(({ viewId }) => ({ before: view(before, viewId), after: view(after, viewId) }));
  return { blocks, hidden: hiddenChanges(before.model, after.model, views) };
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
    /** Markdown that goes above the diagrams. */
    modelSection?: string;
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
  const full = headerBase + `Summary: ${summaryParts} (${ordered.length} total)\n\n` + ordered.map(b => b.fullBlock ?? b.block).join('\n');

  const modelSection = opts.modelSection ?? '';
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
    return headerBase + artifactLine + shownLine + modelSection + body + omittedSection;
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
    const base = headerBase + artifactLine + shownLine + modelSection + body;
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

interface ChangeRecord {
  project: string;
  scope: string[];
}

function changedRecords(root: string, base: string, head: string): ChangeRecord[] {
  const paths = git(root, ['diff', '--name-only', '--no-renames', '--diff-filter=AM', '-z', base, head,
    '--', ':(top,glob)**/c4spec/changes/*.json']).split('\0').filter(Boolean);
  return paths.flatMap(path => {
    let record: unknown;
    try {
      record = JSON.parse(git(root, ['show', `${head}:${path}`]));
    } catch {
      return []; // c4spec validate reports malformed records.
    }
    if (!isObject(record) || !Array.isArray(record.scope)) return [];
    const scope = record.scope.filter((id): id is string => typeof id === 'string' && id !== '');
    return scope.length ? [{ project: path.replace(/(?:^|\/)c4spec\/changes\/[^/]+$/, ''), scope }] : [];
  });
}

function codeList(ids: string[]): string {
  const shown = ids.slice(0, MAX_INLINE_DELTA_ITEMS).map(id => '`' + id.replace(/[`\s]/g, '').slice(0, 120) + '`');
  if (ids.length > shown.length) shown.push(`${ids.length - shown.length} more`);
  return shown.join(', ');
}

/** Mark touched elements in the current element view that shows most of them, preferring the smallest view. */
function touchedView(diagrams: Map<string, DiagramSnapshot>, touched: Set<string>) {
  const candidates = [...diagrams.values()]
    .filter(diagram => diagram.view._type === 'element')
    .map(diagram => ({
      diagram,
      shown: diagram.view.nodes.map(node => String(node.id)).filter(id => touched.has(id)),
    }))
    .filter(item => item.shown.length)
    .sort((a, b) => b.shown.length - a.shown.length ||
      a.diagram.view.nodes.length - b.diagram.view.nodes.length ||
      (a.diagram.view.id < b.diagram.view.id ? -1 : 1));
  for (const { diagram, shown } of candidates) {
    const title = diagram.view.title || diagram.view.id;
    try {
      const view = visibleGraph(diagram.view);
      const overlay = buildViewOverlay(view, view, view.id, title, true);
      for (const node of overlay.nodes) if (touched.has(node.id)) node.state = 'touched';
      return { title, shown, block: renderOutlined(overlay, undefined, diagram) };
    } catch (error) {
      if (!(error instanceof UnsupportedOverlay)) throw error;
    }
  }
  return undefined;
}

/** Show where a change without visible diagram changes sits in the current architecture. */
function renderChangeContext(
  root: string, base: string, head: string, modelDirs: string[], maxBytes: number, project?: string,
): string {
  const records = changedRecords(root, base, head);
  if (!records.length) return '';
  const intro = '#### Where this change sits\n\n_Context only: the diagrams did not change. ' +
    '◆ marks elements in the scope of the change records in this pull request._\n\n';
  const missing = new Set(records.flatMap(record => record.scope));
  let views = '';
  scratch(temp => {
    for (const [index, modelDir] of modelDirs.entries()) {
      const touched = new Set(records
        .filter(({ project: folder }) => !folder || modelDir === folder || modelDir.startsWith(folder + '/'))
        .flatMap(record => record.scope));
      if (!touched.size) continue;
      const work = join(temp, String(index));
      mkdirSync(work);
      const model = modelSnapshot(root, head, modelDir, join(work, 'model'));
      if (!hasModel(model)) continue;
      const found = touchedView(collectDiagramMap(model, join(work, 'views'), project).diagrams, touched);
      if (!found) continue;
      const section = `**${escapeHeading(found.title)}**\n\n${found.block}\n`;
      if (Buffer.byteLength(intro + views + section, 'utf8') > maxBytes) continue;
      views += section;
      for (const id of found.shown) missing.delete(id);
    }
  });
  const rest = missing.size ? `In scope, but not shown in a diagram here: ${codeList([...missing])}\n` : '';
  return intro + views + rest;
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
  // A mistyped path must not read as "no diagram changes". One absent path of several can be a branch that predates it.
  const absent = modelDirs.filter(dir => !hasCommittedModel(root, [mergeBase, head], dir));
  if (absent.length === modelDirs.length) {
    throw new InputError('Neither commit contains a LikeC4 model in ' + absent.join(', '));
  }
  if (absent.length) console.error('Neither commit contains a LikeC4 model in ' + absent.join(', ') + '; skipped');

  const outDir = resolve(options.out);
  mkdirSync(outDir, { recursive: true });

  const githubRepo = options.githubRepo ?? process.env.GITHUB_REPOSITORY;
  const rawRunId = options.runId ?? (process.env.GITHUB_RUN_ID ? Number(process.env.GITHUB_RUN_ID) : undefined);
  const validRunId = rawRunId && Number.isInteger(rawRunId) && rawRunId > 0 ? rawRunId : undefined;
  const artifactUrl = githubRepo && validRunId
    ? `https://github.com/${githubRepo}/actions/runs/${validRunId}#artifacts`
    : undefined;

  const { blocks, hidden } = scratch(temp => {
    assertCompiler(root);
    const collected: ChangedViewBlock[] = [];
    const groups: HiddenChanges[] = [];
    for (const [index, modelDir] of modelDirs.entries()) {
      if (!modelPatch(root, mergeBase, head, modelDir)) continue;
      const work = join(temp, String(index));
      mkdirSync(work, { recursive: true });
      const baseSnap = modelSnapshot(root, mergeBase, modelDir, join(work, 'base'));
      const headSnap = modelSnapshot(root, head, modelDir, join(work, 'head'));
      const before = collectStates(baseSnap, join(work, 'base-views'), options.project);
      const after = collectStates(headSnap, join(work, 'head-views'), options.project);
      const where = modelDirs.length > 1 ? escapeHeading(modelDir) : '';
      const current = compareStates(before.current, after.current, '', artifactUrl);
      collected.push(...current.blocks);
      groups.push({ label: where, items: current.hidden });
      const proposalNames = [...new Set([...before.proposals.keys(), ...after.proposals.keys()])].sort();
      for (const name of proposalNames) {
        const proposal = compareStates(
          before.proposals.get(name) ?? after.current,
          after.proposals.get(name) ?? after.current,
          `Proposal ${name}`,
          artifactUrl,
        );
        collected.push(...proposal.blocks);
        groups.push({
          label: [where, `Proposal ${escapeHeading(name)}`].filter(Boolean).join(' · '),
          // A change to the current model also changes every proposal that builds on it.
          items: proposal.hidden.filter(item => !current.hidden.includes(item)),
        });
      }
    }
    return { blocks: collected, hidden: groups };
  });

  const maxBytes = options.maxBytes ?? DEFAULT_MAX_COMMENT_BYTES;
  const contextBudget = maxBytes - CONTEXT_RESERVED_BYTES;
  const runUrl = githubRepo && validRunId ? `https://github.com/${githubRepo}/actions/runs/${validRunId}` : undefined;
  const modelChanges = hidden.reduce((sum, group) => sum + group.items.length, 0);
  // Diagrams need most of the comment. Without diagrams the list can use all of it.
  const modelSection = renderHiddenChanges(hidden, blocks.length ? Math.floor(maxBytes / 3) : contextBudget, runUrl);

  const rendered = renderPrComment(blocks, {
    githubRepo,
    runId: validRunId,
    mergeBase,
    head,
    maxBytes: options.maxBytes,
    collapsible: options.collapsible,
    modelSection,
  });

  writeFileSync(join(outDir, 'comment.md'), Buffer.from(rendered.comment, 'utf8'));
  const diagramsPath = join(outDir, 'diagrams.md');
  let diagramNames: string[] = [];
  if (rendered.full) {
    diagramNames = writePngInputs(rendered.full, outDir);
  } else if (existsSync(diagramsPath)) {
    rmSync(diagramsPath);
  }

  const modelChangesPath = join(outDir, 'model-changes.md');
  if (modelChanges) writeFileSync(modelChangesPath, renderHiddenChanges(hidden), 'utf8');
  else rmSync(modelChangesPath, { force: true });

  // A separate file: earlier publishers accept only diagram changes in comment.md.
  const contextPath = join(outDir, 'context.md');
  let context = '';
  if (!blocks.length) {
    context = modelSection;
    try {
      const budget = contextBudget - Buffer.byteLength(modelSection, 'utf8');
      context += renderChangeContext(root, mergeBase, head, modelDirs, budget, options.project);
    } catch (error) {
      // Context is optional, so a problem here must not fail the diagram review.
      console.error('Could not show where the change sits: ' + errorMessage(error));
    }
  }
  if (context) writeFileSync(contextPath, context, 'utf8');
  else rmSync(contextPath, { force: true });

  const metadata = {
    repo: githubRepo ?? null,
    pr: options.pr ?? null,
    runId: validRunId ?? null,
    base: requestedBase,
    mergeBase,
    head,
    commentBytes: rendered.commentBytes,
    totalViews: rendered.totalViews,
    inlineViews: rendered.inlineViews,
    omittedViews: rendered.omittedViews,
    counts: rendered.counts,
    modelChanges,
  };
  writeFileSync(join(outDir, 'metadata.json'), JSON.stringify(metadata, null, 2) + '\n', 'utf8');

  return {
    outDir,
    mergeBase,
    head,
    modelDirs,
    hasDiagrams: diagramNames.length > 0,
    diagramCount: diagramNames.length,
    hasContext: context !== '',
    modelChanges,
    ...rendered,
    comment: undefined,
    full: undefined,
  };
}
