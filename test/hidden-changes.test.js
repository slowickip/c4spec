import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { hiddenChanges, renderHiddenChanges } from '../dist/hidden-changes.js';
import { renderPrComment } from '../dist/pr-diff.js';

const bin = fileURLToPath(new URL('../bin/c4spec.js', import.meta.url));

function run(command, args, cwd) {
  const result = spawnSync(command, args, { cwd, encoding: 'utf8', timeout: 180_000 });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr + result.stdout);
  return result.stdout;
}

const base = `specification {
  element system
  element app
  deploymentNode env
}
model {
  lib = system 'Library' {
    api = app 'API' { technology 'Go' }
    worker = app 'Worker'
    db = app 'Catalog' { technology 'PostgreSQL' }
    api -> db 'Reads'
  }
  mail = system 'Mail'
  lib.worker -> mail 'Sends'
}
deployment {
  prod = env 'Production' {
    technology 'EKS'
    db = instanceOf lib.db
  }
}
views {
  view index { title 'Context' include lib, mail }
  view containers of lib { title 'Containers' include * }
}
`;

/** Commit each model and compare neighbours. */
function repository(t) {
  const temp = mkdtempSync(join(tmpdir(), 'c4spec-hidden-'));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const root = join(temp, 'repo');
  mkdirSync(join(root, 'architecture'), { recursive: true });
  run('git', ['init', '-q'], root);
  run('git', ['config', 'user.email', 'test@example.invalid'], root);
  run('git', ['config', 'user.name', 'C4Spec test'], root);
  const save = model => {
    writeFileSync(join(root, 'architecture', 'model.c4'), model);
    run('git', ['add', '.'], root);
    run('git', ['commit', '-qm', 'Model'], root);
    return run('git', ['rev-parse', 'HEAD'], root).trim();
  };
  let number = 0;
  const compare = (before, after) => {
    const out = join(temp, `out-${number++}`);
    const result = JSON.parse(run(process.execPath, [
      bin, '--json', 'pr-diff', '--base', before, '--head', after, '--out', out,
    ], root));
    const read = name => existsSync(join(out, name)) ? readFileSync(join(out, name), 'utf8') : '';
    assert.equal(JSON.parse(read('metadata.json')).modelChanges, result.modelChanges);
    return { result, comment: read('comment.md'), context: read('context.md'), list: read('model-changes.md') };
  };
  return { save, compare };
}

test('c4spec pr-diff lists model changes that no diagram shows', t => {
  const { save, compare } = repository(t);
  const first = save(base);

  // Neither a technology swap nor a deployment change reaches a diagram.
  const swapped = base.replace("'PostgreSQL'", "'DynamoDB'").replace("'EKS'", "'ECS'");
  const second = save(swapped);
  const hidden = compare(first, second);
  assert.equal(hidden.result.totalViews, 0);
  assert.equal(hidden.result.modelChanges, 2);
  assert.equal(hidden.comment, ''); // Earlier publishers accept only diagram changes here.
  for (const text of [hidden.context, hidden.list]) {
    assert.match(text, /#### Model changes that no diagram shows/);
    assert.match(text, /- ~ Catalog: technology PostgreSQL → DynamoDB\n/);
    assert.match(text, /- ~ Production: technology EKS → ECS\n/);
  }

  // A relationship that no view includes, next to one that a diagram shows.
  const narrow = swapped.replace('include * }', 'include *\n exclude lib.worker }');
  const third = save(narrow);
  const fourth = save(narrow
    .replace("api -> db 'Reads'", "api -> db 'Reads'\n    api -> db 'Writes'\n    api -> worker 'Queues' 'NATS'"));
  const mixed = compare(third, fourth);
  assert.equal(mixed.result.totalViews, 1);
  assert.equal(mixed.result.modelChanges, 1);
  assert.equal(mixed.context, '');
  assert.match(mixed.comment, /- \+ API → Worker: Queues \(NATS\)\n/);
  assert.match(mixed.comment, /\|"\+ Writes"\|/);
  assert.ok(mixed.comment.indexOf('no diagram shows') < mixed.comment.indexOf('```mermaid'));

  // A change that the diagrams show in full is not repeated, and a comment edit is no model change.
  const fifth = save(narrow + '// note\n');
  const visible = compare(fourth, fifth);
  assert.match(visible.comment, /\|"− Writes"\|/);
  assert.equal(visible.result.modelChanges, 1);
  assert.match(visible.list, /- − API → Worker: Queues/);
  const sixth = save(narrow);
  const none = compare(fifth, sixth);
  assert.equal(none.result.modelChanges, 0);
  assert.equal(none.context + none.comment + none.list, '');
});

const model = (elements, relations = {}, deployments = undefined) => ({
  projectId: 'p', views: {}, deployments,
  elements: Object.fromEntries(Object.entries(elements).map(([id, item]) => [id, { id, kind: 'app', title: id, ...item }])),
  relations: Object.fromEntries(Object.entries(relations).map(([id, [source, target, title, extra]]) =>
    [id, { id, source: { model: source }, target: { model: target }, title, ...extra }])),
});
const view = (nodes, edges = [], _type = 'element') => ({
  id: 'v', _type, nodes: nodes.map(node => typeof node === 'string' ? { id: node, title: node } : node),
  edges: edges.map(([source, target, label, relations]) => ({ source, target, label, relations })),
});

test('a change counts as shown only when a rendered diagram makes it visible', () => {
  const before = model({ a: {}, b: {} });
  const withC = model({ a: {}, b: {}, c: { technology: 'Redis' } });
  assert.deepEqual(hiddenChanges(before, withC, []), ['+ c (app, Redis)']);
  assert.deepEqual(hiddenChanges(withC, before, []), ['− c (app, Redis)']);
  assert.deepEqual(hiddenChanges(before, withC, [{ before: view(['a']), after: view(['a', 'c']) }]), []);

  // The title is visible in the diagram, the description is not.
  const renamed = model({ a: { title: 'A2', description: { txt: 'New' } }, b: {} });
  assert.deepEqual(
    hiddenChanges(before, renamed, [{ before: view(['a']), after: view([{ id: 'a', title: 'A2' }]) }]),
    ['~ A2: description (none) → New'],
  );

  // A second relationship with the same label disappears into the existing arrow.
  const one = model({ a: {}, b: {}, x: {} }, { r1: ['a', 'x', 'Uses'] });
  const two = model({ a: {}, b: {}, x: {} }, { r1: ['a', 'x', 'Uses'], r2: ['b', 'x', 'Uses'] });
  const merged = { before: view(['s', 'x'], [['s', 'x', 'Uses', ['r1']]]), after: view(['s', 'x', 'n'], [['s', 'x', 'Uses', ['r1', 'r2']]]) };
  assert.deepEqual(hiddenChanges(one, two, [merged]), ['+ b → x: Uses']);

  // The comparison names relationships behind a collapsed arrow. A new view only shows "[...]".
  const other = model({ a: {}, b: {}, x: {} }, { r1: ['a', 'x', 'Uses'], r2: ['b', 'x', 'Calls'] });
  const collapsed = view(['s', 'x'], [['s', 'x', '[...]', ['r1', 'r2']]]);
  assert.deepEqual(hiddenChanges(one, other, [{ before: merged.before, after: collapsed }]), []);
  assert.deepEqual(hiddenChanges(one, other, [{ after: collapsed }]), ['+ b → x: Calls']);

  // A step in a dynamic view is not the relationship.
  const step = view(['b', 'x'], [['b', 'x', 'Calls', ['r2']]], 'dynamic');
  assert.deepEqual(hiddenChanges(one, other, [{ after: step }]), ['+ b → x: Calls']);

  // Relationship details never appear in a diagram.
  const secure = model({ a: {}, b: {}, x: {} }, { r9: ['a', 'x', 'Uses', { technology: 'mTLS' }] });
  assert.deepEqual(hiddenChanges(one, secure, []), ['~ a → x (Uses): technology (none) → mTLS']);
});

test('hidden changes tell apart deployment nodes, equal titles and retargeted instances', () => {
  const elements = { a: { title: 'API' }, b: { title: 'API' } };
  const before = model(elements, {}, { elements: { a: { id: 'a', element: 'a' } } });
  const after = model(elements, {}, { elements: { a: { id: 'a', element: 'b' } } });
  assert.deepEqual(hiddenChanges(before, after, []), ['~ API: instance of a → b']);
  const removed = model({ b: { title: 'API' } }, {}, { elements: { a: { id: 'a', element: 'b' } } });
  // The deployment view still has a node with ID "a", but it stands for another element.
  const deployment = { before: view([{ id: 'a', modelRef: 'b' }], [], 'deployment'), after: view([], [], 'deployment') };
  assert.ok(hiddenChanges(before, removed, [deployment]).includes('− API (a) (app)'));
});

test('a long list is shortened to its budget and stays within the comment limit', () => {
  const groups = [{ label: 'docs/model', items: Array.from({ length: 500 }, (_, i) => `+ Element ${i} ${'ł'.repeat(60)}`) }];
  const url = 'https://github.com/org/repo/actions/runs/1';
  const section = renderHiddenChanges(groups, 5000, url);
  assert.ok(Buffer.byteLength(section, 'utf8') <= 5001);
  const shown = section.match(/^- \+ Element/gm).length;
  assert.match(section, new RegExp(`… and ${500 - shown} more in the \\[workflow run\\]\\(${url}\\)`));
  assert.equal(renderHiddenChanges(groups).match(/^- \+ Element/gm).length, 500);
  assert.equal(renderHiddenChanges([{ label: '', items: [] }]), '');

  const block = id => ({ viewId: id, title: id, kind: 'modified', isEntry: false, block: 'x'.repeat(3000) });
  const rendered = renderPrComment([block('a'), block('b'), block('c')], {
    mergeBase: 'a'.repeat(40), head: 'b'.repeat(40), maxBytes: 15_000, modelSection: section,
  });
  assert.ok(rendered.commentBytes <= 15_000);
  assert.ok(rendered.comment.includes(section));
});
