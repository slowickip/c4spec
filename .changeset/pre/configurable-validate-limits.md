---
"@slowickip/c4spec": patch
---

Make `c4spec validate` advisory thresholds configurable via `.c4spec.json` and CLI flags (`--config`, `--view-warning`, `--max-dynamic-steps`, `--max-label-words`, `--max-project-dynamic-steps`), add per-code advisory severity overrides (`warning`/`info`/`off`) with required review reasons, and report effective limits and active overrides in JSON and human output.
