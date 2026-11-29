import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_MAX_COMMENT_BYTES, PR_DIFF_MARKER, mermaidBlock, prioritizeBlocks, renderPrComment,
} from '../dist/pr-diff.js';

const bin = fileURLToPath(new URL('../bin/c4spec.js', import.meta.url));
const repoRoot = fileURLToPath(new URL('..', import.meta.url));

function run(command, args, cwd, expected = 0) {
  const result = spawnSync(command, args, { cwd, encoding: 'utf8', timeout: 180_000 });
  assert.ifError(result.error);
  assert.equal(result.status, expected, result.stderr + result.stdout);
  return result.stdout;
}

function setup(t) {
  const temp = mkdtempSync(join(tmpdir(), 'c4spec-pr-diff-test-'));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  return temp;
}

test('prioritizeBlocks puts entry views first, then modified, added, removed deterministically', () => {
  const blocks = [
    { viewId: 'removedA', title: 'Removed A', kind: 'removed', isEntry: false, block: 'r' },
    { viewId: 'addedB', title: 'Added B', kind: 'added', isEntry: false, block: 'a' },
    { viewId: 'modZ', title: 'L2 — Mod Z', kind: 'modified', isEntry: false, block: 'm' },
    { viewId: 'index', title: 'L1 — Context', kind: 'added', isEntry: true, block: 'i' },
    { viewId: 'l1Alt', title: 'Overview / L1 — Alt', kind: 'modified', isEntry: true, block: 'l' },
  ];
  assert.deepEqual(
    prioritizeBlocks(blocks).map(b => b.viewId),
    ['l1Alt', 'index', 'modZ', 'addedB', 'removedA'],
  );
});

test('renderPrComment handles large first-model PRs, non-ASCII UTF-8 bytes, and never splits a Mermaid fence', () => {
  const makeBigBlock = (id, title, kind, isEntry, padChars) => ({
    viewId: id,
    title,
    kind,
    isEntry,
    block: `**${title}**\n\n` + mermaidBlock(`flowchart TB\n  a["${'łódź-'.repeat(padChars)}"] --> b["DB"]`),
  });

  // 1. Mixed small + oversized blocks exceeding limit
  const blocks = [
    makeBigBlock('index', 'L1 — System context', 'added', true, 10),
    makeBigBlock('v1', 'L2 — Containers', 'modified', false, 15),
    makeBigBlock('huge', 'L2 — Huge diagram', 'added', false, 3000),
    makeBigBlock('old', 'L2 — Legacy', 'removed', false, 10),
  ];
  const res = renderPrComment(blocks, {
    githubRepo: 'org/repo',
    runId: 42,
    mergeBase: 'a'.repeat(40),
    head: 'b'.repeat(40),
    maxBytes: 4000,
  });

  assert.ok(res.commentBytes <= 4000, `Expected <= 4000 bytes, got ${res.commentBytes}`);
  assert.equal(Buffer.byteLength(res.comment, 'utf8'), res.commentBytes);
  assert.equal(res.totalViews, 4);
  assert.equal(res.inlineViews, 3);
  assert.deepEqual(res.omittedViews, ['huge']);
  assert.ok(res.comment.startsWith(PR_DIFF_MARKER));
  assert.match(res.comment, /\+2 added · ~1 modified · −1 removed/);
  assert.match(res.comment, /Showing \*\*3 of 4\*\* diagrams inline/);
  assert.match(res.comment, /L2 — Huge diagram/);
  assert.match(res.comment, /https:\/\/github\.com\/org\/repo\/actions\/runs\/42#artifacts/);
  // Full document retains all 4 blocks (including huge)
  assert.ok(res.full.includes('L2 — Huge diagram'));
  // Every Mermaid fence opened in comment is cleanly closed (never split)
  const fenceLines = res.comment.match(/^`{3,}/gm) ?? [];
  assert.equal(fenceLines.length % 2, 0);

  // 2. Even when every single diagram exceeds maxBytes, still publish useful summary + artifact link
  const onlyHuge = [makeBigBlock('massive', 'L1 — Massive first model', 'added', true, 5000)];
  const allOmitted = renderPrComment(onlyHuge, {
    githubRepo: 'org/repo',
    runId: 99,
    mergeBase: 'a'.repeat(40),
    head: 'b'.repeat(40),
    maxBytes: 1500,
  });
  assert.ok(allOmitted.commentBytes <= 1500);
  assert.equal(allOmitted.inlineViews, 0);
  assert.equal(allOmitted.totalViews, 1);
  assert.match(allOmitted.comment, /Showing \*\*0 of 1\*\* diagrams inline/);
  assert.match(allOmitted.comment, /https:\/\/github\.com\/org\/repo\/actions\/runs\/99#artifacts/);
  assert.ok(allOmitted.full.includes('L1 — Massive first model'));

  // 3. Zero visible changes produces empty comment and empty full document
  const empty = renderPrComment([], {
    githubRepo: 'org/repo',
    runId: 100,
    mergeBase: 'a'.repeat(40),
    head: 'b'.repeat(40),
  });
  assert.equal(empty.comment, '');
  assert.equal(empty.full, '');
  assert.equal(empty.commentBytes, 0);
  assert.equal(empty.totalViews, 0);
  assert.equal(DEFAULT_MAX_COMMENT_BYTES, 60_000);
});

test('c4spec pr-diff compares incremental, first-model, and zero-change revisions end-to-end', t => {
  const temp = setup(t);
  const root = join(temp, 'consumer');
  mkdirSync(root);
  run('git', ['init', '-q'], root);
  run('git', ['config', 'user.email', 'test@example.invalid'], root);
  run('git', ['config', 'user.name', 'C4Spec test'], root);
  run('git', ['commit', '--allow-empty', '-qm', 'Empty base'], root);
  const emptyBase = run('git', ['rev-parse', 'HEAD'], root).trim();

  // First-model commit with multiple views
  const arch = join(root, 'architecture');
  mkdirSync(arch);
  const modelFile = join(arch, 'model.c4');
  const firstModel = `specification {
  element person { notation 'Person' }
  element system { notation 'System' }
  element app { notation 'App' }
}
model {
  user = person 'User' { description 'Uses the library.' }
  lib = system 'Library' {
    description 'Manages holds.'
    api = app 'API' { technology 'Python'; description 'Handles HTTP.' }
    worker = app 'Worker' { technology 'Python'; description 'Processes queue.' }
    api -> worker 'Queues work'
  }
  user -> lib.api 'Requests book'
}
views {
  view index {
    title 'L1 — Library context'
    include user, lib
  }
  view containers of lib {
    title 'L2 — Library containers'
    include *
  }
}
`;
  writeFileSync(modelFile, firstModel);
  run('git', ['add', '.'], root);
  run('git', ['commit', '-qm', 'Add initial model'], root);
  const firstCommit = run('git', ['rev-parse', 'HEAD'], root).trim();

  const outFirst = join(temp, 'out-first');
  const firstJson = JSON.parse(run(process.execPath, [
    bin, '--json', 'pr-diff',
    '--base', emptyBase, '--head', firstCommit,
    '--github-repo', 'org/library', '--pr', '7', '--run-id', '1234',
    '--out', outFirst,
  ], root));
  assert.equal(firstJson.totalViews, 2);
  assert.equal(firstJson.counts.added, 2);
  assert.equal(firstJson.inlineViews, 2);
  assert.equal(firstJson.hasDiagrams, true);
  assert.ok(existsSync(join(outFirst, 'comment.md')));
  assert.ok(existsSync(join(outFirst, 'diagrams.md')));
  assert.ok(existsSync(join(outFirst, 'diagram-1.mmd')));
  const firstMeta = JSON.parse(readFileSync(join(outFirst, 'metadata.json'), 'utf8'));
  assert.equal(firstMeta.repo, 'org/library');
  assert.equal(firstMeta.pr, 7);
  assert.equal(firstMeta.runId, 1234);
  assert.equal(firstMeta.commentBytes, Buffer.byteLength(readFileSync(join(outFirst, 'comment.md'), 'utf8'), 'utf8'));

  // Incremental edit to one view (relabel edge)
  writeFileSync(modelFile, firstModel.replace("'Queues work'", "'Publishes reservation events'"));
  run('git', ['add', '.'], root);
  run('git', ['commit', '-qm', 'Relabel internal edge'], root);
  const incCommit = run('git', ['rev-parse', 'HEAD'], root).trim();

  const outInc = join(temp, 'out-inc');
  const incJson = JSON.parse(run(process.execPath, [
    bin, '--json', 'pr-diff',
    '--base', firstCommit, '--head', incCommit,
    '--github-repo', 'org/library', '--pr', '8', '--run-id', '1235',
    '--out', outInc,
  ], root));
  assert.equal(incJson.totalViews, 1);
  assert.equal(incJson.counts.modified, 1);
  const incComment = readFileSync(join(outInc, 'comment.md'), 'utf8');
  assert.match(incComment, /Publishes reservation events/);
  assert.match(incComment, /Queues work/);

  // Zero-change commit produces empty comment.md and no diagrams.md
  writeFileSync(join(root, 'README.md'), '# Library\n');
  run('git', ['add', 'README.md'], root);
  run('git', ['commit', '-qm', 'Docs only'], root);
  const zeroCommit = run('git', ['rev-parse', 'HEAD'], root).trim();

  const outZero = join(temp, 'out-zero');
  const zeroJson = JSON.parse(run(process.execPath, [
    bin, '--json', 'pr-diff',
    '--base', incCommit, '--head', zeroCommit,
    '--out', outZero,
  ], root));
  assert.equal(zeroJson.totalViews, 0);
  assert.equal(zeroJson.commentBytes, 0);
  assert.equal(readFileSync(join(outZero, 'comment.md'), 'utf8'), '');
  assert.equal(existsSync(join(outZero, 'diagrams.md')), false);
});

test('c4spec pr-diff expands collapsed [...] edges to exact added and removed relations', () => {
  const temp = mkdtempSync(join(tmpdir(), 'c4spec-pr-diff-collapsed-'));
  const root = join(temp, 'repo');
  mkdirSync(join(root, 'architecture'), { recursive: true });
  run('git', ['init', '-qb', 'main'], root);
  run('git', ['config', 'user.email', 'test@example.com'], root);
  run('git', ['config', 'user.name', 'Test'], root);

  const modelFile = join(root, 'architecture', 'model.c4');
  const makeModel = (rels) => `specification {
  element system { notation 'System' }
  element container { notation 'Container' }
}
model {
  app = system 'App' {
    api = container 'API' { technology 'Node.js' }
    worker = container 'Worker' { technology 'Node.js' }
    review = container 'Reviewer' { technology 'GitHub Actions' }
  }
  git = system 'Git'
${rels.map(r => `  ${r}`).join('\n')}
}
views {
  view index {
    title 'L1 — App context'
    include app, git
  }
}
`;

  writeFileSync(modelFile, makeModel([
    "app.api -> git 'Reads revisions'",
    "app.worker -> git 'Syncs tags'",
    "app.review -> git 'Renders snapshots'",
  ]));
  run('git', ['add', '.'], root);
  run('git', ['commit', '-qm', 'Three aggregated relations'], root);
  const c3 = run('git', ['rev-parse', 'HEAD'], root).trim();

  // 3 -> 2 (still [...] on both sides)
  writeFileSync(modelFile, makeModel([
    "app.api -> git 'Reads revisions'",
    "app.worker -> git 'Syncs tags'",
  ]));
  run('git', ['add', '.'], root);
  run('git', ['commit', '-qm', 'Remove third relation'], root);
  const c2 = run('git', ['rev-parse', 'HEAD'], root).trim();

  // 2 -> 1 ([...] collapses to single label)
  writeFileSync(modelFile, makeModel([
    "app.api -> git 'Reads revisions'",
  ]));
  run('git', ['add', '.'], root);
  run('git', ['commit', '-qm', 'Remove second relation'], root);
  const c1 = run('git', ['rev-parse', 'HEAD'], root).trim();

  // 1 -> 2 (single label expands back into [...])
  writeFileSync(modelFile, makeModel([
    "app.api -> git 'Reads revisions'",
    "app.worker -> git 'Pushes status'",
  ]));
  run('git', ['add', '.'], root);
  run('git', ['commit', '-qm', 'Add new relation'], root);
  const c2Added = run('git', ['rev-parse', 'HEAD'], root).trim();

  // Check 3 -> 2
  const out32 = join(temp, 'out-32');
  run(process.execPath, [bin, 'pr-diff', '--base', c3, '--head', c2, '--out', out32], root);
  const note32 = readFileSync(join(out32, 'comment.md'), 'utf8');
  assert.match(note32, /\|"− Renders snapshots"\|/);
  assert.match(note32, /\|"\[\.\.\.\]"\|/);
  assert.doesNotMatch(note32, /\|"− \[\.\.\.\]"\|/);
  assert.doesNotMatch(note32, /\|"\+ /);

  // Check 2 -> 1
  const out21 = join(temp, 'out-21');
  run(process.execPath, [bin, 'pr-diff', '--base', c2, '--head', c1, '--out', out21], root);
  const note21 = readFileSync(join(out21, 'comment.md'), 'utf8');
  assert.match(note21, /\|"Reads revisions"\|/);
  assert.match(note21, /\|"− Syncs tags"\|/);
  assert.doesNotMatch(note21, /\|"− \[\.\.\.\]"\|/);
  assert.doesNotMatch(note21, /\|"\+ Reads revisions"\|/);

  // Check 1 -> 2
  const out12 = join(temp, 'out-12');
  run(process.execPath, [bin, 'pr-diff', '--base', c1, '--head', c2Added, '--out', out12], root);
  const note12 = readFileSync(join(out12, 'comment.md'), 'utf8');
  assert.match(note12, /\|"Reads revisions"\|/);
  assert.match(note12, /\|"\+ Pushes status"\|/);
  assert.doesNotMatch(note12, /\|"\+ \[\.\.\.\]"\|/);
  assert.doesNotMatch(note12, /\|"− Reads revisions"\|/);
});

test('reusable PR diagram review workflow preserves read-only prepare and write-only publish split', () => {
  const workflow = readFileSync(join(repoRoot, '.github', 'workflows', 'pr-diagram-review.yml'), 'utf8');
  assert.match(workflow, /workflow_call:/);
  assert.match(workflow, /persist-credentials:\s*false/);
  assert.match(workflow, /pull-requests:\s*write/);
  // Publish job must not check out PR code and must stay restricted to same-repository PRs.
  const publishSection = workflow.slice(workflow.indexOf('  publish:'));
  assert.ok(!publishSection.includes('actions/checkout'));
  assert.match(publishSection, /head\.repo\.full_name == github\.repository/);
  assert.match(publishSection, /test "\$bytes" -le 60000/);
  assert.match(publishSection, /--method DELETE/);
});
