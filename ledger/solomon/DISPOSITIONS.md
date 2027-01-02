# Solomon / TSS — Audit Clearance Dispositions, 2026-12-26

Lane: Solomon/TSS clearance. Owner: Robbie Glover (Ronin Inc).
Source tree worked: the Dec-20 VM snapshot of TSS at
`~/workspace/stack-completion-2026-12-20/solomon-lane/vm-build/tree` (read-only).
All fixes live in `~/workspace/audit-clearance-2026-12-26/solomon/`:
- `repo/` — git repo, baseline commit b9631ed (pristine snapshot), fixes committed
  on branch `audit-clearance-2026-12-26`, commit 76c7f8a. NOT pushed anywhere.
- `patches/` — server-src.patch (832 lines), app-src.patch, desktop.patch,
  generated against the pristine snapshot; they apply to that snapshot.
- `work/tests/` — 13 test files. Every test was re-run by the lane lead on
  2026-12-26 ~14:51 MST against the fixed copies: ALL GREEN (exit 0 each).
- `reports/` — per-cluster worker reports with file:line defect evidence.

Grade honesty: tests are unit/fixture-level proofs against the real fixed
modules (injected deps, temp roots, stub events where noted). No full
end-to-end server run, no live device, no Studio hardware was involved.
Nothing here is shipped: the fixes land in TSS only through the owner's
serialized TSS push, which this lane did not perform.

---

## S01 — P0 — Installed desktop 1.0.0 outdated remote-pairing compatibility policy
**Disposition: SEAT** (work order WO-S01, reports/S01-S13-S14.md)
Current-source pairing policy was verified sound in the snapshot: one-time
codes minted only for a direct local peer (routes/home-base.ts), 10-minute TTL,
burn after 8 wrong guesses, challenge-response mesh pairing with TOFU pinning
(runtime/home-base-access.ts, runtime/mesh-lan-transport.ts). No code defect in
current source; the installed Studio bundle is stale relative to main. Fix =
rebuild at the seat and verify the built bundle greps positive for
NOT_A_HOME_BASE / mintPairingCode / PeerIdentityChangedError before install,
then re-pair the Pixel. Host/origin protection was not touched, per the rule.

## S02 — P1 — Newly changed authorized route temporarily rejected
**Disposition: FIXED**
Defect: live-web route authorization flips instantly at the provider
(live-web-provider.ts listTools reads transport().connected()), but the tool
catalog checker served a 5-second TTL cache (control-surface/agent/catalog.ts
CATALOG_CACHE_MS=5000) and nothing invalidated it on live-web connect/disconnect,
so a just-authorized route was rejected for up to 5 s. Fix:
live-web-control-bridge.ts gains onConnectionChange; control-surface/providers/
register.ts wires flips to ToolCatalog.invalidate(). Test:
tests/run-s02.mjs — PASS with fix; the same fixture FAILS with the wiring
removed (stale window reproduced against exact source). Authorization strictness
unchanged (catalog re-lists and re-applies tenant overrides on next read).

## S03 — P1 — Canceled job can remain active after waiting for resources
**Disposition: FIXED**
Defect: runtime/heavy-job-admission.ts awaited the browser lock (no AbortSignal)
and a live RAM read with no cancellation re-check; co-run kinds (ffmpeg-encode,
browser) take a fast path that never re-checks, so a job cancelled mid-wait was
granted a lease and ran. Fix: three fail-closed signal re-checks (after browser
lock, after RAM read, immediately before lease creation) returning CANCELLED
and unwinding taken resources. Test: tests/S03-cancelled-after-wait.test.mjs
(real fixed module, injected deps) — ALL PASS, incl. not-cancelled control.

## S04 — P1 — Abandoned heavy task can stall waiting queue indefinitely
**Disposition: FIXED**
Defect: runtime/heavy-slot-manager.ts watchdog (5 min) was diagnostic-only;
the slot freed only on a voluntary release(), so an abandoned occupant stalled
the FIFO queue forever. Fix: hard max-hold bound (default 20 min, aligned with
the admission lease TTL; per-acquire maxHoldMs override); on expiry the
occupant is force-released, its late release() becomes a no-op, and the queue
drains. Quarantine preserved: an abandoned ollama-model occupant is marked
idle-resident, never assumed evicted; the verified-eviction gate still applies.
Test: tests/S04-abandoned-heavy-slot.test.mjs — ALL PASS, incl. quarantine case.

## S05 — P1 — Authorization interaction may wait indefinitely
**Disposition: FIXED**
Defect: runtime/credential-access-gate.ts stored one-time approvals with a
createdAt that was never read; an armed one-time authorization remained usable
indefinitely. Fix: ONE_TIME_APPROVAL_TTL_MS = 10 min (mirrors pending-intent);
expired approvals are deleted on sight and fall through to the existing
VAULT_ACCESS_APPROVAL_REQUIRED denial (DENIED, never approved); unparseable
timestamps count as expired. Test: tests/S05-authorization-expiry.test.mjs —
ALL PASS, incl. replay refusal and unconfirmed-action refusal (gate not weakened).

## S06 — P1 — Failed required durable audit write not surfaced
**Disposition: FIXED**
Defect: runtime/device-action-ledger.ts production sink caught appendLedger
failures, logged, and swallowed them; the executor then reported
COMPLETED/applied and device-comms-send reported 'sent' for irreversible sends
never recorded in the hash-chained ledger. Classification: this sink is the
sole durable record for device actions = required receipt. Fix: the sink logs
AND rethrows; a failed committed record makes executeDeviceAction reject, and
an earlier failure aborts before any later commit. Best-effort telemetry
(turn-audit, evidence-feed listeners, mac-action learning) was deliberately
left non-blocking and documented; already-fail-closed writers untouched.
Test: tests/s06-device-action-ledger.test.mjs (real modules, injected failing
append) — ALL PASS (4/4), incl. working-sink control.

## S07 — P1 — Invalid nonfinite estimates can corrupt budgeting
**Disposition: FIXED** (one leg fixture-grade, labeled)
Defects: caller tokenBudget bypassed bounded resolvers in runtime/coding/
repo-retrieval.ts and repo-map.ts (NaN/Infinity made every budget comparison
false → unbounded accumulation); runtime/answer-lane-budget.ts accepted a
finite-but-unbounded env pin and NaN totals (poisoned deadlines); runtime/
kingmaker-estimate.ts echoed non-finite measured fields and produced
"NaN-NaN days" for out-of-enum complexity; runtime/autonomy-measurement.ts
passed NaN/Infinity through raw. Fix: finite + bounds validation at each
boundary (retrieval 64..4096, repo-map 64..8192, lane ceiling
MAX_ANSWER_LANE_BUDGET_MS=300_000, non-finite lane total → exhausted budget
fail-closed, unknown complexity → HIGH, measurement fields floored/guarded).
runtime-capacity-plan.ts was checked and already guarded; unchanged. Test:
tests/s07-nonfinite-estimates.test.mjs — ALL PASS (8/8); valid-input control
byte-identical to pristine output ("3.3-4.9 days"). Fixture-grade leg:
repo-retrieval.ts was not imported in tests (heavy vector-index graph); its
identical one-line fix is proven via the repo-map leg and by inspection.

## S08 — P1 — Provider adapters do not consistently honor offline/network/consent
**Disposition: FIXED**
Defect: central policy existed (runtime/network-policy.ts, frontier-egress-
consent.ts) but enforcement was per-adapter: anthropic.ts and openai.ts made
live calls in execute() AND in isAvailable() health checks with no policy or
consent check; perplexity likewise; google/generic adapters checked execute()
but not isAvailable(); the router-level check was bypassed by direct
adapter.execute() callers. Fix: new runtime/provider-egress-guard.ts
(assertProviderEgressAllowed — local types pass, localhost destinations pass,
external destinations require network-policy STANDARD, external-LLM types
additionally require the external-llm channel approval AND frontier egress
consent, fail-closed); providers/provider-registry.ts wraps every adapter it
instantiates (wrapAdapterWithEgressGuard), covering execute() and
isAvailable() for all 13 built-in adapter types on every registry path.
Not covered, named: mobile-backend/provider-adapter-registry.ts is a separate
registry outside this choke point and was not changed. Test:
tests/s08-provider-egress-guard.test.mjs — ALL PASS (6/6).

## S09 — P1 — Voice file handling needs stronger local-owner scope and bounds
**Disposition: FIXED**
Defect: routes/voice-sidecar.ts /probe and /transcribe accepted an arbitrary
request-supplied wavPath; runtime/voice/local-voice-sidecar.ts transcribeLocal
checked only that the file exists, then handed it to whisper subprocesses — no
approved-location scope, no size or duration bound. Fix: new runtime/voice/
voice-file-policy.ts (assertApprovedVoiceFile): realpath-resolved path must sit
inside an owner-approved root (env-configured roots plus temp dir,
SOLOMON_DATA_DIR, ~/Hermes defaults), be a regular .wav with a parseable
RIFF/WAVE header, ≤32 MiB, ≤120 s by header math (both bounds env-overridable
within limits). Enforced inside transcribeLocal (covers routes, CLI, and the
media-evidence extractor) and pre-checked at both routes for explicit 400s.
Desktop speech modules were inspected: they consume the pipeline's own
session-temp recordings, not request-supplied paths; not changed. Test:
tests/s09-voice-file-policy.test.mjs — ALL PASS (8/8), incl. symlink-escape
and out-of-root rejections.

## S10 — P2 — Diagnostic seam retains raw prompts unnecessarily
**Disposition: FIXED** (test fixture-grade, labeled)
Defect located in the desktop seam, not the server: server diagnostic-mode.ts
retains no prompt text (grep-verified). desktop/main.mjs voice-pipeline
onEvent diagnostic trace wrote every event's raw text (spoken prompt /
transcript / answer) into the persistent userData/voice-debug.log,
unconditionally. Fix: the trace now logs textLength only; raw text is included
solely when SOLOMON_VOICE_TRACE_TEXT=1 exactly (any other value stays off).
Test: tests/s10-voice-trace-redaction.test.mjs — extracted-harness
(fixture-grade: Electron main cannot run headless here; the test extracts and
evaluates the actual shipped trace expression) — ALL PASS (4/4).
node --check on the fixed main.mjs passes.

## S11 — P2 — Installed voice resource paths/readiness may disagree
**Disposition: PARTIALLY FIXED — code fix done; remaining proof is SEAT**
Code defects proven and fixed: readiness (desktop/speech-readiness.mjs
buildVoiceRuntimeReport) probed only the packaged ONNX TTS paths and the
whisper STT fallback, while the runtime prefers Kokoro-ANE TTS and the
FluidAudio Parakeet STT lane — the two could disagree in both directions.
Fix: the report gains a tts-kokoro-ane piece and an stt-fluid-audio piece fed
by the runner's own availability rule (imported from kokoro-ane-tts.mjs,
wired in main.mjs voiceRuntimeReport). Test:
tests/s11-voice-readiness.test.mjs — PASS, incl. the pre-fix disagreement shape.
SEAT remainder (WO-S11, reports/S02-S11-S12.md): on the Studio, verify the
on-disk voice-runtime layout against wakeSidecarPaths(), confirm readiness
pieces match files present, and record which STT engine actually transcribes
and which TTS engine actually speaks. Open question only the seat can settle:
paths.parakeetV3 is passed into createWhisperRunners but never read there,
while deploymentPosture treats the v3 pin as the packaged-STT criterion —
whether the v3 pin is decorative on the installed build is a Studio
measurement, not a VM code question.

## S12 — P2 — Hermes readiness UI can imply availability before evidence
**Disposition: FIXED**
Defect: app/src/dashboard/hermesVoiceShell.ts static default state carried
hermesBridgeAvailable: true with no probe anywhere in app-src ever setting it;
the Personal Decision Console rendered "Hermes bridge=true" on first paint.
Fix: measured-state model — hermesBridgeReadiness
UNKNOWN | CHECKING | AVAILABLE | UNAVAILABLE plus hermesBridgeCheckedAt;
default is UNKNOWN / not available; the only path to available is
withHermesBridgeProbe, which requires probe.ok AND a non-empty timestamp
(fail-closed otherwise); the dashboard renders readiness + last-probe time
instead of the bare boolean. Test: tests/s12-hermes-readiness.test.ts via
tests/run-s12.mjs — PASS (default UNKNOWN, failed/timestamp-less/null probes
all land UNAVAILABLE). Note: wiring a live probe caller into the console is
product work beyond this finding; until one exists the surface honestly
reads UNKNOWN.

## S13 — P1 — Hosted TSS release CI red, no job-step results exposed
**Disposition: WALLED** (evidence)
Live read-only GitHub API check, 2026-12-26 ~14:47 MST: every workflow run in
the Dec 24–26 window concluded failure (Solomon Launch Test, Windows Install
Smoke, Solomon Android, Solomon macOS Build, Reality Gate) on main and all
sampled branches. Latest run 51946941878 (PR #452, 2026-12-26T12:21:14Z): all
4 jobs record steps: 0. Main-branch Reality Gate run 51892315908: job failed
6 seconds after start, steps: 0. Established: CI is red across the board and
fails before any job step executes, so no step output exists to diagnose from.
The cause is NOT determinable from any exposed surface and is not claimed
here. Standing house context (recorded 2026-12-19) is that this account's
Actions failures have been billing-related — context only; the API exposes no
billing evidence. Unblock: owner-level look at the Actions account state.
Until then local tests are the only test evidence that exists; they are not
a platform release gate.

## S14 — P1 — Phone transport PQC and actual speech behavior not proven
**Disposition: WALLED** (evidence) — proof owed is physical and owner-only
Existing evidence is emulator-grade only (signed QA 0.2.1-test/code14: 21 unit
tests, 11 emulator UI assertions, no cloud dictation fallback). Exact proof
still owed, all at the Studio after WO-S01 closes: (1) physical Pixel paired
to the rebuilt desktop via the one-time code flow; (2) speech round trip on
the physical Pixel — speak, on-device transcript, spoken reply — plus one
microphone-denied run that must fail closed; (3) transport receipt: captured
negotiated session parameters showing the hybrid post-quantum key exchange
actually negotiated (algorithm identifiers from the mesh secure-link
handshake), not merely configured — "PQC enabled" UI copy is not a receipt;
(4) pass/fail recorded per leg with timestamps. Owner-only legs: the owner's
voice, Pixel, and Studio. No VM action can substitute.

---

## Roll-up

- FIXED: S02, S03, S04, S05, S06, S07, S08, S09, S10, S12 (10)
- PARTIALLY FIXED: S11 (code fixed + fixture-proven; seat proof WO-S11 owed) (1)
- SEAT: S01 (WO-S01) (1)
- WALLED: S13 (CI cause not exposed anywhere), S14 (physical-device proof,
  gated on S01) (2)
- Pushes/merges/deploys performed: none. Fixes are local commits on branch
  audit-clearance-2026-12-26 in solomon/repo plus unified patches in
  solomon/patches, staged for the owner's serialized TSS push decision.
- Snapshot caveat: all code work is against the Dec-20 VM snapshot of TSS.
  Before the push, the serialized lane should re-diff the 20 changed files
  against current TSS main; the audit's S02 was reproduced against current
  main, and the snapshot instance fixed here is the same mechanism, but
  main may have drifted in the surrounding lines.
