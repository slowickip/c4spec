# Documenting a system from scratch (initial modeling)

Load this reference from `c4spec-maintain` when asked to model a whole
repository or document a system for the first time. Do **not** silently apply
the minimal incremental defaults used for routine diagram updates.

## 1. Agree scope, audience and depth upfront

- Clarify the system boundary, intended readers and whether the user wants a
  high-level overview or full coverage.
- Work alongside existing requirements (such as OpenSpec or ADRs) by linking
  relevant views to owning specs without forcing a migration or a diagram per
  assertion.

## 2. Build an evidence inventory first

Before writing `.c4` files, inspect code, IaC/manifests and configuration at
the documented revision and inventory:

- **Deployables:** services, APIs, workers, frontends, init containers,
  sidecars, CLIs and scheduled jobs (`CronJob`, timers).
- **Entry points:** ingress hosts/paths (public vs. authenticated), webhooks,
  chat/bot handlers and queues/topics consumed.
- **Background loops:** startup migrations, retention/cleanup loops, key or
  certificate rotation and periodic reconciliation.
- **Persistent state:** databases, caches, object stores and persistent volumes.
- **External integrations:** third-party APIs, identity providers, mail/event
  relays and cross-repository dependencies.
- **Workload identities and access:** ServiceAccounts, IAM roles, RBAC bindings
  and secret mounts actually granted in manifests.

## 3. Apply the coverage rule (report in chat, do not commit)

Account for every item in the evidence inventory with one of three outcomes:

1. **Modeled** — name the element/view IDs where it appears.
2. **Deliberately omitted** — give a concise reason (e.g. implementation detail
   or out of scope for the agreed depth).
3. **Delegated to its owning repository** — name the owning repository/model
   and link to it from the interface stub (see `c4-governance.md`).

Report this coverage table directly to the user in your response. **Never
commit it as a hand-maintained Markdown file or traceability matrix.**

## 4. Author views from context inward

1. Start with **L1 — System Context** (boundary, people and external systems),
   then zoom into **L2 — Container** views. Across the container views, account
   for every external person and system introduced in L1.
2. Add **L3 — Component**, **deployment** (showing init containers, CronJobs,
   sidecars and persistent volumes where relevant), **lifecycle** (`#behavior`)
   and **dynamic sequence** views where they answer concrete questions.
3. Add dynamic sequence views sparingly for complex, multi-step, or recurring
   interactions covering their meaningful `alt`/`opt`/failure/approval branches
   (for example rejection, retry, human approval or cancellation). Give simple
   request–response paths a structural edge rather than a dedicated sequence,
   and when multiple workflows share the same approval or release sub-flow,
   give that shared decision one owning detail view linked with `navigateTo`
   instead of repeating every step (see [model-revision.md](model-revision.md)).
4. When replacing existing diagrams, verify that every evidence-backed
   relationship survives and explicitly report any discrepancies found.
5. Keep structural L1/L2/L3 views clean by excluding `#behavior` lifecycles and
   `#infrastructure` sequence hops (`exclude * where tag is #behavior` /
   `exclude * where tag is #infrastructure`).
