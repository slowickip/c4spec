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

## Choose the mode: incremental update vs. whole-system modeling

### Mode A — Review or update existing diagrams (default)

- Identify the view's audience, question and system boundary. Inspect its
  selectors and the underlying elements and relationships they project.
- Use context and container views by default. Add a component, dynamic or
  deployment view only when it answers a concrete question at that scope.
- Check relevant code, contracts, configuration and available runtime evidence
  at the revision being documented (including implemented changes on the
  current branch). Treat plans, old comments and ambiguous source as leads.
- For a review-only request, report findings and affected views/IDs without
  editing. If the model already tells the right story, report that no edit is
  needed.

### Mode B — Document a system for the first time (whole repository)

When asked to model a repository or system from scratch, do **not** silently
apply the minimal incremental default:

1. **Agree scope, audience and depth upfront.** Clarify the system boundary,
   intended readers and whether the user wants a high-level overview or full
   coverage. Work alongside existing requirements by linking views to owning
   specs without forcing a migration or one diagram per assertion.
2. **Build an evidence inventory first.** Inspect code, IaC/manifests and
   config to list: deployables, entry points (ingress hosts/paths, scheduled
   jobs, CLIs, webhook/chat handlers), background loops (startup migrations,
   retention/cleanup, key rotation), init containers/sidecars/persistent state,
   external integrations, and workload identities/RBAC.
3. **Apply the coverage rule (report in chat, do not commit).** Account for
   every inventory item as **modeled**, **deliberately omitted (with reason)**,
   or **delegated to its owning repository**. Report this coverage table to the
   user; never commit it as a hand-maintained file.
4. **Author views from context inward.** Start with L1 context, zoom into L2
   containers (accounting across container views for every external person and
   system introduced in L1), then add L3 component, deployment, lifecycle
   (`#behavior`) and dynamic sequence views for each primary use case or
   operator procedure—including meaningful `alt`/`opt`/failure/approval
   branches. When replacing existing diagrams, confirm supported relationships
   survive and explain discrepancies.

## Author clean, navigable models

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
