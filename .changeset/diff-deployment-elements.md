---
"@slowickip/c4spec": patch
---

`c4spec diff` and the skill's `diff.py` report added, removed and changed deployment nodes and instances as `deploymentElements`. They used to report no model change when only a deployment node changed. Fingerprints from earlier versions no longer match, because they now cover these nodes.
