---
name: c4spec-maintain
description: Review or update current-state C4 models and LikeC4 views when the user asks for diagram maintenance.
license: Apache-2.0
---

# Maintain C4 diagrams

Use this skill when the user asks for diagram work, for example “Check whether
the payments view still matches the code” or “Update the container diagram
after the queue migration.” Read the sibling `c4spec` skill's shared contract,
C4 governance and relevant LikeC4 references. Follow the project's instructions,
model layout and compiler pin. Its existing development workflow owns
proposals, requirements and implementation.

## Inspect the model and evidence

- For routine review or incremental updates (default), identify the view's
  audience, question and system boundary, inspect its selectors and underlying
  graph, and compare with code, contracts, config and available runtime
  evidence at the documented revision (including implemented changes on the
  current branch). Treat plans, old comments and ambiguous source as leads.
- For a review-only request, report findings and affected views/IDs without
  editing. If the model already tells the right story, report that no edit is
  needed.
- **Documenting a repository or system for the first time?** Load
  [references/initial-modeling.md](references/initial-modeling.md) before
  authoring views so you agree depth upfront, build an evidence inventory,
  report an ephemeral coverage table in chat and cover main use cases,
  background work and entry points instead of applying minimal incremental
  defaults.

## Author clean, navigable models

- Use context and container views by default for incremental updates; add
  component, dynamic or deployment views when they answer a concrete question.
- Edit existing view selectors when the underlying graph is accurate; update
  the canonical graph when architecture facts changed. Preserve stable element
  and view IDs where identity survives (including when moving views into
  `views 'Folder' { ... }` blocks).
- Edit current-state LikeC4 sources directly in Git; leave pending native
  proposals and OpenSpec artifacts to the project's development workflow. Keep
  speculative future architecture out of the current model.
- In dynamic views, use only logical `model` participants that can perform the
  action (never config records), write plain verb–object labels, and tag
  essential ingress/auth-proxy/sidecar hops `#infrastructure` so structural
  L1/L2/L3 views can exclude them cleanly (`exclude * where tag is #infrastructure`).
- Review **navigation and notation** as well as content: organize views with
  `views 'Folder' { ... }`, `order`, and `navigateTo`, verify drill-down from
  overview to detail, narrow crowded overviews, set `notation` on custom kinds,
  and keep a concise notation key in one orienting `README` when sharing static
  exports.
- Enforce **one owner per fact**: do not create parallel Markdown guides or
  hand-maintained requirement-to-view traceability matrices; report
  spec/code/manifest discrepancies to the user as findings rather than parking
  notes in architecture docs; omit any security/isolation claim that lacks
  revision-checked evidence (RBAC, policy, mounts).

## Check and present the result

- Run the canonical model check with the C4Spec CLI:
  `c4spec validate --model-dir <path>` (or `npx --yes @slowickip/c4spec@latest validate --model-dir <path>`,
  or your project's pinned `@slowickip/c4spec@<version>`), which runs both pinned LikeC4
  compilation and C4Spec's advisory checks without Python. In a skills-only
  setup without the CLI, run the project's pinned `likec4 validate <path>`
  (compile-only). Pass `--project <project-id>` when selecting among multiple
  LikeC4 projects (use the LikeC4 project ID, not the directory name).
- Preview affected views, including views that reuse edited graph facts. Read
  the Git source diff to check selectors and confirm the scope. For committed
  changes, use `c4spec diff --base <base-ref>` when available.
- Report the affected views, evidence, checks run and open questions. If the
  project has the C4Spec GitHub Actions workflow installed, it compares the
  rendered diagrams from the committed PR revisions and presents changes
  independently of how the model edit was authored.
