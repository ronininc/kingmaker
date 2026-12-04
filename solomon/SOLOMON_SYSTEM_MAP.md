# Solomon — System Map & Rest-of-Work

_Generated 2026-08-16 from a read-only 4-domain code audit (102 items). Status is grounded in real file:line, not comments. Honest by design — no fake-success._

## The one-line truth

**The substrate is real; the work left is mostly PROVING it live, not building it.**

| Status | Count | Meaning |
|---|---:|---|
| ✅ **WORKS** | 30 | Proven end-to-end |
| 🟡 **PARTIAL** | 57 | Built + governed, but **never proven against a live account/device** |
| 🔴 **GAP** | 11 | Genuinely missing — build from scratch |
| ⚪ **SCAFFOLD** | 4 | Route/interface exists, no real impl |

The 57 PARTIALs are the story. They are not 57 separate jobs — they cluster behind **5 root unlocks**. Do the 5, and dozens flip green at once.

---

## The 5 root unlocks (highest leverage)

### 1. One real Google OAuth app → unblocks ~8 connectors
The **Connector OAuth Runtime** (OAuth2 + PKCE + token vault) is the single gate under Gmail read, Gmail send, Calendar, Contacts, Drive, Docs, Sheets. **No OAuth flow has ever completed** — every test injects a fake token.
- **Do:** register a Google OAuth client, complete one authorize→exchange to vault a token, prove one live inbox read.
- **Flips green:** Gmail inbound (morning briefing), Gmail send (3 gates), Calendar read/write, Contacts/Drive/Docs/Sheets, the native provider read lane, CRM live-data intake.

### 2. Clover sandbox onramp → unblocks the whole merchant-ops product
Both Clover write lanes (login-portal PRIMARY + API fallback) are built and governed, but self-documented: _"no real write has ever landed on Clover."_ The read lane still surfaces as `DEMO_FIXTURE`.
- **Do:** run `scripts/solomon-clover-sandbox-onramp.ts` (needs `SOLOMON_CLOVER_SANDBOX` + `SOLOMON_CLOVER_SANDBOX_CONFIRM=FIRE_SANDBOX_WRITE`) to land + revert ONE real sandbox write; verify the login-portal selectors against a real Clover admin.
- **Flips green:** Clover read, Clover write (both lanes), menu-site generation from POS snapshot, the SmartSwipe/Orosolu merchant story.
- **Note:** gated behind "voice perfect" by your own doctrine — so this rides on unlock #4.

### 3. Bundle the staged binaries into the shipped `.app` → unblocks vision + advanced media
Several runtimes are staged in `desktop/build/` but **NOT copied into the packaged `.app` Resources**, so they silently don't run in the real app:
- Camera task-context (MediaPipe holistic) — `knowledge-runtime` not in Resources
- Docling advanced doc extraction — same
- Speaker diarization (pyannote-segmentation) — model not bundled
- (presence-gated, same pattern) Blender/Godot, NeMo semantic rail, Chatterbox TTS, Goose coding worker
- **Do:** fix the `extraResources` staging so these land in Resources (see the known `run-electron-builder.mjs` override hazard in memory).
- **Flips green:** "what do you see" camera, intent-fusion visual half, diarization, docling, premium TTS, NeMo enforcement.

### 4. Live-mic voice QA → the gate on everything voice-driven
The voice STT lane (Parakeet + whisper) is PARTIAL: no captured proof of a clean multi-utterance live session; the mishear + latency you hit this session. **Just fixed (committed `41be69b`, awaiting build): Parakeet pre-warm + non-blocking render-commit + render-by-default.**
- **Do:** rebuild, run sustained live-mic across accents/noise, capture a clean session.
- **Flips green:** the voice loop itself — which is the release gate for merchant writes (#2) and money actions.

### 5. A GPU/display + Playwright browsers → real render + real portal writes
- Godot/Blender render lanes are real but need a genuine **GPU/display** (headless yields a degraded/canvas fallback).
- Login-portal writes (Clover/Shopify/Alibaba) need **Playwright browsers installed + a GUI session**, and their admin-UI selectors are **guessed, unverified**.
- **Do:** install Playwright browsers; verify selectors against one real admin each; run render on a GPU host.

---

## The 11 true GAPs (build from scratch), ranked

1. **Semantic vector retrieval** — the local vector engine is *built + tested* but **not wired** into memory/upload recall (recall stays lexical). Highest value/effort ratio — it's a wiring job, not a build. → the "second brain."
2. **Mesh distributed-compute wiring** — the routing brain + peer registry + worker attestation exist, but **nothing calls it**: no peer discovery, no compute-task transport, `SecureChannel` referenced only in a comment. This is the unlock for running heavy media/motion off the 8GB box.
3. **Visual active-speaker / face perception** (MediaPipe FaceLandmarker) — the visual half of speaker fusion never produces a signal. Needs the WASM staged locally (CSP blocks CDN) + wired into `active-speaker-fusion.ts`.
4. **Generative image** (FLUX.1-schnell via ComfyUI) — seam built, **no weights installed** (CONFIG_HOLD). Install a licence-clear model + liveness gate, remove `generative_image` from the refusal map.
5. **Generative video** (Wan/Mochi/CogVideoX) — full proposal/dispatch machinery, **never produces a frame**; targets remote workers that don't exist (rides on #2).
6. **Generative CAD** — there is **no** text→geometry; a prompt with no supplied STL is honestly refused. Real-machine actuation is intentionally held (no attested machine binding).
7. **Google Workspace read beyond Gmail** — Calendar/Drive/Docs/Sheets/Contacts have connector actions but no *ingestion adapter* feeding a briefing/knowledge loop (rides on #1).
8. **Cloudflare-native connector** (D1/KV/R2/Workers) — only reachable via Claude's external MCP today; a Solomon-native connector would need building.
9. **Generic MCP connector class** — Solomon can't yet connect to arbitrary MCP servers as a first-class connector.
10. **Per-node isolated data layer** (`nodes/<id>.db`) — described in memory, **not realized**; node records share the governance store. (Confirm still intended or retire the note.)
11. **Autonomous-repair-loop** — **dead code**, not mounted. Wire it or retire it (live self-repair is `engine-self-repair.ts`).

---

## Full inventory by category

### Ingestion (6 ✅ / 11 🟡 / GAPs above)
✅ Typed-text turn · Wake-word (sherpa) · Silero VAD · Native web fetch (SSRF-hardened) · Uploaded-file ingestion · Memory/MemPalace store
🟡 Voice STT (Parakeet+whisper, live-mic unproven) · Speaker-ID (fail-open default) · Diarization (model not bundled) · Camera (not in Resources) · Ambient observation · Intent-fusion (visual half dark) · Gmail inbound (OAuth) · Grounded research (only Wikipedia dependable; SearXNG unconfigured) · Docling (not in Resources) · Mesh TTS (no discovery) · Universal language layer (draft-only, wiring gap)

### Connectors (4 ✅ / 21 🟡 / GAPs above)
✅ OS terminal (allowlisted) · Credentials vault · CRM core store · Capability-readiness board (honest truth surface)
🟡 (all OAuth/credential/live-proof gated) Gmail R/W · Google Calendar/Contacts/Drive/Docs/Sheets · Clover read/write ×2 · Login-portal framework · Shopify · Alibaba RFQ + live-quote · Connector Orchestration Runtime · Connector OAuth Runtime · Twilio SMS · HTTP/REST read · Stripe checkout · Cloudflare Pages deploy · Vault→service registry · Credential voice-login · DimOS (propose-only)

### Engines (8 ✅ / 11 🟡)
✅ Answer engine · Evidence/grounding · Digital-twin · CodeGen core · Self-repair retry loop · Governance rails + hash-chained ledger · Intent-fusion + personality · Self-hardening/immune
🟡 Decision (certified summary still templated; model prose advisory) · CRM-core (outbound gated) · Fabrication STL/CSG (Manifold real; OpenSCAD/FreeCAD tool-gated) · Titan media (real only with Blender/Godot installed) · Godot twin (needs GPU) · Universal Builder (only 2 langs materialize) · Self-repair remediation (proposes, doesn't auto-fix) · Kingmaker (emit seam real; oversight program unbuilt) · Mesh (logic real, no live compute) · NeMo rail (SHADOW-only, sidecar-gated) · Knowledge engine (keyword, not vector)

### Production (12 ✅ / 14 🟡)
✅ Titan scene/reference PNG · CodeGen template lane (site/app/CLI) · Cloudflare Pages publish · Create/design SVG (poster/flyer/logo) · Decision PDF · Audit PDF · FFmpeg post-fx · STL topology qualification · macOS-say TTS · Evidence board render-model · Media-weights licence gate
🟡 Blender lane (PROCEDURAL_PREVIEW ceiling) · Godot animation (procedural, minor null bug) · CodeGen model lane (needs local model) · Branded reconstruction (tokens not pixel-clone) · Clover write · Menu-site gen · Fabrication CAD preview (box only) · Multi-engine spine (Titan capped to preview PNG) · Product reel · Godot adapter (/api/godot) · Grounded→Godot · Chatterbox TTS · **Kokoro TTS (no HTTP route — server synth unreachable)** · Mesh TTS

⚪ **Scaffold-only:** Cloudflare Pages pipe (stats files, no deploy) · reference/demo connectors (only filesystem live) · generative video (no frame) · Goose ACP worker (presence-gated)

---

## Recommended order

1. **Finish the voice loop** (#4) — rebuild the committed Parakeet+latency fixes, live-mic QA. _Everything money/merchant is gated on this._
2. **Google OAuth** (#1) — one afternoon, flips ~8 connectors + the morning briefing.
3. **Resources bundling** (#3) — mechanical, unblocks vision + docling + diarization + premium media.
4. **Semantic vector wiring** (GAP #1) + **Clover sandbox onramp** (#2).
5. **Mesh compute transport** (GAP #2) — the unlock for heavy media/motion + MotionBricks (#44).

Two quick honest bugs to sweep whenever convenient: **Kokoro TTS has no HTTP route** (server synth unreachable), and `produceGodotAnimation` passes `null` to `mediaQualityReport`.
