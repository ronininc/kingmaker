# OroSolu clearance — seat work orders (apply side)

All fixes were built and proven on the VM against exact-source mirrors (GitHub `ronininc/orosolu-crm` main, read-only). Nothing was pushed, merged, deployed, or migrated. Each order below is executed by the seat that owns the OroSolu working tree, in a branch, with the repo suite run before any merge. OroSolu production changes remain never-list without Robbie's explicit order.

## WO-1 — Apply the six patches (one branch, one commit per finding)

From a clean checkout of `ronininc/orosolu-crm` main:

1. `git checkout -b audit-clearance-2026-12-26`
2. Apply, in this order (all verified to apply cleanly to main as of 2026-12-26 and to reproduce the tested files byte-for-byte):
   - `patches/O01-O05-health.js.patch` → `src/station/health.js` (O01 verify gate + O05 healthSummary)
   - `patches/O02-O03-belt-jobs.js.patch` → `src/station/belt-jobs.js` (O02 typed parsePlan + O03 localOnly plan drafting)
   - `patches/O02-agent-plan.js.patch` → `src/agent-plan.js` (O02 typed parts filter)
   - `patches/O03-brain.js.patch` → `src/brain.js` (O03 localOnly / cloudOk / brain_cloud_fallback gate)
   - `patches/O03-store.js.patch` → `src/station/store.js` (O03 setting default `brain_cloud_fallback: 1`)
   - `patches/O04-sw.js.patch` → `public/sw.js` (O04 no-store + awaited cache writes)
3. Run the repo suite (`node --test test/`, at minimum: `test/brain.test.mjs`, `test/agent-plan.test.mjs`, `test/pwa-call.test.mjs`, `test/pwa-install.test.mjs`, plus any health/belt-jobs coverage) and the clearance harness in `tests/` of this folder. The repo's pwa test compares the `classifyRequest`/`freshEntry` copies in `public/sw.js` against `public/pwa-policy.js` — the O04 patch does not touch either function (verified identical after patching).
4. Open the PR for owner review. Do NOT merge, do NOT run Deploy Oro, do NOT apply migrations (none are included).

Behavior notes the reviewer must see:
- O01: a health swarm in `verify` now closes only on a healthy grade whose `checked_at` is ≤15 min old and, where a `clover_links` row exists, a clean sync ≤15 min old. `evaluateHealth` no longer advances verify-stage items on a WATCH grade. Items that would previously have closed on WATCH will stay open until a sync shows healthy — that is the finding's required behavior, expect a visible drop in "recovered" closures.
- O02: a brain reply with non-string steps/fields now falls back to the plain plan (`plainPlan`) instead of entering the approval gate coerced. The audit's own parser regression #4 (`{"steps":[1],"needs_person":true}` → coerced strings) is intentionally inverted.
- O03: job-plan drafting (`draftPlan`) now passes `localOnly: true` — plans come from the dock/Mac or fall back to the plain plan; job text is never sent to Workers AI because the Mac was busy. Everything else keeps the current fallback unless the owner sets `brain_cloud_fallback = 0` in `station_settings` (then all thinking is local-only except calls passing `cloudOk: true`). Setting the row is an owner action in the Station settings surface / D1 by hand; no migration is included or needed (the column is read from the existing settings row; absence means 1).
- O05: `healthSummary` now returns `{ counts: null, merchants: [], unavailable: true }` when its read fails. The Station snapshot (`src/station/api.js`, `health:` field) passes this through — the client must render "unavailable" for `counts: null` instead of 0. Client half: in the Station page code that renders `health.counts`, treat `counts === null` / `unavailable === true` as an unavailable state. This client edit is part of this work order; it was not written on the VM because the rendering surface was not isolated-tested here.

## WO-2 — O05 residual (systemic false-zero pattern), seat backlog

The same swallow-to-empty pattern remains in `src/station/counts.js` (`rows()` → `.catch(() => ({ results: [] }))`) and `src/station/api.js` (`all()` / `one()` helpers). A failed read there still renders as zero items across the Station. Fixing it means threading an unavailable signal through `stationSnapshot` and every consumer — do it as its own change with the full suite, after WO-1. Do not bundle it into WO-1.

## WO-3 — O07 Deploy Oro: read the runner diagnostics at the seat

The failure is at job provisioning (zero steps executed — see DISPOSITIONS O07). From an authenticated GitHub session with Actions access, open run 51877269117 (or the newest failure at execution time) → job `deploy` → the runner-assignment diagnostics GitHub shows outside the step list (not exposed via the REST metadata used on the VM). Likely places to check, in order, without assuming any is the cause: (1) the `oro-production` environment's protection rules / required reviewers and deployment branch policy; (2) repository Actions permissions and whether jobs may start at all; (3) account billing / runner availability. Record what GitHub actually displays; do not change environment settings, secrets, or billing without the owner's word. No re-run of Deploy Oro without the owner's order — a successful re-run is a production deploy.

## WO-4 — O06 native mobile: owner decision first

No work starts on this order until the owner rules (see DISPOSITIONS O06 for what a native release requires). When ruled, it is a separate project in the OroSolu repo — never a card or module inside the Ronin Launcher.
