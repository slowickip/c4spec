# Revising and simplifying an existing model

Load this reference from `c4spec-maintain` when asked to review *all* of an
existing model for coverage, overlap, and readability—neither a narrow
incremental edit nor modeling from scratch.

## 1. Reuse the evidence inventory first

Before deleting, splitting, or merging views, inventory the real system
behavior at the documented revision (deployables, entry points, background
work, external integrations, and consequential branches such as approval,
rejection, retry, recovery, and operator cancellation). Account for each
behavior in an ephemeral coverage summary in chat (never commit a permanent
traceability matrix) so simplification does **not** quietly drop real paths.

## 2. Assign one owning view per consequential decision (at a given zoom)

When several workflows repeat the same sub-flow (for example, reserve, amend,
and cancel all repeating the same approval and release steps):

- **Do not** merely raise a step-count warning limit or split each duplicated
  sequence in half—neither tells a newcomer where the authoritative explanation
  lives.
- **Do not** delete real rejection, recovery, or cancellation branches just to
  shorten a diagram.
- Choose **one owning view at a given level of detail** for each consequential
  decision:
  - An **overview** (entry view or high-level sequence) names each phase and
    its outcomes so a newcomer can trace happy, rejection, and cancellation
    outcomes from the front door.
  - A **linked detail view** (`navigateTo`) owns the detailed logic—who acts,
    what blocks progress, and where rejection or recovery goes.
- **Distinguish healthy context from duplication:** repeating participants and
  high-level handoffs across views helps readers stay oriented; repeating the
  same multi-step decision tree in three sequences is duplication.

## 3. Match the diagram type to the reader's question

- Use **dynamic sequence views sparingly**, for complex or recurring
  interactions where order and branching matter (matching
  [C4 dynamic-diagram guidance](https://c4model.com/diagrams/dynamic)).
- Give a **trivial path** a labeled structural edge instead of a dedicated
  sequence view if that answers the reader's question.
- Delegate **payload schemas, exact retry schedules, and API contracts** to
  their owning files via browser-reachable `link` URLs instead of copying them
  into sequence step `notes`.

## 4. Keep identity stable and verify readability

- Preserve existing `view` and element IDs whenever the reader's question
  survives (including when moving views between `views 'Folder' { ... }` blocks).
- Keep default warning thresholds unless the project has a deliberate
  `.c4spec.json` policy; there is no fixed target count of views.
- Confirm from an entry view that a newcomer can trace all primary and
  exception outcomes, reach each shared decision's owning detail view via
  `navigateTo`, and open the linked contract for payload details.
