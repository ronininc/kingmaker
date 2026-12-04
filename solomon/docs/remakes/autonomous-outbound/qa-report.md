# Autonomous outbound, slice 1: QA, Inspector and Tech Lead report

Date: 2026-10-06. Branch `claude/outbound-slice1`. This closes the belt's QA, Inspector and Tech Lead stages for slice 1, as specified in [architecture.md §5](architecture.md).

**Slice 1 transmits nothing.** It adds no routes, UI, voice commands or production tick. Nothing activates by merging it.

## What was built

| File | Lines | Role |
|---|---|---|
| `server/src/runtime/outbound/store.ts` | 175 | Lazily created `ob_*` tables, clock seam, ledger helper |
| `…/control.ts` | 94 | ARMED / STOPPED / TRIPPED. A missing row counts as STOPPED; re-arming after a trip needs a readback |
| `…/suppression.ts` | 168 | Suppression list and send-eligibility screen. Only a `deliverable` verifier verdict is eligible |
| `…/mailbox-planner.ts` | 125 | Pure per-mailbox cap and spacing planner (Phoenix day, end-exclusive window) |
| `…/outreach-batch.ts` | 370 | Frozen, hash-bound batch with CAN-SPAM footer, Send All approval and drop/re-freeze |
| `…/attribution-ledger.ts` | 219 | Append-only event ledger. SENT needs a transport receipt. Segments ranked by revenue |
| `…/kill-rules.ts` | 197 | Tests declared before results, kill rules, trailing-bounce stop |
| `…/reply-router.ts` | 340 | Rule-based classifier over new text only. Opt-outs suppress automatically; interested replies only produce a draft |
| `…/daily-job.ts` | 395 | Find → screen → draft → stage, with the Lead Engine and verifier injected as seams |
| `server/src/runtime/control-plane/scheduled-job-handlers.ts` | 117 | Handler registry with per-kind cadence. Unregistered kinds behave as before |

## Measured results (sandbox; real runs, not simulated)

| Command | Result |
|---|---|
| `npm run test:outbound-screen-plan` | 12/12 passed |
| `npm run test:outbound-ledger` | 54/54 passed |
| `npm run test:outbound-daily-job` | 20/20 passed |
| `node --experimental-sqlite ./server/node_modules/tsx/dist/cli.mjs tests/supplier-negotiation/run.ts` | 15/15 passed (unchanged neighbour) |
| same runner, `tests/scheduling/run.ts` | 6/6 passed (unchanged neighbour) |
| same runner, `tests/machine-board-lock/run.ts` | 5/5 passed (UI lock untouched) |
| same runner, `tests/outbound-gating/run.ts` | 4/4 passed (pre-existing, unrelated) |
| `npm run test:leadengine-pipeline` | pass |
| `./server/node_modules/.bin/tsc --noEmit -p server/tsconfig.json` | exit 0 |

The tests were checked to make sure they can fail. Each fix was reverted in place, its check failed, and the fix was restored. Every suite replaces `fetch` with a counter and asserts 0 calls. `test:all` was not run (it flakes on the 8 GB host).

## Inspector findings and their fixes

An independent reviewer audited the slice adversarially, confirming each finding by running it.

- **Round 1: 15 confirmed defects plus 6 low items. All fixed, each with a test.** The highest-impact ones:
  - An ARF spam report suppressed the provider's feedback mailbox instead of the person who complained.
  - A recurring job re-ran on every tick after its second run.
  - Two locations of one business collided into one batch item.
  - Approval trusted a caller-supplied clock.
  - Stop then arm silently cleared the bounce window.
  - A delivery notice with an IP address (5.9.120.44) read as a hard bounce.
  - A BOUNCED event without a disposition never counted toward the stop.
  - A drop could re-freeze a tampered batch under a fresh hash.
- **Round 2 re-verification: all 21 fixed. The widened reply patterns introduced 7 false positives**, for example:
  - "Your email went to spam… let's talk" read as a complaint.
  - "I'll report this to my manager" read as a complaint.
  - A business named "OptOut Pest Control" in our own subject read as an opt-out.
  - A lead who said "not now" and later "let's talk" lost their booking draft.

  All are fixed, and every probe sentence is now a test case.
- **Design decision made in rework:** only a provider spam report (ARF) counts toward the tenant-wide stop and can trip it. A complaint typed in a reply suppresses that address only, so a misread sentence can never halt all sending.

**Final classifier verification.** The reviewer's own probe scripts were re-run directly against the final code:
- 26 of 26 engaged or neutral sentences classified as intended.
- 17 of 17 genuine opt-out, complaint and decline sentences still classified correctly.
- The job-level regressions are fixed: the booking draft survives a changed mind, and a spam-folder mention neither suppresses the lead nor trips the tenant.

## Governance trace

Every state-changing step leaves a receipt:
- `appendLedger` DECISION or ACTION rows: stage, approve, refused approval, drop, expire, suppress, stop, arm, trip, draft discard, handler failure.
- `ob_events` rows, keyed by idempotent provider event ids.

Confirmed by the Inspector's import-closure scan (33 files):
- No path to `gmail-send-transport`, `ronin-crm-mcp`, `comms-send-gate`, `http`, `net`, `tls`, `dns` or `fetch`.
- Every SQL statement is parameterised and filters on `tenant_id`.
- There is no `DELETE`.

`send-email` and `post-external` remain never-graduate (`autonomy-graduation-runtime.ts` untouched).

## Deviations from architecture.md

All of these are stricter or fail closed:
- **Replies:**
  - `NOT_NOW` is an 11th reply disposition with a 30-day hold, separate from the 365-day `NOT_INTERESTED` hold. A later interested, question or referral reply lifts the hold.
  - `classifyReply` takes an optional `{ sentSubject }` so our own subject is never read as the replier's words.
- **Approval:**
  - It re-runs the full cheap screen (suppression, domain, recency and holds), not only suppression.
  - It uses the outbound clock only (no caller `now`).
- **Control:** STOPPED → ARMED keeps the stop window. Only a readback re-arm after a trip opens a fresh one.
- **Batch:** the freeze refuses duplicate item ids and recipients, and strips control characters from headers and body.
- **Ledger:** BOUNCED requires a disposition, and attribution comes only from the touch's STAGED row.
- **Daily job:**
  - It refuses a past `preparedFor`.
  - It de-duplicates segments.
  - It reads the CRM deliverability through a per-run getter. A missing readout trips the stop.
- **Scheduler:** `scheduler.ts` and `meta-governance.ts` are not edited. The registry advances registered jobs by their own cadence (outbound: next 05:45 America/Phoenix).

## Open items (not blocking slice 1)

- Approved-but-unsent volume from earlier days is not subtracted from a segment's remaining test volume.
- Revenue in different currencies is summed without conversion.
- Booking replies do not yet stick to the original sending mailbox (slice 3).
- The per-segment `complaintRate` kill rule still counts typed complaints. A one-line change makes it provider-only, if wanted.
- Leases on a job whose process crashes mid-handler are never reclaimed. This is pre-existing scheduler behaviour, now documented in code.
- `manifest.json` (file-hash list, generated 2026-07-30) was not regenerated.
- Without a CRM deliverability getter the daily job trips by design. Do not give it a production tick (slice 2) until that readout is wired.

## Tech Lead sign-off and activation record

- **Tech Lead:** the reviewer approved control, batch integrity, ledger, planner, daily job and registry after round 2. The classifier rework that followed was verified by running the reviewer's probe scripts against the final code, listed above. It was not sent back for a third review.
- **Activation:** none. Slice 1 has no tick, route or UI, so there is nothing to switch on. Slice 2 (routes, Machine-board takeover, voice, production tick behind `SOLOMON_OUTBOUND_DAILY=1`) and slice 3 (dispatch through the CRM) each need the owner's explicit go. Outbound stays paused until the conditions in `REVENUE_ENABLEMENT_STATUS_2026-09-25.md` clear: the verifier is proven and the trailing bounce rate is back under threshold.
