import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { PR_DIFF_MARKER } from '../dist/pr-diff.js';

const execute = promisify(execFile);
const bin = fileURLToPath(new URL('../bin/c4spec.js', import.meta.url));

const MODEL = `specification {
  element system
}
model {
  app = system 'Application'
}
views {
  view index {
    title 'System context'
    include *
  }
}
`;
const SUPPORT = `  support = system 'Support'
  app -> support 'Requests help'
`;
const add = (lines, model = MODEL) => model.replace('model {\n', 'model {\n' + lines);
const count = (text, part) => text.split(part).length - 1;

/** A repository on `main` whose first commit holds `model`, or no model when it is undefined. */
async function project(t, model = MODEL) {
  const root = mkdtempSync(join(tmpdir(), 'c4spec-render-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = async (...args) => (await execute('git', args, { cwd: root })).stdout.trim();
  const file = join(root, 'architecture', 'model.c4');
  const commit = async source => {
    if (source !== undefined) writeFileSync(file, source);
    await git('add', '-A');
    await git('commit', '--allow-empty', '-qm', 'Change');
    return git('rev-parse', 'HEAD');
  };
  await git('init', '-qb', 'main');
  await git('config', 'user.email', 'test@example.invalid');
  await git('config', 'user.name', 'C4Spec test');
  const empty = await commit();
  mkdirSync(join(root, 'architecture'));
  const base = await commit(model);
  let runs = 0;
  const diff = async (from, to) => {
    const out = join(root, '.git', `out-${runs++}`);
    await execute(process.execPath, [bin, 'pr-diff', '--base', from, '--head', to, '--model-dirs', 'architecture',
      '--github-repo', 'owner/repo', '--pr', '42', '--run-id', '100', '--out', out], { cwd: root, timeout: 180_000 });
    return readFileSync(join(out, 'comment.md'), 'utf8');
  };
  return { root, file, git, commit, diff, empty, base };
}

describe('c4spec pr-diff rendering', { concurrency: 3 }, () => {
  test('formatting and description edits produce no diagram comment', async t => {
    const repo = await project(t);
    const formatted = await repo.commit('// Clarification\n\n' + MODEL.replace('  app', '    app'));
    assert.equal(await repo.diff(repo.base, formatted), '');
    const described = await repo.commit(MODEL.replace("'Application'", "'Application' { description 'More detail' }"));
    assert.equal(await repo.diff(repo.base, described), '');
  });

  test('new and removed views show one diagram with colored outlines', async t => {
    const repo = await project(t, add(SUPPORT));
    const added = await repo.diff(repo.empty, repo.base);
    assert.ok(added.startsWith(PR_DIFF_MARKER));
    assert.match(added, /\*\*Added · System context\*\*/);
    assert.equal(count(added, 'mermaid\n'), 1);
    assert.match(added, /\["\+ Application"\]/);
    assert.match(added, /\["\+ Support"\]/);
    assert.match(added, /fill:#3b82f6,color:#eff6ff,stroke:#3fb950/);
    assert.match(added, /linkStyle 0 stroke:#3fb950/);
    assert.doesNotMatch(added, /stroke:#f85149/);

    unlinkSync(repo.file);
    const removed = await repo.diff(repo.base, await repo.commit());
    assert.match(removed, /\*\*Removed · System context\*\*/);
    assert.equal(count(removed, 'mermaid\n'), 1);
    assert.match(removed, /\["− Application"\]/);
    assert.match(removed, /fill:#3b82f6,color:#eff6ff,stroke:#f85149,stroke-width:3px,stroke-dasharray:5 3/);
    assert.match(removed, /linkStyle 0 stroke:#f85149,stroke-width:3px,stroke-dasharray:5 3/);
    assert.doesNotMatch(removed, /stroke:#3fb950/);
  });

  test('additions to a view leave unchanged elements in their own colors', async t => {
    const repo = await project(t);
    const note = await repo.diff(repo.base, await repo.commit(add(SUPPORT)));
    assert.match(note, /\+ Green outlines show additions/);
    assert.match(note, /\["\+ Support"\]/);
    assert.match(note, /\["Application"\]/);
    assert.match(note, /fill:#3b82f6,color:#eff6ff,stroke:#2563eb/);
    assert.match(note, /linkStyle 0 stroke:#3fb950/);
    assert.doesNotMatch(note, /stroke:#f85149/);
  });

  test('a view in a nested source directory is found', async t => {
    const repo = await project(t);
    mkdirSync(join(repo.root, 'architecture', 'views'));
    writeFileSync(join(repo.root, 'architecture', 'views', 'focused.c4'),
      "views {\n  view focused {\n    title 'Application overview'\n    include app\n  }\n}\n");
    const note = await repo.diff(repo.base, await repo.commit());
    assert.match(note, /\*\*Added · Application overview\*\*/);
    assert.equal(count(note, '```mermaid\n'), 1);
  });

  test('added and removed elements keep their LikeC4 fill', async t => {
    const repo = await project(t, add(SUPPORT));
    const note = await repo.diff(repo.base, await repo.commit(add(`  reviewer = system 'Reviewer' {
    style { color amber }
  }
  app -> reviewer 'Requests help'
`)));
    assert.equal(count(note, 'mermaid\n'), 1);
    assert.match(note, /(n\d+)\["\+ Reviewer"\][\s\S]+style \1 fill:#A35829,color:#FFE0C2,stroke:#3fb950/);
    assert.match(note, /(n\d+)\["− Support"\][\s\S]+style \1 fill:#3b82f6,color:#eff6ff,stroke:#f85149/);
    assert.ok(note.includes('|"+ Requests help"|') && note.includes('|"− Requests help"|'));
  });

  test('a label edit uses one diagram, and a style edit shows both versions', async t => {
    const repo = await project(t, add(SUPPORT));
    const label = await repo.diff(repo.base, await repo.commit(add(SUPPORT).replace('Requests help', 'Routes requests')));
    assert.equal(count(label, '```mermaid\n'), 1);
    assert.ok(label.includes('|"− Requests help"|') && label.includes('|"+ Routes requests"|'));
    assert.match(label, /linkStyle 0 stroke:#f85149,stroke-width:3px,stroke-dasharray:5 3/);
    assert.match(label, /linkStyle 1 stroke:#3fb950/);
    const styled = await repo.diff(repo.base, await repo.commit(
      add(SUPPORT).replace("'Requests help'", "'Routes requests' { style { color red } }")));
    assert.equal(count(styled, '```mermaid\n'), 2);
    assert.match(styled, /· Before\*\*[\s\S]+· After\*\*/);
  });

  test('the comparison starts at the merge base and a net revert is empty', async t => {
    const repo = await project(t);
    await repo.git('switch', '-qc', 'topic');
    const head = await repo.commit(MODEL.replace("'Application'", "'Storefront'"));
    await repo.git('switch', '-q', 'main');
    const tip = await repo.commit(MODEL.replace("'Application'", "'Main only'"));
    const note = await repo.diff(tip, head);
    assert.ok(note.includes(`Merge base: \`${repo.base}\``));
    for (const text of ['Before', 'After', 'Application', 'Storefront']) assert.ok(note.includes(text), text);
    assert.ok(!note.includes('Main only'));
    await repo.git('switch', '-q', 'topic');
    assert.equal(await repo.diff(tip, await repo.commit(MODEL)), '');
  });

  test('a native proposal is drawn before it is applied and its source stays unchanged', async t => {
    const repo = await project(t);
    const proposed = MODEL + "diff addSupport 'Add support' {\n  add {\n" + SUPPORT + '  }\n}\n';
    const note = await repo.diff(repo.base, await repo.commit(proposed));
    assert.match(note, /Proposal addSupport/);
    assert.match(note, /\["\+ Support"\]/);
    assert.doesNotMatch(note, /stroke:#f85149/);
    assert.equal(readFileSync(repo.file, 'utf8'), proposed);
    assert.equal(await repo.git('status', '--porcelain'), '');
  });

  test('titles cannot break out of the diagram or the Markdown around it', async t => {
    const repo = await project(t);
    const hostile = add('  evil = system \'x"] --> y ``` <img src=x> | @octocat\'\n  app -> evil \'a|b "c" <d>\'\n')
      .replace("'System context'", "'Context [link](https://example.invalid) <b> @octocat `code`'");
    const note = await repo.diff(repo.base, await repo.commit(hostile));
    assert.doesNotMatch(note, /(?<!\\)<(?:img|b\b)/);
    const [heading] = note.split('\n').filter(line => line.startsWith('**') && line.includes('Context'));
    assert.ok(heading.includes('\\[link\\]') && !heading.includes('@octocat'), heading);
    assert.equal(count(note, '\n```mermaid\n'), (note.match(/^```$/gm) ?? []).length);
    assert.match(note, /\["\+ x&quot;\] --&gt; y ''' &lt;img src=x&gt; &#124; @octocat"\]/);
  });

  test('an oversized view falls back to both versions', async t => {
    const repo = await project(t);
    const many = Array.from({ length: 41 }, (_, i) => `  s${i} = system 'S${i}'\n`).join('');
    const large = await repo.diff(repo.base, await repo.commit(add(many)));
    assert.equal(count(large, '```mermaid\n'), 2);
    assert.match(large, /· Before\*\*[\s\S]+· After\*\*/);
  });
});
