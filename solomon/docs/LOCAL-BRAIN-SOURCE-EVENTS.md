# First-run local-brain source events

The Install step consumes `/api/onboarding/local-brain/events` snapshots. The former
1.5-second readiness polling loop is removed. Download start, NDJSON progress and
completion come from the existing allow-listed pull lifecycle. No subscription
starts a model pull, loads a model, changes a gate or advances onboarding.

The stream exposes the same public, device-wide host facts as the existing
`GET /api/onboarding/local-brain`. It carries no tenant records or audit rows.
The pull remains behind real ROOT session middleware. Its start audit must succeed
before any job publication or Ollama effect; both audit entries use the authenticated
account's home tenant and ID, without primary-tenant or synthetic-owner fallbacks.
The existing best-effort end-audit behavior remains; this change does not prove
crash-durable pulls, recovery or the full audited execution/rollback release lane.

## Checks and lifecycle

Readiness checks are serialized and overlapping source requests share a check. A new
connection or explicit user check waits out an already-running probe, then performs
its own verification; simultaneous waiting requests share that next probe. The initial
observer, each HTTP reconnect, explicit Check Again/Install and observed completion
check current Ollama facts. Progress projects the last completed check and current
job without querying Ollama. A check crossing pull completion is discarded and
repeated before readiness can be certified. Success on the pull stream alone never
means the chat model is installed. Sovereign readiness also performs its existing
codegen licence identity check when a model is available; that separate check is
retained.

The shared source coalesces bursts, discards invalidated builds, and detaches on the
last reader. With no observer, pull completion causes no readiness probes. Socket
pressure retains one pending current snapshot; heartbeat comments fetch no state.

The client uses the shared fetch-SSE transport, with any session bearer in a header.
Transport retry timers reconnect the stream and never fetch the status endpoint or
resubmit a pull. Session changes clear the verdict and fence late callbacks and user
checks. Hidden screens close the source; resume opens it again. Permanent refusal
clears the verdict without a polling fallback. A delayed explicit GET cannot overwrite
newer source progress. Failed optional downloads remain visibly named even if the
chat model is ready. The existing first-run surface and default Machine board remain.

## Limits

There is no producer for arbitrary external changes to Ollama's installation or
process. Those facts are verified on connection/reconnection and user checks. An
idle stream makes no periodic health requests and cannot promise to detect such
external changes immediately. Checks already in flight finish with the provider's
existing timeout; releasing the source removes observers, not that provider request.
Account-specific first-run disclosures and later onboarding phases are outside this
host-fact stream's contract.

## Proof

Run with isolated runtime/data/secure roots and a nonexistent environment path.
`test:local-brain-events` denies non-fixture fetches and serves a synthetic Ollama on
loopback; it does not download or load a real model. `test:local-brain-events-browser`
builds the actual React component with environment-file loading disabled and renders
it in Chromium; its HTTP responses are synthetic, and non-fixture network is denied.

- `npm run test:local-brain-events`: sharing/idle, burst progress, verified completion,
  failed optional downloads, audit refusal before effects, completion racing a check,
  last release/reopen, actual public HTTP stream, real anonymous/OPERATOR/ROOT gates,
  allow-list/busy refusal, actual home-tenant audit, live-reader reconnect and removal.
  A held older probe cannot certify a new connection after external model removal.
- `npm run test:local-brain-events-browser`: rendered progress without polling, visible
  silent failure, reconnect without replay, session reset/old GET fence, malformed
  frame/refusal, explicit check, visibility cleanup, newer-progress/old-GET race and
  unmount. `.test-runtime/local-brain-events-browser.png` is the component capture.
- Targeted regressions: fresh-install-first-run, first-run, first-run-seal-key-notice,
  fresh-install-activation, voice-fresh-install-ux, operator-status-events,
  events-not-polling and machine-board-lock.

These are component/source and hermetic setup proofs, not installed launch, package,
clean-install or full North Star acceptance.

The activation fixture now explicitly selects its synthetic Homebrew and shims
engine/service commands. The original fixture could escape PATH isolation through
the host's absolute Homebrew path; its initial run was stopped and is not proof.
The existing bare-Mac Homebrew-offer scenarios remain skipped on a host with Homebrew;
they require an actually absent host. No installed service restoration is attempted.
