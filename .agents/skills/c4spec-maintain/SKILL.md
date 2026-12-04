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
- **Reviewing or simplifying an existing model as a whole (coverage, overlap,
  and readability)?** Load
  [references/model-revision.md](references/model-revision.md) before cutting
  or merging views so you preserve real behavior (rejection, recovery,
  cancellation), pick one owning view per consequential decision at a given
  level of detail, and keep stable view IDs where the reader's question survives.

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
  `views 'Folder' { ... }`, `order`, and `navigateTo`, check the site's actual
  landing page (`/`) in a fresh preview so curated cards and their display
  order match intended entry points, verify drill-down from overview to detail,
  narrow crowded overviews, set `notation` on custom kinds,
  export standalone PNGs with `--notation` (and `--description` when helpful),
  and keep a concise notation key in one orienting `README` when sharing
  Mermaid or unannotated exports. Use browser-reachable URLs for `link`
  properties (commit permalinks, branch URLs, or published/served docs—not bare
  relative filesystem paths that break in the web viewer).
- Enforce **one owner per fact**: do not create parallel Markdown guides or
  hand-maintained requirement-to-view traceability matrices; report
  spec/code/manifest discrepancies to the user as findings rather than parking
  notes in architecture docs; omit any security/isolation claim that lacks
  revision-checked evidence (RBAC, policy, mounts).

## Check and present the result

- Run the canonical model check using the **consuming repository's pinned CLI
  first** (from its CI workflow, `package.json`/lockfile, or tool manifest) and
  report the actual observed C4Spec and LikeC4 versions (`c4spec version`). Do
  not silently substitute a different global binary or edit the consumer's pin.
  If the repository has no C4Spec pin yet, pick an explicit version—noting that
  npm `latest` points to the bootstrap release while `alpha` tracks current
  prereleases (`npx --yes @slowickip/c4spec@<version> validate --model-dir <path>`)—and
  record the exact version you ran. In a skills-only setup without the CLI, run
  the project's pinned `likec4 validate <path>` (compile-only). Pass
  `--project <project-id>` when selecting among multiple LikeC4 projects (use
  the LikeC4 project ID, not the directory name).
- Perform a **reader-level visual check** whenever a browser or image renderer
  is available:
  1. Open `/` (the landing page) in a fresh interactive preview at a
     laptop viewport, compare the actual cards and their display order with the
     intended entry points, open the overview, and follow at least one
     `navigateTo` drill-down.
  2. In dynamic sequence views, click **Start** to confirm step `notes` reveal
     cleanly and check that the normal path, loops, and interruptions are
     distinguishable without guessing from color or zooming until labels become
     unreadable.
  3. Open any exported standalone PNG (`export png --notation --description`) at
     reading size to verify labels, description, and the **Notation** panel are
     legible. Distinguish what a static PNG communicates (structure, labels,
     notation panel, description) from what requires the interactive viewer
     (drill-down navigation, **Start** step notes, clickable element details).
  4. Remember that `--skip-layout` JSON checks membership and a PR visual diff
     shows change, but neither establishes that a newcomer can read the result.
     Report exactly what you inspected; if no browser or renderer is available,
     state explicitly what remains unverified.
- Read the Git source diff to check selectors and confirm the scope. For
  committed changes, use `c4spec diff --base <base-ref>` when available.
- Report the affected views, observed tool versions, evidence, checks run, what
  was visually inspected (or remains unverified), and open questions. If the
  project has the C4Spec GitHub Actions workflow installed, it compares the
  rendered diagrams from the committed PR revisions and presents changes
  independently of how the model edit was authored.
