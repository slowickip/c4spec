---
"@slowickip/c4spec": patch
---

Post a short comment when a pull request changes no LikeC4 diagram, so reviewers can tell that the diagram review ran (#57). If the pull request adds or edits a record in `c4spec/changes/`, the comment also shows a current view with the elements in its scope marked, and `c4spec pr-diff` writes that view to `context.md`. Set `comment_on_no_changes: false` in the reusable workflow to post nothing instead.
