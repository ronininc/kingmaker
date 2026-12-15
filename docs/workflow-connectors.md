# Workflow connectors
A connector reads or transfers data for a service. A runnable skill uses named connectors or tools and produces a result. An imported workflow is source to review, not an installed skill.

First adapter: `kingmaker workflow-intake github owner/repo <40-hex-commit> [workflow paths]`. With no paths, this lists workflow files at the pinned revision. Explicitly select up to eight YAML paths to return their exact text and SHA-256. It never executes GitHub Actions, clones or installs code, or grants access. The standalone CLI reads public repositories; private repositories need an authorized host transport using the same connector interface.

Add another provider by implementing `list` and `read` and wiring it through the existing connector surface. Keep auth with the provider and keep approval/dispatch in the host. Do not treat an integration manifest as proof that a skill can run.
