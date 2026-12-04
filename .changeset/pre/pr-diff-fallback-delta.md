---
"@slowickip/c4spec": patch
---

Improve `c4spec pr-diff` modified-view explanations (#40): keep visual overlay marks when a view's title changes with unchanged layout, identify title/layout-only edits explicitly as presentation-only, and add compact `+` / `−` / `~` textual deltas above Before/After fallbacks for element, dynamic sequence (LCS-diffed so renumbered steps are not marked changed), and deployment views (reporting unambiguous instance moves and using remove/add when ambiguous), with inline truncation linked to the full artifact delta.
