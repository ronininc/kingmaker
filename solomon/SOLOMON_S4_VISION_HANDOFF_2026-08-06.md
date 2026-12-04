# SOLOMON S4 · VISION & PERCEPTION — HANDOFF 2026-08-06

## Job received
Build the on-device **VISUAL half of active-speaker detection**, to pair with the
just-merged AUDIO diarization (`server/src/runtime/voice-speaker-diarization.ts`),
so Solomon can tell **which face** in the room is speaking. Engine: MediaPipe Tasks
Vision Face Landmarker (`@mediapipe/tasks-vision`, Apache-2.0 code AND weights,
in-browser WASM/WebGPU). Privacy-preserving: raw frames stay in the page, nothing
egresses. No InsightFace (NC weights), no YOLO (AGPL). Split a **pure Node-testable
core** from the thin browser wiring.

## Changes (all additive; only S4-owned files touched)

| File | New/Edit | What it is |
|---|---|---|
| `app/src/dashboard/vision/active-speaker-core.ts` | NEW | **PURE** core — NO react, NO mediapipe imports (zero imports at all). `speakingLikelihood(samples)` → 0..1 from mouth **motion** (deadbanded frame-to-frame RMS + aperture std), not aperture level; `pickSpeaker(perFace)` → most-likely face id or null; `rankSpeakers`; `apertureFromBlendshapes({jawOpen,mouthClose})` bridge; `MouthMotionWindow` rolling buffer. Deterministic, fail-closed, never fabricates. |
| `app/src/dashboard/vision/FaceLandmarkerPerception.tsx` | NEW | **Thin** wiring — dynamic-imports `@mediapipe/tasks-vision`, runs Face Landmarker in `VIDEO`/LIVE_STREAM mode with blendshapes, associates faces across frames by centroid, feeds each track's aperture into a `MouthMotionWindow`, calls the core, emits `onSpeaker(id|null, rankings)`. Optional at runtime: missing package/assets → honest `unavailable`, no speaker. Frames never leave the page; assets are local (no CDN). |
| `tests/active-speaker-visual/run.ts` | NEW | Node/tsx test of the PURE core — 32 checks. |
| `package.json` | +1 line (append-only) | `test:active-speaker-visual` script. |
| `app/package.json` | +1 line (append-only) | `@mediapipe/tasks-vision@^0.10.14` dependency (Apache-2.0; optional at runtime). |

## What was verified
- **Core test green — 32/32.** Run via the house tsx path
  (`node /…/server/node_modules/tsx/dist/cli.mjs tests/active-speaker-visual/run.ts`)
  **and** independently via Node 26 native type-stripping (`node tests/active-speaker-visual/run.ts`).
  Proven: high mouth-motion variance → speaking (0.990); still face → not speaking
  (0.007); a **statically open** mouth → ~0 (the key discriminator — motion, not
  aperture); `pickSpeaker` picks the mover (order-independent); empty → null;
  one-sample & 2-frame flap → honest low/none; two near-equal movers → ambiguous
  null; determinism; NaN/Infinity sanitation; record & array input forms;
  `apertureFromBlendshapes` (lips-pressed-shut cancels dropped jaw); `MouthMotionWindow`
  cap/ignore-non-finite/clear.
- **Pure core typechecks clean** under repo-pinned `tsc` 5.9.3, `--strict`
  (`--module ESNext --moduleResolution bundler`), exit 0. Core has **zero imports**
  and uses erasable-syntax-only (no enums/param-properties/namespaces) → safe under
  the app's `isolatedModules: true`.
- **No boundary violations.** `git diff --stat` = only the 3 new S4 files + the 2
  append-only package.json lines. Did NOT touch `CameraGestureTargeting.tsx`,
  `App.tsx`, `EvidenceStage.tsx`, or any server file.
- The `.tsx` wiring is intentionally **not** full-tsc-verified here (app standalone
  `tsc` is env-broken on react/@mediapipe types, per the station brief). It is
  typed and correct-by-construction; the load-bearing math lives in the proven core.

## Next pickups for the S4 station
1. **Fuse audio × visual.** Correlate `pickSpeaker` (this half) with the audio
   diarization's live `identifyUtterance` / turn labels so a *named* voice binds to
   a *face* — the endgame of "isolate the person talking." Natural seam: a small
   fusion module that takes `{visualSpeakerId, audioIdentity}` over a shared clock.
2. **Wire `FaceLandmarkerPerception` into the live camera.** It currently takes a
   `video` prop and an `onSpeaker` callback but is not mounted. It should share the
   `CameraGestureTargeting` video element (S4-owned) rather than opening a 2nd camera
   — coordinate that mount there.
3. **Stage the MediaPipe assets locally** (`/vision/tasks-vision-wasm` + `face_landmarker.task`)
   so the no-CDN privacy guarantee holds in the packaged app; until then the
   component honestly reports `unavailable`.
4. **Optional: stable face ids across sessions** if the fusion layer wants
   persistence (current ids are per-session track ids).

— Follows codex-handoff doctrine: read the audio half → mirrored its truth contract
(fail-closed, no fabrication, personalize-only) → proved own edits by observation.
