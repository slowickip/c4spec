# C4 modeling policy (initial, reviewable)

Sources: https://c4model.com/diagrams and
https://c4model.com/diagrams/checklist

## C4 levels of abstraction (zoom, not delivery phases)

| Level | Standard diagram | Scope and question | Typical content |
| --- | --- | --- | --- |
| **L1 — System Context** | System context | **One software system:** who uses it and which external systems does it interact with? | The system as a single box, people, external software systems, and their relationships. No internal applications or databases. |
| **L2 — Container** | Container diagram | **Inside that software system:** which independently runnable/deployable applications and data stores collaborate? | APIs, workers, frontends, databases and brokers, with their responsibilities, technologies and connections. *Container* does not mean Docker. |
| **L3 — Component** | Component diagram | **Inside one selected container:** what major logical components divide its responsibilities? | Significant modules/services/handlers and their dependencies; not every class, function or file. |

The C4 model also defines an optional **L4 — Code** zoom (e.g., classes or other implementation structures). Most teams need only L1 and L2. Add L3 only when a particular container's internals are important to an architectural decision.

**Levels describe the scope of a diagram, not a label attached to an element, a mandatory hierarchy of files, a maturity score or a C4Spec workflow stage.** A LikeC4 `system` element is not automatically a complete L1 context *diagram*; a view showing the system's containers is usually L2 even when it includes external actors. Focused, dynamic and deployment views can supplement these levels rather than forming additional numbered levels.

When reviewing an unfamiliar LikeC4 view, ask: **what boundary is zoomed into, and what details are intentionally hidden?** For structural L1/L2/L3 views, prefix the **human-visible LikeC4 `title`** with `L1 —`, `L2 —` or `L3 —`, then a meaningful subject (e.g. `L2 — Online Shop: container overview`). Keep the stable `view` identifier unchanged; it is used by export tooling and references. A focused view of interactions between L2 containers remains L2. Don't force L1/L2/L3 onto dynamic or deployment views that don't fit these three structural zoom levels.

## Terms that matter

- **Software system**: highest meaningful software boundary.
- **Container**: a separately runnable/deployable application or data store;
  it does *not* mean a Docker/Kubernetes container.
- **Message broker**: a separately running RabbitMQ/Kafka broker service can be a C4 container (application/data store). An individual named queue/topic/exchange managed by that service is typically configuration, not an independently running/deployable container; model it only when its distinct architectural significance justifies deeper detail.
- **Component**: a logical functional grouping *inside a container*.
  Do not use it as a synonym for independently deployed microservice.
- **Code**: classes/functions and implementation details, normally omitted from
  durable architecture models.
- **Dynamic view**: interaction sequence when order matters.
- **Deployment view**: meaningful execution environment mapping, *not* a dump
  of Kubernetes or Terraform configuration.

## Before adding an element

Ask whether it represents an independent architectural responsibility, an
important ownership/trust boundary, state ownership, failure/recovery domain
or externally meaningful contract. If not, keep it in code/configuration.

For **incremental diagram updates**, default depth is context and container;
decompose a container or add dynamic/deployment views only to answer a concrete
design question. When **documenting a system for the first time**, agree on
desired depth with the user first and inventory the repository's evidence
(deployables, entry points, background/scheduled work, persistent state,
external integrations and workload identities) before choosing which views to
author. Prefer a handful of focused views over one large view. Twelve nodes is
a **review warning**, not a hard C4 requirement.

## Specialized conventions

### Dynamic participants and plain-action labels
LikeC4 dynamic steps reference logical `model` elements, not deployment
instances. Only use participants that can perform the interaction (a running
proxy can forward a request; a configuration file cannot). Put configuration
details on a relationship or in a source `link`, and keep implementation
constants or helper calls in `notes` or requirements. Write step and
relationship labels in plain verb–object form that a newcomer can read without
opening source code (for example, *"Lock the reservation"* instead of
*"Reacquire the hold token and expire stale leases"*).

### Infrastructure hops in sequences (`#infrastructure`)
When an ingress controller, API gateway, auth proxy or sidecar makes a decision
that matters to a sequence (TLS termination with auth subrequest, routing
branch, token injection, failure mode), model it with an explicit
`#infrastructure` tag (or a kind carrying `#infrastructure` in
`specification {}`). Let it participate in dynamic and deployment views, and
exclude it from `L1 —` / `L2 —` / `L3 —` structural views with an explicit
predicate (`exclude * where tag is #infrastructure`) so infrastructure hops do
not masquerade as external systems or peer containers. If a hop adds no
decision or failure mode, omit the element and record it in the relationship's
`technology` or a `note`.

### Lifecycle / state views (`#behavior`)
LikeC4 has no dedicated state-machine block. To show an entity lifecycle
alongside software structure, give each lifecycle one behavioral parent, tag
the parent and its states `#behavior` (directly or via their `specification`
kinds), and note in the view description that arrows represent state
transitions rather than service calls. States and outcomes need no
implementation `technology`. Keep structural views clean with explicit software
selectors or `exclude * where tag is #behavior`: an unscoped `include *` also
selects top-level behavioral roots.

### Notation and static-export legends
Set `notation` on every custom `element`, `deploymentNode` and styled
`relationship` kind (especially dashed/colored arrows) so LikeC4's interactive
viewer builds a complete legend. Default PNG exports omit the legend unless you
pass `--notation` (and optionally `--description`, `--notation-position`, and
`--notation-text` in LikeC4 1.61.1), which renders a visible **Notation** panel
directly inside the standalone PNG. Mermaid exports (and default PNGs exported
without `--notation`) do **not** include the viewer's legend; when sharing
those, include a short notation key in the architecture `README` or a dedicated
legend view. Static images still omit interactive details such as drill-down
(`navigateTo`), dynamic walkthrough step `notes` (**Start**), and element detail
panels—use the interactive viewer when readers need those.

### Cross-repository ownership and independent validation
When endpoints live in different repositories, state which repository owns each
architectural fact and keep each model valid with only its own files present:

- Describe an external system at the interface the local model consumes and add
  a LikeC4 `link` to the owning repository or model for internal detail.
- When one repository owns application code and another owns deployment
  manifests, model what the application supports in the app repository and what
  is deployed/enabled in the deployment repository. Never infer live runtime
  behavior from either repository alone.
- Both repositories may show the shared high-level relationship without a
  common parent checkout, copied internals, or synchronized releases.

## Documentation discipline (one owner per fact)

1. **No parallel prose.** Keep prose beside the `.c4` files to one short
   `README` that orients readers (which views answer which questions, plus a
   notation key when sharing Mermaid or default PNG exports). Put element,
   relationship and view descriptions inside LikeC4, and use browser-reachable
   `link` URLs (repository commit permalinks, branch URLs, or published docs
   URLs—not bare relative filesystem paths that break in the web viewer; see
   `references/likec4/model.md`) to point to code or specs instead of
   maintaining separate area guides or module maps that drift.
2. **No hand-maintained traceability matrices.** Do not commit tables mapping
   every external requirement ID to view IDs. If traceability is needed, add
   `link`s from views or elements to the owning requirement so the link lives
   on one side.
3. **Report discrepancies; do not park them in docs.** When modeling uncovers a
   mismatch between specifications, code and deployment manifests, report it to
   the user (or owning workflow) as a finding to fix at the source—do not leave
   "known discrepancy" notes in architecture docs.
4. **Evidence for security and isolation claims.** Omission does *not* prove
   access denial, and positive isolation claims (such as *"only the API can
   read payment credentials"* or *"the dashboard cannot reach the database"*)
   require evidence checked at the documented revision (RBAC, network policy,
   secret mounts). Without that evidence, omit the claim.

**Example (before vs. after):**
- *Before:* A reservation service repo commits a `README`, a routing guide, and
  a 40-row requirement matrix noting that a cancellation spec disagrees with
  the code, while asserting in prose that the admin dashboard cannot read app
  secrets (even though its ServiceAccount has `get/list secrets`).
- *After:* The repo keeps one orienting `README` with a notation key; elements
  and views carry `description` and `link` to owning specs/code; the
  cancellation spec/code mismatch and the dashboard's actual `get/list secrets`
  RBAC are reported directly to the user as findings rather than parked in
  unverified prose.

## Review checklist

1. A view has a meaningful name, type/scope and clearly described purpose.
   Across container views, account for every external actor/system introduced
   in L1 context; check navigation (`views 'Folder'`, `order`, `navigateTo`)
   and keep view IDs stable when reorganizing the picker.
2. Each modeled element has a meaningful type, name and **responsibility**.
   Technology is present when it clarifies a software container/component
   (not needed on states/outcomes).
3. Each relationship has a direction and a plain verb–object purpose label;
   provide technology/protocol for cross-boundary integrations where known.
4. Use consistent notation (`notation` on custom element, deployment-node and
   styled relationship kinds); export standalone PNGs with `--notation` (and
   `--description` when helpful), or provide a README notation key for Mermaid
   and unannotated exports. C4 terminology must be unambiguous.
5. The same architectural fact has one owner: model nodes/edges in LikeC4;
   APIs in OpenAPI/protobuf; deployment parameters in IaC; behavioral promises
   in contracts/tests. Prefer `link` over parallel prose or traceability tables.
6. Omission does *not* prove access denial, and security/isolation claims
   require revision-checked evidence (RBAC, policy, mounts) or verified
   behavioral constraints.
7. Do not silently update the approved architecture from code-derived diagrams;
   inferred structure is evidence for review, not approved design. Report
   spec/code/manifest discrepancies to the user instead of parking them in docs.

## What tooling can and cannot decide

LikeC4 validates syntax and references. `c4spec validate` warns about missing
names/descriptions, relationships without labels, potentially too-detailed
names, overloaded views and absent optional technology. The human reviewer
decides whether each element belongs at that abstraction level. Treat these
checks as **advisory**; don't use passing checks as proof of correctness.

New changes should be small and directed. Existing models should migrate
gradually; avoid mass churn simply to satisfy guidelines.
