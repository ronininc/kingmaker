# W1 — Wired / Not-Wired Inventory

A tool counts as wired only when it is registered with the brain's
tool-calling layer (name, purpose, parameter schema) **and** a dispatch path
reaches the runtime in the same build pass. Manifest: `tools.manifest.json`.
Dispatcher: `src/tools.mjs` (`createTools(box).call(name, args)`).
The test suite asserts manifest ⇄ dispatcher agreement.

## Wired

| Tool | Purpose | Dispatches to | Proof |
|---|---|---|---|
| `register_daemon` | Register a pipeline's sole daemon (refuses a second daemon for a pipeline) | `Box.registerDaemon` → `registry.withDaemon` | test: registry refusal + tools agreement |
| `summon` | Chat-summon a daemon (condition of every daemon by construction); optional instant single-stage job | `Box.summon` → condition engine + job runner | e2e scenario (a) |
| `submit_job` | Run a job across named pipelines: selective wake, report chaining, reserved-set parking; instant or long surface | `Box.submitJob` → `Box.#execute` | e2e scenarios (b), (d), (e) |
| `job_state` | Read a job's real state (record + on-disk stage location per pipeline) | `Box.jobState` | e2e scenario (e) mid-flight + final |
| `evidence_feed` | Read a job's evidence feed (ledger events + live stage-dir counts) | `Box.evidenceFeed` | e2e scenario (e) |

Internal (not tools, by design): `Box.tick` (condition sweep for background
tasks — driven by the host loop, not callable as a job tool), `Box.setHandler`
(handler code is registered by the build, never by a caller), `Box.snapshot`
(receipt read used by tests/e2e).

## Not wired — with the reason

| Item | Status | Reason / wall |
|---|---|---|
| Evidence-wall UI | NOT WIRED | Task scope: the feed is modeled as data (`evidence_feed`); UI belongs to the Kingmaker presentation surface, a later pass in the consolidated release. |
| MCP / network transport for the five tools | NOT WIRED | W1 is the in-process runtime. Mounting the manifest on an MCP route (cf. the agents256 CRM wiring pattern) is a host-integration step for the assembled release, not this workstream's deliverable; no network sends are permitted in this build. |
| OS-level daemon service (launchd/systemd persistence, auto-start) | NOT WIRED | The Box is a library runtime with a host-driven `tick()`; packaging it as an installed service belongs to the installer/launcher lane of the consolidated release. |
| Cross-machine report transport | NOT WIRED | Reports travel via local report inboxes by design (operational data stays local). Armor-wrapped transport between installations is outside W1 bounds (no armor-covered folders were read or touched). |
| Owner-word unparking flow | NOT WIRED | Reserved-set jobs park and report, per bounds. Resolving a parked job on the owner's word is a governance surface for the assembled system; W1 records the park, the class, and the requirement (`owner-word`) only. |
