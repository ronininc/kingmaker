# Voice build — light runtime v2 (production)

**Status:** BUILT, PROVEN on the VM floor, COMMITTED on `light-runtime-v2`. Not pushed, not baked.
**Approved:** Robbie, 2026-10-28 18:46 MST ("Go for it. Make it happen."), on the feasibility verdict in `~/workspace/browser-voice-poc/VOICE-SEAT-TEST-REPORT.md`. That report's §7 rules were treated as binding spec.
**Base:** `c629243` (armor self-seal → turn fix → failure registry; root suite 79/79 at base). Root suite after this build: **88/88**.

Every performance number in this report is the **VM floor** — headless Chromium, SwiftShader (no WebGPU adapter), 2 vCPU. The doctrine is Robbie's: lighter numbers are better than average ones — if it runs on the floor it runs anywhere. The Mac figures (WebGPU RTFs, M3 core effect, audible playback) are the open proof and are **not** claimed here.

---

## 1. What shipped

Voice is a first-class surface of the light wall: speak an ask into the pane, hear the answer read back, and have every voice failure land on the wall as a FAILED card with its true reason — the same registry treatment typed asks got in `c629243`.

- **The ear** — Whisper `whisper-tiny.en` (q8) running in-tab (transformers.js + onnxruntime-web, Wasm). Mic press → getUserMedia → MediaRecorder → in-tab transcription → the transcript enters the **same** ask pipeline as a typed ask (same `routeLane` seam, same turn-feed stages, same failure registry). The ask is recorded with `surface: 'voice'` **at submission time** — never inferred from log markers. The transcript is the card's question text; the card is labelled `· VOICE`.
- **The voice** — Kokoro-82M (voice `af_heart`) in-tab, per-sentence `generate()` only. Done cards get a Speak/Stop control; speech is capped at 120 words of whole sentences (the card always carries the full text; the cap truncates speech, never the record). One sentence is synthesized ahead; playback is scheduled on a 24 kHz AudioContext with a per-sentence 120 s watchdog, so a slower-than-realtime floor CPU produces gaps, never a wedged tab.
- **The failure path** — the voice module self-reports failures (mic, transcription, model load) to `POST /voice/failure`; the server records a FAILED ask (`text: null`, error `"<stage>: <reason>"`, diagnostics noting the failure happened in the tab before any transcript existed). On the wall it renders as `(spoken ask — no transcript was produced)` + the FAILED reason line, sorted to the top with the other failures. If the POST itself fails, the page renders a local failed card instead. Nothing voice-shaped ever fails silently.

## 2. Model-delivery treatment — the decision

The voice artifact (`light-runtime/voice-artifact.mjs`, schema `kingmaker.light-voice/1`) follows the engine artifact's split, per file class:

| Class | Treatment | Why |
|---|---|---|
| `voice/voice.mjs` (the in-page module), Whisper's 10 metadata files, Kokoro's `config.json` / `tokenizer.json` / `tokenizer_config.json`, `voices/af_heart.bin` | **Sealed into the bundle** (Armor v4 seal, device-held identity shared with the engine artifact) | Small files that define behavior — the POC's sealed-delivery proof (§5 of the POC report) applies directly; this is the dff5780 pattern. |
| Whisper's 2 ONNX weights, Kokoro's `onnx/model_quantized.onnx`, the vendored runtime tree (transformers.js, kokoro-js, onnxruntime-web) | **Sha-pinned in the sealed manifest, bytes served per-request from their root, never held in RAM** | The GGUF precedent: the seat's 397 MB weights are pinned, not sealed in — large binaries gain nothing from being copied into a seal, and the pin + per-file sha verification gives the same tamper evidence. |

- The model **store is device-held**: default `<light state>/voice-models`, override `KINGMAKER_LIGHT_VOICE_MODELS`, laid out by hub id. Presence is per-model all-or-nothing; a partial store names the missing files in the manifest's `incomplete` list; an absent store serves `stt: null, tts: null` and the wall says so — no error, no fake capability.
- The service **self-verifies its own package** before serving (same discipline as the engine artifact): pin mismatch, signature failure, or a stranger's seal all refuse.
- **Kokoro's hard-coded hub origin is satisfied by construction, with no shim:** the module seeds the browser Cache Storage (`transformers-cache`, `kokoro-voices`) from the light server's own voice legs — every byte sha-verified against the manifest pins first — under the exact hub URLs kokoro-js/transformers.js look up. The library then loads entirely from cache. The POC's redirect shim does **not** ship. Harness external-request watch across the whole proof: **0**.
- **Runtime pinning (POC §7):** onnxruntime-web **1.22.0-dev.20250409-89f8206ba4** (the transformers.js 3.8.1 pairing; the 1.21 set fails session creation), ONE shared ORT build in-tab for STT + TTS, `wasmPaths` pointed at the server's own `/voice/file/vendor/ort/`. kokoro-js `stream()` is never called (dead in the 1.2.1 web build). WebGPU is deliberately **not** used for voice — wasm is the floor-proven pairing; WebGPU voice is a Mac question, not an assumption.
- Whisper-base.en is **omitted** (Robbie's call was delegated to the build): tiny is the ear (POC WER 0 on every clip); base remains a store drop-in — lay its files in the store under its hub id and the manifest offers it, no code change.

## 3. The degradation ladder — implemented

- All voice loads serialize through one promise chain: staggered, never stacked, and **never on an ask's critical path**. The ear starts loading when the mic is pressed, *while the owner is speaking*; a typed ask never waits for any voice state. The 120 s bookkeeping lesson (5573a4e) governs: voice is input and readback, never bookkeeping.
- Ear unloads 20 s after a transcription, on tab-hidden, and under heap pressure (>1.5 GB used JS heap sheds the ear first, then the voice if it is not speaking). Kokoro unloads by reference drop after 60 s idle (kokoro-js exposes no dispose; the seeded caches persist, so reload is warm).
- Voice unavailable degrades to typed asks with an honest wall line (`EAR ABSENT` / `SPEECH UNAVAILABLE`), never to a broken pane.

## 4. Also fixed in the pane (found by the proof harness)

- **Typed asks lost keystrokes on the wall's 5-second re-render** — the rebuild replaced the ask textarea mid-typing and focus (with the keystrokes) went nowhere. `render()` now preserves focus + caret on `#ask-text` across renders (the draft text was already preserved). This was a pre-existing defect in the shipped pane, exposed because the harness drives the real UI; the trio proof below now exercises it.
- An inline `data:` favicon ends the `/favicon.ico` 404 noise.

## 5. Suite results (verbatim)

```
node --test test/light-voice.test.mjs   →  9/9 pass
npm test (root suite)                   →  tests 88 · pass 88 · fail 0
```

Baseline was 79/79; the voice file adds 9: artifact round-trip / tamper (`ARTIFACT_SIGNATURE|OPEN|PARSE`) / wrong-pin (`ARTIFACT_PIN`) / stranger (`RECIPIENT|OPEN`); full-store pin-vs-disk verification for every pinned file; absent-store honesty; partial store naming the missing file (`onnx-community/Kokoro-82M-v1.0-ONNX/voices/af_heart.bin`); `planSpeech` cap semantics (whole sentences, first sentence always whole, cap reported, text never truncated); router surface labelling (voice only when submitted as voice); `recordSurfaceFailure`; server legs incl. traversal 400 and `/voice/failure` landing in `/asks`; payload wiring (light-runtime is a wholesale payload part — the new files ride the next bake automatically).

## 6. Harness proof (VM floor — SwiftShader, no WebGPU, 2 vCPU)

Harness: `~/workspace/kingmaker-4.4/work/voice-proof/` (`harness/proof.mjs`, result `results/proof-result.json`, `ok: true`, exit 0). It drives the **shipped pane UI** in headless Chromium — the mic is Chrome's fake capture fed the Kokoro-synthesized WAV; nothing is mocked on the product side.

- **Manifest:** `kingmaker.light-voice/1` — stt `onnx-community/whisper-tiny.en`, tts `onnx-community/Kokoro-82M-v1.0-ONNX`, voice `af_heart`, 15 bundle files, 12 pinned files, artifact sha256 `67248f33…`.
- **Phase A — closed loop:** seat ready in-tab in 6,316 ms (Wasm). Kokoro synthesized the ask sentence in 25,678 ms → 3.5 s of audio; Whisper transcribed it back **WER 0** (9/9 words) in 6,604 ms. JS heap 136.7 MB.
- **Phase B — the real spoken path:** mic press → EAR LISTENING after 2,074 ms (the ear loaded while the ask was being "spoken"). Spoken ask **DONE in 84,184 ms** end-to-end on a `VOICE` card — transcript exact (**WER 0**), seat answer on the same card; the turn itself was 69,906 ms at the floor's 0.4 tok/s seat decode (a floor figure, not a product figure). **Trio:** a second, typed ask then answered DONE with seat + ear + voice all resident (heap 30.9 MB → 31.8 MB across the step). **Speech:** the VOICE card's Speak button spoke the answer — 1 sentence, 23 words scheduled end-to-end in 37,455 ms, speech state `done`; the ear had already unloaded back to idle on its ladder.
- **Phase C — voice unavailable:** empty store → manifest `stt: null, tts: null`; the same mic flow produced a **FAILED** card: `(spoken ask — no transcript was produced)` — `transcription: the speech-to-text model (whisper-tiny.en) is not installed on this device (no voice models in the light voice store)`, and the same record sits server-side in `/asks` (`surface: voice`, `text: null`).
- **External requests across all phases: 0.** Screenshots: `results/proof-wall.png`, `results/proof-wall-failure.png`.

Proof-run honesty: three earlier harness runs failed and were diagnosed to ground — (1) a staging copy laid Whisper's files outside their hub-id directory (harness setup, fixed); (2) `wasmPaths` missing the `/vendor/` segment → ORT 404 (product bug, fixed in `voice.mjs`); (3) one shared `ear` state field served both the model lifecycle and the capture state, so a finishing load overwrote `listening` (product bug, fixed — the states are now separate: `earModel` + `capture`); (4) Chrome's blob store on the VM's 512 MB tmpfs couldn't hold the seat's 397 MB weights (VM environment defect — browser profiles now live on disk). One run also recorded the floor seat sampling an **empty answer** (temperature 0.7, 0.6B model): the wall rendered it honestly ("the turn answered with no spoken line") and speech scheduled 0 sentences — a seat event, not a voice defect; the final run's answers were non-empty on both asks.

## 7. Tool-wiring inventory (per doctrine)

| Capability | Wired? | Where / why |
|---|---|---|
| Speak an ask (mic → STT → ask pipeline) | **Wired** | The shipped pane: 'Speak ask' / 'Stop · send' button in the ask box (`light-runtime/index.html` → `voice/voice.mjs` `startVoice` callbacks → `POST /ask` with `surface: 'voice'`). |
| Spoken answers (TTS playback + stop) | **Wired** | Speak/Stop minibtn on every done card in the shipped pane; state reported on the card and the voicebar line. |
| Voice failure reporting | **Wired** | `POST /voice/failure` → `ask.mjs recordSurfaceFailure` → the failure registry / wall (same surface as engine failures). |
| Voice service legs | **Wired** | `GET /voice/manifest`, `/voice/artifact`, `/voice/session/<path>`, `/voice/file/<path>` on the light server; the pane boots the module from them on load. |
| Voice as an MCP / brain tool | **Not wired — by design** | Voice is a human surface of the pane, like approvals (deliberately not a tool in v2): a brain must not speak *at* the owner or transcribe on its own initiative. If Robbie wants a `kingmaker_light_speak` tool later, the seam is `voice.mjs`'s controller + the server legs, both shipped. |
| Whisper-base.en | **Not loaded — option kept** | Store drop-in only (§2); tiny is the standard ear per the POC verdict. |

## 8. What remains Mac-only

- **WebGPU RTFs for all three models** on the M3 — Kokoro's decides whether speech is gapless in practice (floor Wasm RTF ≈ 3.7 means gaps between sentences on weak CPUs; the queue tolerates it, the Mac decides if it matters). Whisper and the seat likewise.
- **Unified-memory interplay under real PRESSURE_SHED** on the 8 GB machine (the ladder's heap thresholds are floor-tuned; the Mac run calibrates them).
- **Audible playback + a real microphone** (headless proof observes scheduling, not sound; the fake-capture device is not a room).
- Robbie's Mac already runs a Kokoro content pipeline — that is his working reference point for the Mac session.

## 9. Files changed (commit on `light-runtime-v2`)

- NEW `light-runtime/voice-artifact.mjs` — the sealed/pinned voice artifact + device store.
- NEW `light-runtime/voice/voice.mjs` — the in-page voice module (ear, voice, ladder, caps).
- NEW `light-runtime/voice/vendor/` — transformers.js 3.8.1, kokoro-js 1.2.1, onnxruntime-web 1.22.0-dev.20250409 (4 files), each with its license.
- `light-runtime/server.mjs` — `voiceService` + the five voice legs; `/ask` accepts `surface`.
- `light-runtime/ask.mjs` — submission-time surface; `recordSurfaceFailure`.
- `light-runtime/index.html` — voicebar, mic button, Speak/Stop on cards, VOICE labels, focus preservation, favicon.
- `test/light-voice.test.mjs` — 9 tests (§5).
- `THIRD_PARTY_NOTICES.md` — one row per vendored library.
- This report.

Nothing pushed; nothing baked. The bake takes the payload wholesale, so voice rides the next Mac package with no extra step — the model store (132 MB) is a device-side drop-in, **not** part of the payload.
