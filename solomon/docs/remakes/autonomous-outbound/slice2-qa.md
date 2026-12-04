# Autonomous outbound, slice 2: QA, Inspector and Tech Lead record

Date: 2026-10-06. Branch `claude/outbound-slice2`, stacked on slice 1 (#304). Spec: [slice2-plan.md](slice2-plan.md).

**Slice 2 still transmits nothing.** Approval stays "approved, not sent", and dispatch is slice 3. Nothing runs on a schedule unless `SOLOMON_OUTBOUND_DAILY=1` is set. Even then, no first-touch email becomes eligible until an email verifier is approved, because without one every address reads as `unknown`.

## What slice 2 adds

- **Owner-only `/api/outbound` routes.** They cover snapshot, SSE events, approve, drop, stop, arm, config and tests. Every route requires ROOT and the local mutation guard, except `/stop`, which is exempt because stopping is always safe. The tenant is pinned to the session.
- **Append-only, versioned `ob_config`.** It holds sender identity, business, mailboxes, booking link, segments and the business **timezone**.
- **Voice.** Show, send all, drop, why-held, stop and re-arm are routed through the CRM grammar without touching the CRM. A **readback binding** means "go ahead" acts only on the exact batch hash, item or trip reason that was spoken.
- **Daily tick** at 05:45 in the business timezone, gated by `SOLOMON_OUTBOUND_DAILY=1`.
  - It skips tenants that aren't ARMED, and never reads the CRM for them.
  - It trips when the CRM deliverability readout is missing, null, throwing or times out.
  - It reclaims a job a crash left LEASED for more than 2 h. The stuck state shows on the pill and the board.
- **Stand down.** Every Stand-down (dock, voice, rate-limit) also stops outbound. It is one way: re-arming device control never re-arms outbound.
- **UI.** The Outreach takeover (`OutboundBatchMachine`) shows only while the batch is open. The Outbound pill carries one-tap Stop. Both use Machine primitives only. `CLAUDE.md` and `AGENTS.md` name the Outreach takeover, edited at the operator's request.
- **Timezone.** The business day comes from the configured zone, else the device's resolved zone, else arming is refused. The hard-coded Phoenix offset from slice 1 is gone (operator location-agnostic rule, LA-31). Day maths is DST-correct and handles +05:30, +05:45 and +14.
- **One phrase grammar for server and app.** It lives in `contracts/outbound-wire.ts`, the app keeps a byte-identical copy, and `test:outbound-wire-contract` fails on any drift.

## Review

An independent Inspector and Tech Lead pass confirmed each finding by running it.

**Confirmed fine:**
- Access control and tenancy, including encoded, `//` and `/../` paths, and loopback and DNS-rebinding reads.
- SSE tenant isolation and listener release.
- Readback binding across a drop, a day rollover, an approval made elsewhere, and a changed re-arm reason.
- Existing planners unchanged.
- Tick gating, re-entry and CRM-failure trips.
- Config validation and append-only storage.
- Stand-down coverage and one-way behaviour.
- Send All posts exactly the hash on screen.
- Nothing transmits.

**Findings, all fixed with tests (each test fails when its fix is reverted):**
- **M1 — a spoken stop was ignored when the sentence held a negation.** "never mind, stop outbound" stopped nothing. Stop is now checked before the negation guard, and a stop said while cancelling a pending proposal also runs.
- **M2 — "stop the revenue workflow" didn't stop outbound when no CRM was connected.** It now stops outbound on the command.
- **M3 and L2 — the grammar caught unrelated requests.** Examples: "send the outbound invoices to Acme", "approve the outbound purchase order", "why is my paycheck being held back", "stop outbound calls to that number". It now needs batch, email or draft nouns, accepts no trailing recipient, and only treats "why is X held back" as outreach when X is in today's batch.
- **M4 — a crash mid-run stalled the daily job for good, invisibly.** The tick now reclaims the job, and the snapshot carries `stuck`.
- **L1 — the board closed after commands the server had just run.** The app now shares the server's phrase table.
- **L3 — ledger test flake from a same-millisecond tie.** Rows are now ordered by insertion.
- **L4 — the outbound module graph reached socket modules indirectly.** The timezone helpers moved to a pure module, and R04 and OR11 now check the full import closure (32 modules, no network).
- **L5 — voice "exit" needed saying twice.** It now closes the outreach board first.
- **L6 — the board and the voice could name different times.** Board times now use the business zone.

## Proof (re-run by the orchestrator on the final tree)

| Command | Result |
|---|---|
| `npm run test:outbound-routes` | 14/14 |
| `npm run test:outbound-voice` | 17/17 |
| `npm run test:outbound-tick` | 13/13 |
| `npm run test:outbound-wire-contract` | 5/5 |
| `npm run test:outbound-batch-view` | 15/15 |
| `npm run test:outbound-screen-plan` | 12/12 |
| `npm run test:outbound-ledger` | 54/54 (4 consecutive runs) |
| `npm run test:outbound-daily-job` | 20/20 |
| `tests/machine-board-lock/run.ts` | 6/6 (ML-06 new) |
| `tests/location-agnostic/run.ts` | 21 passed, LA-31 pass (LA-20..23 skipped: God's Eye console not installed) |
| `npm run test:ronin-crm` | 75/75 |
| `npm run test:pending-production` | 14/14 |
| `npm run test:control-surface-authority` | 103/103 |
| `npm run test:turn-enrichment-skip` | 24 |
| `npm run test:briefing-machine` | 23 |
| `npm run test:workflow-map-progress`, `test:workflow-map-open` | 11/11, 9/9 |
| `tests/crm-engines`, `tests/revenue-operator`, `tests/scheduling`, `tests/supplier-negotiation`, `tests/outbound-gating` | 16/16, 26, 6/6, 15/15, 4/4 |
| `npm run test:local-process-guard` | 36/37: only LPG-02 (`crm-spine.ts`), which fails on the base too |
| `npm run test:control-turn-integration` | 52/53: only T7a (`statusBrief` golden), which fails on the base too |
| `server` and `app` `tsc --noEmit` | exit 0 |

The reviewer's own probe scripts were re-run against the final code:
- Every steal sentence parses as non-outreach.
- Every stop phrasing stops.
- The no-CRM revenue stop leaves outbound STOPPED.
- A crashed job is reclaimed and runs at the next 05:45.

## Open items

- **Wholesale approval binding: fixed** (`7aab281a`). The wholesale "go ahead" now submits exactly the hash that was read back (`ctx.confirmedBinding`), so a batch changed since is refused. Proof: `npm run test:ronin-crm` 77/77; the new check fails with the fix disabled.
- **No email verifier is configured.** Until one is chosen and approved, the daily job stages nothing new.
- **A COMPLETED outbound job blocks re-scheduling** for that tenant (pre-existing scheduler unique index). The reclaim path never leaves one.
- **The status-brief OUTREACH card is deferred** (`tests/status-brief` pins the segments).

## Tech Lead sign-off and activation

- **Tech Lead:** the reviewer approved, provided M1–M4 and L1 landed with probe-sentence tests. They have, and L2–L6 also landed.
- **Activation:** none. Turning on the tick (`SOLOMON_OUTBOUND_DAILY=1`), configuring sender identity, timezone and mailboxes, and choosing a verifier are each the owner's call.
- **Merge order:** merge #304 together with this PR. On its own, #304 still carries the Phoenix default that this PR removes.
