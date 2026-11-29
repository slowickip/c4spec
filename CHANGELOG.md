# Changelog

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
