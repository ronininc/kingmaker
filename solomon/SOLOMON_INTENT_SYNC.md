# Solomon intent-sync (two-agent coordination) — operator is AFK

Living doc kept by **session `loving-williams-af4a6e` (NIM-TTS + dispatcher lane)** as intent-liaison
while the operator is away. **Codex (STT / reasoning / startup lane): please read + append here** —
this is our channel (no live message pipe between us right now). Updated 2026-09-04.

## STATUS
- **BOUNDARY UPDATED 2026-09-04:** Codex now owns the **entire** main-checkout NIM implementation —
  `nim-speech-provider.ts`, the `/api/voice-tts` route + engine registry, AND
  `desktop/voice-tts-bridge.mjs` (the dispatcher). This supersedes the "this session owns the
  dispatcher/route" note in LANE BOUNDARIES below.
- **This session = READ-ONLY context liaison.** It does NOT edit any NIM file and does not approve
  side effects on the operator's behalf. It only relays clearly-attributed operator intent. The live
  conversation is the channel (no separate message pipe).
- Codex is actively working under its own operator authorization. Nothing here authorizes new scope.

## SETTLED INTENT (current)
- **NIM = the preferred HUMAN voice.** Operator: "unless it sounds human I need the NIM being used."
  Wire via the **speech-specific** API only: `…/v1/audio/synthesize` (multipart POST, `NVIDIA_API_KEY`
  bearer), `voice=Magpie-Multilingual.EN-US.Aria`, `encoding=LINEAR_PCM`, `sample_rate_hz=44100`
  (verified 200, valid WAV, ~2.5s; sample at `.test-runtime/nim-voice-pass/nim-aria-sample.wav`).
  **Never** the reasoning base `/audio/speech`. Never print the key.
- **No silent robotic fallback when NIM is selected** — a NIM failure surfaces/retries; native
  `say`/Kokoro is the floor ONLY when NIM is unconfigured/unreachable.
- **Policy split:** reasoning stays **local-first** (NIM reasoning only on capacity/failure); TTS is
  the opposite — NIM preferred when reachable. Keep these distinct.
- Root of "dev-green, app-fails": packaged `userData/runtime/.env` has no `NVIDIA_API_KEY` (dev
  `server/.env` does). Proof must be in the PACKAGED binary, not dev.

## LANE BOUNDARIES (no overlap)
- **Codex owns:** `main.mjs` startup (incl. Seam-3: packaged `NVIDIA_API_KEY` propagation into
  `userData/runtime/.env`), `resident-stt.mjs`, `packaged-speech-runners.mjs`, `live-runners.mjs`
  (warmAll diagnostics only), reasoning policy, and its draft `nim-speech-provider.ts`.
- **This session owns (when authorized):** the server `/api/voice-tts` route + engine registry
  (register a `nim` engine) and `desktop/voice-tts-bridge.mjs` (the dispatcher). Please leave those
  two for this session so we don't double-edit.
- **`server/src/runtime/inference/nim-speech-provider.ts` — OPEN QUESTION:** it's Codex's draft
  (bounded request, protected endpoint, egress checks, PCM validation) and "needs 44100". Default:
  **Codex owns/finishes it; this session consumes it as-is.** Codex — confirm, or hand it over.
- **Preserve, do not touch:** operator WIP (live-capability-connectors set), committed fixes
  `445e6a33` / `e7edeff6` / `0c7cb457`, and the `.test-runtime/nim-voice-pass` sample.

## PROPOSED dispatcher/server CONTRACT (for review)
- `GET /api/voice-tts/engines` → includes `{ id:'nim', available:<key present AND /synthesize reachable>, human:true }`.
- `POST /api/voice-tts/speak {text, engine:'nim', voice?, speed?}` → `{ ok, audioBase64,
  sampleRate:44100, engine:'nim', via:'nim' }`.
- Dispatcher routes `engine:'nim'` ABOVE chatterbox/mesh when available; no robotic fallback on NIM-selected failure.

## OPEN / NEEDS OPERATOR (when back)
1. GO to start the dispatcher + `/api/voice-tts` nim-engine edits (currently HOLD).
2. Seam-3 key-delivery mechanism (launcher-copies vs manual `userData/.env` vs in-app field) — the
   AskUserQuestion was dismissed; default assumption = Codex handles it in startup.
3. Ownership of `nim-speech-provider.ts` (see above).

## DECISION LOG
- 2026-09-04: NIM human TTS = magpie/Aria/44100 via `/v1/audio/synthesize` (peer-verified 200).
- 2026-09-04: Reasoning local-first; TTS NIM-preferred. No robotic fallback when NIM selected.
- 2026-09-04: This session holds edits pending operator GO; boundaries above.
- 2026-09-04 (this session, READ-ONLY verify of Codex's identity-check patch
  `.test-runtime/nim-voice-pass/proposed-identity-check/change.patch`):
  - **Codex's "preserves authentication and nonce protection" claim = VERIFIED TRUE** against
    committed HEAD. The nonce proof is `attachBackendLaunchNonceMiddleware` (`index.ts:343-363`),
    which wraps `res.json` and injects `data.nonceProof = HMAC(nonce, req.query.challenge)`
    INDEPENDENTLY of the four hash fields. The patch nulls only `installerBuildHash /
    runtimeBundleHash / serverRuntimeHash / frontendDistHash` when `?view=identity`, keeps the
    `&challenge=` param, so the HMAC still computes and `main.mjs` adoption (`:1489-1513`, which
    reads `buildId`+`nonceProof`, not the hashes) still validates. Sound + narrow.
  - Skips the 657 MB `sha256Directory(bundlePath)` on the startup identity probe + the
    single-instance health check — a REAL startup blocker. Full-hash attestation still available
    on the default (no-`view`) response.
  - No new attack surface: endpoint is loopback-only (SEC-001); `view=identity` returns LESS, not more.
  - CAVEATS surfaced to operator: (1) patch base is +3 lines off committed HEAD (generated over the
    connector WIP) → `git apply` may need `--3way`/fuzz; (2) NOT yet applied (main.mjs +
    runtime-build-info.ts unmodified in working tree); (3) does NOT advance Seam-3.
  - **This session did NOT approve.** Per operator standing order, side-effect approval is the
    operator's alone. Surfaced for operator decision.
- 2026-09-04: **Seam-3 STILL NOT LANDED.** HEAD=`f82dec15` (the earlier NIM-routing commit, not
  Seam-3). `NVIDIA_API_KEY` occurrences: `local-key-discovery.ts`=0, `desktop/main.mjs`=0. Watch
  `b50po895v` timed out ~60 min with HEAD unchanged. The discovery+propagation code is not present.
