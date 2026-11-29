In this repo we follow C4Spec-first development. Follow the C4Spec skills under `.agents/skills/` for every change in this repository:

1. **Inspect `architecture/c4spec.c4` first** (`c4spec-explore` / `c4spec-propose`) before editing code or docs.
2. **Classify architectural impact:**
   - For topology/boundary changes (new/removed containers, systems, or relationships), propose a named native LikeC4 `diff` in `architecture/c4spec.c4`, review it (`c4spec review`), and apply only after approval.
   - For element property or view updates, edit `architecture/c4spec.c4` directly and inspect `c4spec diff --base origin/main`.
   - For behavior/doc/tooling changes with no C4 topology impact, leave `architecture/c4spec.c4` untouched, explicitly declare **zero C4 delta**, and add or update a change record under `c4spec/changes/` (plus `c4spec/constraints.json` for new persistent behavioral obligations).
3. **Verify before opening a PR (`c4spec-verify` / `c4spec-finish`):**
   - Run `node bin/c4spec.js validate --model-dir architecture` (with `--change` and `--constraints-file` when applicable, `--phase completion`), `node bin/c4spec.js diff --base origin/main --model-dir architecture`, and the real TypeScript and Python test suites.
   - Summarize model delta, checks executed, and any open questions in the PR description.
