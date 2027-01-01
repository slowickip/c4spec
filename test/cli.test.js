import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const bin = fileURLToPath(new URL('../bin/c4spec.js', import.meta.url));
const example = fileURLToPath(new URL('../examples/mini-project', import.meta.url));
const nativeProposal = `
diff addSupport 'Add a support system' {
  add {
    support = system 'Support' {
      description 'Receives requests for help.'
    }
    app -> support 'Requests help'
  }
}
`;

function run(command, args, cwd, expected = 0) {
  const result = spawnSync(command, args, { cwd, encoding: 'utf8', timeout: 180_000 });
  assert.ifError(result.error);
  assert.equal(result.status, expected, result.stderr + result.stdout);
  return result.stdout;
}

function cli(cwd, args, expected = 0) {
  return JSON.parse(run(process.execPath, [bin, '--json', ...args], cwd, expected));
}

function git(cwd, ...args) {
  return run('git', args, cwd).trim();
}

function setup(t) {
  const temp = mkdtempSync(join(tmpdir(), 'c4spec-cli-test-'));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  return temp;
}

function repo(t, modelDir = 'architecture') {
  const temp = setup(t);
  const root = join(temp, 'working tree');
  mkdirSync(root);
  git(root, 'init', '-q');
  git(root, 'config', 'user.email', 'test@example.invalid');
  git(root, 'config', 'user.name', 'C4Spec test');
  cli(root, ['init', '--model-dir', modelDir]);
  git(root, 'add', '.');
  git(root, 'commit', '-qm', 'Initial model');
  return { temp, root, base: git(root, 'rev-parse', 'HEAD'), model: join(root, modelDir, 'model.c4') };
}

test('version, argument diagnostics, and init preserve existing model input', t => {
  const temp = setup(t);
  const root = join(temp, 'new project');
  assert.equal(cli(temp, ['version']).likec4, '1.62.0');
  assert.match(cli(temp, ['diff'], 2).error, /--base/);
  assert.equal(cli(temp, ['init', root, '--dry-run']).modelAction, 'create');
  assert.equal(existsSync(root), false);
  assert.equal(cli(temp, ['doctor'], 1).checks.find(item => item.name === 'model').ok, false);
  assert.match(cli(temp, ['init', root, '--model-dir', '../outside'], 2).error, /inside/);
  assert.equal(cli(temp, ['init', root]).modelAction, 'create');
  const model = join(root, 'architecture', 'model.c4');
  const source = readFileSync(model, 'utf8');
  assert.equal(cli(temp, ['init', '--repo', root]).modelAction, 'preserve');
  assert.equal(readFileSync(model, 'utf8'), source);
  assert.equal(cli(root, ['doctor']).valid, true);
  assert.equal(cli(root, ['validate']).valid, true);
  writeFileSync(model, source + '\ninvalid!\n');
  const invalid = cli(root, ['validate', '--compile-only'], 1);
  assert.equal(invalid.compiler.valid, false);
  assert.ok(invalid.compiler.errors.length > 0);
});

test('init defaults to diagram skills and adds the extended skills on request', t => {
  const root = setup(t);
  const init = ['init', '--agent', 'codex', 'claude-code'];
  const basic = ['c4spec', 'c4spec-maintain'];
  const plan = cli(root, [...init, '--dry-run']);
  assert.equal(plan.profile, 'basic');
  assert.deepEqual(plan.skillsToInstall, basic);
  assert.equal(existsSync(join(root, '.agents')), false);
  assert.match(cli(root, [...init, '--profile', 'unknown'], 2).error, /basic.*extended/);
  assert.equal(existsSync(join(root, 'architecture')), false);

  const result = cli(root, init);
  assert.equal(result.profile, 'basic');
  assert.deepEqual(result.agents, ['codex', 'claude-code']);
  assert.deepEqual(result.skillsToInstall, basic);
  for (const folder of ['.agents', '.claude']) {
    assert.ok(existsSync(join(root, folder, 'skills', 'c4spec', 'SKILL.md')));
    assert.ok(existsSync(join(root, folder, 'skills', 'c4spec-maintain', 'SKILL.md')));
    assert.equal(existsSync(join(root, folder, 'skills', 'c4spec-propose')), false);
  }
  assert.deepEqual(cli(root, ['update', '--dry-run']).skills.map(skill => skill.name), basic);
  const shared = join(root, '.agents', 'skills', 'c4spec', 'SKILL.md');
  const edited = readFileSync(shared, 'utf8') + '\nProject-specific modeling guidance.\n';
  writeFileSync(shared, edited);
  const lock = join(root, 'skills-lock.json');
  const basicLock = JSON.parse(readFileSync(lock, 'utf8')).skills;
  const extended = [...init, '--profile', 'extended'];
  const upgrade = cli(root, [...extended, '--dry-run']);
  assert.equal(upgrade.profile, 'extended');
  assert.equal(upgrade.modelAction, 'preserve');
  assert.equal(upgrade.skillsToInstall.length, 7);
  assert.ok(!upgrade.skillsToInstall.some(name => basic.includes(name)));
  assert.deepEqual(cli(root, extended).skillsToInstall, upgrade.skillsToInstall);
  assert.equal(readFileSync(shared, 'utf8'), edited);
  const extendedLock = JSON.parse(readFileSync(lock, 'utf8')).skills;
  for (const name of basic) assert.deepEqual(extendedLock[name], basicLock[name]);
  for (const folder of ['.agents', '.claude']) {
    assert.ok(existsSync(join(root, folder, 'skills', 'c4spec-propose', 'references', 'model-first.md')));
    assert.ok(existsSync(join(root, folder, 'skills', 'c4spec-verify', 'SKILL.md')));
  }
  const lockAfterUpgrade = readFileSync(lock, 'utf8');
  assert.deepEqual(cli(root, extended).skillsToInstall, []);
  assert.deepEqual(cli(root, [...init, '--profile', 'basic']).skillsToInstall, []);
  assert.equal(readFileSync(lock, 'utf8'), lockAfterUpgrade);
  assert.equal(cli(root, ['doctor']).skills.entries.length, 9);
  assert.equal(cli(root, ['validate', '--compile-only']).valid, true);
});

test('init supports a fresh extended install and preserves occupied skill paths', t => {
  const root = setup(t);
  const args = ['init', '--agent', 'claude-code', '--profile', 'extended'];
  const occupied = join(root, '.claude', 'skills', 'c4spec-propose');
  mkdirSync(occupied, { recursive: true });
  writeFileSync(join(occupied, 'notes.md'), 'Existing project file\n');
  assert.match(cli(root, args, 2).error, /c4spec-propose is incomplete/);
  assert.equal(existsSync(join(root, 'architecture')), false);
  assert.equal(readFileSync(join(occupied, 'notes.md'), 'utf8'), 'Existing project file\n');

  const fresh = join(root, 'new-project');
  assert.equal(cli(root, ['init', fresh, ...args.slice(1)]).skillsToInstall.length, 9);
  const preview = cli(fresh, ['update', '--dry-run']);
  assert.equal(preview.skills.length, 9);
  assert.ok(preview.skills.every(skill => skill.state === 'tracked' && skill.changes.length === 0));
});

test('upgrade preview reports file changes and flags edits without touching project files', t => {
  const { root } = repo(t);
  const folder = join(root, '.agents', 'skills', 'c4spec');
  const skill = join(folder, 'SKILL.md');
  const lock = join(root, 'skills-lock.json');
  mkdirSync(join(folder, 'docs'), { recursive: true });
  writeFileSync(skill, 'a\r\n');
  writeFileSync(join(folder, 'docs', 'b.md'), 'b\n');
  const revision = 'c'.repeat(40);
  const manifest = JSON.stringify({ version: 2, skills: { c4spec: {
    source: 'slowickip/c4spec', ref: 'main', commit: revision,
    computedHash: 'b22c4d22aa319d2924312fa18fcbfedc88fa89c74dbd8f298c683e1caf7b7f24',
  } } });
  writeFileSync(lock, manifest);

  const doctor = cli(root, ['doctor']);
  assert.equal(doctor.versions.likec4, '1.62.0');
  assert.equal(doctor.versions.c4spec, cli(root, ['version']).c4spec);
  assert.deepEqual(doctor.skills.entries, [
    { name: 'c4spec', path: '.agents/skills/c4spec', revision, state: 'tracked' },
  ]);
  const preview = cli(root, ['update', '--dry-run']);
  assert.equal(preview.skills[0].state, 'tracked');
  assert.ok(preview.skills[0].changes.some(change => change.action === 'add'));
  assert.deepEqual(preview.skills[0].changes.find(change => change.action === 'update'),
    { action: 'update', path: '.agents/skills/c4spec/SKILL.md' });
  assert.deepEqual(preview.skills[0].changes.find(change => change.action === 'remove'),
    { action: 'remove', path: '.agents/skills/c4spec/docs/b.md' });
  assert.equal(readFileSync(skill, 'utf8'), 'a\r\n');

  writeFileSync(skill, 'a\nlocal edit\n');
  const dirty = cli(root, ['update', '--dry-run'], 1);
  assert.equal(dirty.skills[0].state, 'modified');
  assert.equal(readFileSync(skill, 'utf8'), 'a\nlocal edit\n');
  assert.equal(readFileSync(join(folder, 'docs', 'b.md'), 'utf8'), 'b\n');
  assert.equal(readFileSync(lock, 'utf8'), manifest);
  assert.equal(existsSync(join(folder, 'references')), false);
});

test('update replaces untouched skills and needs --force for possible local edits', t => {
  const root = setup(t);
  cli(root, ['init', '--agent', 'codex', 'claude-code']);
  const folder = join(root, '.agents', 'skills', 'c4spec');
  const skill = join(folder, 'SKILL.md');
  const extra = join(folder, 'old.md');
  const lock = join(root, 'skills-lock.json');
  const bundled = readFileSync(skill, 'utf8');
  assert.deepEqual(cli(root, ['update']).updated, []);
  assert.match(cli(root, ['update', '--dry-run', '--force'], 2).error, /cannot be used with/);

  // An older release: different files whose hash matches the lock.
  rmSync(folder, { recursive: true });
  mkdirSync(folder);
  writeFileSync(skill, 'old skill\n');
  writeFileSync(extra, 'removed upstream\n');
  const manifest = JSON.parse(readFileSync(lock, 'utf8'));
  const hash = createHash('sha256');
  for (const [name, text] of [['SKILL.md', 'old skill\n'], ['old.md', 'removed upstream\n']]) {
    hash.update(`${name}\0${text.length}\0${text}`);
  }
  manifest.skills.c4spec.computedHash = hash.digest('hex');
  const oldLock = JSON.stringify(manifest);
  writeFileSync(lock, oldLock);
  assert.equal(cli(root, ['update', '--dry-run']).skills[0].state, 'tracked');
  const updated = cli(root, ['update']);
  assert.equal(updated.dryRun, false);
  assert.deepEqual(updated.updated, ['c4spec']);
  assert.ok(updated.skills[0].changes.some(change => change.action === 'remove' && change.path.endsWith('old.md')));
  assert.equal(readFileSync(skill, 'utf8'), bundled);
  assert.equal(existsSync(extra), false);
  assert.equal(readFileSync(join(root, '.claude', 'skills', 'c4spec', 'SKILL.md'), 'utf8'), bundled);
  assert.equal(cli(root, ['update', '--dry-run']).valid, true);

  // One edited skill stops the whole update, including the untouched missing one.
  rmSync(join(root, '.agents', 'skills', 'c4spec-maintain'), { recursive: true });
  rmSync(join(root, '.claude', 'skills', 'c4spec-maintain'));
  writeFileSync(skill, bundled + 'local edit\n');
  const before = readFileSync(lock, 'utf8');
  assert.match(cli(root, ['update'], 2).error, /c4spec \(modified\).*--force/);
  assert.equal(readFileSync(skill, 'utf8'), bundled + 'local edit\n');
  assert.equal(readFileSync(lock, 'utf8'), before);
  assert.deepEqual(cli(root, ['update', '--force']).updated.sort(), ['c4spec', 'c4spec-maintain']);
  assert.equal(readFileSync(skill, 'utf8'), bundled);
  for (const dir of ['.agents', '.claude']) {
    assert.ok(existsSync(join(root, dir, 'skills', 'c4spec-maintain', 'SKILL.md')));
  }
});

test('update migrates legacy locks for Claude-only installs and refuses unsafe layouts', t => {
  const root = setup(t);
  assert.match(cli(root, ['update'], 2).error, /c4spec init --agent/);
  const folder = join(root, '.claude', 'skills', 'c4spec');
  const lock = join(root, 'skills-lock.json');
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, 'SKILL.md'), 'old skill\n');
  const legacy = JSON.stringify({ version: 1, skills: {
    c4spec: { source: 'slowickip/c4spec', sourceType: 'github', computedHash: 'b'.repeat(64) },
    other: { source: 'example/other', sourceType: 'github', computedHash: 'a'.repeat(64) },
  } });
  writeFileSync(lock, legacy);
  assert.match(cli(root, ['update'], 2).error, /c4spec \(unverified\)/);
  assert.equal(readFileSync(lock, 'utf8'), legacy);
  assert.deepEqual(cli(root, ['update', '--force']).updated, ['c4spec']);
  assert.equal(existsSync(join(root, '.agents', 'skills')), false);
  const migrated = cli(root, ['doctor'], 1).skills; // No model in this project
  assert.equal(migrated.lockStatus, 'v2');
  assert.equal(migrated.lockIssue, undefined);
  assert.deepEqual(migrated.entries.map(entry => entry.state), ['tracked']);
  assert.ok(Object.hasOwn(JSON.parse(readFileSync(lock, 'utf8')).skills, 'other'));

  const current = readFileSync(lock, 'utf8');
  writeFileSync(lock, '{not valid json');
  assert.match(cli(root, ['update', '--force'], 2).error, /Repair or remove skills-lock.json/);
  assert.equal(readFileSync(lock, 'utf8'), '{not valid json');
  writeFileSync(lock, current);
  renameSync(folder, join(root, 'elsewhere'));
  symlinkSync(join(root, 'elsewhere'), folder);
  assert.match(cli(root, ['update', '--force'], 2).error, /Resolve these skill paths/);
});

test('validate reads existing records and distinguishes planned work from completion', () => {
  const register = ['--constraints-file', 'c4spec/constraints.json'];
  const completed = cli(example, ['--repo', example, 'validate', '--change', 'c4spec/changes/add-cache.json',
    ...register, '--phase', 'completion']);
  assert.equal(completed.records.valid, true);
  assert.equal(completed.records.testsExecuted, false);
  const planned = ['--repo', example, 'validate', '--change', 'c4spec/changes/add-notification-worker.json'];
  assert.equal(cli(example, planned).valid, true);
  const rejected = cli(example, [...planned, '--phase', 'completion'], 1);
  assert.ok(rejected.records.findings.some(item => item.code === 'still_planned'));
});

test('diff uses committed root model sources and returns no architecture delta for behavior-only changes', t => {
  const { root, base, model } = repo(t, '.');
  writeFileSync(join(root, 'behavior.txt'), 'a code-only change\n');
  git(root, 'add', 'behavior.txt');
  git(root, 'commit', '-qm', 'Behavior-only change');
  const unchanged = cli(root, ['diff', '--base', base]);
  assert.equal(unchanged.sourceChanged, false);
  assert.equal(unchanged.semantic.changed, false);
  const initial = readFileSync(model, 'utf8');
  writeFileSync(model, initial.replace("'Application'", "'Customer Application'"));
  assert.equal(cli(root, ['diff', '--base', base]).semantic.changed, false);
  git(root, 'add', 'model.c4');
  git(root, 'commit', '-qm', 'Rename application');
  const changed = cli(root, ['diff', '--base', base]);
  assert.equal(changed.semantic.changed, true);
  assert.deepEqual(changed.semantic.elements.modified, ['app']);
  assert.match(changed.sourcePatch, /Customer Application/);
  assert.doesNotMatch(changed.sourcePatch, /behavior.txt/);
  assert.match(cli(root, ['diff', '--base', base, '--source']).sourcePatch, /Customer Application/);
  assert.match(run(process.execPath, [bin, 'diff', '--base', base], root), /Model source: changed/);
});

test('review builds both viewers for a direct C4 edit', t => {
  const { root, base, model, temp } = repo(t);
  writeFileSync(model, readFileSync(model, 'utf8').replace("'Application'", "'Customer Application'"));
  git(root, 'add', '.');
  git(root, 'commit', '-qm', 'Rename application');
  assert.match(cli(root, ['review', '--base', base, '--out', join(root, 'inside')], 2).error, /outside/);
  const bundle = join(temp, 'direct');
  const review = cli(root, ['review', '--base', base, '--out', bundle]);
  assert.equal(review.kind, 'c4spec-cli-direct-review');
  assert.ok(existsSync(review.viewer));
  assert.ok(existsSync(join(bundle, 'base-site', 'index.html')));
  const patch = join(bundle, 'source.patch');
  const originalPatch = readFileSync(patch, 'utf8');
  assert.match(originalPatch, /Customer Application/);
  assert.match(cli(root, ['review', '--base', base, '--out', bundle], 2).error, /already exists/);
  assert.equal(readFileSync(patch, 'utf8'), originalPatch);
  assert.equal(git(root, 'status', '--porcelain'), '');
});

test('diff finds the model directory in Git when a commit removes the last source', t => {
  const { root, base } = repo(t);
  git(root, 'rm', 'architecture/model.c4');
  git(root, 'commit', '-qm', 'Remove the model');
  const result = cli(root, ['diff', '--base', base]);
  assert.equal(result.modelDir, 'architecture');
  assert.equal(result.sourceChanged, true);
  assert.deepEqual(result.semantic.elements.removed, ['app', 'user']);
});

test('native review previews, applies in scratch, and verifies the exact committed result', t => {
  const { root, base, model, temp } = repo(t);
  const source = readFileSync(model, 'utf8') + nativeProposal;
  const bundle = join(temp, 'review');
  const reviewArgs = ['review', '--base', base, '--out', bundle, '--diff', 'addSupport'];
  writeFileSync(model, source);
  assert.match(cli(root, reviewArgs, 2).error, /uncommitted/);
  git(root, 'add', '.');
  git(root, 'commit', '-qm', 'Propose support');
  const review = cli(root, reviewArgs);
  assert.equal(review.kind, 'c4spec-cli-native-review');
  assert.ok(existsSync(review.viewer));
  assert.equal(readFileSync(model, 'utf8'), source);
  assert.equal(git(root, 'status', '--porcelain'), '');
  assert.equal(cli(root, ['review', '--check-proposal', review.review]).valid, true);
  const semantic = JSON.parse(readFileSync(join(bundle, 'semantic-diff.json'), 'utf8'));
  assert.deepEqual(semantic.elements.added, ['support']);
  cpSync(join(bundle, 'applied', 'model.c4'), model);
  git(root, 'add', '.');
  git(root, 'commit', '-qm', 'Apply support');
  assert.equal(cli(root, ['review', '--check-applied', review.review]).valid, true);
  writeFileSync(model, readFileSync(model, 'utf8').replace("'Support'", "'Changed Support'"));
  git(root, 'add', '.');
  git(root, 'commit', '-qm', 'Unreviewed model change');
  assert.match(cli(root, ['review', '--check-applied', review.review], 2).error, /differ from the reviewed result/);
  const packet = JSON.parse(readFileSync(review.review, 'utf8'));
  const digest = createHash('sha256').update(readFileSync(model)).digest('hex');
  packet.expectedAppliedSources = [{ path: 'model.c4', sha256: digest }];
  writeFileSync(review.review, JSON.stringify(packet));
  assert.match(cli(root, ['review', '--check-applied', review.review], 2).error, /differs from applying/);
});

test('diff and review support deployment-only relationships alongside logical ones', t => {
  const temp = setup(t);
  const root = join(temp, 'deployment-repo');
  mkdirSync(root);
  git(root, 'init', '-q');
  git(root, 'config', 'user.email', 'test@example.invalid');
  git(root, 'config', 'user.name', 'C4Spec test');
  git(root, 'commit', '--allow-empty', '-qm', 'Empty baseline');
  const base = git(root, 'rev-parse', 'HEAD');

  const arch = join(root, 'architecture');
  mkdirSync(arch);
  const model = join(arch, 'model.c4');
  const deploymentModel = (label, includeLogical = false) => `specification {
  element app
  deploymentNode host
}
model {
  client = app 'Client' { description 'Sends requests.' }
  server = app 'Server' { description 'Handles requests.' }
  ${includeLogical ? "client -> server 'Logical API call'" : ''}
}
deployment {
  left = host 'Left' { a = instanceOf client }
  right = host 'Right' { b = instanceOf server }
  ${label ? `left.a -> right.b '${label}'` : ''}
}
views {
  deployment view runtime { include left.a, right.b }
}
`;
  writeFileSync(model, deploymentModel('Calls in this environment'));
  git(root, 'add', '.');
  git(root, 'commit', '-qm', 'Add deployment-only edge');

  assert.equal(cli(root, ['validate']).valid, true);
  const addedDiff = cli(root, ['diff', '--base', base]);
  assert.equal(addedDiff.semantic.changed, true);
  assert.equal(addedDiff.semantic.deploymentRelationships.added.length, 1);
  assert.ok(addedDiff.semantic.views.added.includes('runtime'));
  const bundle = join(temp, 'deployment-review');
  const review = cli(root, ['review', '--base', base, '--out', bundle]);
  assert.equal(review.valid, true);
  assert.ok(existsSync(review.viewer));

  const addedCommit = git(root, 'rev-parse', 'HEAD');
  writeFileSync(model, deploymentModel('Calls over mTLS', true));
  git(root, 'add', '.');
  git(root, 'commit', '-qm', 'Relabel deployment edge and add logical relation');
  const mixedDiff = cli(root, ['diff', '--base', addedCommit]);
  assert.equal(mixedDiff.semantic.changed, true);
  assert.equal(mixedDiff.semantic.relationships.added.length, 1);
  assert.equal(mixedDiff.semantic.deploymentRelationships.modified.length, 1);
  assert.ok(mixedDiff.semantic.views.modified.includes('runtime'));

  // A deployment node changes without any other difference in the model.
  const beforeNode = git(root, 'rev-parse', 'HEAD');
  writeFileSync(model, deploymentModel('Calls over mTLS', true).replace("host 'Left' {", "host 'Left' { technology 'ECS'"));
  git(root, 'commit', '-qam', 'Change deployment node');
  const nodeDiff = cli(root, ['diff', '--base', beforeNode]);
  assert.equal(nodeDiff.semantic.changed, true);
  assert.deepEqual(nodeDiff.semantic.deploymentElements.modified, ['left']);
  assert.equal(nodeDiff.semantic.deploymentElements.fieldChanges.left.technology.after, 'ECS');
  assert.deepEqual(nodeDiff.semantic.elements.modified, []);

  const mixedCommit = git(root, 'rev-parse', 'HEAD');
  writeFileSync(model, deploymentModel('', true));
  git(root, 'add', '.');
  git(root, 'commit', '-qm', 'Remove deployment-only edge');
  const removedDiff = cli(root, ['diff', '--base', mixedCommit]);
  assert.equal(removedDiff.semantic.changed, true);
  assert.equal(removedDiff.semantic.deploymentRelationships.removed.length, 1);
  assert.ok(removedDiff.semantic.views.modified.includes('runtime'));
});

test('init, doctor, and update support opencode and share .agents/skills with codex', t => {
  const root = setup(t);
  const dry = cli(root, ['init', '--agent', 'opencode', '--dry-run']);
  assert.deepEqual(dry.agents, ['opencode']);
  assert.deepEqual(dry.skillsToInstall, ['c4spec', 'c4spec-maintain']);
  assert.equal(existsSync(join(root, '.agents')), false);

  const basic = cli(root, ['init', '--agent', 'opencode']);
  assert.deepEqual(basic.skillsToInstall, ['c4spec', 'c4spec-maintain']);
  assert.ok(existsSync(join(root, '.agents', 'skills', 'c4spec', 'SKILL.md')));
  assert.ok(existsSync(join(root, '.agents', 'skills', 'c4spec-maintain', 'SKILL.md')));
  assert.equal(existsSync(join(root, '.claude')), false);

  const doc = cli(root, ['doctor']);
  assert.equal(doc.valid, true);
  assert.equal(doc.skills.lockStatus, 'v2');
  assert.equal(doc.skills.entries.length, 2);
  assert.ok(doc.skills.entries.every(entry => entry.state === 'tracked'));

  const preview = cli(root, ['update', '--dry-run']);
  assert.equal(preview.valid, true);
  assert.equal(preview.skills.length, 2);
  assert.ok(preview.skills.every(skill => skill.state === 'tracked' && skill.changes.length === 0));

  // Shared codex + opencode extended install inventories each skill once.
  const extended = cli(root, ['init', '--agent', 'codex', 'opencode', '--profile', 'extended']);
  assert.equal(extended.skillsToInstall.length, 7);
  const after = cli(root, ['doctor']);
  assert.equal(after.skills.entries.length, 9);
  assert.equal(new Set(after.skills.entries.map(entry => entry.path)).size, 9);
  assert.equal(cli(root, ['update', '--dry-run']).valid, true);
});

test('doctor and update distinguish missing, v1 legacy, v2, and malformed skills locks without mutating files', t => {
  const { root } = repo(t);
  const lock = join(root, 'skills-lock.json');

  // Missing lockfile
  const missingDoc = cli(root, ['doctor']);
  assert.equal(missingDoc.valid, true);
  assert.equal(missingDoc.skills.lockStatus, 'missing');
  assert.equal(missingDoc.skills.lockIssue, undefined);
  assert.deepEqual(missingDoc.skills.entries, []);
  const missingPreview = cli(root, ['update', '--dry-run'], 1);
  assert.equal(missingPreview.lockStatus, 'missing');
  assert.equal(missingPreview.lockIssue, undefined);
  assert.deepEqual(missingPreview.skills, []);

  // Legacy v1 lock with no C4Spec entries (only unrelated skill)
  const unrelatedV1 = JSON.stringify({
    version: 1,
    skills: { 'other-skill': { source: 'example/other', sourceType: 'github', computedHash: 'a'.repeat(64) } },
  }, null, 2) + '\n';
  writeFileSync(lock, unrelatedV1);
  const v1UnrelatedDoc = cli(root, ['doctor']);
  assert.equal(v1UnrelatedDoc.valid, true);
  assert.equal(v1UnrelatedDoc.skills.lockStatus, 'legacy-v1');
  assert.equal(v1UnrelatedDoc.skills.lockVersion, 1);
  assert.equal(v1UnrelatedDoc.skills.lockIssue, undefined);
  assert.match(v1UnrelatedDoc.skills.lockDetail, /no C4Spec entries/i);
  assert.deepEqual(v1UnrelatedDoc.skills.entries, []);
  const v1UnrelatedPreview = cli(root, ['update', '--dry-run'], 1);
  assert.equal(v1UnrelatedPreview.lockStatus, 'legacy-v1');
  assert.equal(v1UnrelatedPreview.lockIssue, undefined);
  assert.deepEqual(v1UnrelatedPreview.skills, []);
  assert.equal(readFileSync(lock, 'utf8'), unrelatedV1);

  // Legacy v1 lock with a C4Spec entry does not equate v1 and v2 hashes
  const folder = join(root, '.agents', 'skills', 'c4spec');
  mkdirSync(join(folder, 'docs'), { recursive: true });
  writeFileSync(join(folder, 'SKILL.md'), 'a\r\n');
  writeFileSync(join(folder, 'docs', 'b.md'), 'b\n');
  const v2MatchingHash = 'b22c4d22aa319d2924312fa18fcbfedc88fa89c74dbd8f298c683e1caf7b7f24';
  const c4specV1 = JSON.stringify({
    version: 1,
    skills: {
      c4spec: { source: 'slowickip/c4spec', computedHash: v2MatchingHash },
      'other-skill': { source: 'example/other', computedHash: 'a'.repeat(64) },
    },
  });
  writeFileSync(lock, c4specV1);
  const v1C4Doc = cli(root, ['doctor']);
  assert.equal(v1C4Doc.valid, true);
  assert.equal(v1C4Doc.skills.lockStatus, 'legacy-v1');
  assert.match(v1C4Doc.skills.lockIssue, /version 1/i);
  assert.equal(v1C4Doc.skills.entries[0].state, 'unverified');
  assert.match(v1C4Doc.skills.entries[0].detail, /version 2/i);
  assert.match(v1C4Doc.skills.lockIssue, /c4spec update --force/);
  const v1C4Preview = cli(root, ['update', '--dry-run'], 1);
  assert.equal(v1C4Preview.lockStatus, 'legacy-v1');
  assert.equal(v1C4Preview.skills[0].state, 'unverified');
  assert.equal(readFileSync(lock, 'utf8'), c4specV1);
  assert.equal(readFileSync(join(folder, 'SKILL.md'), 'utf8'), 'a\r\n');

  // Malformed lockfile
  writeFileSync(lock, '{not valid json');
  const malformedDoc = cli(root, ['doctor']);
  assert.equal(malformedDoc.valid, true);
  assert.equal(malformedDoc.skills.lockStatus, 'invalid');
  assert.ok(malformedDoc.skills.lockIssue);
  const malformedPreview = cli(root, ['update', '--dry-run'], 1);
  assert.equal(malformedPreview.lockStatus, 'invalid');
  assert.equal(readFileSync(lock, 'utf8'), '{not valid json');

  // Fresh init --agent opencode on a repo with an unrelated v1 lock preserves the unrelated entry
  const fresh = setup(t);
  writeFileSync(join(fresh, 'skills-lock.json'), unrelatedV1);
  cli(fresh, ['init', '--agent', 'opencode', '--dry-run']);
  assert.equal(readFileSync(join(fresh, 'skills-lock.json'), 'utf8'), unrelatedV1);
  cli(fresh, ['init', '--agent', 'opencode']);
  const migratedLock = JSON.parse(readFileSync(join(fresh, 'skills-lock.json'), 'utf8'));
  assert.equal(migratedLock.version, 2);
  assert.ok(Object.hasOwn(migratedLock.skills, 'other-skill'));
  assert.ok(Object.hasOwn(migratedLock.skills, 'c4spec'));
  assert.ok(Object.hasOwn(migratedLock.skills, 'c4spec-maintain'));
  assert.equal(cli(fresh, ['update', '--dry-run']).valid, true);
});

test('bundled guidance examples compile with expected sequence direction, tag filtering, and cross-repo independence', t => {
  const root = setup(t);
  const repoRoot = fileURLToPath(new URL('..', import.meta.url));
  const likec4Bin = join(repoRoot, 'node_modules', '.bin', 'likec4');

  function extractBlocks(relPath) {
    const text = readFileSync(join(repoRoot, relPath), 'utf8');
    return [...text.matchAll(/```likec4\n([\s\S]*?)\n```/g)].map(match => match[1]);
  }

  function exportBlock(name, source) {
    const dir = join(root, name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'model.c4'), source);
    const out = join(dir, 'computed.json');
    run(likec4Bin, ['export', 'json', '--skip-layout', '-o', out, '.'], dir);
    const parsed = JSON.parse(readFileSync(out, 'utf8'));
    return Array.isArray(parsed) ? parsed[0] : parsed;
  }

  // 1. Verify api-sequence response arrow in views.md travels from auth back to gateway (#9)
  const viewsBlocks = extractBlocks('.agents/skills/c4spec/references/likec4/views.md');
  const apiSeq = viewsBlocks.find(block => block.includes('dynamic view api-sequence'));
  assert.ok(apiSeq, 'Expected api-sequence example in views.md');
  const seqExport = exportBlock('api-seq', `specification { element app }
model {
  client = app 'Client'
  gateway = app 'Gateway'
  auth = app 'Auth'
  orders = app 'Orders'
  db = app 'DB'
}
views {
${apiSeq}
}
`);
  const okEdge = seqExport.views['api-sequence'].edges.find(edge => edge.label === '200 OK');
  assert.ok(okEdge, 'Expected 200 OK return edge in api-sequence');
  assert.equal(okEdge.source, 'auth');
  assert.equal(okEdge.target, 'gateway');

  // 2. Verify folder/lifecycle example in views.md separates #behavior from structural context (#9)
  const folderExample = viewsBlocks.find(block => block.includes("views 'Overview'"));
  assert.ok(folderExample, 'Expected folder/lifecycle example in views.md');
  const folderExport = exportBlock('folder-lifecycle', folderExample);
  assert.deepEqual(folderExport.views.index.nodes.map(node => node.id), ['library']);
  assert.deepEqual(
    folderExport.views.reservationStates.nodes.map(node => node.id).sort(),
    ['reservations.queued', 'reservations.ready'],
  );
  assert.ok(Object.hasOwn(folderExport.views, 'libraryContainers'));
  assert.ok(Object.hasOwn(folderExport.views, 'confirmReservation'));

  // 3. Verify #infrastructure example in dynamic-views.md appears in sequence but not in L2 (#16)
  const dynBlocks = extractBlocks('.agents/skills/c4spec/references/likec4/dynamic-views.md');
  const infraExample = dynBlocks.find(block => block.includes('dynamic view ingressRouting'));
  assert.ok(infraExample, 'Expected ingressRouting example in dynamic-views.md');
  const infraExport = exportBlock('infra-hops', infraExample);
  const seqNodes = new Set(infraExport.views.ingressRouting.nodes.map(node => node.id));
  assert.ok(seqNodes.has('library.ingress'));
  assert.ok(seqNodes.has('library.oauthProxy'));
  assert.ok(seqNodes.has('library.api'));
  const l2Nodes = new Set(infraExport.views.containers.nodes.map(node => node.id));
  assert.ok(l2Nodes.has('library.api'));
  assert.equal(l2Nodes.has('library.ingress'), false);
  assert.equal(l2Nodes.has('library.oauthProxy'), false);

  // 4. Verify cross-repository models in docs/consumer-guide.md validate independently (#12)
  const consumerBlocks = extractBlocks('docs/consumer-guide.md').filter(
    block => block.includes('specification {') && block.includes('model {'),
  );
  assert.equal(consumerBlocks.length, 2, 'Expected two cross-repo examples in docs/consumer-guide.md');
  for (const [index, block] of consumerBlocks.entries()) {
    const isolated = join(root, `cross-repo-${index}`);
    mkdirSync(join(isolated, 'architecture'), { recursive: true });
    writeFileSync(join(isolated, 'architecture', 'model.c4'), block);
    const report = cli(isolated, ['validate']);
    assert.equal(report.valid, true);
    assert.equal(report.records.errors, 0);
  }
});

test('validate detects no-op deployment and element predicates with locations and ancestor hints (#19)', t => {
  const root = setup(t);
  const arch = join(root, 'architecture');
  mkdirSync(arch, { recursive: true });
  const modelFile = join(arch, 'model.c4');
  const buildModel = deploymentExcludes => `specification {
  element system { notation 'System' }
  element app { notation 'App' }
  element external { notation 'External' }
  deploymentNode cluster { notation 'Cluster' }
  deploymentNode namespace { notation 'Namespace' }
  deploymentNode services { notation 'Services' }
}
model {
  library = system 'Library' {
    description 'Manages book reservations.'
    api = app 'Reservation API' { technology 'Python'; description 'Accepts reservations.' }
  }
  mail = external 'Mail provider' { description 'Sends notifications.' }
  library.api -> mail 'Sends confirmation email' { technology 'SMTP' }
}
deployment {
  prod = cluster 'Production' {
    ns = namespace 'library' { api = instanceOf library.api }
  }
  outside = services 'Managed services' { mailer = instanceOf mail }
}
views {
  view index {
    title 'L1 — Library context'
    include library, mail
  }
  view libraryOnly {
    title 'L1 — Library without mail'
    include *
    exclude mail
  }
  deployment view runtime {
    include prod.ns.api, outside.mailer
${deploymentExcludes}
  }
}
`;

  // 1. Ancestor predicates (prod ->, prod.ns ->) and exclude outside are all no-ops
  writeFileSync(modelFile, buildModel(
    '    exclude prod -> outside.mailer\n    exclude prod.ns -> outside.mailer\n    exclude outside',
  ));
  const noopReport = cli(root, ['validate']);
  assert.equal(noopReport.valid, true);
  const noops = noopReport.records.findings.filter(item => item.code === 'noop_predicate');
  assert.equal(noops.length, 3, JSON.stringify(noops));
  assert.ok(noops.every(item => item.view === 'runtime' && item.location.startsWith('architecture/model.c4:')));
  const prodNoop = noops.find(item => item.message.includes('prod -> outside.mailer'));
  assert.ok(prodNoop?.hint?.includes('prod.**'));
  const nsNoop = noops.find(item => item.message.includes('prod.ns -> outside.mailer'));
  assert.ok(nsNoop?.hint?.includes('prod.ns.**'));
  assert.ok(noops.some(item => item.message.includes('exclude outside')));
  // Element view `exclude mail` legitimately removes mail -> must NOT be reported as a no-op!
  assert.equal(noops.some(item => item.view === 'libraryOnly'), false);

  // 2. Descendant form `exclude prod.** -> outside.mailer` removes the edge -> NO no-op advisory
  writeFileSync(modelFile, buildModel('    exclude prod.** -> outside.mailer'));
  const wildcardReport = cli(root, ['validate']);
  assert.equal(wildcardReport.valid, true);
  assert.deepEqual(wildcardReport.records.findings.filter(item => item.code === 'noop_predicate'), []);

  // 3. Exact instance path `exclude prod.ns.api -> outside.mailer` removes the edge -> NO no-op advisory
  writeFileSync(modelFile, buildModel('    exclude prod.ns.api -> outside.mailer'));
  const exactReport = cli(root, ['validate']);
  assert.equal(exactReport.valid, true);
  assert.deepEqual(exactReport.records.findings.filter(item => item.code === 'noop_predicate'), []);
});

test('validate checks #infrastructure exclusion and #10 mixed kinds in a live LikeC4 model (#10, #16)', t => {
  const root = setup(t);
  const arch = join(root, 'architecture');
  mkdirSync(arch, { recursive: true });
  const modelFile = join(arch, 'model.c4');
  const buildModel = excludeInfra => `specification {
  element system { notation 'System' }
  element workload { notation 'Workload' }
  element external { notation 'External' }
  element infrastructure { #infrastructure; notation 'Infrastructure' }
  deploymentNode host { notation 'Host' }
  tag infrastructure
}
model {
  library = system 'Library' {
    description 'Manages book holds.'
    ingress = infrastructure 'Ingress controller' { technology 'NGINX'; description 'Terminates TLS.' }
    oauth = infrastructure 'OAuth proxy' { technology 'oauth2-proxy'; description 'Validates tokens.' }
    worker = workload 'Reservation worker' { description 'Processes reservations.' }
    ingress -> oauth 'Validates token' 'HTTPS'
    ingress -> worker 'Forwards request' 'HTTP'
  }
  repo = external 'Template repository' { description 'Stores published templates.' }
  library.worker -> repo 'Reads templates' 'HTTPS'
}
deployment {
  appHost = host 'App host' { process = instanceOf library.worker }
  gitHost = host 'Git host' { store = instanceOf repo }
  appHost.process -> gitHost.store
}
views {
  view context {
    title 'L1 — Library context'
    include library, repo
  }
  view containers of library {
    title 'L2 — Library containers'
    include *
${excludeInfra ? '    exclude * where tag is #infrastructure' : ''}
  }
  dynamic view ingressFlow {
    variant sequence
    library.ingress -> library.oauth 'Validate token'
    library.ingress <- library.oauth '200 OK'
    library.ingress -> library.worker 'Forward request'
  }
  deployment view runtime {
    include appHost.process, gitHost.store
  }
}
`;

  writeFileSync(modelFile, buildModel(true));
  const clean = cli(root, ['validate']);
  assert.equal(clean.valid, true);
  const cleanCodes = clean.records.findings.map(item => `${item.code}@${item.location}`);
  assert.ok(cleanCodes.includes('missing_technology@model.elements.library.worker'));
  assert.ok(!cleanCodes.includes('implementation_detail@model.elements.repo'));
  assert.ok(cleanCodes.some(code => code.startsWith('unlabeled_deployment_relationship@model.deployments.relations.')));
  assert.equal(clean.records.findings.some(item => item.code === 'infrastructure_in_structural_view'), false);

  // Removing the exclusion triggers infrastructure_in_structural_view for both hops
  writeFileSync(modelFile, buildModel(false));
  const leaked = cli(root, ['validate']);
  const leaks = leaked.records.findings.filter(item => item.code === 'infrastructure_in_structural_view');
  assert.equal(leaks.length, 2);
  assert.ok(leaks.every(item => item.view === 'containers'));
});

test('validate supports .c4spec.json, CLI limit flags, precedence, and audited rule overrides (#28)', t => {
  const root = setup(t);
  const arch = join(root, 'architecture');
  mkdirSync(arch, { recursive: true });
  const modelFile = join(arch, 'model.c4');

  const dynamicViews = Array.from({ length: 16 }, (_, v) => {
    const steps = Array.from({ length: 10 }, (_, s) =>
      s % 2 === 0
        ? `    orders.api -> orders.worker 'Dispatch order step ${s}'`
        : `    orders.worker -> orders.api 'Confirm step ${s}'`,
    ).join('\n');
    return `  dynamic view flow${v} {\n    title 'Flows / Use case ${v}'\n${steps}\n  }`;
  }).join('\n');

  writeFileSync(modelFile, `specification {
  element system { notation 'System' }
  element app { notation 'Application' }
  element worker { notation 'Worker' }
}
model {
  orders = system 'Orders' {
    description 'Processes customer orders.'
    api = app 'Order API' { technology 'TypeScript'; description 'Receives order requests.' }
    worker = worker 'Order worker' { technology 'TypeScript'; description 'Executes workflow steps.' }
    api -> worker 'Dispatches work'
    worker -> api 'Reports status'
  }
}
views {
  view context {
    title 'L1 — Orders context'
    include orders
  }
  view containers of orders {
    title 'L2 — Orders containers'
    include orders.api, orders.worker
  }
${dynamicViews}
}
`);

  // 1. Default run with no config preserves existing behavior and reports effective default limits
  const defaults = cli(root, ['validate']);
  assert.equal(defaults.valid, true);
  assert.equal(defaults.records.configFile, null);
  assert.deepEqual(defaults.records.limits, {
    viewWarning: 12,
    maxDynamicSteps: 15,
    maxLabelWords: 10,
    maxProjectDynamicSteps: 150,
  });
  assert.deepEqual(defaults.records.ruleOverrides, []);
  assert.equal(defaults.records.warnings, 1);
  assert.equal(defaults.records.infos, 0);
  assert.equal(defaults.records.suppressed, 0);
  assert.equal(defaults.records.findings[0].code, 'high_total_dynamic_steps');

  // 2. CLI limit flags override defaults and are reported in JSON output
  const viaFlags = cli(root, [
    'validate',
    '--view-warning', '20',
    '--max-dynamic-steps', '18',
    '--max-label-words', '12',
    '--max-project-dynamic-steps', '200',
  ]);
  assert.equal(viaFlags.valid, true);
  assert.equal(viaFlags.records.warnings, 0);
  assert.deepEqual(viaFlags.records.limits, {
    viewWarning: 20,
    maxDynamicSteps: 18,
    maxLabelWords: 12,
    maxProjectDynamicSteps: 200,
  });

  // 3. Project-root .c4spec.json auto-discovery raises limit without changing CI flags
  const rootConfig = join(root, '.c4spec.json');
  writeFileSync(rootConfig, JSON.stringify({
    schemaVersion: 1,
    validate: {
      limits: { maxProjectDynamicSteps: 250 },
    },
  }, null, 2));
  const viaRootConfig = cli(root, ['validate']);
  assert.equal(viaRootConfig.valid, true);
  assert.equal(viaRootConfig.records.warnings, 0);
  assert.equal(viaRootConfig.records.configFile, '.c4spec.json');
  assert.equal(viaRootConfig.records.limits.maxProjectDynamicSteps, 250);

  // CLI flags still override .c4spec.json limits
  const cliOverridesConfig = cli(root, ['validate', '--max-project-dynamic-steps', '100']);
  assert.equal(cliOverridesConfig.records.limits.maxProjectDynamicSteps, 100);
  assert.equal(cliOverridesConfig.records.warnings, 1);

  // --compile-only ignores auto-discovered .c4spec.json cleanly
  assert.equal(cli(root, ['validate', '--compile-only']).valid, true);

  // 4. Model-local architecture/.c4spec.json takes precedence over root .c4spec.json,
  //    and supports per-code info/off overrides with required reason echoed in JSON & human output
  const modelConfig = join(arch, '.c4spec.json');
  writeFileSync(modelConfig, JSON.stringify({
    validate: {
      rules: {
        high_total_dynamic_steps: {
          severity: 'info',
          reason: 'Order engine documents 16 requested use cases',
        },
      },
    },
  }, null, 2));
  const viaModelInfo = cli(root, ['validate']);
  assert.equal(viaModelInfo.valid, true);
  assert.equal(viaModelInfo.records.configFile, 'architecture/.c4spec.json');
  assert.equal(viaModelInfo.records.limits.maxProjectDynamicSteps, 150);
  assert.equal(viaModelInfo.records.warnings, 0);
  assert.equal(viaModelInfo.records.infos, 1);
  assert.equal(viaModelInfo.records.suppressed, 0);
  assert.equal(viaModelInfo.records.findings[0].severity, 'info');
  assert.equal(viaModelInfo.records.findings[0].overrideReason, 'Order engine documents 16 requested use cases');
  assert.deepEqual(viaModelInfo.records.ruleOverrides, [{
    code: 'high_total_dynamic_steps',
    severity: 'info',
    reason: 'Order engine documents 16 requested use cases',
    affectedCount: 1,
  }]);

  // Turn rule off and inspect both JSON and human-readable output
  writeFileSync(modelConfig, JSON.stringify({
    validate: {
      rules: {
        high_total_dynamic_steps: {
          severity: 'off',
          reason: 'Coverage is tracked per view instead of project total',
        },
      },
    },
  }, null, 2));
  const viaModelOff = cli(root, ['validate']);
  assert.equal(viaModelOff.valid, true);
  assert.equal(viaModelOff.records.warnings, 0);
  assert.equal(viaModelOff.records.infos, 0);
  assert.equal(viaModelOff.records.suppressed, 1);
  assert.deepEqual(viaModelOff.records.findings, []);
  assert.deepEqual(viaModelOff.records.ruleOverrides, [{
    code: 'high_total_dynamic_steps',
    severity: 'off',
    reason: 'Coverage is tracked per view instead of project total',
    affectedCount: 1,
  }]);
  const humanOutput = run(process.execPath, [bin, 'validate'], root);
  assert.match(humanOutput, /Config: architecture\/\.c4spec\.json/);
  assert.match(humanOutput, /override: high_total_dynamic_steps -> off \(1 suppressed\) — Coverage is tracked per view instead of project total/);

  // 5. Explicit --config selects a specific file
  const customConfig = join(root, 'custom-c4spec.json');
  writeFileSync(customConfig, JSON.stringify({
    validate: { limits: { maxProjectDynamicSteps: 300 } },
  }));
  const viaExplicit = cli(root, ['validate', '--config', 'custom-c4spec.json']);
  assert.equal(viaExplicit.records.configFile, 'custom-c4spec.json');
  assert.equal(viaExplicit.records.limits.maxProjectDynamicSteps, 300);
  assert.equal(viaExplicit.records.warnings, 0);

  // 6. Invalid configs and CLI flags exit with status 2
  const missingReason = join(root, 'bad-reason.json');
  writeFileSync(missingReason, JSON.stringify({
    validate: { rules: { high_total_dynamic_steps: { severity: 'off', reason: '   ' } } },
  }));
  assert.match(cli(root, ['validate', '--config', 'bad-reason.json'], 2).error, /non-empty string/);

  const suppressError = join(root, 'bad-rule.json');
  writeFileSync(suppressError, JSON.stringify({
    validate: { rules: { dangling_relation: { severity: 'off', reason: 'not allowed' } } },
  }));
  assert.match(cli(root, ['validate', '--config', 'bad-rule.json'], 2).error, /not a configurable advisory code/);

  const unknownKey = join(root, 'bad-key.json');
  writeFileSync(unknownKey, JSON.stringify({
    validate: { limits: { maxDynamicStep: 20 } },
  }));
  assert.match(cli(root, ['validate', '--config', 'bad-key.json'], 2).error, /unknown property "maxDynamicStep"/);

  assert.match(cli(root, ['validate', '--max-project-dynamic-steps', '0'], 2).error, /positive integer/);
  assert.match(cli(root, ['validate', '--view-warning', '-2'], 2).error, /positive integer/);
  assert.match(cli(root, ['validate', '--max-label-words', 'abc'], 2).error, /positive integer/);
  assert.match(cli(root, ['validate', '--compile-only', '--max-project-dynamic-steps', '200'], 2).error, /cannot be used/);
});

test('validate catches stale landingPage.include view IDs while keeping curated detail views valid (#38)', t => {
  const root = setup(t);
  const arch = join(root, 'architecture');
  mkdirSync(arch, { recursive: true });
  const configFile = join(arch, 'likec4.config.json');
  writeFileSync(configFile, JSON.stringify({
    name: 'reader-fixture',
    landingPage: { include: ['index', 'retiredFlow', 'reserve'] },
  }, null, 2));
  writeFileSync(join(arch, 'library.c4'), `specification {
  element person { notation 'Patron' }
  element system { notation 'Software system' }
  element container { notation 'Container' }
}
model {
  patron = person 'Patron' { description 'Borrows books.' }
  library = system 'Library' {
    description 'Manages book loans.'
    api = container 'Library API' { technology 'Node.js'; description 'Handles reservations.' }
  }
  patron -> library.api 'Reserves a book'
}
views '02 Orientation' {
  view index {
    order 1
    title 'L1 — Library context'
    include patron
    include library with { navigateTo detail }
  }
  view detail of library {
    order 2
    title 'L2 — Library detail'
    include patron, library.api
  }
}
views '01 Tasks' {
  dynamic view reserve {
    order 2
    title 'Reserve a book'
    patron -> library.api 'Submit reservation'
  }
}
`);

  const stale = cli(root, ['validate', '--project', 'reader-fixture', '--model-dir', 'architecture']);
  assert.equal(stale.valid, true);
  assert.equal(stale.compiler.warnings.length, 0);
  const landingFindings = stale.records.findings.filter(f => f.code === 'stale_landing_page_view');
  assert.equal(landingFindings.length, 1);
  assert.equal(landingFindings[0].severity, 'warning');
  assert.match(landingFindings[0].message, /retiredFlow/);
  assert.doesNotMatch(landingFindings[0].message, /detail/);

  // Removing only retiredFlow clears the advisory; omitted detail view linked via navigateTo stays valid
  writeFileSync(configFile, JSON.stringify({
    name: 'reader-fixture',
    landingPage: { include: ['index', 'reserve'] },
  }, null, 2));
  const clean = cli(root, ['validate', '--project', 'reader-fixture', '--model-dir', 'architecture']);
  assert.equal(clean.valid, true);
  assert.equal(clean.records.findings.filter(f => f.code === 'stale_landing_page_view').length, 0);
  assert.equal(clean.records.warnings, 0);
});
