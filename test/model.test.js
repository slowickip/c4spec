import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compareModels, selectProject } from '../dist/model.js';

const endpoint = { source: 'app', target: 'db' };
const read = { ...endpoint, title: 'Reads' };
const write = { ...endpoint, title: 'Writes' };

function model(relations = {}, views = {}) {
  return { projectId: 'project', elements: {}, relations, views };
}

test('computed delta preserves parallel edge counts and reports safe one-to-one edits', () => {
  const parallel = compareModels(model({ a: read, b: read, c: write }), model({ x: read, y: write }));
  assert.deepEqual(parallel.relationships.removed, [{ relationship: read, count: 1 }]);
  assert.deepEqual(parallel.relationships.modified, []);
  const change = compareModels(model({ a: read }), model({ z: { ...read, technology: 'SQL' } }));
  assert.deepEqual(change.relationships.modified[0].fieldChanges.technology, {
    beforePresent: false, afterPresent: true, before: null, after: 'SQL',
  });
});

test('computed views ignore generated IDs and layout, while keeping the order of dynamic steps', () => {
  function graph(first, second, prefix, reverse) {
    const readEdge = prefix + 'READ';
    const writeEdge = prefix + 'WRITE';
    const flow = reverse ? [writeEdge, readEdge] : [readEdge, writeEdge];
    return model({ [first]: read, [second]: write }, {
      interactions: {
        id: 'interactions',
        _type: 'dynamic',
        nodes: [{ id: 'app', x: first.length }, { id: 'db' }],
        edges: [
          { id: readEdge, ...endpoint, relations: [first] },
          { id: writeEdge, ...endpoint, relations: [second] },
        ],
        flow: [{ _type: 'parallel', flow }],
      },
    });
  }
  const initial = graph('x', 'y', 'A', false);
  assert.equal(compareModels(initial, graph('otherA', 'otherB', 'B', false)).changed, false);
  assert.deepEqual(compareModels(initial, graph('otherA', 'otherB', 'B', true)).views.modified, ['interactions']);
});

test('project selection deduplicates equivalent exports and handles empty synthetic default', () => {
  const named = {
    projectId: 'library',
    elements: { api: { id: 'api', kind: 'app', title: 'API' } },
    relations: {},
    views: {},
  };
  const emptyDefault = { projectId: 'default', elements: {}, relations: {}, views: {} };
  const emptyDefaultWithDeployments = {
    ...emptyDefault,
    deployments: { elements: {}, relations: {} },
  };
  const another = { ...named, projectId: 'another' };
  const conflicting = {
    ...named,
    elements: { api: { id: 'api', kind: 'app', title: 'Changed API' } },
  };
  const nonEmptyDefaultLogical = {
    ...emptyDefault,
    elements: { other: { id: 'other', kind: 'app', title: 'Other' } },
  };
  const nonEmptyDefaultDeploymentElements = {
    ...emptyDefault,
    deployments: { elements: { host: { id: 'host', kind: 'node', title: 'Host' } }, relations: {} },
  };
  const nonEmptyDefaultDeploymentRelations = {
    ...emptyDefault,
    deployments: {
      elements: {},
      relations: { d1: { id: 'd1', source: { deployment: 'a' }, target: { deployment: 'b' } } },
    },
  };

  assert.deepEqual(selectProject(named), named);
  assert.deepEqual(selectProject([named, structuredClone(named)]), named);
  assert.deepEqual(selectProject([named, emptyDefault]), named);
  assert.deepEqual(selectProject([named, emptyDefaultWithDeployments]), named);
  assert.deepEqual(selectProject([named, emptyDefault], 'default'), emptyDefault);
  assert.deepEqual(selectProject([named, emptyDefault], 'library'), named);
  assert.throws(() => selectProject([named, another]), /Multiple LikeC4 projects/);
  assert.deepEqual(selectProject([named, another], 'another'), another);
  assert.throws(() => selectProject([named, another], 'missing'), /No LikeC4 project matches/);
  assert.throws(() => selectProject([named, conflicting]), /Conflicting duplicate/);
  assert.throws(() => selectProject([named, nonEmptyDefaultLogical]), /Multiple LikeC4 projects/);
  assert.throws(() => selectProject([named, nonEmptyDefaultDeploymentElements]), /Multiple LikeC4 projects/);
  assert.throws(() => selectProject([named, nonEmptyDefaultDeploymentRelations]), /Multiple LikeC4 projects/);
  assert.throws(() => selectProject([named, emptyDefault, nonEmptyDefaultLogical]), /Multiple LikeC4 projects/);
  assert.throws(() => selectProject([]), /Unexpected computed LikeC4 model export/);
});

test('deployment views resolve logical and deployment-only relations, detect changes, and reject invalid IDs', () => {
  const logical = {
    source: { model: 'client' },
    target: { model: 'server' },
    title: 'Logical call',
  };
  const dep = {
    source: { deployment: 'left.a' },
    target: { deployment: 'right.b' },
    title: 'Calls in this environment',
  };
  function make({ logId = 'm1', depId = 'd1', depRel = dep, includeLogical = false, includeDep = true } = {}) {
    const relations = includeLogical ? { [logId]: logical } : {};
    const depRelations = includeDep && depRel ? { [depId]: depRel } : {};
    const viewEdges = [];
    if (includeLogical) {
      viewEdges.push({ id: 'e-log', source: 'left.a', target: 'right.b', title: logical.title, relations: [logId] });
    }
    if (includeDep && depRel) {
      viewEdges.push({ id: 'e-dep', source: 'left.a', target: 'right.b', title: depRel.title, relations: [depId] });
    }
    return {
      projectId: 'project',
      elements: { client: { id: 'client', kind: 'app', title: 'Client' }, server: { id: 'server', kind: 'app', title: 'Server' } },
      relations,
      deployments: { elements: {}, relations: depRelations },
      views: { runtime: { id: 'runtime', _type: 'deployment', nodes: [{ id: 'left.a' }, { id: 'right.b' }], edges: viewEdges } },
    };
  }

  const base = make({ includeDep: false });
  const added = make({ depId: 'dep-1' });
  const reexported = make({ depId: 'dep-999' });
  const relabelled = make({ depId: 'dep-2', depRel: { ...dep, title: 'Calls over mTLS' } });
  const mixed = make({ includeLogical: true, includeDep: true });

  const addDiff = compareModels(base, added);
  assert.equal(addDiff.changed, true);
  assert.equal(addDiff.deploymentRelationships.added.length, 1);
  assert.deepEqual(addDiff.deploymentRelationships.added[0].relationship.source, { deployment: 'left.a' });
  assert.deepEqual(addDiff.views.modified, ['runtime']);

  assert.equal(compareModels(added, reexported).changed, false);

  const relabelDiff = compareModels(added, relabelled);
  assert.equal(relabelDiff.changed, true);
  assert.equal(relabelDiff.deploymentRelationships.modified.length, 1);
  assert.equal(relabelDiff.deploymentRelationships.modified[0].fieldChanges.title.after, 'Calls over mTLS');
  assert.deepEqual(relabelDiff.views.modified, ['runtime']);

  const removeDiff = compareModels(added, base);
  assert.equal(removeDiff.changed, true);
  assert.equal(removeDiff.deploymentRelationships.removed.length, 1);
  assert.deepEqual(removeDiff.views.modified, ['runtime']);

  const mixedDiff = compareModels(added, mixed);
  assert.equal(mixedDiff.changed, true);
  assert.equal(mixedDiff.relationships.added.length, 1);
  assert.equal(mixedDiff.deploymentRelationships.added.length, 0);
  assert.deepEqual(mixedDiff.views.modified, ['runtime']);

  // Conflicting relation ID present in both logical and deployment maps must fail.
  const conflicting = make({ logId: 'dup', depId: 'dup', includeLogical: true, includeDep: true });
  assert.throws(() => compareModels(base, conflicting), /conflicting relation ID/);

  // Dangling relation ID must still fail.
  const dangling = make({ includeDep: false });
  dangling.views.runtime.edges.push({ id: 'e-bad', source: 'left.a', target: 'right.b', relations: ['missing-id'] });
  assert.throws(() => compareModels(base, dangling), /absent relation/);
});
