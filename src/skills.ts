import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { join, posix } from 'node:path';
import { compilerVersion, errorMessage, InputError, isObject, packageRoot, pkg, readJson } from './process.js';
import { resolveWorkspace } from './workspace.js';

const basicSkills = ['c4spec', 'c4spec-maintain'];
export const skillProfiles = {
  basic: basicSkills,
  extended: [...basicSkills, 'c4spec-apply', 'c4spec-continue', 'c4spec-explore',
    'c4spec-finish', 'c4spec-propose', 'c4spec-review', 'c4spec-verify'].sort(),
};
export type SkillProfile = keyof typeof skillProfiles;
export const skillPaths = ['.agents/skills', '.claude/skills'];

const commitSha = /^[0-9a-f]{40}$/i;
const folderHash = /^[0-9a-f]{64}$/i;
const ignoredDirectories = new Set(['.git', '__pycache__', '__pypackages__']);
type Files = Map<string, Buffer>;
type SkillState = 'tracked' | 'modified' | 'unverified' | 'missing' | 'blocked';
type LockStatus = 'missing' | 'v2' | 'legacy-v1' | 'invalid';

interface SkillInstallation {
  name: string;
  path: string;
  state: SkillState;
  revision?: string;
  detail?: string;
}

interface LockState {
  status: LockStatus;
  version?: number;
  skills: Record<string, unknown>;
  issue?: string;
}

function readSkillFiles(directory: string, prefix = '', files: Files = new Map()): Files {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (entry.name === 'metadata.json' || (entry.isDirectory() && ignoredDirectories.has(entry.name))) continue;
    const path = join(directory, entry.name);
    const name = posix.join(prefix, entry.name);
    if (entry.isDirectory()) readSkillFiles(path, name, files);
    else if (entry.isFile()) files.set(name, normalizeLineEndings(readFileSync(path)));
    else throw new InputError('Review the link or special file inside the skill: ' + name);
  }
  return files;
}

// Adapted from skills 1.8.1 src/skill-hash.ts (MIT, Vercel, Inc.).
function normalizeLineEndings(content: Buffer) {
  if (content.includes(0) || !content.includes('\r\n')) return content;
  return Buffer.from(content.toString('latin1').replaceAll('\r\n', '\n'), 'latin1');
}

function hashSkillFiles(files: Files) {
  const entries = [...files].map(([name, content]) => ({ path: Buffer.from(name), content }));
  entries.sort((a, b) => Buffer.compare(a.path, b.path));
  const hash = createHash('sha256');
  for (const { path, content } of entries) {
    hash.update(path);
    hash.update('\0');
    hash.update(String(content.length));
    hash.update('\0');
    hash.update(content);
  }
  return hash.digest('hex');
}

function readLock(root: string): LockState {
  const path = join(root, 'skills-lock.json');
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (stat === undefined) return { status: 'missing', skills: {} };
  if (!stat.isFile()) {
    return { status: 'invalid', skills: {}, issue: 'Expected a regular skills-lock.json file' };
  }
  let lock: unknown;
  try {
    lock = readJson(path);
  } catch (error) {
    return { status: 'invalid', skills: {}, issue: errorMessage(error) };
  }
  if (!isObject(lock) || !isObject(lock.skills)) {
    return {
      status: 'invalid', skills: {},
      issue: 'Expected skills-lock.json to contain a version and skills object',
    };
  }
  if (lock.version === 2) {
    return { status: 'v2', version: 2, skills: lock.skills };
  }
  if (lock.version === 1) {
    return { status: 'legacy-v1', version: 1, skills: lock.skills };
  }
  return {
    status: 'invalid',
    version: typeof lock.version === 'number' ? lock.version : undefined,
    skills: {},
    issue: 'Expected a version 2 skills-lock.json for verifying installed skill content',
  };
}

const legacyV1UpgradeDetail =
  'Legacy version 1 skills-lock.json uses a different hash format and cannot verify v2 content hashes. ' +
  'Review local edits and reinstall C4Spec skills with `c4spec init --agent <agent>` (or `skills add`) to upgrade the lock to version 2.';

function inventory(root: string) {
  const lockState = readLock(root);
  const lock = lockState.skills;
  const installations: { info: SkillInstallation; files?: Files }[] = [];
  for (const name of skillProfiles.extended) {
    const candidate = lock[name];
    const entry = isObject(candidate) ? candidate : undefined;
    const revision = [entry?.commit, entry?.ref]
      .find((value): value is string => typeof value === 'string' && commitSha.test(value));
    const digest = lockState.status === 'v2' &&
      typeof entry?.computedHash === 'string' && folderHash.test(entry.computedHash)
      ? entry.computedHash.toLowerCase() : undefined;
    const canonical = join(root, skillPaths[0], name);
    let found = false;
    for (const dir of skillPaths) {
      const path = posix.join(dir, name);
      const absolute = join(root, path);
      const identity = { name, path, revision };
      try {
        const stat = lstatSync(absolute, { throwIfNoEntry: false });
        if (stat === undefined) continue;
        found = true;
        const resolved = realpathSync(absolute);
        if (dir !== skillPaths[0] && resolved === canonical && lstatSync(canonical).isDirectory()) continue;
        if (!stat.isDirectory() || resolved !== absolute) {
          throw new InputError('Review the skill path before upgrading it');
        }
        const files = readSkillFiles(resolved);
        const state: SkillState = !files.has('SKILL.md') ? 'missing'
          : !digest ? 'unverified' : hashSkillFiles(files) === digest ? 'tracked' : 'modified';
        const detail = state === 'unverified' && lockState.status === 'legacy-v1' && entry
          ? legacyV1UpgradeDetail : undefined;
        installations.push({ info: detail ? { ...identity, state, detail } : { ...identity, state }, files });
      } catch (error) {
        found = true;
        installations.push({ info: { ...identity, state: 'blocked', detail: errorMessage(error) } });
      }
    }
    if (!found && entry) {
      installations.push({ info: { name, path: posix.join(skillPaths[0], name), revision, state: 'missing' } });
    }
  }
  const hasLegacyC4SpecLock = lockState.status === 'legacy-v1' &&
    skillProfiles.extended.some(name => Object.hasOwn(lock, name));
  const lockIssue = lockState.issue ?? (hasLegacyC4SpecLock ? legacyV1UpgradeDetail : undefined);
  const lockDetail = lockState.status === 'legacy-v1' && !hasLegacyC4SpecLock
    ? 'Legacy version 1 skills-lock.json contains no C4Spec entries; left unchanged.'
    : undefined;
  return {
    lockStatus: lockState.status,
    lockVersion: lockState.version,
    lockIssue,
    lockDetail,
    installations,
  };
}

export function installedSkills(root: string) {
  const { lockStatus, lockVersion, lockIssue, lockDetail, installations } = inventory(root);
  return {
    lockStatus,
    ...(lockVersion !== undefined ? { lockVersion } : {}),
    lockIssue,
    ...(lockDetail !== undefined ? { lockDetail } : {}),
    entries: installations.map(({ info }) => info),
  };
}

export function previewSkillUpdate(repo?: string) {
  const { root } = resolveWorkspace(repo);
  const { lockStatus, lockVersion, lockIssue, lockDetail, installations } = inventory(root);
  const skills = installations.map(({ info, files }) => {
    const changes: { path: string; action: 'add' | 'update' | 'remove' }[] = [];
    if (files) {
      const target = readSkillFiles(join(packageRoot, skillPaths[0], info.name));
      if (!target.has('SKILL.md')) throw new InputError('Missing skill in the CLI bundle: ' + info.name);
      for (const name of [...new Set([...files.keys(), ...target.keys()])].sort()) {
        const previous = files.get(name);
        const next = target.get(name);
        const path = posix.join(info.path, name);
        if (!previous) changes.push({ path, action: 'add' });
        else if (!next) changes.push({ path, action: 'remove' });
        else if (!previous.equals(next)) changes.push({ path, action: 'update' });
      }
    }
    return { ...info, changes };
  });
  return {
    root, dryRun: true, target: { c4spec: pkg.version, likec4: compilerVersion },
    valid: !lockIssue && skills.length > 0 && skills.every(skill => skill.state === 'tracked'),
    lockStatus,
    ...(lockVersion !== undefined ? { lockVersion } : {}),
    lockIssue,
    ...(lockDetail !== undefined ? { lockDetail } : {}),
    skills,
  };
}
