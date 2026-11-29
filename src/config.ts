import { lstatSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Ajv2020 } from 'ajv/dist/2020.js';
import type { ErrorObject, ValidateFunction } from 'ajv/dist/2020.js';
import { InputError, isObject, packageRoot, readJson } from './process.js';
import { DEFAULT_ADVISE_LIMITS } from './validation.js';
import type { AdviseLimits, RuleOverrides } from './validation.js';
import { relativeModel, within } from './workspace.js';

export interface ProjectConfig {
  $schema?: string;
  schemaVersion?: 1;
  validate?: {
    limits?: Partial<AdviseLimits>;
    rules?: RuleOverrides;
  };
}

export interface ResolvedValidateConfig {
  configFile: string | null;
  limits: AdviseLimits;
  rules: RuleOverrides;
}

const CONFIG_FILENAME = '.c4spec.json';
const schemaPath = join(packageRoot, '.agents', 'skills', 'c4spec', 'schemas', 'config.schema.json');
const ajv = new Ajv2020({ allErrors: true, strict: false });

function compileConfigSchema(): ValidateFunction<ProjectConfig> {
  const schema = readJson(schemaPath);
  if (!isObject(schema)) throw new InputError('Invalid bundled schema: config.schema.json');
  return ajv.compile<ProjectConfig>(schema);
}

const configSchema = compileConfigSchema();

function formatAjvError(error: ErrorObject): string {
  const path = error.instancePath || '/';
  if (error.keyword === 'additionalProperties' && isObject(error.params) && typeof error.params.additionalProperty === 'string') {
    const prop = error.params.additionalProperty;
    if (path === '/validate/rules') {
      return `${path}: "${prop}" is not a configurable advisory code (errors cannot be overridden)`;
    }
    return `${path}: unknown property "${prop}"`;
  }
  if (error.keyword === 'required' && isObject(error.params) && typeof error.params.missingProperty === 'string') {
    return `${path}: missing required property "${error.params.missingProperty}"`;
  }
  if (error.keyword === 'pattern' && path.endsWith('/reason')) {
    return `${path}: reason must be a non-empty string`;
  }
  return `${path}: ${error.message ?? error.keyword}`;
}

function discoverConfigPath(root: string, modelDir: string): string | undefined {
  const candidates = [join(modelDir, CONFIG_FILENAME)];
  if (resolve(modelDir) !== resolve(root)) candidates.push(join(root, CONFIG_FILENAME));
  for (const candidate of candidates) {
    const stat = lstatSync(candidate, { throwIfNoEntry: false });
    if (stat === undefined) continue;
    const real = realpathSync(candidate);
    if (!within(root, real)) {
      throw new InputError('C4Spec config resolves outside the project: ' + candidate);
    }
    if (!lstatSync(real).isFile()) {
      throw new InputError('C4Spec config path is not a regular file: ' + candidate);
    }
    return candidate;
  }
  return undefined;
}

function normalizePositiveInt(value: number, name: string): number {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new InputError(`${name} must be a positive integer`);
  }
  return value;
}

export function loadValidateConfig(
  root: string,
  modelDir: string,
  options: {
    config?: string;
    limits?: Partial<AdviseLimits>;
  } = {},
): ResolvedValidateConfig {
  const filePath = options.config !== undefined
    ? resolve(root, options.config)
    : discoverConfigPath(root, modelDir);

  let parsed: ProjectConfig = {};
  let configFile: string | null = null;

  if (filePath !== undefined) {
    const raw = readJson(filePath);
    if (!configSchema(raw)) {
      const details = (configSchema.errors ?? []).map(formatAjvError).join('; ');
      throw new InputError(`Invalid C4Spec config (${filePath}): ${details}`);
    }
    parsed = raw;
    configFile = within(root, filePath) ? relativeModel(root, filePath) : filePath;
  }

  const fileLimits = parsed.validate?.limits ?? {};
  const cliLimits = options.limits ?? {};
  const limits: AdviseLimits = {
    viewWarning: normalizePositiveInt(
      cliLimits.viewWarning ?? fileLimits.viewWarning ?? DEFAULT_ADVISE_LIMITS.viewWarning,
      'viewWarning',
    ),
    maxDynamicSteps: normalizePositiveInt(
      cliLimits.maxDynamicSteps ?? fileLimits.maxDynamicSteps ?? DEFAULT_ADVISE_LIMITS.maxDynamicSteps,
      'maxDynamicSteps',
    ),
    maxLabelWords: normalizePositiveInt(
      cliLimits.maxLabelWords ?? fileLimits.maxLabelWords ?? DEFAULT_ADVISE_LIMITS.maxLabelWords,
      'maxLabelWords',
    ),
    maxProjectDynamicSteps: normalizePositiveInt(
      cliLimits.maxProjectDynamicSteps ?? fileLimits.maxProjectDynamicSteps ?? DEFAULT_ADVISE_LIMITS.maxProjectDynamicSteps,
      'maxProjectDynamicSteps',
    ),
  };

  const rules: RuleOverrides = {};
  for (const [code, override] of Object.entries(parsed.validate?.rules ?? {})) {
    if (!override) continue;
    rules[code as keyof RuleOverrides] = {
      severity: override.severity,
      reason: override.reason.trim(),
    };
  }

  return { configFile, limits, rules };
}
