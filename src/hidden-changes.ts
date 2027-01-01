import { modelChanges, relationIdentity, relationKey } from './model.js';
import type { ComputedModel } from './model.js';
import { isObject } from './process.js';
import type { JsonObject } from './process.js';

export const COLLAPSED_LABEL = '[...]';
const VALUE_LENGTH = 80;
// Named without values: these are too long or too nested for one line.
const UNQUOTED_FIELDS = new Set(['metadata', 'links']);

/** A diagram that the review renders as changed. One side is absent when the view was added or removed. */
export interface ShownView {
  before?: JsonObject;
  after?: JsonObject;
}

/** Model changes of one model directory or proposal, as Markdown list items. */
export interface HiddenChanges {
  label: string;
  items: string[];
}

export function escapeHeading(value: unknown): string {
  let text = String(value ?? '').replace(/\s+/g, ' ').trim();
  text = text.replaceAll('\\', '\\\\');
  for (const ch of ['`', '*', '_', '~', '|', '[', ']', '<', '>', '#']) {
    text = text.replaceAll(ch, '\\' + ch);
  }
  return text.replaceAll('&', '&amp;').replaceAll('@', '＠').slice(0, 160);
}

export function endpointRef(value: unknown): string {
  if (typeof value === 'string') return value;
  if (isObject(value)) {
    if (typeof value.model === 'string') return value.model;
    if (typeof value.deployment === 'string') return value.deployment;
    if (typeof value.id === 'string') return value.id;
  }
  return '';
}

const records = (value: unknown): JsonObject[] => Array.isArray(value) ? value.filter(isObject) : [];
const nonEmpty = (value: unknown): value is string => typeof value === 'string' && value.trim() !== '';

function findNode(view: JsonObject | undefined, id: string, deployment: boolean): JsonObject | undefined {
  // A deployment node can have the same ID as a model element, so the view type decides what an ID means.
  return records(view?.nodes).find(node => view?._type === 'deployment'
    ? (deployment ? node.id : node.modelRef) === id
    : !deployment && node.id === id);
}

/** Counts of the relationships that the edges of a view make distinguishable. */
function edgeCounts(view: JsonObject | undefined, relations: Record<string, JsonObject>): Map<string, number> {
  const counts = new Map<string, number>();
  const add = (key: string) => counts.set(key, (counts.get(key) ?? 0) + 1);
  for (const edge of records(view?.edges)) {
    add(JSON.stringify([edge.source, edge.target, edge.label ?? '']));
    for (const id of Array.isArray(edge.relations) ? edge.relations : []) {
      const rel = relations[String(id)];
      if (rel) add(JSON.stringify([edge.source, edge.target, endpointRef(rel.source), endpointRef(rel.target), rel.title ?? '']));
    }
  }
  return counts;
}

/**
 * List the model changes that a reviewer cannot see in the rendered views. When in doubt a change is listed:
 * mentioning a visible change twice costs a line, and hiding one defeats the review.
 */
export function hiddenChanges(before: ComputedModel, after: ComputedModel, views: ShownView[]): string[] {
  const changes = modelChanges(before, after);
  const items: string[] = [];
  const relationsOf = (model: ComputedModel) => ({ ...model.relations, ...(model.deployments?.relations ?? {}) });
  const beforeRelations = relationsOf(before);
  const afterRelations = relationsOf(after);

  const nameOf = (model: ComputedModel, id: string, deployment: boolean): string => {
    const all = (deployment ? model.deployments?.elements : model.elements) ?? {};
    const titleOf = (key: string): string => {
      const item = all[key];
      if (nonEmpty(item?.title)) return item.title.trim();
      const source = deployment && typeof item?.element === 'string' ? model.elements[item.element]?.title : undefined;
      return nonEmpty(source) ? source.trim() : key;
    };
    const title = titleOf(id);
    const shared = title !== id && Object.keys(all).some(key => key !== id && titleOf(key) === title);
    return escapeHeading(title) + (shared ? ` (${escapeHeading(id)})` : '');
  };
  const endpoint = (model: ComputedModel, value: unknown): string => {
    const id = endpointRef(value);
    if (!isObject(value) || typeof value.deployment !== 'string') return nameOf(model, id, false);
    const inner = typeof value.element === 'string' ? ` / ${nameOf(model, value.element, false)}` : '';
    return nameOf(model, id, true) + inner;
  };

  const text = (value: unknown): string => {
    if (value == null) return '';
    if (isObject(value)) return text(value.txt ?? value.md ?? JSON.stringify(value));
    return (Array.isArray(value) ? value.map(text).join(', ') : String(value)).replace(/\s+/g, ' ').trim();
  };
  const clip = (value: string) => value.length > VALUE_LENGTH ? value.slice(0, VALUE_LENGTH - 1) + '…' : value;
  const describeFields = (fields: Record<string, { before: unknown; after: unknown }>): string =>
    Object.entries(fields).map(([field, change]) => {
      const name = field === 'element' ? 'instance of' : field;
      const left = clip(text(change.before));
      const right = clip(text(change.after));
      if (UNQUOTED_FIELDS.has(field) || left === right) return `${name} changed`;
      return `${name} ${escapeHeading(left) || '(none)'} → ${escapeHeading(right) || '(none)'}`;
    }).join('; ');
  const details = (values: unknown[]) => {
    const shown = values.map(value => escapeHeading(clip(text(value)))).filter(Boolean);
    return shown.length ? ` (${shown.join(', ')})` : '';
  };

  for (const deployment of [false, true]) {
    const section = deployment ? changes.deploymentElements : changes.elements;
    for (const [sign, ids, model, side, found] of [
      ['−', section.removed, before, 'before', section.removedDetails],
      ['+', section.added, after, 'after', section.addedDetails],
    ] as const) {
      for (const id of ids) {
        if (views.some(view => findNode(view[side], id, deployment))) continue;
        items.push(`${sign} ${nameOf(model, id, deployment)}${details([found[id].kind, found[id].technology])}`);
      }
    }
    for (const id of section.modified) {
      const { title, ...rest } = section.fieldChanges[id];
      const titleShown = title && views.some(view => {
        const left = findNode(view.before, id, deployment);
        const right = findNode(view.after, id, deployment);
        return left && right && left.title !== right.title;
      });
      const fields = title && !titleShown ? { title, ...rest } : rest;
      if (Object.keys(fields).length) {
        items.push(`~ ${nameOf(after, id, deployment)}: ${describeFields(fields)}`);
      }
    }
  }

  const counts = views.map(view => ({
    view, before: edgeCounts(view.before, beforeRelations), after: edgeCounts(view.after, afterRelations),
  }));
  /** A view shows a relationship change if an edge that stands for this relationship alone appears on one side. */
  const relationShown = (ids: Set<string>, side: 'before' | 'after') => counts.some(({ view, ...count }) => {
    const other = side === 'after' ? 'before' : 'after';
    const relations = side === 'after' ? afterRelations : beforeRelations;
    const grew = (key: string) => (count[side].get(key) ?? 0) > (count[other].get(key) ?? 0);
    const shown = view[side];
    // Steps in a dynamic view describe an interaction, not the relationship in the model.
    if (!shown || shown._type === 'dynamic') return false;
    return records(shown.edges).some(edge => {
      const refs = Array.isArray(edge.relations) ? edge.relations.map(String) : [];
      return refs.filter(id => ids.has(id)).some(id => {
        // The renderer names the relationships behind a collapsed edge only when it compares two element views.
        if (edge.label === COLLAPSED_LABEL && view.before?._type === 'element' && view.after?._type === 'element') {
          const rel = relations[id];
          return grew(JSON.stringify([
            edge.source, edge.target, endpointRef(rel.source), endpointRef(rel.target), rel.title ?? '',
          ]));
        }
        return refs.length === 1 && edge.label !== COLLAPSED_LABEL &&
          grew(JSON.stringify([edge.source, edge.target, edge.label ?? '']));
      });
    });
  });
  const matching = (model: ComputedModel, deployment: boolean, key: string, by: (rel: JsonObject) => string) =>
    new Set(Object.entries((deployment ? model.deployments?.relations : model.relations) ?? {})
      .filter(([, rel]) => by(rel) === key).map(([id]) => id));
  const relationName = (model: ComputedModel, rel: JsonObject) =>
    `${endpoint(model, rel.source)} → ${endpoint(model, rel.target)}`;

  for (const deployment of [false, true]) {
    const section = deployment ? changes.deploymentRelationships : changes.relationships;
    for (const [sign, list, model, side] of [
      ['−', section.removed, before, 'before'],
      ['+', section.added, after, 'after'],
    ] as const) {
      for (const { relationship, count } of list) {
        const ids = matching(model, deployment, relationKey(relationship), relationKey);
        if (count === 1 && relationShown(ids, side)) continue;
        const title = nonEmpty(relationship.title) ? `: ${escapeHeading(clip(text(relationship.title)))}` : '';
        items.push(`${sign} ${relationName(model, relationship)}${title}` +
          details([relationship.kind, relationship.technology, relationship.description]) +
          (count > 1 ? ` ×${count}` : ''));
      }
    }
    for (const { identity, fieldChanges } of section.modified) {
      const { title, ...rest } = fieldChanges;
      const key = relationIdentity(identity);
      const titleShown = title &&
        relationShown(matching(before, deployment, key, relationIdentity), 'before') &&
        relationShown(matching(after, deployment, key, relationIdentity), 'after');
      const fields = title && !titleShown ? { title, ...rest } : rest;
      if (!Object.keys(fields).length) continue;
      const rel = Object.values((deployment ? after.deployments?.relations : after.relations) ?? {})
        .find(item => relationIdentity(item) === key);
      const suffix = !('title' in fields) && nonEmpty(rel?.title) ? ` (${escapeHeading(clip(text(rel.title)))})` : '';
      items.push(`~ ${relationName(after, identity)}${suffix}: ${describeFields(fields)}`);
    }
  }
  return items;
}

/** Render the list, and shorten it to the byte budget. Without a budget the list is complete. */
export function renderHiddenChanges(groups: HiddenChanges[], maxBytes = Infinity, fullUrl?: string): string {
  const total = groups.reduce((sum, group) => sum + group.items.length, 0);
  if (!total) return '';
  const more = (count: number) => `\n- … and ${count} more in ` +
    (fullUrl ? `the [workflow run](${fullUrl})` : '`model-changes.md`') + '\n';
  let out = '#### Model changes that no diagram shows\n';
  let used = Buffer.byteLength(out + more(total), 'utf8');
  let shown = 0;
  for (const { label, items } of groups) {
    for (const [index, item] of items.entries()) {
      const line = (index ? '' : label ? `\n**${label}**\n\n` : '\n') + `- ${item}\n`;
      used += Buffer.byteLength(line, 'utf8');
      if (used > maxBytes) return out + more(total - shown) + '\n';
      out += line;
      shown += 1;
    }
  }
  return out + '\n';
}
