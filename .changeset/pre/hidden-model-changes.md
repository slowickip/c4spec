---
"@slowickip/c4spec": patch
---

Show model changes that no diagram shows in the pull request comment:

- `c4spec pr-diff` lists changed technologies, descriptions, deployment nodes and relationships that the diagrams leave out. It writes the full list to `model-changes.md` and the count to `modelChanges` in `metadata.json`.
- The reusable `pr-diagram-review.yml` workflow titles the comment "The LikeC4 model changed, but no diagram shows it" in that case. It posts this comment even when `comment_on_no_changes` is `false`.
