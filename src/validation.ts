import { join } from 'node:path';
import { Ajv2020 } from 'ajv/dist/2020.js';
import type { ValidateFunction } from 'ajv/dist/2020.js';
import formats = require('ajv-formats');
import { canonical } from './model.js';
import type { ComputedModel } from './model.js';
import { errorMessage, InputError, isObject, packageRoot, readJson } from './process.js';
import { evidenceFile } from './workspace.js';

export type Phase = 'proposal' | 'completion';
export type Severity = 'error' | 'warning' | 'info';
export type RuleSeverity = 'warning' | 'info' | 'off';

export const ADVISORY_CODES = [
  'missing_notation',
  'missing_name',
  'missing_responsibility',
  'missing_technology',
  'implementation_detail',
  'unlabeled_relationship',
  'verbose_label',
  'unlabeled_deployment_relationship',
  'large_view',
  'duplicate_picker_prefix',
  'infrastructure_in_structural_view',
  'complex_dynamic_view',
  'excessive_self_loops',
  'high_total_dynamic_steps',
  'l1_l2_continuity',
  'non_structural_only_element',
  'unreferenced_element',
  'noop_predicate',
  'stale_landing_page_view',
] as const;

export type AdvisoryCode = (typeof ADVISORY_CODES)[number];
const advisoryCodeSet = new Set<string>(ADVISORY_CODES);

export interface AdviseLimits {
  viewWarning: number;
  maxDynamicSteps: number;
  maxLabelWords: number;
  maxProjectDynamicSteps: number;
}

export const DEFAULT_ADVISE_LIMITS: AdviseLimits = {
  viewWarning: 12,
  maxDynamicSteps: 15,
  maxLabelWords: 10,
  maxProjectDynamicSteps: 150,
};

export interface RuleOverride {
  severity: RuleSeverity;
  reason: string;
}

export type RuleOverrides = Partial<Record<AdvisoryCode, RuleOverride>>;

export interface AppliedRuleOverride extends RuleOverride {
  code: AdvisoryCode;
  affectedCount: number;
}

export interface Finding {
  severity: Severity;
  code: string;
  location: string;
  message: string;
  view?: string;
  hint?: string;
  overrideReason?: string;
}

type EmitFinding = (
  severity: Severity,
  code: string,
  location: string,
  message: string,
  extra?: { view?: string; hint?: string },
) => void;

interface Constraint {
  id: string;
  statement: string;
  verificationRefs?: string[];
  appliesTo?: string[];
}

interface ChangeRecord {
  constraints?: (Constraint & { durability: 'persistent' | 'change-only' })[];
  alternatives?: { id: string }[];
  decision?: string;
  scope?: string[];
  evidence?: { element: string; path: string; state: 'planned' | 'declared' | 'inferred' | 'observed' }[];
}

interface ConstraintRegister {
  constraints: (Constraint & { supersedes?: string[] })[];
}

interface RecordOptions {
  root: string;
  change?: unknown;
  register?: unknown;
  phase: Phase;
  viewWarning?: number;
  maxDynamicSteps?: number;
  maxLabelWords?: number;
  maxProjectDynamicSteps?: number;
  rules?: RuleOverrides;
  configFile?: string | null;
  extraFindings?: Finding[];
}

const schemas = join(packageRoot, '.agents', 'skills', 'c4spec', 'schemas');
const ajv = new Ajv2020({ allErrors: true, strict: false });
formats.default(ajv);

function compileSchema<T>(filename: string): ValidateFunction<T> {
  const schema = readJson(join(schemas, filename));
  if (!isObject(schema)) throw new InputError('Invalid bundled schema: ' + filename);
  return ajv.compile<T>(schema);
}

const changeSchema = compileSchema<ChangeRecord>('change.schema.json');
const registerSchema = compileSchema<ConstraintRegister>('constraints.schema.json');
const detailResourceName = /(?:\.ya?ml$|\.json$|^(?:helmrelease|externalsecret)[-_.])/i;
const detailIdentifierName = /(?:^|\s)[A-Za-z0-9_]+(?:Controller|Repository|DTO)\b/;

const softwareKinds = new Set([
  'container', 'component', 'app', 'webapp', 'service', 'worker', 'workload',
  'store', 'database', 'db', 'queue', 'broker', 'cache', 'api', 'frontend',
  'backend', 'cli', 'job', 'cronjob',
]);
const behaviorKinds = new Set(['state', 'stage', 'outcome', 'lifecycle', 'transition', 'event']);
const infrastructureKinds = new Set(['infrastructure', 'infra']);
const nonSoftwareTags = new Set(['behavior', 'person', 'actor', 'system', 'external']);
const softwareTags = new Set(['container', 'component', 'software']);
const operationalTags = new Set(['operational', 'dynamic-only']);

function checkSchema<T>(value: unknown, validate: ValidateFunction<T>, label: string,
  emit: EmitFinding): value is T | undefined {
  if (value === undefined || validate(value)) return true;
  for (const error of validate.errors ?? []) {
    emit('error', 'schema', label + error.instancePath, 'JSON Schema rule ' + error.keyword + ' failed');
  }
  return false;
}

function uniqueIds(items: { id: string }[], at: string, emit: EmitFinding) {
  if (new Set(items.map(item => item.id)).size !== items.length) {
    emit('error', 'duplicate_id', at, 'IDs in this collection must be unique');
  }
}

function referencedPath(root: string, ref: string, at: string, planned: boolean, emit: EmitFinding) {
  try {
    if (!evidenceFile(root, ref)) {
      emit(planned ? 'warning' : 'error', planned ? 'planned_path' : 'missing_path', at,
        planned ? 'Planned reference does not exist yet' : 'Evidence or verification file does not exist');
    }
  } catch (error) {
    emit('error', 'unsafe_path', at, errorMessage(error));
  }
}

function mapped(model: ComputedModel, id: string, at: string, level: Severity, kind: string, emit: EmitFinding) {
  if (!Object.hasOwn(model.elements, id)) emit(level, 'unmapped_' + kind, at, 'Unknown model element: ' + id);
}

function checkConstraint(model: ComputedModel, root: string, constraint: Constraint, at: string,
  persistent: boolean, planned: Set<string>, severity: Severity, emit: EmitFinding) {
  const refs = constraint.verificationRefs ?? [];
  if (persistent && refs.length === 0) emit('error', 'verification_required', at, 'Persistent constraints require verification references');
  if (refs.length !== new Set(refs).size) emit('error', 'duplicate_ref', at, 'Duplicate verification reference');
  for (const ref of refs) referencedPath(root, ref, at, planned.has(ref), emit);
  for (const id of constraint.appliesTo ?? []) mapped(model, id, at, severity, 'constraint', emit);
}

function sameConstraint(a: Constraint, b: Constraint) {
  const set = (values?: string[]) => [...new Set(values ?? [])].sort();
  return a.statement === b.statement && canonical(set(a.appliesTo)) === canonical(set(b.appliesTo)) &&
    canonical(set(a.verificationRefs)) === canonical(set(b.verificationRefs));
}

function checkRecords(model: ComputedModel, root: string, change: ChangeRecord,
  register: ConstraintRegister | undefined, phase: Phase, emit: EmitFinding) {
  const level = phase === 'proposal' ? 'warning' : 'error';
  const items = change.constraints ?? [];
  const alternatives = change.alternatives ?? [];
  const evidence = change.evidence ?? [];
  const planned = new Set<string>();
  uniqueIds(items, 'change.constraints', emit);
  uniqueIds(alternatives, 'change.alternatives', emit);
  if (change.decision && !alternatives.some(item => item.id === change.decision)) {
    emit('error', 'unknown_decision', 'change.decision', 'Decision must reference an existing alternative');
  }
  for (const [i, id] of (change.scope ?? []).entries()) mapped(model, id, 'change.scope.' + i, level, 'scope', emit);
  for (const [i, item] of evidence.entries()) {
    const at = 'change.evidence.' + i;
    const future = item.state === 'planned';
    if (future && phase === 'proposal') planned.add(item.path);
    if (future && phase === 'completion') emit('error', 'still_planned', at, 'Completion requires actual evidence');
    mapped(model, item.element, at, level, 'evidence', emit);
    referencedPath(root, item.path, at, future && phase === 'proposal', emit);
  }
  const persistent = items.filter(item => item.durability === 'persistent');
  for (const [i, item] of items.entries()) {
    const at = 'change.constraints.' + i;
    const durable = item.durability === 'persistent';
    checkConstraint(model, root, item, at, durable, planned, level, emit);
    if (durable) {
      for (const ref of item.verificationRefs ?? []) {
        if (!evidence.some(e => e.path === ref && (!item.appliesTo?.length || item.appliesTo.includes(e.element)))) {
          emit(level, 'unlinked_verification_ref', at, 'Verification reference needs matching change evidence');
        }
      }
    }
  }
  if (!register) {
    if (persistent.length && phase === 'completion') {
      emit('warning', 'register_not_checked', 'constraints', 'No durable register supplied');
    }
    return;
  }
  uniqueIds(register.constraints, 'constraints.constraints', emit);
  const byId = new Map(register.constraints.map(item => [item.id, item]));
  for (const item of persistent) {
    const saved = byId.get(item.id);
    const at = 'change.constraints.' + item.id;
    if (!saved) emit(level, 'unpromoted_constraint', at, 'Persistent constraint is missing from the register');
    else if (!sameConstraint(item, saved)) {
      emit(level, 'constraint_register_mismatch', at, 'Registered constraint differs from the change');
    }
  }
  for (const [i, item] of register.constraints.entries()) {
    const at = 'constraints.constraints.' + i;
    checkConstraint(model, root, item, at, true, planned, 'error', emit);
    for (const id of item.supersedes ?? []) {
      if (id === item.id) emit('error', 'self_supersession', at, 'A constraint cannot supersede itself');
      else if (!byId.has(id)) emit('warning', 'unknown_supersession', at, 'Superseded ID is absent from the register');
    }
  }
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function wordCount(text: string): number {
  const trimmed = text.trim();
  return trimmed ? trimmed.split(/\s+/).length : 0;
}

function elementTags(model: ComputedModel, element: Record<string, unknown>): Set<string> {
  const tags = new Set<string>();
  const addTags = (value: unknown) => {
    if (!Array.isArray(value)) return;
    for (const tag of value) {
      if (typeof tag === 'string') tags.add(tag.toLowerCase());
    }
  };
  addTags(element.tags);
  const kind = typeof element.kind === 'string' ? element.kind : '';
  const specKind = kind ? model.specification?.elements?.[kind] : undefined;
  if (isObject(specKind)) addTags(specKind.tags);
  return tags;
}

function classifyElement(model: ComputedModel, element: Record<string, unknown>) {
  const kind = typeof element.kind === 'string' ? element.kind.toLowerCase() : '';
  const tags = elementTags(model, element);
  const isBehavior = tags.has('behavior') || behaviorKinds.has(kind);
  const isInfrastructure = tags.has('infrastructure') || infrastructureKinds.has(kind);
  const isOperational = [...operationalTags].some(tag => tags.has(tag));
  const explicitNonSoftware = [...nonSoftwareTags].some(tag => tags.has(tag));
  const explicitSoftware = [...softwareTags].some(tag => tags.has(tag));
  const needsTechnology = !isBehavior && !explicitNonSoftware && (explicitSoftware || softwareKinds.has(kind));
  return { kind, tags, isBehavior, isInfrastructure, isOperational, needsTechnology };
}

function structuralViewLevel(view: Record<string, unknown>): 'L1' | 'L2' | 'L3' | undefined {
  const type = typeof view._type === 'string' ? view._type : 'element';
  if (type !== 'element') return undefined;
  if (typeof view.title !== 'string') return undefined;
  const leafTitle = view.title.split('/').pop()?.trim() ?? '';
  const match = /(?:^|[—–\-:]\s*)(L[123])\s*[—–-]/.exec(leafTitle);
  return match ? match[1] as 'L1' | 'L2' | 'L3' : undefined;
}

function isDescendantOrSelf(id: string, ancestor: string): boolean {
  return id === ancestor || id.startsWith(ancestor + '.');
}

function viewNodeModelRef(node: Record<string, unknown>): string | undefined {
  if (typeof node.modelRef === 'string' && node.modelRef) return node.modelRef;
  if (typeof node.id === 'string' && node.id) return node.id;
  return undefined;
}

function adviseSpecification(model: ComputedModel, emit: EmitFinding) {
  const spec = model.specification;
  if (!isObject(spec)) return;
  if (isObject(spec.elements)) {
    for (const [kind, def] of Object.entries(spec.elements)) {
      if (isObject(def) && !nonEmptyString(def.notation)) {
        emit('warning', 'missing_notation', 'specification.elements.' + kind,
          'Define notation on custom element kind for viewer legends');
      }
    }
  }
  if (isObject(spec.deployments)) {
    for (const [kind, def] of Object.entries(spec.deployments)) {
      if (isObject(def) && !nonEmptyString(def.notation)) {
        emit('warning', 'missing_notation', 'specification.deployments.' + kind,
          'Define notation on deployment node kind for viewer legends');
      }
    }
  }
  if (isObject(spec.relationships)) {
    for (const [kind, def] of Object.entries(spec.relationships)) {
      if (!isObject(def)) continue;
      const styled = ['color', 'line', 'head', 'tail'].some(key => def[key] !== undefined);
      if (styled && !nonEmptyString(def.notation)) {
        emit('warning', 'missing_notation', 'specification.relationships.' + kind,
          'Define notation on styled relationship kind for viewer legends');
      }
    }
  }
}

function adviseModel(model: ComputedModel, limits: AdviseLimits, emit: EmitFinding) {
  adviseSpecification(model, emit);

  const classes = new Map<string, ReturnType<typeof classifyElement>>();
  for (const [id, element] of Object.entries(model.elements)) {
    const at = 'model.elements.' + id;
    const info = classifyElement(model, element);
    classes.set(id, info);
    const description = element.description;
    const text = isObject(description) ? description.txt ?? description.md : description;
    const title = typeof element.title === 'string' ? element.title : '';
    if (!title.trim()) emit('warning', 'missing_name', at, 'Give the element a meaningful name');
    if (typeof text !== 'string' || !text.trim()) emit('warning', 'missing_responsibility', at, 'Describe the element responsibility');
    if (info.needsTechnology && !nonEmptyString(element.technology)) {
      emit('warning', 'missing_technology', at, 'Identify the technology when it helps explain this element');
    }
    if (detailResourceName.test(title) || detailIdentifierName.test(title)) {
      emit('warning', 'implementation_detail', at, 'Check that this detail matters to architecture');
    }
  }

  for (const [id, relation] of Object.entries(model.relations)) {
    const at = 'model.relations.' + id;
    if (!nonEmptyString(relation.title) && !nonEmptyString(relation.description)) {
      emit('warning', 'unlabeled_relationship', at, 'Describe the relationship purpose');
    } else if (nonEmptyString(relation.title) && wordCount(relation.title) > limits.maxLabelWords) {
      emit('warning', 'verbose_label', at,
        `Relationship label has ${wordCount(relation.title)} words (threshold ${limits.maxLabelWords}); prefer a concise verb–object action`);
    }
    for (const endpoint of [relation.source, relation.target]) {
      const ref = isObject(endpoint) ? endpoint.model : endpoint;
      if (typeof ref === 'string' && ref && !Object.hasOwn(model.elements, ref)) {
        emit('error', 'dangling_relation', at, 'Unknown endpoint: ' + ref);
      }
    }
  }

  const depElements = model.deployments?.elements ?? {};
  const depRelations = model.deployments?.relations ?? {};
  for (const [id, relation] of Object.entries(depRelations)) {
    const at = 'model.deployments.relations.' + id;
    if (!nonEmptyString(relation.title) && !nonEmptyString(relation.description)) {
      emit('warning', 'unlabeled_deployment_relationship', at, 'Describe the deployment relationship purpose');
    } else if (nonEmptyString(relation.title) && wordCount(relation.title) > limits.maxLabelWords) {
      emit('warning', 'verbose_label', at,
        `Deployment relationship label has ${wordCount(relation.title)} words (threshold ${limits.maxLabelWords}); prefer a concise verb–object action`);
    }
    for (const endpoint of [relation.source, relation.target]) {
      if (isObject(endpoint) && typeof endpoint.deployment === 'string' && endpoint.deployment) {
        if (!Object.hasOwn(depElements, endpoint.deployment)) {
          emit('error', 'dangling_deployment_relation', at, 'Unknown deployment endpoint: ' + endpoint.deployment);
        }
      } else {
        const ref = isObject(endpoint) ? endpoint.model : endpoint;
        if (typeof ref === 'string' && ref && !Object.hasOwn(model.elements, ref)) {
          emit('error', 'dangling_deployment_relation', at, 'Unknown endpoint: ' + ref);
        }
      }
    }
  }

  const views = Object.entries(model.views);
  const structuralSeen = new Set<string>();
  const nonStructuralSeen = new Set<string>();
  const l1Views: [string, Record<string, unknown>][] = [];
  const l2ViewsBySystem = new Map<string, [string, Record<string, unknown>][]>();
  let totalDynamicSteps = 0;
  let dynamicViewCount = 0;

  for (const [id, view] of views) {
    const viewAt = 'model.views.' + id;
    const nodes = Array.isArray(view.nodes) ? view.nodes.filter(isObject) : [];
    const edges = Array.isArray(view.edges) ? view.edges.filter(isObject) : [];
    const viewType = typeof view._type === 'string' ? view._type : 'element';
    const level = structuralViewLevel(view);

    const nodeCount = (Array.isArray(view.nodes) || isObject(view.nodes)) ? Object.keys(view.nodes).length : 0;
    if (nodeCount > limits.viewWarning) {
      emit('warning', 'large_view', viewAt,
        `View has ${nodeCount} nodes (threshold ${limits.viewWarning}); prefer a more focused view`, { view: id });
    }

    // Picker folder/title duplication (e.g. "Reservations / Reservations — Approval")
    if (typeof view.title === 'string' && view.title.includes('/')) {
      const segments = view.title.split('/').map(s => s.trim()).filter(Boolean);
      for (let i = 0; i + 1 < segments.length; i++) {
        const folder = segments[i].toLowerCase();
        const next = segments[i + 1].toLowerCase();
        if (next === folder || (next.startsWith(folder) && /^[\s—–\-:]/.test(next.slice(folder.length)))) {
          emit('warning', 'duplicate_picker_prefix', viewAt,
            `View title repeats folder prefix ("${view.title}"); shorten the title while keeping view ID "${id}" stable`,
            { view: id });
          break;
        }
      }
    }

    if (viewType === 'element') {
      const nodeRefs = nodes.map(viewNodeModelRef).filter((ref): ref is string => ref !== undefined && Object.hasOwn(model.elements, ref));
      const allBehavior = nodeRefs.length > 0 && nodeRefs.every(ref => classes.get(ref)?.isBehavior);
      if (!allBehavior) {
        for (const ref of nodeRefs) structuralSeen.add(ref);
      }
      if (level) {
        for (const ref of nodeRefs) {
          if (classes.get(ref)?.isInfrastructure) {
            emit('warning', 'infrastructure_in_structural_view', viewAt + '.' + ref,
              `Infrastructure element ${ref} appears in ${level} view; exclude #infrastructure from L1/L2/L3 views`,
              { view: id });
          }
        }
      }
      if (level === 'L1') l1Views.push([id, view]);
      if (level === 'L2' && typeof view.viewOf === 'string' && view.viewOf) {
        const list = l2ViewsBySystem.get(view.viewOf) ?? [];
        list.push([id, view]);
        l2ViewsBySystem.set(view.viewOf, list);
      }
    } else if (viewType === 'dynamic') {
      dynamicViewCount++;
      totalDynamicSteps += edges.length;
      for (const node of nodes) {
        const ref = viewNodeModelRef(node);
        if (ref && Object.hasOwn(model.elements, ref)) nonStructuralSeen.add(ref);
      }
      if (edges.length > limits.maxDynamicSteps) {
        emit('warning', 'complex_dynamic_view', viewAt,
          `Dynamic view has ${edges.length} steps (threshold ${limits.maxDynamicSteps}); consider splitting with navigateTo`,
          { view: id });
      }
      const selfLoops = edges.filter(edge => typeof edge.source === 'string' && edge.source === edge.target).length;
      if (edges.length >= 4 && selfLoops >= 3 && selfLoops / edges.length > 0.35) {
        emit('warning', 'excessive_self_loops', viewAt,
          `Dynamic view has ${selfLoops} self-loops out of ${edges.length} steps; keep helper calls in notes or requirements`,
          { view: id });
      }
      for (const [index, edge] of edges.entries()) {
        const label = nonEmptyString(edge.label) ? edge.label : nonEmptyString(edge.title) ? edge.title : undefined;
        if (label && wordCount(label) > limits.maxLabelWords) {
          emit('warning', 'verbose_label', `${viewAt}.edges.${index}`,
            `Step label has ${wordCount(label)} words (threshold ${limits.maxLabelWords}); prefer a concise verb–object action`,
            { view: id });
        }
      }
    } else if (viewType === 'deployment') {
      for (const node of nodes) {
        const depRef = typeof node.id === 'string' ? depElements[node.id] : undefined;
        const logicalRef = isObject(depRef) && typeof depRef.element === 'string'
          ? depRef.element
          : typeof node.modelRef === 'string' ? node.modelRef : undefined;
        if (logicalRef && Object.hasOwn(model.elements, logicalRef)) nonStructuralSeen.add(logicalRef);
      }
    }
  }

  if (totalDynamicSteps > limits.maxProjectDynamicSteps) {
    emit('warning', 'high_total_dynamic_steps', 'model.views',
      `Project has ${totalDynamicSteps} total dynamic steps across ${dynamicViewCount} dynamic views (threshold ${limits.maxProjectDynamicSteps})`);
  }

  // Context -> container (L1 -> L2) neighbor continuity
  for (const [systemId, l2Views] of l2ViewsBySystem) {
    if (classes.get(systemId)?.isBehavior) continue;
    const l1Neighbors = new Set<string>();
    for (const [, l1View] of l1Views) {
      const l1Nodes = new Set(
        (Array.isArray(l1View.nodes) ? l1View.nodes.filter(isObject) : [])
          .map(viewNodeModelRef)
          .filter((ref): ref is string => ref !== undefined),
      );
      if (!l1Nodes.has(systemId)) continue;
      const l1Edges = Array.isArray(l1View.edges) ? l1View.edges.filter(isObject) : [];
      for (const edge of l1Edges) {
        const source = typeof edge.source === 'string' ? edge.source : '';
        const target = typeof edge.target === 'string' ? edge.target : '';
        let neighbor: string | undefined;
        if (isDescendantOrSelf(source, systemId) && !isDescendantOrSelf(target, systemId)) neighbor = target;
        else if (isDescendantOrSelf(target, systemId) && !isDescendantOrSelf(source, systemId)) neighbor = source;
        if (!neighbor || !Object.hasOwn(model.elements, neighbor)) continue;
        const info = classes.get(neighbor);
        if (info?.isBehavior || info?.isInfrastructure) continue;
        l1Neighbors.add(neighbor);
      }
    }
    if (!l1Neighbors.size) continue;
    const l2Shown = new Set<string>();
    for (const [, l2View] of l2Views) {
      for (const node of Array.isArray(l2View.nodes) ? l2View.nodes.filter(isObject) : []) {
        const ref = viewNodeModelRef(node);
        if (!ref) continue;
        l2Shown.add(ref);
        // If a nested child of an external system is shown, its ancestor is represented too.
        const parts = ref.split('.');
        for (let i = 1; i < parts.length; i++) l2Shown.add(parts.slice(0, i).join('.'));
      }
    }
    const l2Ids = l2Views.map(([vid]) => vid).sort().join(', ');
    for (const neighbor of [...l1Neighbors].sort()) {
      if (!l2Shown.has(neighbor)) {
        emit('warning', 'l1_l2_continuity', 'model.elements.' + systemId,
          `L1 neighbor ${neighbor} of ${systemId} is absent from its L2 views (${l2Ids})`);
      }
    }
  }

  // Static visibility: logical elements absent from all structural element views
  if (views.length > 0) {
    for (const id of Object.keys(model.elements)) {
      const info = classes.get(id);
      if (!info || info.isBehavior || info.isInfrastructure || info.isOperational) continue;
      if (structuralSeen.has(id)) continue;
      // If any descendant is shown in a structural view, this parent is structurally represented.
      if ([...structuralSeen].some(shown => shown.startsWith(id + '.'))) continue;
      if (nonStructuralSeen.has(id)) {
        emit('warning', 'non_structural_only_element', 'model.elements.' + id,
          'Logical element appears only in dynamic/deployment views; add to a structural view or tag #operational / #infrastructure');
      } else {
        emit('warning', 'unreferenced_element', 'model.elements.' + id,
          'Logical element is absent from all views');
      }
    }
  }
}

function assertPositiveInt(value: number, name: string): number {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new InputError(`${name} must be a positive integer`);
  }
  return value;
}

function normalizeRules(rules?: RuleOverrides): RuleOverrides {
  if (!rules) return {};
  const normalized: RuleOverrides = {};
  for (const [code, override] of Object.entries(rules)) {
    if (override === undefined) continue;
    if (!advisoryCodeSet.has(code)) {
      throw new InputError(`"${code}" is not a configurable advisory code (errors cannot be overridden)`);
    }
    if (!['warning', 'info', 'off'].includes(override.severity)) {
      throw new InputError(`Invalid severity "${String(override.severity)}" for rule "${code}"`);
    }
    if (typeof override.reason !== 'string' || !override.reason.trim()) {
      throw new InputError(`Rule override for "${code}" requires a non-empty reason`);
    }
    normalized[code as AdvisoryCode] = {
      severity: override.severity,
      reason: override.reason.trim(),
    };
  }
  return normalized;
}

export function adviseLandingPageInclude(
  projectId: string,
  includePatterns: readonly string[] | undefined,
  views: Record<string, Record<string, unknown>>,
  location = 'likec4.config.landingPage.include',
): Finding[] {
  if (!Array.isArray(includePatterns) || !includePatterns.length) return [];
  const findings: Finding[] = [];
  const viewEntries = Object.entries(views);
  for (const rawPattern of includePatterns) {
    if (typeof rawPattern !== 'string' || !rawPattern.trim()) continue;
    const pattern = rawPattern.trim();
    if (pattern.startsWith('#')) {
      const tag = pattern.slice(1);
      const matched = viewEntries.some(([, view]) =>
        Array.isArray(view.tags) && view.tags.some(t => t === tag));
      if (!matched) {
        findings.push({
          severity: 'warning',
          code: 'stale_landing_page_view',
          location,
          message: `Landing page include pattern "${pattern}" matches no compiled view tag in project "${projectId}"`,
        });
      }
    } else if (!Object.hasOwn(views, pattern)) {
      findings.push({
        severity: 'warning',
        code: 'stale_landing_page_view',
        location,
        message: `Landing page include entry "${pattern}" matches no compiled view in project "${projectId}"`,
      });
    }
  }
  return findings;
}

export function validateRecords(model: ComputedModel, {
  root, change, register, phase,
  viewWarning = DEFAULT_ADVISE_LIMITS.viewWarning,
  maxDynamicSteps = DEFAULT_ADVISE_LIMITS.maxDynamicSteps,
  maxLabelWords = DEFAULT_ADVISE_LIMITS.maxLabelWords,
  maxProjectDynamicSteps = DEFAULT_ADVISE_LIMITS.maxProjectDynamicSteps,
  rules,
  configFile = null,
  extraFindings = [],
}: RecordOptions) {
  const limits: AdviseLimits = {
    viewWarning: assertPositiveInt(viewWarning, 'viewWarning'),
    maxDynamicSteps: assertPositiveInt(maxDynamicSteps, 'maxDynamicSteps'),
    maxLabelWords: assertPositiveInt(maxLabelWords, 'maxLabelWords'),
    maxProjectDynamicSteps: assertPositiveInt(maxProjectDynamicSteps, 'maxProjectDynamicSteps'),
  };
  const normalizedRules = normalizeRules(rules);
  const findings: Finding[] = [];
  const affectedCounts = new Map<AdvisoryCode, number>();
  let suppressed = 0;

  const pushFinding = (item: Finding) => {
    if (item.severity === 'warning' && advisoryCodeSet.has(item.code)) {
      const code = item.code as AdvisoryCode;
      const override = normalizedRules[code];
      if (override) {
        affectedCounts.set(code, (affectedCounts.get(code) ?? 0) + 1);
        if (override.severity === 'off') {
          suppressed++;
          return;
        }
        if (override.severity === 'info') {
          findings.push({ ...item, severity: 'info', overrideReason: override.reason });
          return;
        }
      }
    }
    findings.push(item);
  };

  const emit: EmitFinding = (severity, code, location, message, extra) => {
    pushFinding({
      severity, code, location, message,
      ...(extra?.view !== undefined ? { view: extra.view } : {}),
      ...(extra?.hint !== undefined ? { hint: extra.hint } : {}),
    });
  };
  const changeValid = checkSchema(change, changeSchema, 'change', emit);
  const registerValid = checkSchema(register, registerSchema, 'constraints', emit);
  if (changeValid && registerValid) {
    checkRecords(model, root, change ?? {}, register, phase, emit);
    adviseModel(model, limits, emit);
    for (const item of extraFindings) pushFinding(item);
  }
  const errors = findings.filter(item => item.severity === 'error').length;
  const warnings = findings.filter(item => item.severity === 'warning').length;
  const infos = findings.filter(item => item.severity === 'info').length;
  const ruleOverrides: AppliedRuleOverride[] = Object.entries(normalizedRules)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([code, override]) => ({
      code: code as AdvisoryCode,
      severity: override!.severity,
      reason: override!.reason,
      affectedCount: affectedCounts.get(code as AdvisoryCode) ?? 0,
    }));
  return {
    schemaVersion: 1,
    valid: errors === 0,
    phase,
    errors,
    warnings,
    infos,
    suppressed,
    limits,
    configFile,
    ruleOverrides,
    findings,
    testsExecuted: false,
    runtimeVerified: false,
    implementationConformanceVerified: false,
  };
}
