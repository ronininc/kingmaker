# Local narrator readiness and demand

The browser narrator no longer renews a system speech worker every minute. Boot
and real input gestures can request one local warm; a successful warm suppresses
redundant requests for 45 seconds. Failure retries use the existing 15-second to
10-minute backoff, checked only on demand. No retry timer starts another warm.
Desktop main remains the single Kokoro voice owner: its renderer starts neither
this readiness subscription nor a second speech worker.

`ResidentSystemSpeech` publishes metadata from actual queue/start, validated WAV
completion, process error/exit, execution timeout and idle release. Observing or
reading readiness never extends residency. Actual synthesis schedules one idle
release deadline (two minutes by default); a subsequent real utterance cancels it.
The source does not contain narration text, audio, account records or process IDs.
Its cancellation protocol preserves the process during barge-in. Shared warm
callers have separate cancellation: departure cancels the warm utterance only
when its last caller leaves. Disposal refuses new jobs.

`/api/voice-tts/events`, `/warm` and `/speak` require session authority. The source
selects the opening session tenant and reports device-level readiness. The actual
authority lease closes idle streams and held warm/audio replies on revocation or
expiry. A closed reply aborts its job; late audio cannot be sent. The legacy
configuration/engines/synchronous synthesize endpoints retain their existing
policies, so this change does not certify all speech routes as private.

The mounted browser watch uses the shared session/visibility transport. Replaced
sessions, relevant storage changes, hidden views, mute, page departure and app
cleanup abort pending warm work and clear source readiness. Session changes and
hidden views also cancel renderer speech. An old synthesis or decode cannot
start after it loses the narration generation. Foreground resume subscribes to
current readiness without warming. A successful held POST cannot override a newer
worker failure or claim residency by itself. Previously successful local playback
remains a recovery option for a broken browser engine, even after an idle release.

The existing composer includes `NarrationWarmNotice`. It displays actual local
voice failures without speaking them, without replacing EvidenceMachine or
changing the top multi-select EngineBar. Playback start/end callbacks retain
ownership of playback status. The pre-existing desktop acknowledgement path is
unchanged; these tests do not prove installed desktop audibility.

Proofs:

- `npm run test:narration-source`: actual synthetic child and actual HTTP/session
  routes; readiness, coalescing, cancellation, non-renewing idle expiry, bad WAV,
  exit, timeout, disposal, anonymous refusal and held-reply revocation.
- `npm run test:narration-source-client`: actual transport lifecycle with held
  fixture requests; fresh headers, old revisions/callbacks, malformed metadata,
  hidden/resume, demand-only backoff, terminal refusal and teardown.
- `npm run test:narration-source-browser`: actual narrator/notice/Machine shell,
  actual HTTP lease and synthetic resident WAV worker in Chromium. The audio sink
  is fake: the proof covers transport, decode/playback initiation, cancellation
  and visible silent failures, not a speaker, microphone or real voice model.
  Requests are restricted to the fixture origin. PNG: `.test-runtime/narration-source-failure-machine.png`.

Central targeted suites include `NARRATION-SOURCE` and `NARRATION-SOURCE-CLIENT`.
Regressions cover the actual resident queue, browser playback, paced narration,
native receipt/authority handling, one device voice, fresh-install voice UI,
Machine lock and the events guard. Installed 8 GB voice/memory launch acceptance,
complete package/clean install, external Ollama idle changes and remote revenue
readiness remain owed. No installed app, model, service or globe is started or
updated by these fixtures.
