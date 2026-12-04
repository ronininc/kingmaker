# SOLOMON S3 — VOICE & SPEECH STATION HANDOFF — 2026-08-06

## Job received
Wire **speaker diarization + live speaker-ID** into the voice runtime so Solomon can
answer "who spoke when" (offline) and "who is this voice right now" (live) — the audio
half of the operator's "isolate the person talking" goal. Use the already-staged
sherpa-onnx; segmentation = **pyannote-segmentation-3.0 (MIT)**, embedding = **3D-Speaker
CAM++ (Apache-2.0)**. **HARD REJECT** the non-commercial `sherpa-onnx-reverb-diarization-v1`
("Reverb", Rev) anywhere models are selected. Keep the logic decoupled/testable behind a
fake embedder seam; degrade honestly when staged binaries are absent.

## Scout findings (what already existed)
- `server/voice-sidecar/speaker_id.py` — real sherpa-onnx `SpeakerEmbeddingExtractor` sidecar
  (embed_wav / embed_pcm → L2-normalized 192-dim voiceprint). The **embedding half** only.
- `desktop/speaker-sidecar-bridge.mjs` + `desktop/speaker-consistency.mjs` +
  `desktop/voice-registry.mjs` — desktop-side session consistency gate + registry (NOT this
  station's files).
- `scripts/solomon-build-voice-runtime.mjs` — stages `speaker/solomon-speaker-id` + CAM++ model.
- **Gaps this pass fills:** no server-side enroll/identify/list engine, no OFFLINE diarization
  ("who spoke when"), and **no Reverb blocklist** anywhere.

## Changes

| File | Type | What |
|------|------|------|
| `server/src/runtime/voice-speaker-diarization.ts` | NEW | Diarization + live speaker-ID engine. Offline `diarizeClip()` → speaker turns (time span + cluster) with enrolled identity attached; live `identifyUtterance()` → embed VAD-gated utterance, cosine-match enrolled profiles. `enroll/identify/list/forget`, fail-closed `unknown`/`unavailable` (never fabricates). `selectDiarizationModels()`/`isBlockedDiarizationModel()` **hard-reject the Reverb NC model** (+ generic reverb+diariz signature) with a logged reason; permissive defaults pyannote-seg-3.0 + CAM++. Backends (`SpeakerEmbedder`, `DiarizationBackend`) are injected; default backends report `available:false` and degrade to "runtime unavailable" when staged binaries are absent. |
| `tests/voice-speaker-diarization/run.ts` | NEW | 40-check logic proof with a FAKE embedder + fake diarizer (no real models): enroll→identify (known), unknown-below-threshold, invalid/null→unavailable, live utterance id, offline "who spoke when" turn labeling, diarizer-unavailable fail-closed, list() metadata-only, Reverb blocklist across all spellings + renamed variant, default-engine honest degradation. |
| `package.json` | EDIT (append-only) | Added `test:voice-speaker-diarization` script next to the other voice test scripts. |

## What I verified (this run)
- `cd server && ./node_modules/.bin/tsc --noEmit` → **EXIT 0** (clean baseline before, still 0 after).
- `npm run test:voice-speaker-diarization` → **PASS, 40/40 checks green.** Console shows the
  Reverb rejection log firing for every blocklisted spelling.
- Fail-closed proven: stranger → `unknown` (no label), invalid/null embedding → `unavailable`,
  embedder/diarizer absent → `unavailable` / "diarization runtime unavailable". No identity is
  ever fabricated.

## Design / doctrine notes
- **Personalize-only** ([[tss-identity-gating-doctrine]]): identity addresses/attributes; it
  NEVER gates a Solomon action. The fail-closed authorization gate belongs to Kingmaker.
- **Biometric hygiene:** only L2-normalized centroids are held in memory; `list()` exposes
  metadata only (no raw voiceprint). Downstream must still keep these local (biometric shield).
- **Reverb blocklist** is enforced at the model-selection seam AND baked into the default
  diarizer's model resolution, so even the honest-unavailable path can never name an NC model.

## What the next S3 run should pick up
1. **Wire a real backend.** `createUnavailableEmbedder/Diarizer` are honest stubs. Implement a
   `SpeakerEmbedder` over the existing `speaker_id.py` sidecar (embed_pcm path) and a
   `DiarizationBackend` over sherpa-onnx `OfflineSpeakerDiarization` (pyannote-seg-3.0 + CAM++),
   then feed the CAM++ + segmentation models into the engine.
2. **Stage pyannote-segmentation-3.0.onnx** in `scripts/solomon-build-voice-runtime.mjs`
   (the CAM++ embedding model is already staged; segmentation is not) and add it to the manifest.
3. **Live-mic hookup:** call `identifyUtterance()` from the streaming voice orchestrator on each
   Silero-VAD-gated utterance to answer "who is this voice right now".
4. **Add the suite to `tests/run-all.ts`** (left untouched to avoid cross-station churn) and/or a
   `solomon:*` proof wrapper.

## Env note (worktree only)
This worktree had no `node_modules`; I symlinked from the parent repo to run tsc/tests, then
removed the symlinks before committing (the repo's `node_modules/` ignore pattern does not match
a symlink, so they were kept out of the commit deliberately). A real `npm ci` in the worktree
would make them ignored dirs.
