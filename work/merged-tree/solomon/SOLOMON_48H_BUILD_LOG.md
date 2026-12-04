# Solomon — 48h autonomous build log

**Started:** 2026-07-18 ~01:43 AM · Operator asleep · Directive: continuous passes toward the
North Star, risky changes allowed, **DO NOT COMMIT anything that could break until reviewed.**
Everything below is **uncommitted** in the worktree for your review.

Branch: `claude/overnight-engines` · Tree: `orb-console-primary-ui`

---

## 🔬 HOLISTIC DEBUG — one-pass multi-agent review + fixes  (all 18 findings fixed, installed)

Stood up the whole session's work and ran a multi-agent whole-change-set review (4 subsystem
reviewers → find → adversarially verify each). **18 findings survived verification, incl. 2 CRITICAL
egress bypasses.** All fixed + re-verified:
- **CRITICAL — external prompts leaked `structuredInputs` verbatim** (withholding `crmBlock` was
  defeated because customer data rode structuredInputs). → structuredInputs now WITHHELD from all
  external LLM prompts (anthropic/openai + adapters); localhost-llm (local) keeps it.
- **CRITICAL — firewall markers missed real PII** (name/email/phone/address/IBAN passed). → markers
  broadened (email/phone/IBAN/PII-field-keys), `redactResearchQuery` now actually CALLED on every
  outbound query, card detection Luhn-validated so ISBN/tracking/market-cap no longer false-block.
  Proven 11/11 (`scratchpad/egress-test2.mjs`).
- **HIGH — voice onset-merge stale buffer**: `hotWindowSpeech` (clap-follow-up/barge path) didn't
  clear `this.captured`, so the prior command was re-transcribed. → now cleared. (voice harness 8/8)
- **HIGH — Kokoro cancel/respawn clobber**: killed child's async exit/data handlers clobbered the
  fresh child. → child-identity guard (`child !== proc`) on all handlers.
- **HIGH — per-node recordId cross-tenant collision**: default recordId omitted tenantId. → tenant-
  scoped. (+ WAL/foreign_keys pragmas on node DBs)
- **HIGH — spatial `move` misroute + dead-end**: substring regex + move never escalated. → word-
  boundaried verbs + move escalates to LLM when no target. (spatial 10/10; delta now truly compact)
- **MEDIUM — gateway acquisition URL unscanned; block paths not audited**: → URL now firewall-scanned;
  both input+output BLOCK paths persist a fail-open ledger record.
Server tsc 0, all suites green, built + installed. (One MEDIUM left as a documented design choice:
the connector gate lets a never-granted scope proceed under operator-confirmed+APPROVED — opt-out,
by design, to avoid breaking connectors that never established a grant.)

## 🛡 EGRESS FIREWALL — customer data can't leave on the research/advice lane  (built + verified, uncommitted)

Operator defined the data-flow security model (research reach-out = inbound-only; customer-data
egress only via approved connectors for business ops). Audit found the violation + gaps; all now
closed:
- **New `server/src/runtime/egress-firewall.ts`** — payload-level fail-closed backstop
  (`assertResearchEgressClean`) + `redactResearchQuery`. Proven 9/9 (`scratchpad/egress-test.mjs`):
  clean research passes; CRM blocks / tenant-user ids / SSN / card BLOCK; connector lanes untouched.
- **External-LLM lane** (`providers/{anthropic,openai}.ts` + `providers/adapters/{anthropic,openai}.ts`):
  the CRM/customer context block is now **withheld** from third-party prompts (customer-context
  reasoning stays local) + backstop on the built prompt.
- **Search lane** (`enrichment/search-api.ts` Tavily/Serper, `providers/perplexity/execute.ts`):
  backstop on the outbound query.
- **Connector egress gate** (`connector-orchestration-runtime.ts`): permission-grant check wired into
  `executeApproved` — an explicit denied/revoked/expired scope now **fails closed** before any
  transport leaves (never-asked proceeds under the existing operator-confirmed+APPROVED gate, so the
  flow isn't broken).
- **Generic adapters** (`adapters/generic-{webhook,rest}.ts`): added `assertOutboundChannelAllowed`
  so an arbitrary configured host can't egress unless its channel is explicitly approved.
- **Gateway identifiers** (`internet-governance.ts`): dropped `tenantId`/`userId`/`purpose` from the
  Ronin-gateway acquisition POST — only the target URL + approval flags leave.
- **Browser orchestration** (`desktop/main.mjs`): search/open-url now **PII-screens** the query
  (blocks customer/personal data from reaching Google) and opens in a **private/incognito** window so
  the reach-out doesn't carry the operator's logged-in identity.

Verified: server `tsc` 0 errors, builds clean, egress test 9/9, main.mjs syntax OK. Default posture
was already fail-closed (internet OFF by default); this makes the model STRUCTURAL when external is on.

---

## 📦 PER-NODE DATABASE ROUTER — compaction doctrine #2  (built + verified, installed)

Operator: each node under the Decision Console gets its own SQLite; nodes don't cross-talk; Solomon
jumps into the specific node per request and pulls only what it needs — no monolith scan, no Postgres.
**Finding first:** the core already defaults to local SQLite (`SOLOMON_PROVIDER ?? 'local'`) — **no
Postgres server is required for Solomon to run**; `pg` is only the optional Postgres *connector*. The
real gap was that most storage hits one monolithic `solomon.db` via `getDb()`.

**Built (`server/src/storage/db.ts`, additive — monolith untouched):** `getNodeDb(nodeId)` opens the
isolated `nodes/<id>.db` lazily + cached (O(1) targeted access), plus `putNodeRecord` /
`getNodeRecords` for targeted reads by kind/key. Proven 5/5 (`scratchpad/pernode-test.mjs`): nodes
isolated, targeted key read returns exactly what's asked, **nodes do NOT cross-talk**, upsert clean.
Server `tsc` 0 errors, builds clean, installed.

**Remaining per-node work (next, careful — it's a real refactor):** migrate node-scoped storage off
the monolithic `solomon.db` onto `getNodeDb()` module by module; and lazy-load `pg` (dynamic import)
so it's not bundled by default (compaction). Deferred deliberately — big-bang storage migration is
risky to rush; the router + pattern are in place to do it incrementally.

---

## 🎨🗄🗣 THREE IN ONE — visual layer + per-node history + streaming voice  (built, installed, verified)

**#1 Visual layer (browser render adapter + walkthrough).** New `Explore / Spatial Twin` section
(nav + `SpatialWalkthrough.tsx`): renders the live scene graph from `/api/spatial` as styled 3D
buildings, click one to focus, type/say a change, and the returned compact DELTA is applied to pixels
(the building visibly restyles; others untouched). One render target among several — Godot/AR are the
same delta contract on a richer sink. **Browser-verified** on the dev server (Explore renders, scene
loads live). Focus source (cursor→gaze) + render sink are pluggable — surface-agnostic, AR-ready.

**#2 Per-node storage — second real consumer + honest finding.** Added per-node **turn history**
(undo/audit) in the isolated `spatial` node DB — verified LIVE (a reshape logs an entry retrievable at
`/environment/:id/history`). Honest finding on "migrate other stores": the remaining monolith stores
(`outcomes`→hash-chained to `decisions`, `ledger`, `tenants`, `global-learning`) are the **governance
spine** — cross-cutting + tamper-evident — and CORRECTLY stay in the shared DB. Per-node is for
genuinely ISOLATED node data (spatial scenes/history + future features); blindly migrating spine
stores would break their chains. So the router + two real consumers are the right realization of
compaction #2; new node-isolated features adopt it, the spine stays central by design.

**#3 Voice bug 5 — streaming reply.** `ollamaReply` now streams and **returns the moment the first
complete sentence is formed** (`firstCompleteSentence`, tested 5/5), instead of waiting for all tokens
or the 7s timeout. This cuts wait-to-first-word AND kills the timeout→"Okay." fallback (a partial
streamed sentence is returned even if the model stalls). Deterministic engine-acks + the time tool
still short-circuit instantly; this only helps the free-form LLM path.

All: app/server `tsc` 0 · sentence 5/5 · per-node history live · built + installed + healthy.

## 🆓 FREE/PAID RUNTIME TIER — the public mobile on-ramp  (built, installed, verified)

Operator's product model: a FREE public mobile Decision Console runtime (governed reasoning +
internet "better context" + voice + orchestration + email — beats ChatGPT/Claude, proves the
marketing) as the on-ramp; the PAID full runtime unlocks the BUILDING engines (CodeGen, Fabrication,
Titan). New `server/src/runtime/runtime-tier.ts`: `getRuntimeTier()` (env `SOLOMON_RUNTIME_TIER=free`,
**default FULL so the desktop is unaffected**), `tierAllows()`, `capabilityMatrix()`, and
`requireBuildingTier` middleware → gates `/api/{spatial,execution,codegen,fabrication}` to FULL,
returning **HTTP 402 `PAID_CAPABILITY` + upgrade URL** for FREE. `GET /api/entitlement` now exposes
`runtimeTier` + `capabilityMatrix` so the free app shows what's live and upsells building.
**Proven 8/8** (tier logic + middleware) + **verified live**: full runtime → building route 200,
`runtimeTier=FULL`, all capabilities true, reasoning works; free (env-simulated) → building 402,
reasoning/connectors open. Server tsc 0.
**Still to build:** the mobile app packaging (PWA/native shell) of the free-tier console, set to
`SOLOMON_RUNTIME_TIER=free`, served from the website — the compaction doctrine already makes it
phone-viable.

## 💻 CODE EXPLORATION — the DimOS loop over a CODEBASE  (built, installed, verified live)

The next phase: prove the spatial loop is ENVIRONMENT-AGNOSTIC by applying the exact same
perceive → resolve-focus → skill → delta contract to CODE — your "same thing should happen in
CodeGen" vision. New `server/src/spatial/code-exploration-engine.ts` + `code-scene-store.ts` +
`/api/spatial/code/*` routes:
- **Perceive:** a file's symbols (function/class/interface/enum/type/const) become the "scene."
- **Focus:** resolve a symbol by name/line ("that component").
- **Skill:** a DETERMINISTIC AST refactor via the **local-coding-runtime** (previously ORPHANED, now
  wired): rename / add-field / remove-field / add-import / add-enum-member. Vague intent → the same
  `INTENT_NEEDS_LLM` escalation (model-surgical, never guesses); the changed source returns as a
  compact delta.
- **Per-node:** code scenes persist in the isolated `codespace` node DB (third per-node consumer).
**Verified 6/6** (`scratchpad/code-explore-test.mjs`) + **LIVE over HTTP**: seed a file → perceives
`interface PricingCard` + `function renderPricing` → "rename it to PriceTag" pointing at PricingCard
→ ok, op=rename, **edits=2, PriceTag present, PricingCard gone** (signature + refs). Server tsc 0.
This wires coding sovereignty into a real governed feature AND proves the loop generalizes — the same
core reshapes a building or refactors a symbol; a future render adapter shows either.

## 🛰 DimOS LOOP — WIRED LIVE + governed + per-node persisted  (built, installed, verified end-to-end)

Turned the spatial core from a disconnected pure function into a real feature:
- **`server/src/routes/spatial.ts`** (mounted `/api/spatial`): `POST /environment` (seed a scene),
  `GET /environment/:id` + `/environments`, `POST /turn` (perceive → resolve focus → skill → delta,
  persist). Tenant-scoped.
- **`server/src/spatial/spatial-scene-store.ts`** — scenes persist in the isolated `spatial` node DB
  via the per-node router: **the first real consumer of `getNodeDb` (compaction #2 in production).**
  Targeted read by environmentId; tenant-isolated.
- **`server/src/spatial/spatial-style-planner.ts`** — the SURGICAL model escalation: on a restyle
  intent the deterministic map can't resolve, the route calls the LOCAL model
  (`runOllamaStructuredGeneration`, JSON-constrained) and re-runs through the SAME engine. Fails soft
  to graceful escalation when no local model is present.
- Engine now accepts an explicit/LLM-resolved style so there's ONE execution + governance path.

**Verified LIVE over HTTP** (installed app): seed a 2-building town → `POST /turn` "make that building
more futuristic" pointing near b2 → `ok=true resolved=b2 delta={material:brushed-metal, emissive, glass
panels, era:futuristic} deterministic=true` → `GET /environment` confirms **b2 futuristic, b1 untouched
brick, persisted.** Store suite 5/5, engine suite 10/10. This is "walk up, point, reshape it" — real.
**Next for DimOS:** the Godot render adapter (scene-graph feed + apply delta to pixels) and the shell
walkthrough surface (cursor→gaze focus) — the visual layer on this proven governed core.

## 🧭 SPATIAL EXPLORATION ENGINE — the DimOS loop core  (built + verified, NOT installed — testing at the end)

`server/src/spatial/spatial-exploration-engine.ts` — the surface-agnostic core of the DimOS synthesis:
`perceive(compact scene graph) → resolveFocus("that building") → typed skill → compact DELTA`. Focus
source (cursor/gaze/hand) and render sink (screen/Godot/AR headset) are pluggable adapters; the loop,
awareness, and governance are identical across all. Compaction doctrine baked in: skills return
DELTAS not geometry (phone renders "massive" from "tiny"); the intent→style planner is DETERMINISTIC
first (`planStyleFromIntent`) with the LLM reserved as a SURGICAL fallback (an `INTENT_NEEDS_LLM`
escalation signal), never a crutch. Proven **10/10** (`scratchpad/spatial-test.mjs`): point-near →
resolves the right building; "make it futuristic" → compact restyle delta (only style changed);
graph mutates in place; other objects untouched; label/id/point focus all resolve; unknown intent →
LLM-escalation signal; clean failures. Server `tsc` 0 errors.
**Next for DimOS:** the render/focus ADAPTERS (Godot scene-graph feed → this core → delta back to
Godot; cursor→gaze later), the LLM planner for the escalation path, and wiring into the shell.

## ⚡ pg LAZY-LOAD — compaction  (built + verified)

`server/src/providers/postgres-client.ts`: `pg` is now a type-only import + dynamic `import('pg')`
inside the pool factory, so the heavy Postgres driver **never loads on the boot path or default
bundle** — it's pulled in only if a Postgres CONNECTOR is actually used. Core runs on local SQLite;
"no Postgres server required" is now also true of the runtime footprint. Server `tsc` 0 errors.

---

## 🔴 LIVE HOTFIX — self-clap interrupted every reply  (installed)

Operator reported: "responds immediately, craps out, doesn't finish." Log proof: every turn
synthesized + started speaking, then a `session_end "single_clap"` fired ~1.3s in →
INTERRUPTED → aborted. **Solomon's own playback leaks into the mic and the clap detector read it
as a single clap**, self-triggering "end session" mid-reply. Not the operator clapping — it fired on
every turn, including in the audio tail just after playback.

**Fix (`desktop/main.mjs`, `noteAddressingClap`):** never run clap detection while Solomon is
SPEAKING/SYNTHESIZING, plus a 900ms cooldown after playback so the tail/echo can't trigger it
either. Single-clap-to-end and double-clap-to-summon still work from idle (clap after Solomon
stops). Mid-reply interruption is still available by voice (barge / "Solomon stop") — which was
always the reliable path anyway. Syntax clean, harness 8/8, installed.

### Hotfix 2 — background noise started false command turns  (installed)

Open-mic session follow-ups (`noteSessionSpeech`) triggered a new command when 8 frames cleared
**rms 0.006** — that's ambient level (a fan/HVAC/keyboard clears it), so room noise kept starting
turns. (My clap fix made this more visible: the session no longer self-ends, so it stays open-mic.)
**Fix:** raised the bar to a speech level — sustained **rms > 0.05** for ~360ms (12 frames, decay
−2) AND a genuine **peak > 0.12** inside the run (steady hum holds energy but doesn't spike like a
spoken word). Your speech peaks ~0.31, so it clears both; room noise clears neither. Also now logs
`followup_speech peakRms` so the real levels are visible if it needs tuning. **Tuned from your
speech level (0.31) since the log had no captured noise sample — if it now misses your voice or
still catches noise, tell me the symptom and I'll adjust `SESSION_FOLLOWUP_RMS/PEAK`.**

---

## ☀️ MORNING BRIEFING (read this first)

**What's installed right now:** `/Applications/Solomon.app` = M0 voice fixes + governance
(output-rail enforcing + persisted) + live twin overlay. Boots clean, server health up ~6–8s.
**Nothing is committed** — every change is uncommitted in the worktree per your instruction. Review
the diff, then commit what you approve.

**⚠️ FIRST: re-grant microphone permission.** I re-signed the app 7 times tonight (each fix =
rebuild + adhoc re-sign), and macOS resets an app's mic permission every time the code signature
changes. So the voice runtime won't arm until you re-enable it: **System Settings → Privacy &
Security → Microphone → turn Solomon ON** (toggle it off/on if already listed), then relaunch. Until
then the app runs fine but the wake spotter won't start (this is expected, not a regression — the
arm path is intact, it just needs mic access + you engaging). This is inherent to adhoc signing; a
real Developer-ID signature (M4) fixes it permanently.

**What YOU need to test (needs the mic / your eyes — I can't):**
1. **Voice, full loop.** Double-clap → speak → Solomon should complete a turn (was 0/15). Barge
   mid-reply → should stop+listen fast and transcribe your follow-up (not `stt_empty`). Quiet/false
   triggers → should log `capture_abandoned`, no long dead cycle.
2. **Twin overlay.** Run any engine/mission → a live twin panel should appear bottom-right, tinted
   to the engine.

**Passes done:**
| # | What | Verified by | Installed |
|---|------|-------------|-----------|
| 1 | M0 voice: 4 of 5 bugs (onset-merge, real cancel, empty-capture guard, fast barge) + honest STT telemetry + 2 self-caught edge bugs | harness 8/8 + boots clean | ✅ |
| 2 | Governance: OUTPUT rail now fails closed ("governed" was cosmetic) | rail test 7/7 + 3 live turns ALLOW | ✅ |
| 3 | Live Digital Twin overlay mounted (was built, orphaned) | **👁 SEEN LIVE in browser — appears on a real mission, engine-tinted, real evidence state** | ✅ |
| 4 | Durable guardrail audit trail (was ephemeral) | **read back from the live ledger** | ✅ |
| 5 | Sanctum reachable in nav (completes the 4-section shell) | **👁 SEEN LIVE — Home/Decision/Sanctum/Settings** | ✅ |

**🔓 STRATEGIC UNLOCK (changes everything for UI work):** the customer UI **is** browser-verifiable
after all — the ROOT wall only gates privileged features. Run the app's Vite dev server
(`cd app && npx vite --port 5173`, proxies `/api`→:3001) and load `localhost:5173` in a browser: the
full Decision Console / Home / Sanctum / Settings render with **no login** (customerOpenMode), Home
has a **text composer** (type a command + Send — no mic needed), and the front door works end-to-end
(ask → governed "review before routing" → real hedged answer on the orb + live twin overlay with
honest evidence state). I verified the overlay + Sanctum this way, and typed "Should I invest in
solar panels…" → got a real governed answer + the green-tinted twin panel flagging LOCAL-ONLY
evidence. **This means the M1 surface-de-mock work is now verifiable by me without your eyes** — I
left the dev server running on :5173 for you. (Saved to memory so future sessions know.)

**Deliberately NOT done unattended (too risky without you):**
- **Bug 5 — streaming/instant-ack reply** (the 2.7–7.3s gemma wait). Replies are one sentence so
  token-streaming buys little; the real win restructures the speak stage — I won't risk the voice
  loop blind. Let's co-test it. Turns still COMPLETE without it, just with a pause before speaking.
- **UI de-mock replacements** (evidence cards, studios). Blind changes to the hot path risk showing
  empty instead of pretty mock. The ROOT bootstrap wall blocks my browser from verifying pixels, so
  these wait for your session. (The additive overlay was safe because it self-hides.)

**My rule while you're out:** aggressive on code, conservative on installs — I only install builds I've
verified don't break the core loop; risky/unverifiable work is written + typechecked + left
uncommitted-and-uninstalled with a note, never shipped over a working build.

---

## PASS 1 — M0: Voice completes a turn  (STATUS: implemented, built, installed, harness-proven)

The live 15-turn test showed 0 clean completions. Root-caused to 5 bugs. Four are fixed in this
pass; the 5th (streaming reply) is the next pass. **Installed to /Applications and boots clean**
(server health up ~8s, wake spotter running, no startup errors). Live speech test is yours.

### Files changed (all uncommitted)
- `desktop/main.mjs`
- `desktop/packaged-speech-orchestrator.mjs`
- `desktop/packaged-speech-runners.mjs`

### Fixes

**Bug 1 — `stt_empty` on barge (the biggest one).** The operator's barge onset is captured into
`preRoll` while Solomon is still SPEAKING, but STT only transcribed `this.captured` (post-wake) —
so whisper got a ~6-frame tail and returned empty. **Fix:** in `runCommandTurn`, merge the
handed-off pre-roll into the buffer STT/VAD read, **gated to follow-up sources** (`barge_in`,
`session`) so working wake-word turns are untouched. `trimFramesToSpeech` + `stripPhrases` still
strip silence/wake-word, so no ambient/echo leaks in.
_Proven:_ harness Test 1 — barge turn feeds STT pre-roll(3)+captured(2)=5 frames; wake turn feeds
only captured(2).

**Bug 2 — same sentence synthesized 3× (~10s wasted).** `kokoro.cancel()` was a literal no-op, so
superseded turns ran their synth to completion and re-synthesized identical text. **Fix:** real
generation-aware cancel — a `cancelEpoch` drops queued superseded cues in `doSynth` before they
touch the process; an in-flight synth is rejected immediately and the warm child is killed+respawned
**only when actually mid-synth** (barges are SPEAKING-gated where nothing is in flight, so no
respawn storm). Interrupt now passes the new generation to `cancel()`.
_Proven:_ harness Test 3 — in-flight synth rejected as `cancelled`; superseded gen-5 cue dropped as
`superseded` without touching the process.

**Bug 3 — false barges ran full dead cycles (the 21s/38s/44s turns).** A phantom trigger captured
silence (voiceFrames 0, peak ~0.01) yet churned the whole pipeline and answered "Okay." to nothing.
**Fix:** empty-capture guard in `driveCommandTurn` (`voiceFrames===0 && peakRms<0.03`, a floor far
above echo ~0.01 and far below speech ~0.3) → new `orchestrator.abandonTurn()` returns to
ARMED_LOCAL cheaply. Also: the 450ms wake-tail guard no longer applies to barge/session captures
(no wake word there), so real short barges aren't starved.
_Proven:_ harness Test 2 — abandonTurn returns to ARMED_LOCAL, zeroizes buffers, never invokes STT.

**Bug 4 — barge stop+listen spiked to 137–327ms (target <100ms).** The listen window was gated on
the OLD turn's `turnInFlight` clearing, which waits on uncancellable synth/HTTP. **Fix:** open the
window synchronously and log `barge_listen` immediately (interrupt already transitioned to
HOT_WINDOW); defer `driveCommandTurn` behind `turnInFlight` off the hot path. Latency now reflects
only the synchronous accept.
_Not independently unit-tested (tangled with module state); syntax-checked, logic is a straight
restructure._

**Telemetry fix (bonus, quality-safe).** `stt.transcribed durMs` was the WAV's audio length (why it
read 12000ms). Now emits `audioMs` (length) + `transcribeMs` (true wall-clock) so latency numbers
stop lying.

### Verification
- `node --check` clean on all three files.
- Deterministic harness `scratchpad/m0-harness.mjs`: **8/8 pass** (replays the real orchestrator +
  real Kokoro runner through the exact failure conditions).
- Build: app + desktop bundle OK. Install: signed (adhoc), boots, server health up, wake spotter up.

### What to watch on your live test
- A barge mid-reply should stop+listen fast and the follow-up should transcribe (not `stt_empty`).
- False/quiet triggers should log `capture_abandoned` instead of a long dead cycle.
- No repeated identical `narration.synthesized` after a barge.
- `stt.transcribed` now shows `transcribeMs` (real) alongside `audioMs`.

### Known residual (next pass)
- **Bug 5 — governed reply blocks 2.7–7.3s** (non-streamed gemma). This is the biggest remaining
  first-word latency. Architectural (stream tokens → incremental Kokoro cues, or instant ack).
  Being done next.
- `render_http:0 → DEGRADED` seen once at old-session shutdown was **transient** (endpoint returns
  400 to an empty body now = reachable), not a code bug. Will keep an eye on it under live load.

---

## PASS 2 — Governance spine: make "governed" actually true  (STATUS: implemented, built, tested)

**File changed (uncommitted):** `server/src/routes/conversation.ts`

The inventory found the CANONICAL_OUTPUT rail's "ENFORCING" label was cosmetic: it computed a
BLOCK decision (unsupported execution/completion claim with no proof node, or a leaked secret) and
recorded it — but **never acted on it**, so the offending response still returned. De-facto SHADOW.

**Fix:** the output rail now **fails closed**, mirroring the input rail — on a BLOCK the packet
(which carried the offending narration) is withheld via new `outputBlockedTurnData()`; transcript,
mission and the full decision list are preserved for audit; no packet ⇒ the voice path speaks
nothing false.

**Why it's safe (verified, not asserted):**
- The BLOCK conditions are narrow (`FALSE_EFFECT_PATTERNS`: "email was sent", "deployment complete",
  "connector ready", "mark X as executed"; `SECRET_PATTERNS`: key formats). Normal replies can't
  trip them.
- **Live-server proof:** 3 normal turns ("large language models", "what time is it", "summarize my
  project") all decided `CANONICAL_OUTPUT: ALLOW (CLEAN)`.
- **Deterministic proof** (`scratchpad/outrail-test.mjs`, 7/7): normal/clarification/question replies
  ALLOW; false-completion + false-sent claims with no proof BLOCK; the SAME claim WITH a proof node
  ALLOWs (not over-blocked); secret leak BLOCKs.
- Server `tsc --noEmit`: 0 errors.

**Deferred (next micro-pass, needs care):** durably persist the `guardrailDecisions` array. The
`conversation_turns` table is fixed-schema (no migration tonight); the low-risk route is to attach
the decisions to the tamper-evident **ledger** `responsePayload` (JSON, no schema change) so there's
a durable, tamper-evident guardrail trail — the gap the inventory flagged.

---

## PASS 3 — Mount the live Digital Twin overlay  (STATUS: implemented, built, installed)

**File changed (uncommitted):** `app/src/App.tsx` (import + one mount).

The North Star calls for a "live holographic twin overlay." `HolographicTwinOverlay.tsx` was already
built — it reads **real runtime state only** (`useActiveEngines` + `useActiveMissionSnapshot`, no
fabricated evidence), tints itself with the same blended engine hue as the orb, and collapses to a
single orb — but it was **mounted nowhere**. Now mounted once inside `SolomonDashboardFoundation` so
it floats over EVERY section whenever an engine is active or a mission is live.

**Why it's safe (zero idle regression):** the component returns `null` when no engine is active and
no mission is live (`if (!active) return null`), and its CSS is `position: fixed` (bottom-right,
z-index 2200) — so it cannot touch the idle layout of any existing screen. It only appears on real
activity.

**Verification:** app `tsc --noEmit` 0 errors; built + installed. **Live visual confirmation (the
overlay appearing on an active mission) is yours** — the ROOT bootstrap wall blocks my browser from
driving the packaged UI, so I can prove it compiles/mounts/ships but not screenshot it live.
Trigger any engine/mission (voice or typed command) and the twin overlay should appear bottom-right,
tinted to the active engine, showing the mission + live evidence state.

---

## PASS 4 — Durable guardrail audit trail  (STATUS: implemented, built, installed, VERIFIED LIVE)

**Files changed (uncommitted):** `server/src/storage/conversation-governance.ts`,
`server/src/routes/conversation.ts`.

The inventory flagged guardrail decisions as ephemeral — returned in the HTTP response but never
stored. **Fix:** a compact projection of every rail's decision (decisionId, stage, mode, decision,
reasonCodes, latencyMs — no raw content) is now written into the **tamper-evident ledger**
`responsePayload`. No schema migration (the ledger payload is JSON), append-only so prior hashes are
untouched.

**Verified live in the packaged app** — fired a turn, read
`…/solomon-desktop/runtime/data/sqlite/solomon.db`:
```
ledger sol_led_mrq5k6ex… guardrailDecisions PERSISTED (3):
    - INPUT ENFORCING       => ALLOW  ["CLEAN"]
    - INPUT SHADOW          => DEGRADED ["SEMANTIC_NOT_READY"]   (NeMo sidecar absent — advisory, fine)
    - CANONICAL_OUTPUT ENFORCING => ALLOW  ["CLEAN"]
pre-fix records: guardrailDecisions absent
```
This also confirms the PASS-2 output rail runs ENFORCING live. Server `tsc` 0 errors.

**Governance spine status:** output rail now enforces + all decisions persist. Remaining spine gaps
(retrieval/tool rails on the evidence path; semantic rail on OUTPUT; mounting the orphaned
`governance.ts` dashboard) are noted for later passes.

---

## PASS 5 — Self-review of the M0 voice changes (caught 2 of my own bugs)  (STATUS: fixed, installed)

**File changed (uncommitted):** `desktop/main.mjs`. Re-audited my own PASS-1 changes for edge cases
before your live test — found two and fixed them:

1. **Empty-capture guard could drop a valid barge.** My guard (`voiceFrames===0 && peak<0.03`) only
   sees the capture window, but a barge/session follow-up's onset lives in the orchestrator's
   pre-roll. A short barge (onset in pre-roll, silence after) would have been wrongly abandoned.
   **Fix:** the guard now applies ONLY to sources whose whole command is in the capture window
   (wake/PTT/clap). Barge/session are gated instead by the orchestrator's onset-merge + VAD (bar
   `rms>0.004`), which sees the pre-roll and fails fast on true silence — so a false barge still
   can't run a full turn, but a real one is never dropped.
2. **Barge could park the machine in WAKE_ACCEPTED.** The Phase-1/2 split opens the window
   synchronously then defers the turn behind `turnInFlight`; if the old turn ever failed to unwind
   within 1500ms, the machine sat in WAKE_ACCEPTED with no expiry. **Fix:** on that (rare — barges
   are SPEAKING-gated where playback is killed fast) timeout, `abandonTurn()` back to ARMED_LOCAL so
   the operator can just speak again instead of a wedged session.

Verified: `node --check` clean, harness still 8/8, built + installed. This is the settled voice
build for your test (checkpoint 6).

---

## PASS 6 — Sanctum reachable in the nav  (STATUS: implemented, built, installed)

**File changed (uncommitted):** `app/src/App.tsx` (2 nav lists).

Sanctum is one of the 4 target sections (Home / Decision / Sanctum / Settings) and its content
(`SanctumSection`) already renders for `tab==='sanctum'` — but it was **absent from the nav**, so it
was unreachable by click. Added `['sanctum', 'Sanctum / Reference Library']` after the Decision
Console entry in both nav lists. Additive (routes to an existing, rendering component); the
tab↔dashboard mapping already handles `'sanctum'`.

**NOT** collapsing the nav to 4 items yet — removing History/Fabrication/CodeGen/Titan depends on
the reward-door engine-routing being finished (else those surfaces get orphaned). That's a
coordinated M1/M2 step for when you're back.

Verified: app `tsc` 0 errors; string confirmed in the packaged renderer bundle. **Visual check is
yours** (bootstrap wall) — click "Sanctum / Reference Library" in the nav; the source/reference
library should open.

---

## WHERE THIS LEAVES US  (checkpoint 7 installed)

**Installed & verified:** M0 voice (hardened) · governance (output-enforcing + persisted) · twin
overlay · Sanctum nav. App boots clean every time; server health ~6s.

**Fastest path from here (unchanged from the A→B plan, minus what's done):**
- **M0 finish:** bug 5 (streaming/instant-ack) — *co-test with you.*
- **M1 (surface stops lying):** honor `workflowRoute` in IdeaStudio (auto-route to every engine, not
  just codegen); de-mock evidence cards + reward-door studios (real APIs already exist) — *needs your
  eyes to verify pixels; I'll pair on it.*
- **M2:** surface the real Godot PNG in the shell + interactive node drill-through.
- **M3:** wire the (proven) local coding runtime to governed routes so "build/refactor/commit locally"
  is real end-to-end.
- **M4:** Apple Developer ID signing/notarization (external, start early) + scrub name/path leaks.

I kept going on everything safely verifiable without the mic/UI; the rest is paired work so I don't
ship blind changes over a working build.

---

## Pass N+1 — 2026-07-18 PM: voice-reply root cause + free-tier client/PWA

**You captured: Solomon heard you correctly but replied "Let me look into that." every time.** Root
cause (measured live against your Ollama, not guessed):
- The reply model resolved to `gemma4:e2b` — a Gemma-3n MatFormer variant that streamed **ZERO tokens
  in 30s** on this box. So the 9s ceiling fired → null → the fallback phrase. Both `gemma4:e2b` and
  `e4b` are non-functional for a voice turn here.
- `qwen3:0.6b` **with `think:false`, warmed, on GPU** answers correctly in **~250ms** ("The capital of
  France is Paris." 243ms; "There are 7 continents." 306ms).

**Fixed (UNCOMMITTED, packaged + installed):**
1. Desktop `packaged-speech-live-runners.mjs` — replaced the model regex with `voiceModelScore()`
   ranking (qwen3:0.6b first, gemma-3n e2b/e4b LAST, embeddings excluded) + `SOLOMON_VOICE_MODEL`
   override. Verified: real reply in 306ms.
2. Server `ollama-local-provider.ts` — `getOllamaModel()` hard-defaulted to `llama3.2` (NOT installed →
   404 on every server reasoning call, so the governed turn was silently deterministic-only). Now
   installed-aware `pickBestGeneralModel()` (cached) + `think:false` on `runOllamaLocalReasoning`;
   `selectOllamaModel` fallback fixed. Verified: server reasoning `ok:true` via qwen3:0.6b.
   - Also analyzed the rest of the log: `superseded_during_playback` (17×) is mostly the **correct
     accounting of real barge-ins** (7/8 classifiable barges captured real speech) — not a bug; the
     final `render_http:0 → DEGRADED` was you closing the app mid-turn (server torn down).
   - Both fixes packaged into `/Applications/Solomon.app` (packaged .mjs is diff-identical to source;
     server bundle carries the fix). **Quit the stale Solomon instance + relaunch + re-grant mic.**

**Next phase — the FREE public mobile Decision Console (client + PWA), UNCOMMITTED:**
- `lib/runtimeTier.tsx` (`RuntimeTierProvider`/`useRuntimeTier`, reads `/api/entitlement`, `?tier=free`
  demo override), `PaidCapabilityUpsell.tsx`, and shell gating: free tier LOCKS the building nav (🔒 +
  "Upgrade to build"), routes to an honest upsell, shows a "Free runtime" badge. **No-op for FULL** — the
  desktop is untouched.
- PWA: `manifest.webmanifest` + `sw.js` (app-shell cache that NEVER caches `/api` or cross-origin —
  respects the egress/freshness model) + SVG/PNG icons + prod-only SW registration (skips Electron) +
  index.html tags + phone-first CSS. App **tsc 0 errors**, vite build clean, dist emits every asset.
- Verified by build + `curl /api/entitlement` (runtimeTier + capabilityMatrix live). The gating UI
  can't be seen in-browser here because the fresh dev DB hits the ROOT bootstrap wall and I won't
  create an admin account for you. **Still to build:** a HOSTED free-tier backend (SOLOMON_RUNTIME_TIER=
  free) so the PWA at ronininc.org runs without the desktop server — that's a where-to-host decision
  for you.
