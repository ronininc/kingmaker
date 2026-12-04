# W7 wiring inventory — Gated Update Push

## Wired in package (manifest + implementation + tests)

| Registry id | Tool | Status |
|---|---|---|
| `w7-update-push:update_prepare` | update_prepare | wired in package (tools-manifest.json + src/update-push.mjs + tests) |
| `w7-update-push:update_push_status` | update_push_status | wired in package |
| `w7-update-push:update_push` | update_push | wired in package |

The consolidated pass (`assembled/build-registry.mjs`) folds
`tools-manifest.json` into `TOOL-REGISTRY.json` with full parameter
schemas — W7 declares schemas (unlike W6's named gap).

## Not wired (each with its reason)

| Item | Reason |
|---|---|
| Owner-copy binding record creation | The owner-grant import at install is the only creator (owner act, W6 gate). W7 reads the binding read-only; no code path in this package writes `owner-copy.json`. |
| Real Scripture Armor scanner injection | Armor lane's act at assembly under owner tap. Code halts at AWAITING-ARMOR-SCAN; the fixture scanner serves tests only. See UPDATE-GATE.md. |
| Update remote configuration | The tree names no git remote (verified 2026-10-31: zero remotes on every repo in the release). Set in the install config by the owner at install; code ships unconfigured and refuses UPDATE-REMOTE-NOT-CONFIGURED. |
| Live push execution | Never exercised in this build — on this VM the gate cannot pass (no binding record, no scanner, no remote), by construction. First live push is an owner act at the origin installation after the gate acts land. |
| Live registration in a running Kingmaker brain | The release-wide host wiring pass at install (Mac side), as for every tool in this release. |
