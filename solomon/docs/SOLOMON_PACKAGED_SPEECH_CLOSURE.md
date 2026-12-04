# Solomon Packaged Speech-Runtime Closure

Truthful audit of what the packaged `Solomon.app` (`desktop/dist/mac-arm64/Solomon.app`)
actually contains for the full voice path: **wake → VAD → STT → governed response →
TTS**. Enforced by `tests/packaged-speech-closure`.

Status vocabulary:

- **PACKAGED_SELF_CONTAINED** — inside `Solomon.app`; no dev venv / checkout /
  Homebrew / `~/Hermes` / `.solomon-upstreams` / ignored-model dependency.
- **PACKAGED_OPTIONAL** — packaged, used only when present; a truthful DEGRADED
  state exists when absent.
- **EXTERNAL_LOCAL_DEPENDENCY** — required at runtime but lives outside the bundle
  (e.g. a Homebrew binary or a user-home install).
- **NOT_PACKAGED** — required for a stage but only available from a dev venv /
  `.solomon-upstreams` / ignored model cache; the packaged app cannot run it.
- **UNAVAILABLE** — not installed anywhere on this host.

## Closure table

| Stage / runtime | Status | Where it resolves | Notes |
|---|---|---|---|
| Sherpa-onnx wake detector (executable) | **PACKAGED_SELF_CONTAINED** | `Contents/Resources/voice-runtime/solomon-wake-spotter` | standalone arm64 (PyInstaller), signed, checksum-verified, relocation-proven |
| Sherpa native libs + onnxruntime | **PACKAGED_SELF_CONTAINED** | embedded in the wake executable | bundled by PyInstaller `--collect-all sherpa_onnx` |
| Wake model + tokens + bpe + keywords | **PACKAGED_SELF_CONTAINED** | `voice-runtime/models/...` + `voice-runtime/solomon-wake-keywords.txt` | SHA-256 manifest verified before load |
| AudioWorklet PCM producer | **PACKAGED_SELF_CONTAINED** | frontend `/solomon-pcm-worklet.js` (served from the packaged app) | resamples to 16 kHz, transferable frames |
| Sidecar supervisor + typed protocol | **PACKAGED_SELF_CONTAINED** | `desktop/main.mjs` (in `app.asar`) | bounded, `shell:false`, checksum gate, DEGRADED on failure |
| Live VAD / endpointing | **PACKAGED_SELF_CONTAINED** | `desktop/voice-capture-controller.mjs` (main process) + the `energy-rms` stage in `desktop/packaged-speech-runners.mjs` | **energy-RMS**, two-bar hysteresis over a tracked noise floor, plus the orchestrator's semantic (partial-transcript) endpoint. This is what endpoints live capture. |
| Silero VAD model | **PACKAGED, NOT USED LIVE** | `voice-runtime/models/vad/ggml-silero-v5.1.2.bin` | shipped and checksum-verified, passed to the runners, but the live VAD stage does not run it (the whisper.cpp `--vad` pass cost ~9 s per turn and was replaced by energy-RMS). |
| faster-whisper STT | **NOT_PACKAGED (optional)** | `.solomon-upstreams/venv-fasterwhisper` | optional higher-perf provider; not required |
| whisper.cpp STT | **PACKAGED_SELF_CONTAINED** | `voice-runtime/stt/whisper-cli` + dylibs (rpath @loader_path) | arm64, signed, tiny.en model, relocation-proven |
| STT model (GGML tiny.en) | **PACKAGED_SELF_CONTAINED** | `voice-runtime/models/stt/ggml-tiny.en.bin` | 81 MB, SHA-256 in manifest |
| Live TTS on macOS (default) | **OS-PROVIDED** | macOS system voices (AVSpeech), spoken by the renderer's `speechSynthesis` beside the mic stream | the darwin live path (`desktop/packaged-speech-live-runners.mjs`, `nativeFastSpeech`): instant start, killable, and gives Chromium's echo canceller a playback reference. Kokoro is **opt-in** on macOS (`SOLOMON_FORCE_KOKORO=1`) because it measured 9-11 s per short reply on the 8 GB M3. If the backend's `/api/voice-tts/configuration` fails or names an unknown engine, speech falls back to this base engine (local only) instead of silencing the loop. |
| Kokoro TTS runtime | **PACKAGED_SELF_CONTAINED (opt-in on macOS)** | `voice-runtime/tts/solomon-kokoro-tts` (kokoro-onnx, torch-free arm64) | signed, relocation-proven real synthesis; the default renderer on non-macOS and when `SOLOMON_FORCE_KOKORO=1` |
| Kokoro model + voice asset | **PACKAGED_SELF_CONTAINED** | `voice-runtime/models/tts/kokoro-v1.0.onnx` + `voices-v1.0.bin` | Kokoro-82M v1.0 ONNX + voices |
| Ollama / local reasoning | **EXTERNAL_LOCAL_DEPENDENCY** | `/opt/homebrew/bin/ollama` or `/usr/local/bin/ollama` | not in the bundle. When the binary is installed and nothing listens on 11434, the desktop supervises `ollama serve` (loopback only, `OLLAMA_MAX_LOADED_MODELS=1`, never pulls a model; `SOLOMON_OLLAMA_SUPERVISE=0` disables). State is reported honestly as LIVE / STARTING / UNAVAILABLE / DISABLED (`solomon:ollama:status`). |

## The hands-free loop (what the default actually is)

Stated plainly, because earlier builds documented a hands-free loop that the shipped
defaults did not deliver:

- **Commit.** `voiceLoop.handsFree` defaults to **true**: after "Hey Solomon <command>",
  the utterance commits on the semantic endpoint, or on trailing silence of
  `commitSilenceMs` (default **1400 ms**, clamped 600-4000; **2500 ms** when the partial
  transcript ends mid-clause — "and", "to", "a", or a comma). No tap, no mute.
  `SOLOMON_REQUIRE_MUTE_COMMIT=1` (or `handsFree:false` in the saved preferences) restores
  the legacy park-until-mute behaviour. Trade-off, measured in the extracted endpointer:
  a thinking pause longer than about 1.85 s with no open-clause partial commits early at
  the 1400 ms default (1900 ms carries the modelled 1.8 s breath). Raise `commitSilenceMs`
  for a deliberate speaker.
- **Commit without muting.** `solomon:voice:commit-utterance` (Space in the window, or
  Cmd/Ctrl+Shift+Space anywhere) sends the utterance now. A mute during capture is still
  accepted as the legacy commit gesture, and in hands-free mode the loop returns to
  wake-listening after the reply.
- **Privacy mute** (`solomon:voice:set-privacy-mute`, Cmd/Ctrl+Shift+M, tray) is deaf: the
  wake word and room audio do nothing, an in-flight utterance is discarded, and only the
  spoken controls work.
- **Spoken controls** are built from the bare name: "Solomon stop" (end the session),
  "Solomon go quiet" (stop speaking, keep the session, never un-mute), "Solomon stand
  down" (disarm the control surface via `POST /api/control/disarm`, then "Standing down.").
  They reach the desktop as `wake.interrupt_detected {action}`.
- **Barge-in by name.** "Hey Solomon <new command>" while Solomon is speaking interrupts
  and captures the new command (≤ 1.5 s wait for the superseded turn).
- **Background presence (macOS).** Closing the window hides it while voice is armed
  (Cmd+Q and tray Quit really quit); background throttling is off; App Nap is prevented
  while listening; sleep/unlock re-arms. The renderer still owns the microphone, so a
  fully quit app does not listen.
- **Authority.** Anyone can wake Solomon and talk to it. Committing an action needs the
  enrolled owner's attested voice (`x-solomon-voice-attestation`, WP6) or the typed
  operator (the desktop nonce on the authoritative window). Without the owner-voice module
  every voice turn is unverified and the server fails closed.
- **Clap summon** is opt-in (`voiceLoop.clapSummon`, default off).

All of the above is proven in software (`tests/voice-hands-free-loop`,
`tests/wake-keywords`, `tests/desktop-shell-controls`, `tests/desktop-nonce-injection`,
`tests/voice-tts-fallback`). **Physical acceptance on the Mac is still NOT_TESTED** — see
`docs/VOICE_HARDWARE_QA_RUNBOOK.md`.

## Readiness model — four axes (do not conflate)

`PACKAGED_SPEECH_READY` proves packaged COMPONENT closure, **not** that the
components are connected. `desktop/speech-readiness.mjs` keeps these separate:

| Axis | Value | Meaning |
|---|---|---|
| `packagedComponentClosure` | **PROVEN** | wake + Silero VAD + whisper.cpp STT + Kokoro packaged & relocation-proven |
| `packagedRuntimePipeline` | **PROVEN_DETERMINISTIC** | one orchestrator threads all stages; deterministic same-pipeline proof passed |
| `physicalConversation` | **NOT_TESTED** | the live operator-spoken sequence has not run |
| `deploymentMode` | **PACKAGED_VOICE_EXTERNAL_REASONER** | Ollama external |
| `overall` | **PIPELINE_PROVEN** | promotes to `PROVEN_LOCAL` only after the physical sequence |

`packagedRuntimePipeline = PROVEN_DETERMINISTIC` is granted by
`tests/packaged-pipeline-integration`: a TEST_FIXTURE PCM stream traverses the EXACT
production `PackagedSpeechOrchestrator` and the REAL packaged sidecars —
PCM ingress → sherpa wake ("Hey Solomon" accepted) → pre-roll handoff → Silero VAD
→ whisper.cpp (transcribed "evidence"+"visible") → real GroundedResponsePacket →
render commit (before speak) → real 24 kHz Kokoro audio → playback → REAL
"Solomon stop" interrupt (evidence preserved) → HOT_WINDOW → ARMED_LOCAL, with
exactly one owner per concern and no leaked temp audio. The live app instantiates the
same orchestrator via the "Arm passive voice" control (`solomon:mic:arm-passive-voice`).
The UI never claims the pipeline is "connected" while `packagedRuntimePipeline` is
`UNWIRED`. `PROVEN_LOCAL` / `PROVEN_PHYSICAL` are **not** self-asserted by the app.

## Honest conclusion

The packaged app is now **self-contained for WAKE + VAD + STT + TTS (Kokoro)** —
**PACKAGED_SPEECH_READY**, relocation-proven (REL-01..12), and the runtime pipeline
is **PROVEN_DETERMINISTIC** (wired end-to-end through the one orchestrator). Local
reasoning (Ollama) remains an **external local dependency**. Therefore:

- **All speech stages are packaged AND wired** → `PACKAGED_SPEECH_READY` +
  `packagedRuntimePipeline = PROVEN_DETERMINISTIC`. Deployment is
  **`PACKAGED_VOICE_EXTERNAL_REASONER`** (Ollama is an explicit external local
  prerequisite). `FULLY_SELF_CONTAINED` is NOT claimed while Ollama is external.
- **`PROVEN_LOCAL` is not yet reached**: the deterministic pipeline is proven, but
  `PROVEN_LOCAL` additionally requires the live operator-spoken physical sequence
  (`physicalConversation = PROVEN`). Overall readiness is therefore **`PIPELINE_PROVEN`**
  — awaiting physical acceptance, not yet `PROVEN_LOCAL`.

Deployment classification when Kokoro is added: **`PACKAGED_VOICE_EXTERNAL_REASONER`**
(wake+VAD+STT+TTS in the bundle; Ollama an explicit external local prerequisite).
`FULLY_SELF_CONTAINED` is not valid while Ollama is external.

## Remaining packaging work (sequenced)

0. **Doc correction (2026-09-29).** This table previously listed Silero as the live
   "endpointing during capture" and Kokoro as the packaged TTS. The live VAD is
   energy-RMS and the darwin live TTS is the macOS system voice (AVSpeech); both rows are
   corrected above.
1. ✅ **whisper.cpp STT** — packaged (arm64 `whisper-cli` + dylibs @loader_path +
   tiny.en); relocation-proven (REL-07..10).
2. ✅ **Silero VAD** — packaged (ggml-silero-v5.1.2 run via whisper.cpp `--vad`);
   relocation-proven.
3. ✅ **Kokoro TTS** — packaged (kokoro-onnx torch-free arm64 exe + Kokoro-82M v1.0
   ONNX + voices); relocation-proven real synthesis (REL-11/12).
4. ✅ **Packaging assembly fix** — `run-electron-builder.mjs` overrode
   `extraResources` with only `solomon-runtime`, silently dropping the
   `voice-runtime` entry (a repackage would ship an app with NO voice runtime). Now
   includes `voice-runtime` (guarded on staged presence). Rebuilt + re-signed bundle
   re-proven: PACKAGED-MODULE-CLOSURE 14/14, RELOCATION 12/12, codesign VALID.
5. **STT sidecar wiring** — spawn the packaged `whisper-cli` on captured post-wake
   PCM through the bounded supervisor (path seam resolved in `main.mjs`).
6. **Ollama** — kept external; reported as an EXTERNAL_LOCAL_DEPENDENCY (never
   claimed packaged).

## Acceptance harness + deployment posture

- **Acceptance harness (item 1)** — `scripts/solomon-shell-screenshots.mjs
  --solomon-acceptance` opens Settings → Voice & Personality and `capturePage()`s
  it app-only, asserting exactly ONE BrowserWindow / shell / nav / voice dock.
  Executed end-to-end: window=1 shell=1 nav=1 dock=1 → ACCEPTANCE PASS. Gated by
  `scripts/lib/acceptance-gate.mjs`: activates ONLY with the explicit arg + a
  non-packaged session + an isolated temp profile; **can never activate in a
  packaged production session or against the operator's real profile**
  (`tests/acceptance-harness-gate`, 10/10). The harness runs a preload-less
  Electron window, so it truthfully shows "Desktop app required" for the deployment
  row rather than fabricating a packaged label.
- **Deployment posture (item 9)** — `desktop/deployment-posture.mjs` classifies the
  build: speech packaged + Ollama external → **"Packaged voice · External local
  reasoner"** (`PACKAGED_VOICE_EXTERNAL_REASONER`). Sourced in `main.mjs` from the
  wake+STT+TTS executables actually existing in the bundle (never model files
  alone), surfaced through the mic-readiness IPC into the Settings row. Never
  `FULLY_SELF_CONTAINED` while the reasoner is external (`tests/deployment-posture`,
  14/14).

## WP7 integration handoff (shared-file hunks + sign-off needed)

**Sign-off status: PENDING.** These edits sit outside WP7's ownedFiles. They fix the
review blocker (backend children inherited the per-launch voice attestation key and desktop
control nonce), but the integrator or the server-runtime owner still has to approve them.

- **`server/src/index.ts`: required top-of-file hunk.** A marked `// [WP7] … // [/WP7]` block
  sits at lines 1-3 and holds exactly one import, `import './runtime/child-env-secret-scrub-install.js';`.
  It must stay the file's **first import**. It has to run before any module captures a
  `child_process` function by value and before any child is spawned.
  - **Ordering with WP1:** WP1's guard line (`app.use(localProcessMutationGuard)`) goes in the
    router-mount section, and its `// [WP1]` import block goes after the last runtime import.
    Neither touches line 1, so there is no textual overlap.
  - **Integrator rule:** if any package adds an import above line 1, put the WP7 block back
    at the top.
  - `tests/child-env-secret-scrub` CE-06 fails if the WP7 block is not first.
- **New files outside ownedFiles:** `server/src/runtime/child-env-secret-scrub.ts`,
  `server/src/runtime/child-env-secret-scrub-install.ts` and `tests/child-env-secret-scrub/run.ts`.
  Their suite entry is appended to `tests/run-all.ts` and `package.json`, following the
  shared-file append rule.
- **Adapters are not edited.** An earlier round widened the `safeEnv` regexes in the
  docling, goose, mediapipe and river adapters. That edit was reverted to base. The adapters
  spawn through a named ESM import of `node:child_process`, which is a live binding the scrub
  rewrites. CE-07 proves that exact call shape delivers neither secret while the adapters'
  own filter stays unchanged.
- **Known limit:** `worker_threads` Workers are not wrapped. The stronger fix is a boot-captured
  secret store, so the backend can drop both keys from `process.env`. It needs WP1's verifier
  to read from that store and is left to WP1.
- **Env flags:** `SOLOMON_VOICE_ATTESTATION_KEY` and `SOLOMON_DESKTOP_CONTROL_NONCE`. Both are
  minted per launch by `desktop/main.mjs`, never logged, and never passed to any backend
  child.
- **Main-window `window.open`:** it goes through the same gesture gate and audit as
  `solomon:shell:open-link`. It needs a fresher gesture (`WINDOW_OPEN_GESTURE_WINDOW_MS` = 2 s),
  and the audit row records `channel: 'window-open'` and `frame: top|sub`. This covers the
  evidence iframes that carry `allow-popups` (`tests/desktop-shell-controls` SC-12).
- **`tests/voice-hands-free-loop` HF-12:** it reports **SKIP** (not counted as a pass) while
  WP6's `desktop/owner-voice/install.mjs` is absent. It runs the packaged-closure proof once
  WP6 merges.
- **Needs the Mac:** check that a live evidence-iframe click on an external link opens the link
  exactly once (incognito where available), and that a popup the iframe fires on a timer is
  refused. Refusals show up in `~/Library/Application Support/<app>/link-opens.jsonl`.
