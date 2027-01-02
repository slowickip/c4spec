---
"@slowickip/c4spec": patch
---

Keep one diagram diff renderer, `c4spec pr-diff`:

- The package no longer ships `scripts/pr_model_diff.py`, its overlay module, or the workflow that ran them. Use the reusable `pr-diagram-review.yml` workflow or `c4spec pr-diff`.
- The shared skill no longer ships `render_review.py`. It rejected every report from the current `diff.py`. Use `c4spec review` for a review packet.
