# W5 — Tool Wiring Inventory

Doctrine (AGENTS.md, 2026-10-25): a tool is wired only when it is registered with the
brain's tool-calling layer — name, purpose, parameter schema — in the same build pass,
with a complete wired / not-wired inventory and zero silent omissions.

The manifest lives in `lib/tools.mjs` (`TOOL_MANIFEST`, mirrored in
`tools-manifest.json`). Registration target at this build stage is the package's own
manifest + CLI surface; mounting into Kingmaker's live tool-calling layer is the
consolidated release's assembly step (all five workstreams land as one release per
SPEC.md), not a W5-local act.

| Tool | Purpose (short) | Schema | Implementation | Surface | Status |
|---|---|---|---|---|---|
| `submit_job` | Queue a churn job under standing authority | `{class*, spec, inputs, outputTarget*}` | `lib/tools.mjs` → `lib/jobs.mjs submitJob` | `bin/churn.mjs submit` | **WIRED** — manifest + implementation + CLI, exercised in tests and the real e2e run |
| `job_state` | Read one job + stage, or all jobs by stage | `{job?}` | `lib/tools.mjs` → `findJob`/`listJobs` | `bin/churn.mjs state` | **WIRED** — same evidence as above |
| `run_churn` | One executor drain pass (gate → claim → run → settle) | `{}` | `lib/tools.mjs` → `lib/executor.mjs drain` | `bin/churn.mjs run` | **WIRED** — same evidence as above |
| `release_parked` | Release a parked job on an owner release record | `{job*, recordPath?}` | `lib/tools.mjs` → `lib/jobs.mjs releaseParked` | `bin/churn.mjs release` | **WIRED** — same evidence as above (e2e step (d)) |
| `release_parked_intent` | Release an AMBIGUOUS parked job on an owner intent-approval record minted by the W4 intent layer (`kingmaker.intent-approval/1`); refuses every reserved-set category | `{job*, recordPath?}` | `lib/tools.mjs` → `lib/jobs.mjs releaseByIntentApproval` | `bin/churn.mjs release-intent` | **WIRED** — manifest + implementation + CLI; 4 dedicated tests incl. the all-categories refusal sweep; proven end-to-end in W4's assembled run (steps 3–4) |

## Not wired, with reasons

| Item | Status | Reason |
|---|---|---|
| Kingmaker brain tool-calling registration (live) | NOT WIRED | The consolidated build assembles W1–W5 and registers the whole surface at freeze time (SPEC: one release). W5 ships the manifest in the exact registration shape so that step is a mount, not a rewrite. |
| CRM fallback routing consuming churn (W3) | NOT WIRED | W3 is a sibling workstream in the same release; churn exposes `job_state`/`submit_job` for it to consume at assembly. Cross-workstream wiring before the freeze would be proof on loose pieces. |
| Parked-report delivery to Robbie's channel | NOT WIRED (by design at this layer) | The report is written (`reports/<jobId>.parked.json` + `reports/PARKED.md` + ledger `reserved-report` events). Delivery rides the release's normal owner channel; W5 has no send capability and must not grow one — sending is itself adjacent to the reserved set. |
| Periodic/daemon scheduling of `run_churn` | NOT WIRED | The executor is a drain pass; a standing poll loop belongs to W1's daemon activation runtime (condition-gated daemons), which owns scheduling in the assembled system. |
