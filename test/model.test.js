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
