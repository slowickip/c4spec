# Using C4Spec in an existing project

Keep the project's existing LikeC4 model, code, tests and directory layout.
Use a feature branch and pin the compiler. C4Spec uses **1.62.0** for native
proposals and tests direct model edits on **1.60.0**.

## Install

Follow the [CLI installation instructions](../README.md#install-and-try-the-cli).
In a project with an existing model, run `c4spec doctor` to check model
discovery and `c4spec validate` to compile it.

Use `c4spec init --agent codex opencode claude-code --dry-run` to preview the
starter model and the default `basic` profile (pass whichever agents you use:
`codex`, `opencode`, and/or `claude-code`). Omit `--dry-run` to install the
shared modeling and diagram maintenance skills. Both `codex` and `opencode`
share the `.agents/skills` discovery path, so combining them installs and
inventories each skill once. Choose `--profile extended` to include the
model-first workflow skills. Run the extended command later with the same
agents to add missing skills while preserving existing files. Both profiles
preserve an existing LikeC4 model. Run `c4spec init` without `--agent` to set
up only the model.

Use `--repo /path/to/project` to run from another directory. By default the CLI
recognizes `architecture/`, `docs/architecture/`, a root-level model, or a
single directory containing LikeC4 sources. Pass `--model-dir` for a custom or
ambiguous layout and `--project <project-id>` (the LikeC4 project ID, distinct
from the directory name) when a repository contains multiple real LikeC4
projects. When an unfiltered export contains one configured named project plus
an empty synthetic `default` stub, C4Spec ignores the empty stub automatically.

For the basic profile (`c4spec` + `c4spec-maintain`), always run the
repository's pinned C4Spec CLI first (from CI, `package.json`/lockfile, or a
tool manifest) and report the observed C4Spec and LikeC4 versions
(`c4spec version`) rather than silently falling back to a different global
binary. When no pin exists yet, pick an explicit version—noting that `alpha`
tracks current prereleases and npm `latest` can be older—and pin that exact
version in CI:

```bash
# Preferred: run the repository's pinned version
npx --yes @slowickip/c4spec@<version> validate
# Or, when the matching version is installed locally/globally:
c4spec validate
# Without an existing pin, inspect/pick from the current alpha channel:
npx --yes @slowickip/c4spec@alpha version
```

It compiles with the CLI's bundled LikeC4 compiler, runs C4Spec's advisory
checks, and requires Node.js `^22.24.0 || ^24.0.0 || ^26.0.0` with no Python
dependency. Exit codes are `0` (valid; advisories may still be reported as
warnings), `1` (compiler or record validation failure), and `2` (invalid CLI
arguments, missing model, or tooling error). Skills-only installs that run
`likec4 validate` directly perform compilation only and skip C4Spec's advisory
checks. The legacy Python helper (`scripts/check.py`) is deprecated for new
rules and kept only for backward compatibility; its `--help` and `--model-json`
paths run on stdlib Python without `jsonschema`, while `--change` /
`--constraints-file` require `jsonschema` (exiting `2` if absent).

The shared skill bundles C4Spec-maintained DSL/CLI instructions in
`references/likec4/README.md`; install no separate upstream DSL skill. The
validated compiler is **exactly 1.62.0**, not an open-ended minimum. Follow the
bundled upgrade procedure before declaring another release compatible.

Check the installed files and `skills-lock.json`. With one agent, skills may
live directly in its own folder. The CLI also works independently of installed
skills. See [distribution](skill-distribution.md) for other agents and
skills-only installs.

### Validation limits, CI gates, and rule overrides

Teams that gate CI on zero advisory warnings should check both validity and
warning count without hand-written per-code `jq` filters:

```bash
c4spec validate --json | jq -e '.valid and .records.warnings == 0'
```

Defaults stay unchanged when nothing is configured. Four advisory thresholds
can be tuned per project in `.c4spec.json` or overridden per invocation with
CLI flags:

| Advisory code | Default | `.c4spec.json` key (`validate.limits`) | CLI flag |
| --- | --- | --- | --- |
| `large_view` | `12` nodes | `viewWarning` | `--view-warning <n>` |
| `complex_dynamic_view` | `15` steps | `maxDynamicSteps` | `--max-dynamic-steps <n>` |
| `verbose_label` | `10` words | `maxLabelWords` | `--max-label-words <n>` |
| `high_total_dynamic_steps` | `150` steps | `maxProjectDynamicSteps` | `--max-project-dynamic-steps <n>` |

To raise a limit intentionally or downgrade/suppress an advisory rule without
editing CI scripts, commit a `.c4spec.json` in the model directory (for example
`architecture/.c4spec.json`) or at the repository root (or pass `--config <file>`).
Precedence is **CLI flags → `<model-dir>/.c4spec.json` → `<repo-root>/.c4spec.json` → defaults**.

```json
{
  "schemaVersion": 1,
  "validate": {
    "limits": {
      "maxProjectDynamicSteps": 500
    },
    "rules": {
      "high_total_dynamic_steps": {
        "severity": "info",
        "reason": "Order-processing model intentionally documents one sequence per stakeholder use case."
      }
    }
  }
}
```

- Every entry in `validate.rules` requires a non-empty `reason` string and
  accepts `severity` of `"warning"`, `"info"`, or `"off"`.
- Setting an advisory to `"info"` keeps the finding visible in
  `records.findings` (with `overrideReason`) while incrementing `records.infos`
  instead of `records.warnings`, so `.valid and .records.warnings == 0` stays
  green.
- Setting an advisory to `"off"` suppresses matching findings from
  `records.findings` and increments `records.suppressed`.
- Hard errors (`dangling_relation`, `dangling_deployment_relation`, record
  schema/integrity errors, and LikeC4 compiler errors) can **never** be
  overridden or suppressed; unknown keys or error codes in `.c4spec.json` exit
  with status `2`.
- `c4spec validate --json` always reports `records.limits`, `records.configFile`,
  and `records.ruleOverrides` (including each `reason` and `affectedCount`) so
  relaxed thresholds and suppressions remain auditable in review.

## Maintain current-state diagrams on demand

Install the [basic profile](skill-distribution.md#choose-an-installation-profile)
with `c4spec init --agent codex`.
Then ask for a specific review or edit. For example, “Use `c4spec-maintain` to
check whether the checkout diagram shows the payment fallback we shipped.”
If the diagram needs a correction, ask the agent to make a focused edit.
For an update that is already implemented on your PR branch, diagram edits can
go in the same PR.

The skill uses the existing C4 model and checks the evidence at the revision
it documents. It validates model edits with the project's compiler pin and
previews the affected views. The result is a normal Git patch to the model or
views. OpenSpec or the existing development process continues to own proposals,
requirements and implementation.

Use [direct Git comparison](#direct-git-comparison-and-behavioral-obligations)
to inspect the committed change. The optional PR workflow below can show
rendered changes directly in GitHub.

## Model ownership across repository boundaries

Each repository owns the architectural facts defined by its own source code or
manifests and must validate independently with **only its own files present**
(no shared parent checkout, copied internals, or synchronized releases). This
works directly in the basic profile without introducing a separate requirements
workflow.

- **Interface-only external stubs + ownership links:** In a consuming
  repository, model a neighboring system at the interface you actually call and
  add a LikeC4 `link` pointing to the owning repository or model for internals.
- **Application vs. deployment ownership:** When one repository owns an
  application and another owns its Kubernetes/IaC deployment, model what the
  application **supports** in the app repository and what is **deployed and
  enabled** in the deployment repository. Never infer live runtime behavior
  from either repository alone.

Synthetic two-repository example (each validates on its own with `c4spec validate`):

```likec4
// repo: reservation-app/architecture/model.c4 (owns application containers & supported APIs)
specification {
  element app { notation "Application" }
  element external { notation "External system" }
}
model {
  reservationApi = app 'Reservation API' {
    technology 'Python'
    description 'Exposes HTTP reservation endpoints and optional SMTP notifications.'
  }
  mailProvider = external 'Mail provider' {
    description 'External SMTP interface used when notifications are enabled.'
    link https://example.invalid/org/mail-platform 'Owning repository'
  }
  reservationApi -> mailProvider 'Sends confirmation emails when configured' 'SMTP'
}
views {
  view context {
    title 'L1 — Reservation API context'
    include *
  }
}
```

```likec4
// repo: library-deploy/architecture/model.c4 (owns live placement & enabled integrations)
specification {
  element app { notation "Deployed application" }
  element external { notation "Managed external service" }
  deploymentNode cluster { notation "Kubernetes cluster" }
  deploymentNode namespace { notation "Namespace" }
}
model {
  reservationApi = app 'Reservation API' {
    technology 'Python'
    description 'Deployed workload; internal design owned by reservation-app.'
    link https://example.invalid/org/reservation-app 'Owning application repository'
  }
  mailProvider = external 'Managed Mail Relay' {
    description 'Enabled in production cluster for outbound notifications.'
  }
  reservationApi -> mailProvider 'Sends production confirmation emails' 'SMTPS'
}
deployment {
  prod = cluster 'Production' {
    ns = namespace 'library' {
      api = instanceOf reservationApi
    }
  }
  externalServices = cluster 'Managed services' {
    relay = instanceOf mailProvider
  }
}
views {
  deployment view prodRuntime {
    title 'Production runtime placement'
    include prod.ns.api, externalServices.relay
  }
}
```

From either repository, a reader can see the shared interface, follow `link` to
the owning repository, and know where to propose an implementation change
(`reservation-app`), a deployment change (`library-deploy`), or an interface
change (both).

## GitHub PR diagram review

C4Spec provides two first-class ways to generate visual PR diagram diffs — with
**no C4Spec source checkout, no Python environment, and no copied renderer**:

1. **Reusable GitHub Actions workflow** (recommended for GitHub repositories)
2. **Direct CLI command** (`c4spec pr-diff`) for local previews or custom CI

Both work identically for direct model edits (`basic` profile) and native
proposals (`extended` profile). They compare committed models from the Git merge
base and PR head, render green additions / red dashed removals for supported
element views (falling back to Before / After for dynamic, deployment, or layout
changes), summarize counts (`+added · ~modified · −removed`, `Showing N of M`
inline), and always include the full set of diagrams in the downloadable
**c4spec-rendered-diagrams** artifact (even when large or first-model PRs exceed
GitHub's 60 KB comment limit).

The comment also lists model changes that no diagram shows, for example a
database that moves from PostgreSQL to DynamoDB, a changed deployment node, or a
relationship that every view leaves out. The full list is in the summary of the
workflow run.

When neither a diagram nor the model changes, the publisher posts a short
comment that says so, or updates its earlier comment.
If the pull request adds or edits a record in `c4spec/changes/`, that comment
also shows a current view with the elements in the record's `scope` marked ◆.
This is context, not a change of the model.

### Option 1: Reusable GitHub Actions workflow

Add one workflow file (for example `.github/workflows/c4spec-pr-diagrams.yml`)
to your repository and pin a reviewed C4Spec tag or commit SHA:

```yaml
name: LikeC4 PR diagram changes
on:
  pull_request:
    types: [opened, synchronize, reopened, edited]

permissions:
  contents: read

jobs:
  diagrams:
    uses: slowickip/c4spec/.github/workflows/pr-diagram-review.yml@<tag-or-commit-sha>
    with:
      c4spec_version: 'alpha' # pin an exact published version for reproducible CI
      # Optional: space- or newline-separated model directories (defaults to auto-detection)
      # model_dirs: architecture
      # Optional: LikeC4 project ID for multi-project exports
      # project: library
      # Set false on self-hosted runners without Chrome to skip PNG rendering
      render_pngs: true
      # Set false to post nothing when neither the diagrams nor the model changes
      comment_on_no_changes: true
    permissions:
      contents: read
      pull-requests: write
```

Security and runner notes:
- **Fork-safe read/write split:** The reusable workflow runs diagram comparison
  and rendering in a read-only `prepare` job (`contents: read`,
  `persist-credentials: false`), uploading the **c4spec-rendered-diagrams**
  artifact so fork PRs still get downloadable renders without write credentials.
  A separate `publish` job checks out **no PR code**, runs only on
  same-repository PRs, verifies PR/run/base/head/byte-count metadata, and
  updates or clears the single bot-owned comment without posting stale results.
- **Runner requirements:** `ubuntu-24.04` provides `google-chrome` out of the
  box for PNG rendering (`render_pngs: true`). On runners without Chrome, set
  `render_pngs: false` to still publish inline Mermaid comments and the
  Markdown/Mermaid artifact.

### Option 2: Direct CLI (`c4spec pr-diff`)

Run visual comparison locally or from any CI system:

```bash
c4spec pr-diff --base origin/main --head HEAD --out /tmp/c4spec-pr-diff
```

Pass `--model-dirs <dir1> <dir2>` for multiple model directories, `--project <id>`
for multi-project exports, `--github-repo owner/repo --pr <n> --run-id <id>` for
GitHub artifact links/metadata, and `--max-bytes <n>` (default `60000`) to test
comment budgeting. The command writes `comment.md`, `metadata.json`,
`model-changes.md` (when the model changes in ways that no diagram shows),
`context.md` (what the comment says when no diagram changes), and (when diagram
changes exist) `diagrams.md`, `diagram-names.txt`, and `diagram-*.mmd` into
`--out`.

Skill installation and `c4spec init` leave workflow setup to the repository.

## Develop changes from the model

Install the extended profile with
`c4spec init --agent codex --profile extended`. Use the following sections
when C4Spec owns the model-first design workflow.

### Choose the correct proposal representation

| Change | Representation |
| --- | --- |
| Add/remove an architectural element or directed relationship | Native named `diff` on 1.62.0 |
| Add tags, links or metadata to an existing element | Native extension, validated before listing |
| Change the title, description, summary or technology of an existing element | Direct source edit on the branch, preserving identity |
| Add/change a view | Direct source edit; review selectors and computed view membership |
| Behavior/configuration without architecture impact | Existing code/tests/contracts; zero model delta |

Run `likec4 validate` before `diff list`. For example, `diff list --json` can
succeed on a native extension that sets `technology`, even though validation
and apply reject that change. Edit the existing element directly to preserve
its identity.

### Native proposal and review

Commit a supported named `diff` in the canonical model. Pin the exact Git
merge-base and proposal SHA. Then:

```bash
c4spec review --model-dir architecture --diff CHANGE_NAME \
  --base origin/main --out /tmp/c4spec-review-unique-name
```

The CLI resolves the merge base and records both commit IDs. The output
directory must be new, with an existing parent outside the repository. The CLI:

1. Verifies that all model sources/config match the committed proposal.
2. Validates with pinned 1.62.0, lists diffs and checks a nonmutating dry-run.
3. Builds the official native viewer and applies only a scratch copy.
4. Saves the source patch, native impact, advisory semantic delta and expected
   applied source manifest.

Open `review-site/index.html`, choose a focused view and the named diff, then
inspect **As-is / Changes / To-be**, `source.patch` and `semantic-diff.json`.
Serve the directory locally if the browser cannot open the standalone HTML.
The review copies committed regular files under the selected model directory.
Use a dedicated model directory if the model needs local assets. With a model
at the repository root, only LikeC4 sources and configuration are copied.
Assets outside the selected directory need the project's compiler workflow.

Use one pending native diff per review packet. Resolve overlapping proposals
before review. LikeC4 can accept an overlap during dry-run and reject it on
apply. Obtain human authorization before implementing the reviewed change.

### Authorized apply and verification

```bash
c4spec review --check-proposal /tmp/c4spec-review-unique-name/review.json
# Implement and test the authorized code/config change as applicable.
npm exec --yes --package=likec4@1.62.0 -- likec4 diff apply CHANGE_NAME --dry-run architecture
npm exec --yes --package=likec4@1.62.0 -- likec4 diff apply CHANGE_NAME architecture
git diff -- architecture
# Inspect and commit ALL compiler-edited files; apply can use another owning file.
c4spec review --check-applied /tmp/c4spec-review-unique-name/review.json
```

The last check requires a committed descendant whose model bytes exactly match
the reviewed scratch result. Source or proposal-SHA drift requires renewed
review; overlapping diffs are not bypassed. Run the project's real tests and
model/evidence checks separately. The packet never claims tests executed,
runtime conformance or authenticated human approval. Use the same tool to
produce and verify a packet. Packets created by `native_review.py` use its own check commands.

## Direct Git comparison and behavioral obligations

Validate the working model, then compare the committed model:

```bash
c4spec validate
c4spec diff --base origin/main --json
c4spec diff --base origin/main --source
```

For an HTML review bundle with both commit viewers, run
`c4spec review --base origin/main --out /tmp/c4spec-direct-review`.
For committed model directory moves, use `c4spec diff --base origin/main --model-dir .`
to compare both paths.
Inspect the raw patch too because computed exports can omit some source
selectors. A new view with zero element or relationship changes is still a
real view change. For a project pinned to 1.60.0, export both revisions with
that compiler and compare them with the shared skill’s `scripts/diff.py`.

No change JSON is required for model-only checks. If the project has a compact
record for obligations absent from tests/contracts, pass `--change <path>` and
check both `--phase proposal` and `--phase completion`; add an existing durable
register with `--constraints-file <path>`. Planned/absent evidence must keep
completion failing. File existence does not establish passing tests.

Use the Git commit IDs and raw source patch to identify what was reviewed.
The CLI reports structural verification independently from consumer tests.
Validation failures use exit status 1 and invalid command input uses status 2.

## Finish

Prepare one normal PR with model/code changes, actual commands/results,
focused visuals and unresolved decisions. Keep generated JSON/HTML/PNG/Markdown
out of Git. Retain lasting rationale in PR/Git history because native apply
removes the diff description. Human merge advances the canonical state.
