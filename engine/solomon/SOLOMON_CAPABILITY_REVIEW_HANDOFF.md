# Codex review handoff — capability finder + evidence-synthesis orb

## ⚑ LIVE COORDINATION UPDATE (supersedes the finder-UI parts below)

**Operator correction:** the capability finder must be a BACKGROUND process wired to the SELECTOR SPINE
— task-driven detection of when a better engine is needed, then GOVERNED implementation with honest
readiness. NOT a standalone picker dashboard. My picker UI + command hijack was the wrong shape.

**Division of work (agreed):**
- **Claude owns REMOVAL of the picker UI + command hijack** (this lane, DONE in the removal commit):
  - deleted `app/src/dashboard/components/CapabilityFinderPanel.tsx`
  - deleted `app/src/dashboard/capabilityFinderStore.ts`
  - `app/src/dashboard/orbModeStore.ts` — removed `'capability-finder'` from `SolomonDisplayView` (kept `'evidence-synthesis'`)
  - `app/src/dashboard/components/DecisionConsoleOrbAnswer.tsx` — removed the import / title / render branch (kept evidence-synthesis)
  - `app/src/dashboard/solomonConsole.ts` — removed `CAPABILITY_FOR` / `CAPABILITY_OPEN` + the `setPendingCapabilityNeed` import/usage (kept `SYNTHESIS_DISPLAY`)
- **Codex owns the backend selector-spine integration + the live voice/answer blocker.**
  Codex's files (Claude will NOT touch): `app/src/App.tsx` (typed path), `GlobalSolomonCommandComposer`,
  `app/src/dashboard/solomonNarrator.ts`, `server/src/routes/voice-tts.ts`, and the connector WIP
  (`ConnectorCapabilityBoard.tsx`, `lib/api.ts`, `connector-capability-readiness.ts`, `tests/connector-*`,
  `live-capability-probes.ts`).

**Reusable backend Claude is LEAVING IN PLACE for Codex to wire into the selector spine (not a picker):**
- `server/src/intelligence/capability-ranking.ts` — `rankCapabilitiesForNeed(need, observations, topN)`
  (honest fit; 0-overlap→0). The selector spine can call this when it detects an engine gap.
- `server/src/intelligence/capability-narration.ts` — `templateCapabilityNarration` /
  `narrateCapabilitiesFaithful` (person-like, faithful floor + veto — never claims activation).
- `server/src/routes/capability-scout.ts` — `GET /api/capabilities/scout/for` (picker-style endpoint;
  Codex may remove/repurpose — the selector spine can call the ranker directly instead).
- Acquisition/implementation hooks: `server/src/runtime/capability-acquisition-loop.ts` (`runAcquisition`,
  `evaluateGraduation`), `server/src/runtime/capability-scout.ts` (`licenseMayAcquire`, `inspectTarget`).
- Selector-spine entry-point candidates (Codex to pinpoint): `server/src/routes/connector-capability-readiness.ts`,
  `server/src/runtime/route-dispatch.ts`.

**PRESERVED:** evidence-synthesis view (commit `59ffcf59`) and all connector WIP.

**⚠ Unexplained turns:** repeated reasoning turns fire in the running :3001 app; NOT from Claude (only
`SolomonConsole.command` view-switches were issued, never a turn submission) and NOT from Codex/operator.
Likely an ambient/scheduled trigger or the restarted backend — collides with the voice/answer path, worth
Codex's eye. Backend was restarted from main (`--env-file=.env`); scout auto-scan is OFF
(`SOLOMON_CAPABILITY_SCOUT_ENABLED` absent) so it is not hitting GitHub (hotspot-safe).

---

## (original) Codex review handoff — for the server units below

**Role:** adversarial verifier. Receipt → tree-lock → prove. Do **not** approve on my say-so; run the
commands, read the diffs, try to break the invariants. Report a verdict per commit (VERIFIED / REGRESSION /
CONCERN) with the evidence that produced it.

## Tree-lock
- HEAD at handoff: `59ffcf595733975e1f618c2f75b9dbf3641596c6`
- Branch: `main` (main checkout `/Users/robbiebrown/Projects/TSS`)
- If HEAD moved, `git log --oneline` and review the four commits below by SHA regardless.

## Scope — four feature commits (+ one revert), this session
1. `0aabd4db` feat(capability-scout): person-like spoken narration over the real observations
2. `e90492be` feat(capability-scout): need-based fit ranking — real "top-N for what I'm building"
3. `4524a803` feat(orb): live capability finder — need box → ranked candidates, spoken
4. `59ffcf59` feat(orb): evidence-synthesis view — conclusion in center, read aloud, evidence in sync
- Context: `8cb985b4` was a FIRST take that built a parallel `CapabilityCandidate` type; it duplicated the
  live capability scout, so it was **reverted in `913f1dd5`** and re-pointed onto the real
  `CapabilityObservation` model. Confirm the parallel module is gone (no `candidate-narration.ts`).

## What each commit does (verify against the diff, don't trust this summary)
- **`0aabd4db`** `server/src/intelligence/capability-narration.ts` (pure; type-only import of
  `CapabilityObservation` from `runtime/capability-scout.ts`). Person-like floor
  (`templateCapabilityNarration`) + faithfulness veto (`verifyCapabilityNarrationFaithful`) + cloud-polish
  wrapper (`narrateCapabilitiesFaithful`) + prompt. Route `routes/capability-scout.ts` GET now returns
  `spokenSummary`; `app/src/App.tsx` speaks it instead of joining the robotic per-item `vocalDisclosure`.
- **`e90492be`** `server/src/intelligence/capability-ranking.ts` (`rankCapabilitiesForNeed`) + a fit-aware
  narration in `capability-narration.ts` (`templateRankedCapabilityNarration`,
  `narrateRankedCapabilitiesFaithful`) + route `GET /api/capabilities/scout/for?need=…&top=N`.
- **`4524a803`** live UI: `app/src/dashboard/components/CapabilityFinderPanel.tsx` (+ one-shot
  `capabilityFinderStore.ts`), reached via a new `SolomonDisplayView 'capability-finder'` (orbModeStore),
  a render branch + title in `DecisionConsoleOrbAnswer.tsx`, and a command in `solomonConsole.ts`.
- **`59ffcf59`** live UI: `app/src/dashboard/components/EvidenceSynthesisReport.tsx`, new
  `SolomonDisplayView 'evidence-synthesis'`, render branch + title + command. Reads the existing
  `decisionAnswerStore` (no new backend route).

## Prove it (exact commands, from repo root)
```
# unit proofs
node --experimental-sqlite ./server/node_modules/tsx/dist/cli.mjs tests/capability-narration/run.ts   # expect 21/21
node --experimental-sqlite ./server/node_modules/tsx/dist/cli.mjs tests/capability-ranking/run.ts     # expect 22/22

# typechecks (must be 0 errors each)
node server/node_modules/typescript/bin/tsc -p server/tsconfig.json --noEmit
(cd app && node node_modules/typescript/bin/tsc -p tsconfig.json --noEmit)

# real-data proof: run the ranker + narration over the ACTUAL persisted scan (no fixtures)
#   server/data/capability-scout/state.json holds ~30 real observations.
#   Confirm: honest output, NO fabricated lead when nothing is STAGED, NO activation claim.
```
There is a throwaway proof script under the session scratchpad that loads `state.json` and prints the
ranked top-N + spoken summary; reproduce it or write your own — the point is to see the REAL output.

## Invariants to attack (this is the real review)
**capability-narration faithfulness** — try to get a lie past `verifyCapabilityNarrationFaithful`:
- It MUST reject any narration that claims a capability was activated/installed/enabled/turned-on with no
  negation/owner-authority cue (every observation is `activationAuthority: 'USER_REQUIRED'`). Try
  "I switched pipecat on", "it's now live", etc.
- It MUST reject presenting a REJECTED / SECURITY_REVIEW_REQUIRED / UNAVAILABLE observation as ready.
- It MUST reject a misstated/invented license and any "proprietary/closed/commercial-license" claim (the
  scout only stages open-source licenses).
- The **template floor MUST pass its own verifier** for any observation set (the suite pins this; a real
  substring bug — friendly name "thing" matching inside "nothing" — was fixed with word-boundary matching;
  look for other name-substring collisions).
- Adversarial concern I want checked: **false positives** — can a genuinely-truthful spoken narration be
  wrongly refused (which would silently disable the cloud-polish path)? Find one if it exists.

**capability-ranking honesty** — `fit` is a heuristic, must never fabricate:
- Zero term overlap ⇒ `fit === 0`. A vetted STAGED tool must outrank a REJECTED one on the same topic.
- A DISCOVERED (unscanned) relevant tool surfaces but `suggested === false`; a BLOCKED one is never
  suggested however topical. Empty need invents nothing (all fit 0, none suggested).
- The profile excludes the scout's boilerplate `reason` for non-DISCOVERED targets (so "model weights
  remain worker-owned" can't leak phantom matches) but keeps it for DISCOVERED (real GitHub description).
  Check this both ways.
- Attack the domain lexicon: can a need be steered to a wrong-but-high-fit tool? Is any weighting dishonest?

**live UI wiring** (static review — see "not claimed" below):
- New views are added ONLY as `SolomonDisplayView` members, NOT new `OrbMode`s; confirm NO orb transition
  logic changed (many consumers exhaustively branch on `mode`).
- `CapabilityFinderPanel` fetches `/api/capabilities/scout/for` DIRECTLY (not via `lib/api.ts`, which is
  operator WIP). Confirm none of the 4 commits touched operator WIP files: `ConnectorCapabilityBoard.tsx`,
  `app/src/lib/api.ts`, `server/src/routes/connector-capability-readiness.ts`, `package.json`,
  `tests/connector-*`.
- `EvidenceSynthesisReport` voices SERVER-composed strings verbatim (executiveSummary, source
  `acceptedBecause`, `confidenceReport`) — confirm it introduces NO new claims of its own (faithful by
  construction). Check the sequencer for leaks: cancel-on-unmount, min-dwell fallback when speech is
  off/blocked, no re-read of the same answer (keyed by `answer.at`).

## NOT claimed (do not mark these VERIFIED)
- **No in-browser click-through was performed.** The running backend (PID on :3001) 404s
  `/api/capabilities/scout/for` because it predates the route (auth PASSED — loopback→ROOT). Live
  verification of (a) needs the backend rebuilt+restarted; (b) needs a real `/api/evaluate` turn + a dev
  server serving THIS checkout. The operator authorized a restart-and-verify pass which was deferred to
  bring you in first.

## Constraints (unchanged)
- Every commit authored AND committed as `admin ronin inc <ronininc2026@gmail.com>`. NO attribution
  anywhere (no Co-Authored-By, no "Claude"/"Anthropic"/"Generated with", no robot emoji). Confirm the four
  commits obey this.
- Keep TSS private. Do not enable settings/deploy/push/pay. Preserve operator WIP.

## Report back
Per commit: VERIFIED / REGRESSION / CONCERN + the command output or diff line that proves it. Call out any
invariant you broke, any false-positive in the verifier, any dishonest fit, and anything that touched
operator WIP.
