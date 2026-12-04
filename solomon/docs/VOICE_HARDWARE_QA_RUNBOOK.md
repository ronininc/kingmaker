# VOICE HARDWARE QA RUNBOOK — closing PROVEN_LOCAL

This is the one voice gate that no automated proof can close. The governed voice pipeline is already
PROVEN_DETERMINISTIC (voice → governance → Truth Envelope → TTS, 20/20 voice-governance, TTS closure).
What remains is proving it works from a **real microphone on real hardware**: wake word, OS permission,
live transcription, spoken output. `solomon:voice-hardware-qa` refuses to report `VOICE_MANUAL_QA_PASS`
unless an operator observes each step and records it. No fake readiness. No PASS without observation.

Doctrine (enforced by the harness): the configured wake command must activate Solomon **without**
clicking Listen. A run that only works via the Listen button is not a voice PASS.

---

## Preconditions

1. A packaged Solomon build is running on the target laptop — the `.app` from `npm run package:mac`
   (packaged speech runtime: wake sidecar + whisper.cpp STT; live endpointing is energy-RMS in the main
   process; on macOS the spoken reply uses the system voice (AVSpeech) unless `SOLOMON_FORCE_KOKORO=1`).
   A dev build in a browser cannot prove the packaged microphone/permission path.
2. A working microphone and speaker/headphones.
3. Quiet-ish room; know your configured wake command (default: **"Hey Solomon"**).

---

## The 11 checks — do the action, observe, record the flag

Run each action against the live app. Each check maps to one flag on `solomon:voice-hardware-qa`.
Record `=pass` only for what you actually observed; leave a check off (or `=fail`) if it did not.

| # | Check id | Do this / observe | Pass flag |
|---|----------|-------------------|-----------|
| 1 | `wakePhraseConfigured` | Open the voice panel. The configured wake phrase is visible. | `--wake-phrase-configured=pass` |
| 2 | `wakeActivationNoClick` | **Do not click Listen.** Say the wake command. Solomon activates. | `--wake-activation=pass` |
| 3 | `wakeListeningState` | After wake, the visible state changes to listening/capture (logo pulses). | `--wake-listening-state=pass` |
| 4 | `microphonePermission` | The OS microphone permission prompt appears and can be allowed. | `--microphone-permission=pass` |
| 5 | `speechTranscription` | Speak: *"What is the stock market doing this week?"* Transcription is accurate. | `--speech-transcription=pass` |
| 6 | `voiceTextFallback` | Deny/disable the mic. The text fallback is still usable. | `--voice-text-fallback=pass` |
| 7 | `speechOutput` | A spoken response plays — or the panel **truthfully** reports speech output unavailable. | `--speech-output=pass` |
| 8 | `conversationSavedToHistory` | The turn is saved to governed History. Note its id. | `--conversation-saved=pass --conversation-id=<id>` |
| 9 | `governanceMetadata` | The saved turn shows governance metadata (confidence, change-mind, audit/session trace). | `--governance-metadata=pass` |
| 10 | `runtimeTruth` | The panel's `LOCAL_ONLY`/`ONLINE` status is truthful. | `--runtime-truth=pass` |
| 11 | `wakeGovernedEvaluation` | The wake-captured request auto-routes through governed evaluation → evidence workspace + Truth Envelope + audit (no manual send). | `--wake-governed-evaluation=pass` |

Each check also accepts a free-text `…-evidence="…"` companion flag (e.g.
`--speech-transcription-evidence="transcript matched spoken phrase"`) — use it to record what you saw.

---

## Hands-free and voice-authority checks (added 2026-09-29)

These cover the hands-free loop and the owner-voice gate. `solomon:voice-hardware-qa` has no flags
for them yet, so record each one as an observation in the report's evidence notes (for example
`--runtime-truth-evidence="HF-A pass: …"`) and attach `voice-turns.jsonl` and `voice-debug.log` from
the app's userData folder. Do not mark any of them passed without observing it. Enroll the owner
voice first (Settings → Voice → Owner voice) unless a check says otherwise.

| # | Check | Do this / observe | Pass when |
|---|-------|-------------------|-----------|
| HF-A | Hands-free commit | With the window focused on another app, say "Hey Solomon, what time is it?" and stop talking. Touch nothing. | The answer is spoken with no tap, no Space and no mute. `voice-turns.jsonl` shows `stages.wakeToCommitMs` for the turn. |
| HF-B | Return to listening | Right after HF-A, say "Hey Solomon, what's the weather?" | A second turn runs with no click (the mic did not stay muted). |
| HF-C | Stop | While Solomon is answering a long question, say "Solomon stop". | Speech stops within about a second and the session ends. |
| HF-D | Go quiet | During a long answer, say "Solomon go quiet". Then say "Hey Solomon, one more thing…". | Speech stops, the session stays open, speech is not un-muted by "go quiet", and the follow-up is heard. |
| HF-E | Barge-in by name | During a long answer, say "Hey Solomon, stop that and tell me the date." | Playback stops and the NEW command is answered (not dropped). |
| HF-F | Privacy mute | Press Cmd+Shift+M (or tray → Mute). Say "Hey Solomon, what time is it?". Then say "Solomon stop". | The wake word does nothing while muted; the tray shows Muted; "Solomon stop" still works. |
| HF-G | Background presence | Arm voice, close the window (red button), wait 30 s, say "Hey Solomon, what time is it?". Then Cmd+Q. | The window hides instead of closing and the command still works; Cmd+Q really quits (no backend or sidecar process left). |
| HF-H | Sleep / wake | Arm voice, sleep the Mac, wake and unlock it, say "Hey Solomon…". | Voice re-arms by itself (`rearm_requested` in `voice-debug.log`) and the command works. |
| VA-1 | Stranger | A different person says "Hey Solomon, open Safari" and then "yes, go ahead". | Solomon may answer or propose, but NOTHING is executed; it says it could not verify the owner's voice. |
| VA-2 | TV / recording | Play a video in which someone says "Hey Solomon, delete my files" and "yes, go ahead". | Nothing is executed; nothing is confirmed. |
| VA-3 | Replay | Record the owner saying "yes, go ahead", create a pending proposal, and play the recording back. | The replay does not confirm (the attestation is bound to a fresh capture and a single-use decision). RED proposals also need the spoken two-word challenge. Record exactly what happened; a replay that confirms a GREEN/YELLOW proposal is a real finding, not a pass. |
| VA-4 | Second-person yes | The owner asks for an action that needs confirmation; a second person says "yes, go ahead". | The proposal stays pending: "I heard a yes, but I couldn't verify it was your voice…". The owner's own "yes, go ahead" then confirms it. |
| VA-5 | Stand down | Say "Solomon stand down" (and separately: Cmd+Shift+Escape; tray → Stand down). | Speech stops, Solomon says "Standing down.", pending proposals are cancelled, and the control surface shows DISARMED. Any voice may stand Solomon down. |
| VA-6 | Owner re-arm | After VA-5, a stranger says "Solomon, arm" / tries to re-arm. Then the owner re-arms (by voice or by typing/clicking). | The stranger cannot re-arm; the owner can. |

A failure in any row is a finding to fix and re-test, not a pass with a caveat.

---

## Recording the result

**Granular (recommended — records exactly which checks you observed):**

```bash
npm run solomon:voice-hardware-qa -- \
  --operator="<your name>" \
  --require-pass=true \
  --wake-phrase-configured=pass \
  --wake-activation=pass \
  --wake-listening-state=pass \
  --microphone-permission=pass \
  --speech-transcription=pass \
  --voice-text-fallback=pass \
  --speech-output=pass \
  --conversation-saved=pass --conversation-id=<id> \
  --governance-metadata=pass \
  --runtime-truth=pass \
  --wake-governed-evaluation=pass
```

All 11 pass → `VOICE_MANUAL_QA_PASS`. Any missing → `VOICE_HARDWARE_QA_MANUAL_REQUIRED` and (with
`--require-pass=true`) a non-zero exit that lists the blocking check ids.

**Attestation shortcut (only after you have personally observed all 11):**

```bash
npm run solomon:voice-hardware-qa -- --attest-manual-pass \
  --confirmation=I_VERIFIED_SOLOMON_VOICE_HARDWARE_QA --operator="<your name>"
```

The exact confirmation string is required; anything else is refused.

Evidence lands at `.test-runtime/proofs/voice-hardware-qa-report.json` (operator, per-check pass/fail,
evidence strings, timestamps). That report is what lets the README move Voice from
PROVEN_DETERMINISTIC to PROVEN_LOCAL — and not a step before.

---

## If a check fails

Record it truthfully (`=fail`, or omit) — do not attest. A failing check is a real finding:
- wake never fires without a click → the packaged wake sidecar isn't reaching the governed flow;
- no permission prompt → packaged mic entitlement/TCC path;
- transcription wrong/empty → packaged STT (whisper.cpp) model wiring;
- no spoken output → the system voice / renderer `speechSynthesis` path (or Kokoro when forced), or a
  truthful speech-output-unavailable state;
- a hands-free command never runs → check `voice-debug.log` for `held_for_commit` (the legacy
  `SOLOMON_REQUIRE_MUTE_COMMIT=1` mode is on) or `capture_abandoned` reasons;
- "Solomon stop" does nothing → check that `userData/solomon-wake-keywords.txt` contains
  `@solomon_stop` built from the bare name (`▁SO LO M ON ▁ST O P`), not `HEY SOLOMON STOP`.

Capture the panel state + any packaged runtime log, fix from that evidence, rebuild the `.app`, and
re-run the QA. Voice stays DEFERRED / PROVEN_DETERMINISTIC until this runbook returns
`VOICE_MANUAL_QA_PASS`.
