# Solomon owner voice gate (WP6)

Only the enrolled owner's live voice can authorize an action. Anyone can still talk to
Solomon: every other voice (a stranger, a TV, a recording that fails a check, Solomon's own
echo, or a turn whose voiceprint could not be computed) is **conversation only**. For an
unverified voice, actions need an on-screen Confirm or typing.

This package is the desktop half. The server half (the PrincipalVerifier, the broker and
the ToolGate) is WP1. The wire contract between them is the frozen control-surface contract
`server/src/runtime/control-surface/contracts.ts` (cs-v2, sha256 `fb4a2869…3a77`).

## Founder decision FD-1 (flagged, not yet in the README)

README Amendments IV/V still describe speaker identity as *personalize-only*. FD-1 amends that:
**an attested OWNER decision is required to commit.** This build implements FD-1 in separate
modules (`desktop/owner-voice/`) and leaves the README untouched, because doctrine belongs to
the founder. The routing layer is unchanged in meaning:

| Layer | Module | Question it answers | Grants authority? |
|---|---|---|---|
| Routing registry | `desktop/voice-registry.mjs` | Whose voice is this (personalization)? | Never. Nothing in `desktop/owner-voice/` reads it; a static test enforces this. |
| Session isolation | `desktop/speaker-consistency.mjs` | Does this audio belong to this conversation? | Never. It decides which conversation an utterance joins. |
| **Owner gate** | `desktop/owner-voice/owner-voice-gate.mjs` | Is this the enrolled owner, speaking live, now? | It only *states* the verdict. The server decides after re-checking it. |

## Turn flow

1. The orchestrator computes ONE CAM++ embedding per utterance, concurrently with STT. It
   uses the injected speaker runner, or else the supervised owner-voice lane.
   - **The transcript is bound to the embedded audio.** The frames that are embedded are a
     snapshot, and the final STT pass transcribes exactly those frames. A rolling (interim)
     Whisper partial may replace or rescue the final pass only when every frame it transcribed
     is one of the embedded frames (checked by frame identity). Otherwise it is discarded
     (`stt.rolling_discarded`, reason `partial_frames_not_in_utterance`) and the final pass runs.
     Without this, a push-to-talk partial that included the 1.5 s before the press, or a partial
     over slices the strict filter dropped, could carry a stranger's or a TV's words under the
     owner's verdict.
   - The rolling pass uses the same onset as the final pass: the last ~1.5 s of pre-roll for a
     spoken wake, none for push-to-talk.
   - **Strict isolation** (`speakerIsolationRequired`) filters ~1.2 s slices against the session
     centroid before STT. When an owner is enrolled and the session is not already anchored on
     the owner, the whole-utterance embedding is checked by the owner gate first. On
     `owner_match` (and not SELF) the routing gate is re-anchored on the owner *before* the
     slices are compared, so a stranger who woke Solomon first cannot filter out every slice of
     the owner. The attested decision is still made on the mean of the kept slices, which are
     exactly the slices Whisper transcribes. Enrollment samples skip this filter (they are not
     turns).
2. The same embedding goes to the owner gate. The result becomes `context.owner`:
   `{ownerMatch, reason, similarity, selfSimilarity, threshold, ownerEnrollmentId, speechMs,
   capturedDuringNarration, playbackOverlap, pad, decidedAt}`. It never contains an embedding.
3. The session routing gate runs from the same embedding. `context.speaker` carries `accepted`.
   - An owner-matched utterance is never rejected by the routing gate, and it reseeds that gate.
     This means a stranger who woke Solomon first can no longer lock the owner out.
   - An unknown voice never replaces the owner seed, even after a session reset.
   - Solomon's own voice is always dropped. It is recognised either by the registry (SELF) or
     by the owner gate's self print (`self_echo`). The registry's SELF identification is checked
     **before** the owner-match bypass, so a TTS voice that embeds close to the owner (an installed
     or cloned voice) is dropped rather than attested, and never seeds the routing gate. The
     orchestrator reads the registry only to drop; the owner-voice modules never read it.
4. The live runner mints a **solvox2** attestation over the exact string it posts as
   `body.userText`. It sends that only as the header `x-solomon-voice-attestation` on
   `POST /api/conversation/turn`.
   - The token is never sent to the renderer. The transcript IPC carries only a display
     boolean, `ownerVerified`.
   - With no owner-voice module or no per-launch key, the turn has no header. The server then
     treats it as unverified voice.
5. The server's PrincipalVerifier (WP1) checks the MAC, freshness (15 s), the transcript hash
   (of the RAW userText) and one-time `decisionId` consumption. It re-checks the owner fields.
   A voice request is never elevated by the desktop nonce.

`verifiedSpeaker` in the live runner decides only conversation and context inheritance. It
is true when `context.owner.ownerMatch` is true, or when `context.speaker.accepted` is true with
reason `enrolled_addressed_speaker`, `addressed_speaker` or `registered_speaker`. Otherwise the
utterance gets an utterance-scoped `…:isolated:<utteranceId>` conversation and no ambient context.

## The gate

`evaluate({embedding, speechMs, capturedDuringNarration, playbackOverlap, pad})` checks in this
order. The first match wins.

| # | Condition | Reason |
|---|---|---|
| 1 | No sealed owner print (or re-enrollment required) | `owner_not_enrolled` |
| 2 | Embedding missing, NaN, or of the wrong dimension | `embedding_unavailable` |
| 3 | cos(embedding, Solomon self print) ≥ **0.42** | `self_echo` |
| 4 | speechMs < **700 ms** (`SOLOMON_OWNER_MIN_SPEECH_MS`). An unknown length also counts as too short. | `too_short` |
| 5 | Captured during narration, a barge-in, or a measured playback overlap | `captured_during_narration` |
| 6 | PAD verdict `FAIL` | `pad_fail` |
| 7 | cos(embedding, owner centroid) ≥ threshold | `owner_match` |
| 8 | Anything else | `owner_mismatch` |

- The threshold defaults to **0.62**. `SOLOMON_OWNER_VOICE_THRESHOLD` overrides it, clamped to
  [0.50, 0.95] so that a bad value cannot open the gate.
- Similarities are rounded to 3 decimals before the comparison. The verdict, the attested value
  and the server's `similarity >= threshold` re-check therefore always agree.
- The gate has no write path. It never enrolls anyone, however often an unknown voice speaks.

## Enrollment (Settings → Voice & Personality → Owner voice)

- Enrollment can only be started from the authoritative window. The IPC channels are
  `solomon:owner-voice:status|enroll-start|enroll-cancel|enroll-commit|forget`. Each handler
  checks `isAuthoritativeSender` and fails closed if the check is missing. The voice path gets
  only `{active, addSample, progress}`.
- The owner is given 5 prompts, drawn from 20 public-domain "Harvard" sentences (each 2–3 s).
- While enrollment is active, each **push-to-talk** utterance becomes a sample and never a turn.
  Wake-word speech is ignored. An idle enrollment expires after 5 minutes.
  - **Exception: a spoken stand-down.** An utterance that matches the contract's
    `parseControlCommand` STAND_DOWN grammar ("stand down", "stop everything", "emergency stop",
    "kill switch", "disarm …"), from any source and any voice, falls through to the ordinary
    turn path (event `owner.enrollment_bypassed`). Anyone can disarm with a turn (C6), and
    enrollment must not block that. It grants nothing, and enrollment keeps running. A spoken
    re-ARM is still swallowed. The desktop mirror `isStandDownUtterance` is pinned against the
    contract function by `orchestrator-owner-gate` OOG-05f.
- Solomon's own TTS print (the anti-print, `setSelfPrint`) is held by `install.mjs` as a private
  copy. It is never the store's cached array, because the store zero-fills that cache in place on
  load, save and forget.
- Sample rejections are checked in this order:
  1. `too_short` (under 1500 ms)
  2. `narration_overlap`
  3. `bad_embedding`
  4. `wrong_phrase` (word-set Jaccard < 0.6 against the prompt)
  5. `matches_self` (cos ≥ 0.42 to the self print, or the orchestrator's registry identified the
     sample as Solomon itself — `identifiedAsSelf`)
  6. `inconsistent_with_prior` (cos < 0.40 to any earlier accepted sample)
- A commit needs ≥ 3 accepted samples (target 5), a mean pairwise cos ≥ 0.55 and a minimum
  pairwise cos ≥ 0.40.
- Progress events (`solomon:owner-voice:enroll-progress`) go to the enrolling window. They carry
  only prompts, counts and the last reason.

## Sealed store and forget

- The owner print is stored in `userData/owner-voice/owner.sealed` with mode 0600. The file is
  ciphertext from Electron `safeStorage` (Keychain-backed on macOS). The sealed record is:
  `{version:1, ownerEnrollmentId:'owner_<uuid>', centroid (L2-normalized), sampleCount, enrolledAt,
  threshold, selfPrint|null, embeddingModelId}`.
- If `safeStorage.isEncryptionAvailable()` is false, `save()` throws `SEALING_UNAVAILABLE` and
  nothing is written. The UI then reads "Sealing unavailable — cannot enroll".
- A sealer that returns its own plaintext is also refused. **There is no plaintext fallback.**
- `forget()` overwrites the sealed bytes with zeros, fsyncs, unlinks the file, and zero-fills
  the in-memory copy.
- A change of `embeddingModelId` makes the stored print meaningless. `load()` reports
  `reenroll_required`, and the gate treats the owner as not enrolled.
- `embeddingModelId` is `<label>@sha256:<digest>`, where the digest is the sha256 of the model
  FILE the speaker sidecar loaded (`speaker.model_loaded.checksum`). The label alone is only a
  config string. The rule (`embeddingModelIdsCompatible`):
  - the same id matches;
  - a different label, or the same label with a different digest, is `reenroll_required`;
  - a print without a digest is `reenroll_required` once the running model's digest is known;
  - before the sidecar has reported its digest, a print with the same label is provisionally
    valid. The supervisor reports the digest before it returns the first embedding, and
    `install.mjs` reloads the store with it, so no embedding is compared with a print from
    another model file.
  - A model change in the middle of a guided enrollment cancels that enrollment.

## The attestation (solvox2)

```
token = solvox2.<base64url(canonicalJson(payload))>.<hex HMAC-SHA256(key, base64url part)>
```

- The payload is built from a whitelist of contract fields:
  - `v`, `decisionId` (`dec_` + 32 hex, a fresh value per utterance), `utteranceId`, `voiceSessionId`;
  - `transcriptSha256`, which is the hash of the NFC text with whitespace collapsed and trimmed;
  - `ownerMatch` (true only together with `owner_match`), `ownerEnrollmentId`;
  - `similarity` and `selfSimilarity` (3 decimals), `threshold`, `speechMs`;
  - `capturedAt`, `capturedDuringNarration`, `playbackOverlap`, `pad`, `reason`.
- The key is the per-launch `SOLOMON_VOICE_ATTESTATION_KEY`, minted by desktop main (WP7).
- `tests/owner-voice-gate` proves three things against the contract:
  - the `.mjs` mint reproduces `ATTESTATION_GOLDEN.token` byte for byte;
  - the server contract's `decodeVoiceAttestationToken` verifies desktop-minted tokens;
  - `canonicalJson` and the transcript normalization are byte-identical.

## Speaker lane (fail closed for authority)

`speaker-supervisor.mjs` supervises the speaker lane:

- It resolves the sidecar bridge **lazily per call**. The old code captured it once at arm.
- It restarts the bridge after a crash with backoff, at most 5 consecutive times, and then
  reports `failed`.
  - A sidecar that stays up for 5 minutes resets the count.
  - A deliberate stop is not a crash and is not counted. Main disarming voice counts as a
    deliberate stop, because `bridge.dispose()` is called before the exit.
- `identify()` has a per-call budget, `SOLOMON_OWNER_EMBED_TIMEOUT_MS` (default 4000 ms; CAM++
  was measured at ~3.5 s). A timeout or error returns null.
- A null embedding becomes `embedding_unavailable`: the voice is heard, but it can commit nothing.
- `warm()` runs a dummy embed.
- It reports the loaded model's identity (label + model file sha256) through `onModelIdentity`
  before it returns the first embedding from that model. `status().modelChecksum` shows it.

`speaker-sidecar-bridge.mjs` gained a per-call `timeoutMs`, exit notification (in-flight
requests resolve at once), `warm()`, `modelId`, `checksum` (validated 64-hex, else null), and
`createLazySpeakerBridge(getter)`, which also exposes `modelId` and `checksum`.

## Null-packet replies are spoken

Control and confirmation replies arrive with `groundedResponsePacket: null` and a verbatim
answer contract, for example "Okay — I opened Safari." or "Say 'yes, go ahead' to confirm".
The live runner used to return `no_packet` before it read the contract, so these replies were
silent. Now the runner speaks `answerContract.spokenLine` without calling `/api/evaluate` when
both of these hold:

- the line is non-empty;
- the route owns the answer (`route-engine`, `route-reasoned` or `answer-lane`), or the contract
  mode is `deterministic`, `refusal` or `verbatim`.

The synthetic reply packet is not posted to the render surface; the result says
`no_server_packet`. With no spoken contract, the honest `no_packet` failure stands.

## Env flags

| Variable | Default | Effect |
|---|---|---|
| `SOLOMON_OWNER_VOICE_THRESHOLD` | 0.62 | Owner-match cosine. Clamped to [0.50, 0.95]. |
| `SOLOMON_OWNER_MIN_SPEECH_MS` | 700 | Minimum speech for an owner decision. The server uses the same variable. |
| `SOLOMON_OWNER_EMBED_TIMEOUT_MS` | 4000 | Per-utterance embedding budget. |
| `SOLOMON_SPEAKER_MODEL_ID` | `3dspeaker-campplus-sv-zh-en` | The embedding model id *label*. The print is keyed to this label plus the loaded model file's sha256. |
| `SOLOMON_VOICE_ATTESTATION_KEY` | set by desktop main per launch | The HMAC key. Absent means no attestation. |

## Limits (honest)

- **No presentation-attack detection yet.** `pad` is always `UNAVAILABLE`, so a good recording
  or a voice clone of the owner can match. Several things mitigate this:
  - replay of an old *token* is stopped by freshness and one-time `decisionId` consumption;
  - replay of *audio* at RED tier is covered by WP1's spoken challenge ("confirm amber river"),
    because a pre-recorded clip cannot contain the fresh words;
  - speech captured during narration is excluded;
  - the owner can always use an on-screen confirm.

  An ONNX PAD model (AASIST-class) and playback-correlation rejection need tuning on the Mac.
- `playbackOverlap` stays `UNKNOWN` until main measures it (a WP7 hook). It is honoured when set.
- "Captured during narration" is deliberately conservative. A barge-in, or a follow-up spoken
  within about 3 s of Solomon's last words (the pre-roll still holds narration frames), is heard
  and answered, but it cannot authorize. The server then asks the owner to say it again.
- The thresholds (0.62 owner, 0.42 self) are tuned on synthetic vectors and on the CAM++
  measurements in the repo comments. Real FAR/FRR per utterance length is **unmeasured**.
  `tests/owner-voice-camplus-real` (gated, exit 2 without assets) is the real-model proof to run
  on a build machine or the Mac.
- `scripts/solomon-provision-voice-models.mjs` now downloads the bilingual
  `3dspeaker_speech_campplus_sv_zh_en_16k-common_advanced.onnx`. Previously it downloaded the
  zh-CN model and saved it under the zh-en name.
  - The asset is **pinned by sha256** (`aa3cfc16963a10586a9393f5035d6d6b57e98d358b347f80c2a30bf4f00ceba2`,
    28,281,164 bytes). The digest was recorded on 2026-09-29 by downloading the release asset
    through the proxy; the bytes are an ONNX protobuf exported from PyTorch 2.4.1. A download
    whose digest differs is deleted and reported. A present file is re-hashed on every run, and
    a mismatch is reported (not trusted) and re-downloaded atomically; if that download fails the
    old file is left in place and reported as not provisioned. The pin lives in
    `docs/provisioning/voice-models.json` (the provisioner's manifest). The provenance note
    (`<file>.source.json`) records `sha256` and `pinnedSha256`.
    A `SOLOMON_SPEAKER_MODEL_URL` override is recorded as `override` with its digest and is not
    held to the pin.
  - Embedding **quality** on English speech is still **unverified**:
    `tests/owner-voice-camplus-real` needs sherpa-onnx and TTS audio, which this box does not have.
  - A machine that already holds the old file is warned, not silently trusted: its bytes fail the
    pin, so the script re-downloads the zh_en asset and says owners enrolled on the old file must
    re-enroll. Pinned bytes with no provenance note (an older provisioner) are verified and the note
    is written.
  - Owner enrollment is new in this build, so no existing print is affected. The print is keyed
    to the model id label **and** the sha256 of the model file the sidecar reports. If the file
    is swapped under the same label, the owner is told to re-enroll (`reenroll_required`) instead
    of being compared with a centroid from another embedding space.
  - The digest check needs the embedding to come through the supervised lane (the live runners
    use it whenever `deps.ownerVoice` is passed). An injected `runners.speaker` that bypasses it
    falls back to the label-only check.
- The enrollment `ownerEnrollmentId` and events are logged locally through main's logger. They
  are not written to the server ledger. Server-side auditing of commits is WP1's ledger.

## What needs the Mac

- Real FAR/FRR with the owner, a second person, a TV clip, a phone replay and Kokoro echo.
- PAD model tuning.
- Playback-overlap measurement.
- Latency of the embedding lane under load on the 8 GB M3.
- The Keychain-backed `safeStorage` path.
- Running `tests/owner-voice-camplus-real` with staged assets.

## Integration notes (WP7)

`main.mjs` needs the following. WP6 did not edit it.

- Call `installOwnerVoice({ipcMain, safeStorage, userDataDir, attestationKeyHex,
  isAuthoritativeSender, createSpeakerBridge, log})` and pass the result as
  `opts.ownerVoice` (orchestrator) and `deps.ownerVoice` (live runners).
- `createSpeakerBridge` may return a bridge, `{ok, bridge}` (the shape `startSpeakerSidecar()`
  already returns) or null.
- Extend `httpPost(path, body, extraHeaders?)`. Until then, the header is dropped and every turn
  is unverified.
- Treat the turn result `{ok:false, reason:'self_echo', dropped:true}` as a silent drop, not as a
  failure to report.
- Treat `{ok:true, enrollment:true}` as an enrollment sample, not as an answered turn.
- Optionally call `ownerVoice.setSelfPrint(embeddings)` with a few Kokoro/`say` cue embeddings
  at first arm, so that `self_echo` is also decided by the owner gate. Nothing in shipped code
  calls it yet. Until it is called, Solomon's own voice is dropped by the orchestrator's registry
  SELF check (on every path, including the owner-match path and enrollment samples), which needs
  the registry to hold a SELF print.

Shared-file hunks:

- `desktop/preload.mjs`: an EOF `[WP6]` block for `window.solomonOwnerVoice`.
- `package.json`: `build.files` for the seven `desktop/owner-voice/*.mjs` modules, plus six
  `test:*` scripts.
- `tests/run-all.ts`: six suite entries (`OWNER-VOICE-CAMPLUS-REAL` is `gated`).

**OUT-OF-SCOPE HUNKS — integrator, please review (need owner sign-off).** These two test files
are outside WP6's `ownedFiles` and `sharedAppendOnly`. Both edits follow from spec-mandated
behaviour, neither weakens an assertion, and both suites pass:

- `tests/mac-microphone-boundary/run.ts` (MIC-27): the preload now exposes three worlds, because
  of the spec's EOF `window.solomonOwnerVoice` block. The check still requires exactly three
  `exposeInMainWorld` calls and `Object.freeze(`, and it now also pins the exposed set by NAME
  (`solomonDesktop`, `solomonMicrophone`, `solomonOwnerVoice`), which is stricter than the old
  count-only check.
- `tests/heavy-field-failures/run.ts`: the verified-speaker fixture now carries `accepted:true`.
  That is the real orchestrator's decision shape, and the spec makes `verifiedSpeaker` require it.

If the owner does not sign off, drop these two hunks. MIC-27 and the heavy-field verified-speaker
case will then fail on this branch, because they encode the pre-WP6 preload and decision shapes.

## Review fixes (round 1)

| Finding | Fix | Regression test |
|---|---|---|
| A push-to-talk owner attestation covered pre-press stranger words (the rolling partial included pre-roll the embedding did not) | The rolling pass uses the final pass's onset (none for PTT), and a partial is used only when its frames are all embedded frames. The same rule applies to strict-mode slices. | `orchestrator-owner-gate` OOG-11, 11a, 11b, 11c, 12 |
| Strict-mode stranger-first lockout at real utterance length | The owner gate is checked on the whole-utterance embedding before the slice filter, and the routing gate is re-anchored on an owner match. Enrollment samples skip the filter. | OOG-01L, 01La–c, OOG-13 |
| The registry SELF check was skipped on the owner-match branch | The registry SELF check now runs before the owner bypass and before seeding. Enrollment samples identified as SELF are rejected (`matches_self`). | OOG-03c, 03d, 03e; `owner-voice-enrollment` OVE-03e2 |
| The owner print was keyed to a hard-coded label | The print is keyed to label + the sidecar-reported model file sha256 | `speaker-sidecar-supervisor` SSS-08–08d, SSS-09–09c; `owner-voice-gate` OVG-22b–d |
| Out-of-scope test edits | Flagged above for the integrator. They are kept because the spec requires the behaviour they encode. | — |

## Review fixes (round 2)

| Finding | Fix | Regression test |
|---|---|---|
| The anti-print aliased the store's cached array. forget, re-enroll, or the model-identity reload zero-filled it in place, which silently disabled `matches_self` and `self_echo` | `install.mjs` copies the anti-print when it reads, sets and hands it out | `owner-voice-enrollment` OVE-09, 09b, 09c; `speaker-sidecar-supervisor` SSS-09b2 (all fail on the prior head) |
| Enrollment mode swallowed a spoken stand-down | A STAND_DOWN utterance from any source falls through to the turn path. Nothing else changes. | `orchestrator-owner-gate` OOG-05c, 05d, 05e (fail on the prior head); OOG-05f checks grammar parity |
| Strict-isolation partial covered rejected segments | Fixed in round 1 (frame-bound partials) | OOG-11–11c, OOG-12 (fail on 7e4723fb) |
| No sha256 pinned for the CAM++ model | The provisioning script pins the asset digest and re-verifies present files. The print is keyed to the digest the sidecar reports (round 1). | `speaker-sidecar-supervisor` SSS-10, 10b (hermetic; SSS-10 fails on the prior script) |
| Out-of-scope test edits | Listed under *Shared-file hunks* above | — |
