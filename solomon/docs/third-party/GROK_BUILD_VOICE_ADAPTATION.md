# Grok Build voice-runtime adaptation receipt

Solomon inspected the official open-source Grok Build repository as a quarantined,
read-only source reference. The Grok Build binary was not installed or executed.

- Repository: `https://github.com/xai-org/grok-build`
- Audited commit: `a4221165824e5b1f5c4c10b7459f65e78dd6448d`
- License: Apache-2.0
- Relevant source package: `crates/codegen/xai-grok-voice`

## Adapted architecture

Solomon independently applies these general runtime patterns to its existing local
voice path:

1. A lifecycle generation fences every asynchronous microphone start. Stop or a
   newer start supersedes the older generation, so a late permission/runtime result
   cannot reopen the microphone.
2. A failed startup does not become durable consent. The enabled preference is
   persisted only after the canonical microphone path actually starts.
3. The voice command owner stays mounted across every application workspace; UI
   route changes cannot strand a capture request with no listener.
4. Existing Solomon mechanisms retain bounded pre-roll, bounded backpressure,
   no-speech timeout, late-result rejection, and stop-first cancellation.

## Explicitly rejected

Grok Build's voice crate streams microphone audio to the xAI STT WebSocket by
default. Solomon does not adopt that transport, its bearer-token flow, Grok Build
telemetry, batch upload, DotSlash bootstrap downloads, or a second capture owner.
Solomon continues to use its packaged local wake/VAD/Whisper pipeline and the one
Decision Console Evidence Square.

## Attack-surface tradeoff

**Benefit:** the upstream project provides a maintained reference implementation of
session cancellation and responsive terminal event handling.

**Cost:** installing or executing the complete upstream harness would add network,
authentication, update-download, tool-execution, and telemetry surfaces that are
unnecessary for Solomon's runtime. Therefore only reviewed architecture was adapted;
the quarantined checkout is not a product dependency.
