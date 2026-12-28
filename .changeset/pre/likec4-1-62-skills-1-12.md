---
"@slowickip/c4spec": patch
---

Upgrade bundled LikeC4 to `1.62.0` and `skills` to `1.12.2`, and require Node.js `22.24.0` or later in the 22.x line, which LikeC4 1.62.0 needs. Update the bundled guidance for LikeC4 1.62.0: what `extend` can set inside and outside a `diff`, view navigation, filtered relationship predicates, and `with` overrides and ranks in deployment views (#49). The reusable PR diagram review workflow now installs the `alpha` version by default, because `latest` still points to a release without `pr-diff`.
