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

test('c4spec pr-diff rejects flag values that would hide diagrams or links', t => {
  const temp = setup(t);
  for (const [flag, value] of [
    ['--max-bytes', 'abc'], ['--max-bytes', '0'], ['--max-bytes', '60k'], ['--pr', 'abc'], ['--run-id', '1.5'],
    ['--github-repo', 'library'],
  ]) {
    const out = join(temp, 'rejected');
    const error = JSON.parse(run(process.execPath, [
      bin, '--json', 'pr-diff', '--base', 'HEAD', '--out', out, flag, value,
    ], temp, 2)).error;
    assert.match(error, new RegExp(flag + ' must be'));
    assert.equal(existsSync(out), false);
  }

  const root = join(temp, 'library');
  mkdirSync(root);
  run('git', ['init', '-q'], root);
  run('git', ['config', 'user.email', 'test@example.invalid'], root);
  run('git', ['config', 'user.name', 'C4Spec test'], root);
  run(process.execPath, [bin, 'init'], root);
  run('git', ['add', '.'], root);
  run('git', ['commit', '-qm', 'Model'], root);
  const diff = (...dirs) => [bin, '--json', 'pr-diff', '--base', 'HEAD', '--out', join(temp, 'out'), '--model-dirs', ...dirs];
  assert.match(JSON.parse(run(process.execPath, diff('architectur'), root, 2)).error, /Neither commit.*architectur/);
  assert.equal(JSON.parse(run(process.execPath, diff('architecture', 'later'), root)).totalViews, 0);
});

test('c4spec pr-diff shows where a change without diagram changes sits (#57)', t => {
  const temp = setup(t);
  const root = join(temp, 'consumer');
  mkdirSync(join(root, 'architecture'), { recursive: true });
  mkdirSync(join(root, 'c4spec', 'changes'), { recursive: true });
  run('git', ['init', '-q'], root);
  run('git', ['config', 'user.email', 'test@example.invalid'], root);
  run('git', ['config', 'user.name', 'C4Spec test'], root);
  const save = message => {
    run('git', ['add', '.'], root);
    run('git', ['commit', '-qm', message], root);
    return run('git', ['rev-parse', 'HEAD'], root).trim();
  };
  const record = (name, scope) =>
    writeFileSync(join(root, 'c4spec', 'changes', name), JSON.stringify({ schemaVersion: 1, id: 'change', scope }));
  const compare = (base, head, name) => {
    const out = join(temp, name);
    const result = JSON.parse(run(process.execPath, [
      bin, '--json', 'pr-diff', '--base', base, '--head', head, '--out', out,
    ], root));
    assert.equal(readFileSync(join(out, 'comment.md'), 'utf8') === '', result.totalViews === 0);
    assert.equal(existsSync(join(out, 'context.md')), result.hasContext);
    return result.hasContext ? readFileSync(join(out, 'context.md'), 'utf8') : '';
  };
  const modelFile = join(root, 'architecture', 'model.c4');
  const model = `specification {
  element system
  element app
}
model {
  lib = system 'Library' {
    api = app 'API'
    worker = app 'Worker'
    api -> worker 'Queues work'
  }
  mail = system 'Mail'
  lib.worker -> mail 'Sends notices'
}
views {
  view index { title 'Context' include lib, mail }
  view containers of lib { title 'Containers' include * }
}
`;
  writeFileSync(modelFile, model);
  const base = save('Model');

  record('change.json', ['lib.api', 'lib.planned']);
  const added = save('Add record');
  const context = compare(base, added, 'added');
  assert.match(context, /Context only: the diagrams did not change/);
  assert.match(context, /\*\*Containers\*\*/);
  assert.match(context, /"◆ API"/);
  assert.match(context, /stroke:#a855f7/);
  assert.doesNotMatch(context, /◆ (?:Library|Worker|Mail)/);
  assert.match(context, /not shown in a diagram here: `lib\.planned`/);

  // An edited record counts too. The boundary of a view can be the touched element.
  record('change.json', ['lib']);
  const edited = save('Edit record');
  assert.match(compare(added, edited, 'edited'), /"◆ Library"/);

  // Malformed records, removed records and other files give no context.
  writeFileSync(join(root, 'c4spec', 'changes', 'broken.json'), '{');
  const broken = save('Broken record');
  assert.equal(compare(edited, broken, 'broken'), '');
  rmSync(join(root, 'c4spec', 'changes'), { recursive: true });
  const removed = save('Remove records');
  assert.equal(compare(broken, removed, 'removed'), '');

  // A visible diagram change needs no context.
  mkdirSync(join(root, 'c4spec', 'changes'));
  record('change.json', ['lib.api']);
  writeFileSync(modelFile, model.replace("'Queues work'", "'Publishes events'"));
  const visible = save('Change model');
  assert.equal(compare(removed, visible, 'visible'), '');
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
  // npm `latest` still points to a release without pr-diff.
  assert.match(workflow, /c4spec_version:[^]*?default: 'alpha'/);
  assert.match(workflow, /persist-credentials:\s*false/);
  assert.match(workflow, /pull-requests:\s*write/);
  // Publish job must not check out PR code and must stay restricted to same-repository PRs.
  const publishSection = workflow.slice(workflow.indexOf('  publish:'));
  assert.ok(!publishSection.includes('actions/checkout'));
  assert.match(publishSection, /head\.repo\.full_name == github\.repository/);
  assert.match(publishSection, /test "\$bytes" -le 60000/);
  assert.match(publishSection, /--method DELETE/);
});

test('c4spec pr-diff keeps visual marks on renamed view and identifies presentation-only edits (#40)', t => {
  const temp = setup(t);
  const root = join(temp, 'library');
  mkdirSync(join(root, 'architecture'), { recursive: true });
  run('git', ['init', '-qb', 'main'], root);
  run('git', ['config', 'user.email', 'test@example.invalid'], root);
  run('git', ['config', 'user.name', 'Test'], root);

  const file = join(root, 'architecture', 'library.c4');
  const makeModel = (title, includes, layout = 'LeftRight') => `specification { element system }
model {
  library = system 'Library'
  catalog = system 'Book catalog'
  reminders = system 'Reminder service'
  library -> catalog 'Checks stock'
  library -> reminders 'Requests a reminder'
}
views {
  view index {
    title '${title}'
    include ${includes}
    autoLayout ${layout}
  }
}
`;

  writeFileSync(file, makeModel('Catalog context', 'library, catalog', 'LeftRight'));
  run('git', ['add', '.'], root);
  run('git', ['commit', '-qm', 'Base'], root);
  const cBase = run('git', ['rev-parse', 'HEAD'], root).trim();

  // 1. Rename + add reminders to view (reproduction from #40)
  writeFileSync(file, makeModel('Reader services', 'library, catalog, reminders', 'LeftRight'));
  run('git', ['add', '.'], root);
  run('git', ['commit', '-qm', 'Rename and include reminders'], root);
  const cRenameAdd = run('git', ['rev-parse', 'HEAD'], root).trim();

  const outRenameAdd = join(temp, 'out-rename-add');
  run(process.execPath, [bin, 'pr-diff', '--base', cBase, '--head', cRenameAdd, '--out', outRenameAdd], root);
  const commentRenameAdd = readFileSync(join(outRenameAdd, 'comment.md'), 'utf8');
  const diagramsRenameAdd = readFileSync(join(outRenameAdd, 'diagrams.md'), 'utf8');
  for (const text of [commentRenameAdd, diagramsRenameAdd]) {
    assert.match(text, /Catalog context → Reader services/);
    assert.match(text, /- \+ Reminder service/);
    assert.match(text, /- \+ Library → Reminder service: Requests a reminder/);
  }
  // Keeps single visual overlay with green marks instead of unmarked Before/After
  assert.match(commentRenameAdd, /stroke:#3fb950/);
  assert.doesNotMatch(commentRenameAdd, /Reader services · Before/);

  // 2. Rename-only (presentation change only, no topology change)
  writeFileSync(file, makeModel('Library services', 'library, catalog, reminders', 'LeftRight'));
  run('git', ['add', '.'], root);
  run('git', ['commit', '-qm', 'Rename only'], root);
  const cRenameOnly = run('git', ['rev-parse', 'HEAD'], root).trim();

  const outRenameOnly = join(temp, 'out-rename-only');
  run(process.execPath, [bin, 'pr-diff', '--base', cRenameAdd, '--head', cRenameOnly, '--out', outRenameOnly], root);
  const commentRenameOnly = readFileSync(join(outRenameOnly, 'comment.md'), 'utf8');
  assert.match(commentRenameOnly, /Presentation change only \(no topology change\)/);
  assert.match(commentRenameOnly, /Reader services → Library services/);
  assert.doesNotMatch(commentRenameOnly, /Library services · Before/);

  // 3. Layout-only change (presentation change only, no topology change)
  writeFileSync(file, makeModel('Library services', 'library, catalog, reminders', 'TopBottom'));
  run('git', ['add', '.'], root);
  run('git', ['commit', '-qm', 'Layout only'], root);
  const cLayoutOnly = run('git', ['rev-parse', 'HEAD'], root).trim();

  const outLayoutOnly = join(temp, 'out-layout-only');
  run(process.execPath, [bin, 'pr-diff', '--base', cRenameOnly, '--head', cLayoutOnly, '--out', outLayoutOnly], root);
  const commentLayoutOnly = readFileSync(join(outLayoutOnly, 'comment.md'), 'utf8');
  assert.match(commentLayoutOnly, /Presentation change only \(no topology change\)/);
  assert.match(commentLayoutOnly, /Layout: LeftRight → TopBottom/);
});

test('c4spec pr-diff explains fallback changes for dynamic sequences, deployment moves/ambiguity, and large deltas (#40)', t => {
  const temp = setup(t);
  const root = join(temp, 'multi');
  mkdirSync(join(root, 'architecture'), { recursive: true });
  run('git', ['init', '-qb', 'main'], root);
  run('git', ['config', 'user.email', 'test@example.invalid'], root);
  run('git', ['config', 'user.name', 'Test'], root);

  const file = join(root, 'architecture', 'model.c4');
  const baseModel = `specification {
  element person
  element system
  element container
  deploymentNode env
  deploymentNode zone
}
model {
  patron = person 'Patron'
  lib = system 'Library' {
    api = container 'Library API' { description 'Handles requests.' }
    db = container 'Catalog DB' { description 'Stores records.' }
    api -> db 'Reads catalog'
  }
  patron -> lib.api 'Uses'
}
deployment {
  prod = env 'Production' {
    zoneA = zone 'Zone A' {
      instanceOf lib.api
    }
    zoneB = zone 'Zone B' {
      instanceOf lib.db
    }
    zoneC = zone 'Zone C' {
    }
  }
}
views {
  view overview {
    title 'Overview'
    include patron, lib.api, lib.db
    autoLayout LeftRight
  }
  dynamic view reserve {
    title 'Reserve a book'
    patron -> lib.api 'Submit request'
    lib.api -> lib.db 'Save hold'
    lib.db -> lib.api 'Confirm hold'
    lib.api -> patron 'Send receipt'
  }
  deployment view prodDep {
    title 'Production deployment'
    include prod.**
  }
}
`;
  writeFileSync(file, baseModel);
  run('git', ['add', '.'], root);
  run('git', ['commit', '-qm', 'Base multi-view model'], root);
  const c1 = run('git', ['rev-parse', 'HEAD'], root).trim();

  // Commit 2:
  // - Insert ONE step in the middle of dynamic view (later steps shift numbers but must NOT be marked changed)
  // - Move single lib.api instance unambiguously from Zone A -> Zone B
  // - Change element style shape in overview (forces element fallback to Before/After with textual delta)
  const c2Model = baseModel
    .replace("api = container 'Library API' { description 'Handles requests.' }", "api = container 'Library API' { description 'Handles requests.'; style { shape browser } }")
    .replace(
      "    patron -> lib.api 'Submit request'\n    lib.api -> lib.db 'Save hold'",
      "    patron -> lib.api 'Submit request'\n    lib.api -> lib.db 'Check availability'\n    lib.api -> lib.db 'Save hold'",
    )
    .replace(
      "    zoneA = zone 'Zone A' {\n      instanceOf lib.api\n    }\n    zoneB = zone 'Zone B' {\n      instanceOf lib.db\n    }",
      "    zoneA = zone 'Zone A' {\n    }\n    zoneB = zone 'Zone B' {\n      instanceOf lib.api\n      instanceOf lib.db\n    }",
    );
  writeFileSync(file, c2Model);
  run('git', ['add', '.'], root);
  run('git', ['commit', '-qm', 'Insert step, move instance, change shape'], root);
  const c2 = run('git', ['rev-parse', 'HEAD'], root).trim();

  const out2 = join(temp, 'out-2');
  run(process.execPath, [
    bin, 'pr-diff', '--base', c1, '--head', c2,
    '--github-repo', 'org/lib', '--run-id', '77', '--out', out2,
  ], root);
  const comment2 = readFileSync(join(out2, 'comment.md'), 'utf8');
  const diagrams2 = readFileSync(join(out2, 'diagrams.md'), 'utf8');

  for (const text of [comment2, diagrams2]) {
    // Sequence: inserted step reported, shifted later steps NOT falsely listed as changed
    assert.match(text, /- \+ Library API → Catalog DB: Check availability/);
    assert.doesNotMatch(text, /- [−+~] Library API → Catalog DB: Save hold/);
    assert.doesNotMatch(text, /- [−+~] Catalog DB → Library API: Confirm hold/);
    assert.doesNotMatch(text, /- [−+~] Library API → Patron: Send receipt/);
    // Deployment: unambiguous move reported cleanly (even when single remaining zone collapses in view)
    assert.match(text, /- ~ Moved Library API: Zone A → Zone B/);
    // Element fallback: style change explained above Before/After
    assert.match(text, /- ~ Library API \(style\)/);
  }

  // Commit 3: Ambiguous deployment change (remove 1 from Zone B, add 2 in Zone A and Zone C -> must NOT assert move)
  const c3Model = c2Model
    .replace(
      "    zoneA = zone 'Zone A' {\n    }\n    zoneB = zone 'Zone B' {\n      instanceOf lib.api\n      instanceOf lib.db\n    }\n    zoneC = zone 'Zone C' {\n    }",
      "    zoneA = zone 'Zone A' {\n      instanceOf lib.api\n    }\n    zoneB = zone 'Zone B' {\n      instanceOf lib.db\n    }\n    zoneC = zone 'Zone C' {\n      instanceOf lib.api\n    }",
    );
  writeFileSync(file, c3Model);
  run('git', ['add', '.'], root);
  run('git', ['commit', '-qm', 'Ambiguous replica split'], root);
  const c3 = run('git', ['rev-parse', 'HEAD'], root).trim();

  const out3 = join(temp, 'out-3');
  run(process.execPath, [bin, 'pr-diff', '--base', c2, '--head', c3, '--out', out3], root);
  const comment3 = readFileSync(join(out3, 'comment.md'), 'utf8');
  assert.doesNotMatch(comment3, /Moved Library API/);
  assert.match(comment3, /- − Library API \(in Zone B\)/);
  assert.match(comment3, /- \+ Library API \(in Zone A\)/);
  assert.match(comment3, /- \+ Library API \(in Zone C\)/);

  // Commit 4: Large fallback delta (> MAX_INLINE_DELTA_ITEMS) truncates inline with artifact link while full artifact retains all items
  const extraSteps = Array.from({ length: 16 }, (_, i) => `    patron -> lib.api 'Extra step ${i + 1}'`).join('\n');
  const c4Model = c3Model.replace(
    "    lib.api -> patron 'Send receipt'",
    `    lib.api -> patron 'Send receipt'\n${extraSteps}`,
  );
  writeFileSync(file, c4Model);
  run('git', ['add', '.'], root);
  run('git', ['commit', '-qm', 'Add 16 dynamic steps'], root);
  const c4 = run('git', ['rev-parse', 'HEAD'], root).trim();

  const out4 = join(temp, 'out-4');
  const res4 = JSON.parse(run(process.execPath, [
    bin, '--json', 'pr-diff', '--base', c3, '--head', c4,
    '--github-repo', 'org/lib', '--run-id', '88', '--out', out4,
  ], root));
  const comment4 = readFileSync(join(out4, 'comment.md'), 'utf8');
  const diagrams4 = readFileSync(join(out4, 'diagrams.md'), 'utf8');
  assert.ok(res4.commentBytes <= DEFAULT_MAX_COMMENT_BYTES);
  assert.match(comment4, /… and 4 more changes \(see \[full delta in artifact\]\(https:\/\/github\.com\/org\/lib\/actions\/runs\/88#artifacts\)\)/);
  assert.doesNotMatch(comment4, /- \+ Patron → Library API: Extra step 16/);
  assert.match(diagrams4, /- \+ Patron → Library API: Extra step 16/);
});
