# Changelog

## 0.1.0-alpha.10

### Patch Changes

- [#68](https://github.com/slowickip/c4spec/pull/68) [`547f22d`](https://github.com/slowickip/c4spec/commit/547f22db541eaf9c598fd2489bf71c054d7d6e0f) Thanks [@slowickip](https://github.com/slowickip)! - `c4spec diff` and the skill's `diff.py` report added, removed and changed deployment nodes and instances as `deploymentElements`. They used to report no model change when only a deployment node changed. Fingerprints from earlier versions no longer match, because they now cover these nodes.

- [#67](https://github.com/slowickip/c4spec/pull/67) [`c415700`](https://github.com/slowickip/c4spec/commit/c415700e5377ec3adf62dd6e486a5324103e0862) Thanks [@slowickip](https://github.com/slowickip)! - Show model changes that no diagram shows in the pull request comment:
  
  - `c4spec pr-diff` lists changed technologies, descriptions, deployment nodes and relationships that the diagrams leave out. It writes the full list to `model-changes.md` and the count to `modelChanges` in `metadata.json`.
  - The reusable `pr-diagram-review.yml` workflow titles the comment "The LikeC4 model changed, but no diagram shows it" in that case. It posts this comment even when `comment_on_no_changes` is `false`.

- [#64](https://github.com/slowickip/c4spec/pull/64) [`753cd1a`](https://github.com/slowickip/c4spec/commit/753cd1ad88e3e4480938f8a421730c7e98bbe951) Thanks [@slowickip](https://github.com/slowickip)! - Keep one diagram diff renderer, `c4spec pr-diff`:
  
  - The package no longer ships `scripts/pr_model_diff.py`, its overlay module, or the workflow that ran them. Use the reusable `pr-diagram-review.yml` workflow or `c4spec pr-diff`.
  - The shared skill no longer ships `render_review.py`. It rejected every report from the current `diff.py`. Use `c4spec review` for a review packet.

- [#61](https://github.com/slowickip/c4spec/pull/61) [`021b86f`](https://github.com/slowickip/c4spec/commit/021b86ff4483e41cee454fc9958a9612cfb2928b) Thanks [@slowickip](https://github.com/slowickip)! - Fix upgrades and flag checks:
  
  - `c4spec update` now updates the installed skills to the running CLI's bundle. `--dry-run` still previews. It stops without changing anything if a skill may contain local edits; `--force` replaces those too.
  - `c4spec doctor` recommends `c4spec update --force` for version 1 lock files. The `c4spec init` command it recommended before left the installed skills unchanged.
  - `c4spec pr-diff` rejects invalid `--max-bytes`, `--pr`, `--run-id` and `--github-repo` values. An invalid `--max-bytes` used to drop every inline diagram. It also fails if none of the `--model-dirs` contains a model, instead of reporting no changes.

## 0.1.0-alpha.9

### Patch Changes

- [#58](https://github.com/slowickip/c4spec/pull/58) [`ee9efcd`](https://github.com/slowickip/c4spec/commit/ee9efcdc6bde486bfc0101f554e9a5a9985763c8) Thanks [@slowickip](https://github.com/slowickip)! - Upgrade bundled LikeC4 to `1.62.0` and `skills` to `1.12.2`, and require Node.js `22.24.0` or later in the 22.x line, which LikeC4 1.62.0 needs. Update the bundled guidance for LikeC4 1.62.0: what `extend` can set inside and outside a `diff`, view navigation, filtered relationship predicates, and `with` overrides and ranks in deployment views ([#49](https://github.com/slowickip/c4spec/issues/49)). The reusable PR diagram review workflow now installs the `alpha` version by default, because `latest` still points to a release without `pr-diff`.

- [#59](https://github.com/slowickip/c4spec/pull/59) [`fb2feaa`](https://github.com/slowickip/c4spec/commit/fb2feaae9c46ee9d4b1a9e3a8d946399d6664467) Thanks [@slowickip](https://github.com/slowickip)! - Post a short comment when a pull request changes no LikeC4 diagram, so reviewers can tell that the diagram review ran ([#57](https://github.com/slowickip/c4spec/issues/57)). If the pull request adds or edits a record in `c4spec/changes/`, the comment also shows a current view with the elements in its scope marked, and `c4spec pr-diff` writes that view to `context.md`. Set `comment_on_no_changes: false` in the reusable workflow to post nothing instead.

- [#58](https://github.com/slowickip/c4spec/pull/58) [`32ad65c`](https://github.com/slowickip/c4spec/commit/32ad65c8efa3ea9f9772fb2bbba151f274ec081b) Thanks [@slowickip](https://github.com/slowickip)! - Require Python 3.11.4 or later for PR diagram diff archive extraction and report a clear error instead of a traceback on older Python versions.

## 0.1.0-alpha.8

### Patch Changes

- [#43](https://github.com/slowickip/c4spec/pull/43) [`f85160e`](https://github.com/slowickip/c4spec/commit/f85160ecaf78a1e8daa91b09eb55c6f7702310d3) Thanks [@slowickip](https://github.com/slowickip)! - Upgrade bundled LikeC4 to `1.61.1` and `skills` to `1.10.1`, prioritize consumer CLI pins and clarify `latest` vs `alpha` dist-tags ([#35](https://github.com/slowickip/c4spec/issues/35)), document browser-reachable repository evidence links for the LikeC4 viewer ([#36](https://github.com/slowickip/c4spec/issues/36)), add a whole-model simplification route to `c4spec-maintain` ([#37](https://github.com/slowickip/c4spec/issues/37)), and correct PNG `--notation`/`--description` legend guidance with a reader-level visual check ([#39](https://github.com/slowickip/c4spec/issues/39)).

- [#44](https://github.com/slowickip/c4spec/pull/44) [`04c8e7a`](https://github.com/slowickip/c4spec/commit/04c8e7ac41c084c0b22cbc2d15c794986bb15492) Thanks [@slowickip](https://github.com/slowickip)! - Add non-fatal `stale_landing_page_view` advisory to `c4spec validate` to catch unmatched `landingPage.include` view IDs and `#tag` selectors, and clarify card selection vs. LikeC4 `1.61.1` display order in `configuration.md` and `c4spec-maintain` ([#38](https://github.com/slowickip/c4spec/issues/38)).

- [#46](https://github.com/slowickip/c4spec/pull/46) [`c82666e`](https://github.com/slowickip/c4spec/commit/c82666ecfa2e68ffabdf026b7dfff5da4f739c01) Thanks [@slowickip](https://github.com/slowickip)! - Improve `c4spec pr-diff` modified-view explanations ([#40](https://github.com/slowickip/c4spec/issues/40)): keep visual overlay marks when a view's title changes with unchanged layout, identify title/layout-only edits explicitly as presentation-only, and add compact `+` / `−` / `~` textual deltas above Before/After fallbacks for element, dynamic sequence (LCS-diffed so renumbered steps are not marked changed), and deployment views (reporting unambiguous instance moves and using remove/add when ambiguous), with inline truncation linked to the full artifact delta.

## 0.1.0-alpha.7

### Patch Changes

- [#29](https://github.com/slowickip/c4spec/pull/29) [`bf89faf`](https://github.com/slowickip/c4spec/commit/bf89fafc5bd2b14e6d7bdd22afe10934443ab71c) Thanks [@slowickip](https://github.com/slowickip)! - Make `c4spec validate` advisory thresholds configurable via `.c4spec.json` and CLI flags (`--config`, `--view-warning`, `--max-dynamic-steps`, `--max-label-words`, `--max-project-dynamic-steps`), add per-code advisory severity overrides (`warning`/`info`/`off`) with required review reasons, and report effective limits and active overrides in JSON and human output.

## 0.1.0-alpha.6

### Patch Changes

- [#25](https://github.com/slowickip/c4spec/pull/25) [`673b8e2`](https://github.com/slowickip/c4spec/commit/673b8e2662a4a44342abe48d3eadb93588c5f365) Thanks [@slowickip](https://github.com/slowickip)! - Upgrade `c4spec validate` with kind-aware C4 advisories (custom software kinds, `#behavior` exemptions, accurate `implementation_detail` identifier matching, deployment relationship checks, `specification` notation checks, `#infrastructure` in L1/L2/L3 checks, L1→L2 continuity, static visibility, picker prefix duplication, dynamic complexity/label length advisories) and AST-level no-op `include`/`exclude` predicate detection with deployment ancestor hints.

- [#27](https://github.com/slowickip/c4spec/pull/27) [`24fb536`](https://github.com/slowickip/c4spec/commit/24fb536d82c37a23eefbf272bd8d6a083fa8ea94) Thanks [@slowickip](https://github.com/slowickip)! - Add first-class `c4spec pr-diff` CLI visual diagram comparison and a versioned reusable GitHub Actions workflow (`.github/workflows/pr-diagram-review.yml`) with deterministic large-PR summaries, view prioritization, UTF-8 byte budgeting, and read-only/write-only fork PR isolation.

## 0.1.0-alpha.5

### Patch Changes

- [#20](https://github.com/slowickip/c4spec/pull/20) [`3596813`](https://github.com/slowickip/c4spec/commit/3596813eb1409a5c11103a5b6f5df85a68b37f8b) Thanks [@slowickip](https://github.com/slowickip)! - Consolidate validation on the TypeScript CLI (auto-ignoring empty synthetic `default` LikeC4 projects and lazy-importing `jsonschema` in legacy `check.py`), resolve deployment-only relationships in `diff` and `review`, and add OpenCode support and legacy v1 `skills-lock.json` handling.

- [#24](https://github.com/slowickip/c4spec/pull/24) [`5278dad`](https://github.com/slowickip/c4spec/commit/5278dada6fc193663de4e60addf617c57a66c053) Thanks [@slowickip](https://github.com/slowickip)! - Expand `c4spec-maintain`, C4 governance, and bundled LikeC4 references for whole-repository modeling (evidence inventory and coverage rule, folder/navigation/legend guidance, `#behavior` lifecycles, `#infrastructure` hops in sequences, deployment ancestor-predicate rules, anti-drift governance discipline, and cross-repository ownership), and fix the reversed return arrow in `views.md`.

## 0.1.0-alpha.4

### Patch Changes

- [#3](https://github.com/slowickip/c4spec/pull/3) [`17dbc70`](https://github.com/slowickip/c4spec/commit/17dbc7033a7b677b6cd4bbf73216bfc2394b960f) Thanks [@slowickip](https://github.com/slowickip)! - Document npm installation and normalize the repository URL for published package metadata.

## 0.1.0-alpha.3

- Build direct and native review packets on Node.js 22, 24 and 26.
- Download diagram changes from GitHub Actions for pull requests from forks.
  Same-repository pull requests also show the visual comment.
- Build an installable CLI tarball with `npm pack`. It includes the consumer
  guide, reference workflow and license notices.
- Use the default basic profile for diagram maintenance. Install the
  experimental model-first workflow with the extended profile.
