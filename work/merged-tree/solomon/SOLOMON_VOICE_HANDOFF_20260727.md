# Voice handoff — 2026-07-27

Written for whoever picks this up next (Codex). Everything below is either
**MEASURED** on this machine today or explicitly marked as inference. Nothing is
claimed as working that was not observed working.

---

## 1. The live-test failures, and what actually causes them

The operator ran a real microphone test against the packaged app and reported:

1. **"Barge in, solomon stop, has no effect."**
2. **"It thought forever and didn't even answer a simple question, like what time it was."**

### The app under test was running STALE VOICE CODE

This is the finding that matters most, and it is my error.

To get the app running quickly I refreshed the installed
`desktop/dist/mac-arm64/Solomon.app` in place rather than repackaging it:
I copied `desktop/build/runtime/server/index.mjs` and `app/dist` into
`Contents/Resources/solomon-runtime/`. That updates the **backend and the UI**.

It does **not** update `Contents/Resources/app.asar`, which is where the Electron
main process and the whole voice pipeline live. That asar was built from source
`a5f0845`. I told the operator "I didn't touch desktop/main.mjs today, so that's
the same code either way" — true of *my* changes, and wrong in effect, because I
only checked my own diff and not the branch's.

**MEASURED** — commits touching `desktop/` that are in the source tree but NOT in
the running `app.asar`:

```
git diff --stat a5f0845..HEAD -- desktop/
 desktop/main.mjs                         | 84 +++++++++++++++++++++++++++++---
 desktop/packaged-speech-live-runners.mjs | 39 ++++++++++++++-
```

Those two files are precisely the two symptoms:

- **`desktop/main.mjs`** (commit `fb5b486`, "Wait for the whole sentence before
  reasoning about it") replaces a single-threshold VAD with a two-bar one. Its
  own header: *"A sentence is not uniformly loud… the 1900ms silence timer runs
  during the quiet parts of a sentence rather than after it — and it only takes
  one ordinary mid-sentence breath for it to expire."* That is the cut-off /
  never-finishes behaviour.
- **`desktop/packaged-speech-live-runners.mjs`** fixes spoken-answer ownership.
  Its own header records the measured defect: *"'build a showcase of the sunday
  roast' and 'fabricate an enclosure for the sensor' were spoken with
  BYTE-IDENTICAL text, because neither was ever spoken; the same generic
  evaluate answer was spoken twice."*

**INFERENCE (not proven):** that the stale asar is the cause of symptom 2. It is
well-evidenced but nobody has re-tested with a correctly packaged build.

### What is NOT explained by the stale asar

**Barge-in.** The interrupt code *is* in the running app — verified by extracting
the asar (a plain `grep` on the binary returned a false zero; `grep -a` and a
full extract show it present):

```
/tmp/asar-x/desktop/packaged-speech-orchestrator.mjs:64
  const INTERRUPT_PHRASES = new Set(['solomon_stop', 'solomon_go_quiet']);
```

And the wake keyword file the running app loads contains matching ids:

```
Contents/Resources/voice-runtime/solomon-wake-keywords.txt
  ▁HE Y ▁SO LO M ON            @hey_solomon
  ▁SO LO M ON ▁ST O P          @solomon_stop
  ▁SO LO M ON ▁GO ▁QU I ET     @solomon_go_quiet
```

The wake spotter process is alive (`solomon-wake-spotter`, pids 48513/48516),
as is `solomon-speaker-id`. So the phrase is trained, the code is present, the
detector is running — **and it still did nothing.** This is an open bug, and the
stale-asar explanation does not cover it.

---

## 2. What is definitively NOT the problem

Measured against the app's own backend on `:3001` while it was running:

| Check | Result |
|---|---|
| `POST /api/conversation/turn` — "what time is it" | **0.92s**, `route: question`, answered *"It's 10:57:42 PM MST."* |
| Ollama `qwen3:0.6b`, think:false | **0.45s**, correct |
| Voice reply path timeout | present — `AbortSignal.timeout(9000)` in `packaged-speech-live-runners.mjs:157` |
| `/api/voice/status` | `provider: local_asr`, `available: true`, whisper.cpp bridge + CLI + `ggml-base.en` all resolved |
| Model ranking | correct — `qwen3:0.6b` scores 0; `gemma4:e2b/e4b` score 95 (they stream 0 tokens in 30s and must never be selected) |

**So the answer engine, the model, and the model selection are all fine.** The
failure is upstream of the HTTP call, in capture/endpointing. Do not go looking
in `deterministic-answers.ts` or `governed-conversation-service.ts`.

---

## 3. Next steps, in order

1. **Rebuild the packaged app properly** — do not refresh-in-place as I did:
   ```bash
   npm run build:app && npm run build:desktop && node desktop/run-electron-builder.mjs
   ```
   Then re-run the mic test. This is the prerequisite for any further voice
   diagnosis; testing against the current install measures 12-hour-old code.
   Note `run-electron-builder.mjs` **replaces** `extraResources`, so anything
   added to `package.json`'s `extraResources` must be added there too or it is
   silently dropped (this has bitten the voice runtime before).

2. **Then re-test symptom 2.** If "what time is it" still hangs with a correct
   asar, capture the voice trace — launch from a terminal so stdout is kept:
   ```bash
   ./desktop/dist/mac-arm64/Solomon.app/Contents/MacOS/Solomon 2>&1 | tee /tmp/solomon.log
   ```
   `open -a` discards stdout, and the app writes no log file in userData — that
   is why there is no trace from the operator's session.

3. **Barge-in is a separate investigation.** The code and keywords are correct,
   so the question is whether the detector is *fed audio during narration* at
   all. Three candidates, cheapest first:
   - Is the mic input gated off while TTS plays? (If so, nothing can be heard.)
   - Does `onWakeEvent` fire at all during narration — instrument
     `packaged-speech-orchestrator.mjs:352`.
   - Does `requestInterrupt` fire but fail to actually stop playback?

4. **A dev-mode alternative** exists but needs env wiring. `npx electron .` from
   the repo root runs current source, but the dev branch of the wake resolver
   (`main.mjs` ~1307) reads `SOLOMON_WAKE_PY` / `SOLOMON_WAKE_MODEL_DIR` /
   `SOLOMON_WHISPERCPP_BIN` etc., all empty by default — hence
   `wake_runtime_unavailable`. The bundled runtime at
   `desktop/build/voice-runtime/` has everything (`stt/whisper-cli`,
   `models/stt`, `models/vad`, `tts/`, `speaker/`,
   `models/sherpa-onnx-kws-zipformer-…`); pointing those vars at it would give a
   fast source-truth loop. Not attempted today.

---

## 4. State of the tree

Branch `integrate/solomon-github-sync-20260715-091818`, HEAD `fb5b486`. Clean.

### Landed today (mine)

- **`25938ef` — Point Titan at product assets and render the showcase.**
  Two honest tiers (PHOTOGRAPHIC / TYPOGRAPHIC); no stock photo is ever shown as
  the merchant's product. Fixed the renderer, which drew **nothing of the
  caller's**: "Sunday Roast" and "Fish and Chips" rendered byte-identical pixels.
- **`57846b1` — Call the showcase by voice, and make both cameras real.**
  - Voice: propose → confirm → execute. Verified end to end against a live
    server: first utterance proposes and renders nothing, "go ahead" returns a
    job id, job settles COMPLETE with two 720p mp4s.
  - Render camera: the Godot scene had no `_process`, no tween, no
    AnimationPlayer — `spec.beats` ("Slow orbit") was read by nothing. Now
    beats-driven, by frame index so renders stay reproducible. **Measured: an
    orbit moves the frame 14.7× more than a locked shot settles (21.50 vs
    1.46 mean pixel difference).**
  - Laptop camera: `CameraGestureTargeting` opened a webcam and then required a
    *click*. Now tracks motion (frame differencing, owned outright — no vendor
    model, no CDN). Labelled MOTION tracking, never person/hand.

**Suites:** `showcase-voice` 19/19, `vision-tracking` 10/10, `product-showcase`
15/15, `godot-subject` 8/8, `voice-workflow-route` 5/5, server + app `tsc` clean.
`titan-animation` 3/3, `media-loop-end-to-end` 9/9, `godot-twin-renderer` 21/21,
`media-production-orchestrator` 10/10 unaffected.

### Preserved, NOT finished

- **`98f7ec7`** on `claude/ronin-solomon-tech-commercial-4c7396` — the resident
  Godot lane, found uncommitted in a worktree and committed so it would not be
  lost. Read that commit message before touching it: its `package.json` adds
  `test:godot-resident-lane` pointing at a test directory **that does not exist
  in any branch**, it sits at `25938ef` so it lacks the later camera-move changes
  to the same file (they will need a real merge, not a fast-forward), and no
  proof was run for it.

### Known-stale, unrelated

- `tests/capability-reality/run.ts` fails on a pre-existing top-level-await/cjs
  transform error. Untouched by this work; no npm script references it.

---

## 5. Machine state I changed

- **Killed a stale dev backend** (pid 20144, `npm exec tsx src/index.ts`, started
  17:59 the previous day) that was holding `127.0.0.1:3001`. The desktop app
  spawns its own backend on that port and could not start while it was there. It
  was running pre-showcase code.
- **Refreshed `Solomon.app` in place** rather than repackaging — see §1. The
  install is currently a hybrid: `solomon-runtime` at `fb5b486`, `app.asar` at
  `a5f0845`. **Repackage before drawing any conclusion from it.**
- The app may still be running (pid 48488 at time of writing).

---

## 6. Standing constraints — do not regress these

- **No merchant write goes live until voice orchestration is perfect.** Operator
  gate. The showcase lane renders media; it writes nothing to Clover.
- **Showcase parsing stays deterministic.** A model hallucinating a dish name
  produces a rendered video advertising food the merchant does not serve.
  "fish and chips" is one dish; "showcase my menu" refuses and says why.
- **Nothing is marked done, validated, online, or deployed without a real proof.**
  When testing a renderer, diff the **pixels** between two different inputs —
  status fields, file sizes and markers all passed while the frames were
  identical.
