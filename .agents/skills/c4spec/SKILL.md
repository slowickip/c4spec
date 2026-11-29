---
name: c4spec
description: Shared C4Spec guidance for modeling, validating and reviewing C4 architecture in LikeC4 and Git.
license: Apache-2.0
---

# C4Spec shared contract

When contributing to C4Spec itself, follow the repository’s `CONTRIBUTING.md`.

Read `references/c4-governance.md` beside this skill and inspect the consuming
project's `AGENTS.md`, instructions and existing architecture.

**LikeC4 owns architectural structure**. Use only its native `.c4` model
as an authored architecture source. Views are projections, not independent
model definitions. Keep stable element and view IDs where identity survives,
and keep existing project specifications in their own workflow.

## Maintain and review the model

On an explicit request to inspect or update current-state diagrams, use
`c4spec-maintain`. Review against repository evidence and make focused Git
edits when requested. The project's delivery process owns its specifications
and implementation. Use `c4spec validate` for model checks and `c4spec diff`
for committed edits. Preview the affected views in LikeC4 and inspect the Git
patch, including selectors the computed comparison may omit. Configured
GitHub PR diagram review shows visible render changes.

## LikeC4 compatibility and bundled guidance

**Validated LikeC4 version: 1.61.0.** Newer releases are unverified until
C4Spec runs compatibility checks and updates its owned skills/scripts for the
candidate feature set. Do not infer compatibility from a version range or
silently upgrade a consumer. The 1.60.0 example covers direct model edits.
Use 1.61.0 for native proposals.

Read [the bundled LikeC4 guide](references/likec4/README.md) before authoring
models or running the CLI, then load its relevant topic references. C4Spec
maintains this DSL/CLI guidance and its upgrade procedure as part of this
shared skill. No separate upstream skill installation or live prompt is needed.

## Model checks

The `@slowickip/c4spec` CLI is the canonical validator and requires no Python:
run `npx --yes @slowickip/c4spec@0.1.0-alpha.4 validate` (or the project's
pinned `c4spec` binary) to compile with the pinned LikeC4 compiler and run
C4Spec's advisory checks. For a skills-only install without the CLI, run the
project's pinned `likec4 validate` (compile-only; no C4Spec advisory checks).
Legacy Python helpers and JSON schemas remain bundled under `scripts/` and
`schemas/` for backward compatibility and LikeC4 1.60.0 record checks, but new
advisory rules live only in the CLI. Compilation validates model syntax and
references. Source evidence and executed tests establish separate facts about
the implementation.

## Provenance

The bundled LikeC4 guidance includes its source revision and MIT license in
`references/likec4/`. See `docs/upstream-reuse.md` in the tool repository for
the distribution's third-party source and license records.
