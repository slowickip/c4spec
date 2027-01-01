---
"@slowickip/c4spec": patch
---

Fix upgrades and flag checks:

- `c4spec update` now updates the installed skills to the running CLI's bundle. `--dry-run` still previews. It stops without changing anything if a skill may contain local edits; `--force` replaces those too.
- `c4spec doctor` recommends `c4spec update --force` for version 1 lock files. The `c4spec init` command it recommended before left the installed skills unchanged.
- `c4spec pr-diff` rejects invalid `--max-bytes`, `--pr`, `--run-id` and `--github-repo` values. An invalid `--max-bytes` used to drop every inline diagram. It also fails if none of the `--model-dirs` contains a model, instead of reporting no changes.
