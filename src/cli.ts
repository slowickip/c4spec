import { Command, CommanderError, Option } from 'commander';
import { errorMessage, InputError, pkg } from './process.js';
import { skillProfiles } from './skills.js';
import { DEFAULT_ADVISE_LIMITS } from './validation.js';

import type { InitOptions, ValidateOptions, validate } from './commands.js';
import type { PrDiffOptions } from './pr-diff.js';
import type { DiffOptions, ReviewOptions, diffCommand } from './review.js';
import type { ModelOptions } from './workspace.js';

function parsePositiveInt(flag: string) {
  return (value: string) => {
    if (!/^\d+$/.test(value)) {
      throw new InputError(`${flag} must be a positive integer`);
    }
    const parsed = Number(value);
    if (!Number.isSafeInteger(parsed) || parsed < 1) {
      throw new InputError(`${flag} must be a positive integer`);
    }
    return parsed;
  };
}

function parseGitHubRepo(value: string) {
  if (!/^[\w.-]+\/[\w.-]+$/.test(value)) throw new InputError('--github-repo must be in the form owner/repo');
  return value;
}

function output<T extends object>(result: T, json: boolean, human: (result: T) => void) {
  if (json) console.log(JSON.stringify(result, null, 2));
  else human(result);
  if ('valid' in result && result.valid === false) process.exitCode = 1;
}

/** Describe each skill's state, printing advice shared by several skills only once. */
function skillNotes(shown?: string) {
  const seen = new Set([shown]);
  return ({ state, detail }: { state: string; detail?: string }) => {
    if (detail === undefined || seen.has(detail)) return state;
    seen.add(detail);
    return state + ': ' + detail;
  };
}

function showValidation(report: Awaited<ReturnType<typeof validate>>) {
  console.log(report.valid ? 'C4Spec validation passed' : 'C4Spec validation failed');
  for (const level of ['errors', 'warnings'] as const) {
    for (const item of report.compiler[level] ?? []) {
      console.log(level.slice(0, -1) + ': ' + [item.file, item.message].filter(Boolean).join(' '));
    }
  }
  if ('records' in report) {
    const { records } = report;
    if (records.configFile) console.log('Config: ' + records.configFile);
    const nonDefaultLimits = (Object.keys(DEFAULT_ADVISE_LIMITS) as (keyof typeof DEFAULT_ADVISE_LIMITS)[])
      .some(key => records.limits[key] !== DEFAULT_ADVISE_LIMITS[key]);
    if (nonDefaultLimits) {
      const summary = Object.entries(records.limits).map(([key, value]) => `${key}=${value}`).join(', ');
      console.log('Limits: ' + summary);
    }
    for (const override of records.ruleOverrides) {
      const verb = override.severity === 'off' ? 'suppressed' : 'matched';
      console.log(
        `override: ${override.code} -> ${override.severity} (${override.affectedCount} ${verb}) — ${override.reason}`,
      );
    }
    for (const item of records.findings) {
      const hint = item.hint ? ' (' + item.hint + ')' : '';
      const reason = item.overrideReason ? ' [override: ' + item.overrideReason + ']' : '';
      console.log(item.severity + ': ' + item.location + ' — ' + item.message + hint + reason);
    }
  }
}

function showDiff(report: ReturnType<typeof diffCommand>) {
  if (!('semantic' in report)) {
    process.stdout.write(report.sourcePatch);
    return;
  }
  for (const key of ['elements', 'relationships', 'views'] as const) {
    const { added, removed, modified } = report.semantic[key];
    console.log(key + ': +' + added.length + ' −' + removed.length + ' ~' + modified.length);
  }
  for (const [key, label] of [
    ['deploymentElements', 'deployment elements'], ['deploymentRelationships', 'deployment relationships'],
  ] as const) {
    const { added, removed, modified } = report.semantic[key];
    if (added.length || removed.length || modified.length) {
      console.log(label + ': +' + added.length + ' −' + removed.length + ' ~' + modified.length);
    }
  }
  console.log('Model source: ' + (report.sourceChanged ? 'changed' : 'unchanged'));
  for (const item of report.pendingDiffs) console.log('Pending native diff: ' + item.id);
  for (const hint of report.semantic.reviewHints) console.log('Review: ' + hint);
}

export async function runCli(argv: string[] = process.argv) {
  const json = argv.slice(2, argv.indexOf('--') === -1 ? undefined : argv.indexOf('--')).includes('--json');
  const program = new Command()
    .name('c4spec')
    .description('Work with LikeC4 architecture models and Git reviews')
    .version(pkg.version)
    .option('--repo <path>', 'project or Git root')
    .option('--model-dir <path>', 'model directory inside the project')
    .option('--project <id>', 'LikeC4 project ID for multi-project exports')
    .option('--json', 'emit a machine-readable result')
    .showHelpAfterError()
    .exitOverride();

  if (json) program.configureOutput({ writeErr: () => {} });

  program.command('init [directory]')
    .description('Scaffold a model and optionally install C4Spec skills')
    .option('--agent <ids...>', 'install skills for codex, opencode, and/or claude-code')
    .addOption(new Option('--profile <name>', 'diagram maintenance (basic) or model-first workflow (extended)')
      .choices(Object.keys(skillProfiles)).default('basic'))
    .option('--dry-run', 'show intended changes')
    .action(async (dir: string | undefined, _: unknown, command: Command) => {
      const { init } = await import('./commands.js');
      output(init(dir, command.optsWithGlobals<InitOptions>()), json, result => {
        const verb = result.modelAction === 'create' ? 'Create' : 'Keep';
        console.log((result.dryRun ? 'Would ' + verb.toLowerCase() : verb) +
          ' model in ' + result.modelDir + ' (' + result.root + ')');
        if (!result.agents.length) return;
        console.log('C4Spec profile ' + result.profile + ' for ' + result.agents.join(', '));
        if (result.skillsToInstall.length) {
          console.log((result.dryRun ? 'Would install ' : 'Installed ') + result.skillsToInstall.join(', '));
        } else console.log('All selected C4Spec skills are present');
      });
    });
  program.command('doctor')
    .description('Check tool versions, installed skills and model discovery')
    .action(async (_: unknown, command: Command) => {
      const { doctor } = await import('./commands.js');
      output(doctor(command.optsWithGlobals<ModelOptions>()), json, result => {
        console.log('C4Spec ' + result.versions.c4spec + ' / validated LikeC4 ' + result.versions.likec4);
        for (const check of result.checks) console.log((check.ok ? 'OK ' : 'FAIL ') + check.name + ' — ' + check.detail);
        const { entries, lockIssue, lockDetail } = result.skills;
        const revisions = new Set(entries.map(skill => skill.revision ?? 'no recorded commit'));
        console.log('C4Spec skills — ' + ([...revisions].join(', ') || 'no project skills found'));
        if (lockIssue) console.log('Review skills lock — ' + lockIssue);
        else if (lockDetail) console.log('Skills lock — ' + lockDetail);
        const describe = skillNotes(lockIssue);
        for (const skill of entries.filter(entry => entry.state !== 'tracked')) {
          console.log('Review ' + skill.path + ' — ' + describe(skill));
        }
      });
    });
  program.command('update')
    .description('Update installed project skills to the running CLI bundle')
    .option('--dry-run', 'preview file changes and report installation drift without writing')
    .addOption(new Option('--force', 'also replace skills that have, or may have, local edits').conflicts('dryRun'))
    .action(async (_: unknown, command: Command) => {
      const { previewSkillUpdate, updateSkills } = await import('./skills.js');
      const args = command.optsWithGlobals<ModelOptions & { dryRun?: boolean; force?: boolean }>();
      if (!args.dryRun) {
        output(updateSkills(args.repo, args.force), json, result => {
          if (!result.updated.length) {
            console.log('C4Spec ' + result.target.c4spec + ' skills are already up to date');
            return;
          }
          console.log('Updated to C4Spec ' + result.target.c4spec + ' skills: ' + result.updated.join(', '));
          for (const skill of result.skills) {
            for (const change of skill.changes) console.log('  ' + change.action + ' ' + change.path);
          }
        });
        return;
      }
      output(previewSkillUpdate(args.repo), json, result => {
        console.log('Preview C4Spec ' + result.target.c4spec + ' skills / LikeC4 ' + result.target.likec4);
        if (result.lockIssue) console.log('Review skills lock — ' + result.lockIssue);
        else if (result.lockDetail) console.log('Skills lock — ' + result.lockDetail);
        if (!result.skills.length) console.log('No C4Spec project skills found');
        const describe = skillNotes(result.lockIssue);
        for (const skill of result.skills) {
          console.log(skill.path + ' — ' + describe(skill));
          for (const change of skill.changes) console.log('  ' + change.action + ' ' + change.path);
        }
      });
    });
  program.command('validate')
    .description('Compile the model and check architectural structure and optional records')
    .option('--change <file>', 'existing change record relative to the project')
    .option('--constraints-file <file>', 'existing durable constraint register')
    .option('--config <file>', 'project config file relative to the project (defaults to .c4spec.json)')
    .option('--view-warning <n>', 'maximum nodes per view before large_view warning (default 12)', parsePositiveInt('--view-warning'))
    .option('--max-dynamic-steps <n>', 'maximum steps per dynamic view before complex_dynamic_view warning (default 15)', parsePositiveInt('--max-dynamic-steps'))
    .option('--max-label-words <n>', 'maximum words per label before verbose_label warning (default 10)', parsePositiveInt('--max-label-words'))
    .option('--max-project-dynamic-steps <n>', 'maximum total dynamic steps across the project before high_total_dynamic_steps warning (default 150)', parsePositiveInt('--max-project-dynamic-steps'))
    .addOption(new Option('--phase <phase>', 'record validation phase').choices(['proposal', 'completion']).default('proposal'))
    .addOption(new Option('--compile-only', 'only run the pinned LikeC4 compiler')
      .conflicts(['change', 'constraintsFile', 'config', 'viewWarning', 'maxDynamicSteps', 'maxLabelWords', 'maxProjectDynamicSteps']))
    .action(async (_: unknown, command: Command) => {
      const { validate } = await import('./commands.js');
      output(await validate(command.optsWithGlobals<ValidateOptions>()), json, showValidation);
    });
  program.command('diff')
    .description('Compare committed source and computed models from the Git merge base')
    .requiredOption('--base <ref>', 'Git base ref')
    .option('--head <ref>', 'Git head ref', 'HEAD')
    .option('--source', 'emit only the Git source patch')
    .action(async (_: unknown, command: Command) => {
      const { diffCommand } = await import('./review.js');
      output(diffCommand(command.optsWithGlobals<DiffOptions>()), json, showDiff);
    });
  program.command('review')
    .description('Build a review bundle or verify a native proposal or its applied result')
    .option('--base <ref>', 'Git base ref')
    .option('--out <dir>', 'new output directory outside the Git repository')
    .option('--diff <name>', 'expected pending native diff name')
    .addOption(new Option('--check-proposal <file>', 'verify HEAD and the reviewed proposal sources')
      .conflicts(['base', 'out', 'diff', 'checkApplied']))
    .addOption(new Option('--check-applied <file>', 'verify the committed result against the native review')
      .conflicts(['base', 'out', 'diff', 'checkProposal']))
    .action(async (_: unknown, command: Command) => {
      const { reviewCommand, verifyReview } = await import('./review.js');
      const args = command.optsWithGlobals<ReviewOptions>();
      const check = args.checkApplied !== undefined || args.checkProposal !== undefined;
      output(check ? verifyReview(args, args.checkApplied !== undefined) : reviewCommand(args), json, result => {
        if ('mode' in result) console.log('Verified ' + result.mode + ' model at ' + result.commit);
        else {
          console.log('Review packet ' + result.review);
          console.log('LikeC4 viewer ' + result.viewer);
        }
      });
    });
  program.command('pr-diff')
    .description('Generate visual Mermaid PR diagram diffs, summary comment, and PNG render inputs')
    .requiredOption('--base <ref>', 'Git base ref or commit SHA')
    .option('--head <ref>', 'Git head ref or commit SHA', 'HEAD')
    .requiredOption('--out <dir>', 'output directory for comment.md, context.md, model-changes.md, metadata.json, and diagram inputs')
    .option('--model-dirs <paths...>', 'one or more repository-relative model directories')
    .option('--github-repo <owner/repo>', 'GitHub repository slug for artifact links and metadata', parseGitHubRepo)
    .option('--pr <number>', 'pull request number for publish metadata', parsePositiveInt('--pr'))
    .option('--run-id <number>', 'GitHub Actions run ID for artifact links and metadata', parsePositiveInt('--run-id'))
    .option('--max-bytes <bytes>', 'maximum UTF-8 byte length for comment.md', parsePositiveInt('--max-bytes'))
    .option('--collapsible', 'wrap inline diagrams in collapsible details blocks')
    .action(async (_: unknown, command: Command) => {
      const { prDiffCommand } = await import('./pr-diff.js');
      const raw = command.optsWithGlobals<Omit<PrDiffOptions, 'modelDir'> & { modelDir?: string; modelDirs?: string[] }>();
      const dirs = raw.modelDirs?.length ? raw.modelDirs : raw.modelDir ? [raw.modelDir] : undefined;
      output(prDiffCommand({ ...raw, modelDir: dirs }), json, result => {
        if (!result.totalViews) {
          console.log('No visible LikeC4 diagram changes.');
          if (result.hasContext && !result.modelChanges) console.log('context.md shows where the change sits in the current architecture.');
        } else {
          console.log(
            `Changed views: +${result.counts.added} ~${result.counts.modified} −${result.counts.removed} ` +
            `(${result.inlineViews}/${result.totalViews} inline, ${result.commentBytes} bytes)`,
          );
        }
        if (result.modelChanges) {
          console.log(`Model changes that no diagram shows: ${result.modelChanges} (see model-changes.md)`);
        }
        console.log('Output: ' + result.outDir);
      });
    });
  program.command('version')
    .description('Show C4Spec, LikeC4 and Node versions')
    .action(async () => {
      const { version } = await import('./commands.js');
      output(version(), json, result => console.log('C4Spec ' + result.c4spec + ' / LikeC4 ' + result.likec4 + ' / Node ' + result.node));
    });

  try {
    await program.parseAsync(argv);
  } catch (error) {
    if (error instanceof CommanderError && error.exitCode === 0) return;
    if (json) {
      console.log(JSON.stringify({ valid: false, error: errorMessage(error) }));
    } else if (!(error instanceof CommanderError)) {
      console.error('c4spec: ' + errorMessage(error));
    }
    process.exitCode = error instanceof CommanderError || error instanceof InputError ? 2 : 1;
  }
}
