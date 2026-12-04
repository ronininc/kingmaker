# Machine source convergence

The integration branch combines the owned task source (#245), Machine evidence/browser
source (#248), runtime resources and workspace routing (#249/#250), session/ROOT build
authority (#251), and the newer planner, CRM, roster, album and first-run source chain
(#252/#253/#256/#258/#259/#260). These are local integration changes; opening this draft
does not merge main or update the installed app.

## Private stream authority

`sessionEventStream.ts` owns the session, storage and visibility lifecycle for review,
build identity, health, CRM wall, evidence wall, browser connection, runtime resources
and background tasks. Replacement/sign-out closes the old connection, invalidates its
queued callbacks, clears the consumer through its unavailable callback and opens under
the new session. Hidden views close and clear; resume requests a current source snapshot.
Unrelated storage events do nothing. Transient disconnects use the existing SSE backoff;
permanent HTTP refusals stop. There is no timer that fetches state and no fallback poll.
Album and first-run retain their separately proven equivalent lifecycle.

Task snapshots reject an entire mixed-tenant frame and remove a focus whose task is no
longer present. Transport reconnect retains the subscription's delivery cutoff and
deduplication, so missed completions arrive once. Session replacement establishes a new
cutoff; historical results remain visible without announcing them as new. Execution and
approval fields come from the actual result; stream recovery never resubmits the work.
Build identity also fences delayed manual GET/reload results against newer source data,
session changes, errors and unmount.
The actual review queue clears its items, rationale and feedback on unavailable events;
delayed action responses from its previous generation cannot restore that private state.

Task SSE now requires an authenticated session (including the supported sovereign local
owner), while preserving its existing tenant binding. Anonymous SSE returns 401; foreign
claims return 403. The shared server authority lease revalidates before data writes and
on authority mutations, and ends an idle stream at its opening-session expiry. Socket
pressure still coalesces per-task progress and retains final state. Legacy task GET
endpoints retain their existing optional-auth guest policy; this change does not certify
all task read routes or all application requests as private.

Desktop 401/403 refusals are terminal for automatic retry. Explicit owner resubscription
may open a fresh connection with current headers; a stopped transport stays stopped.
The native adapter rejects whole mixed frames.
Main pauses queued speech when its stream is disconnected, clears queued lines on
refusal and checks the same live source again after synthesis before playback. An
explicit owner arm may establish a fresh watch. No proof imports or starts desktop main,
Electron, a model or the live voice runtime. Already playing audio is not cancelled by
this change, and an installed native session/voice acceptance run remains owed.

## Proof commands

- `npm run test:session-source-convergence`: all eight private consumers, real session
  setters and queued callbacks; replacement, sign-out, cross-tab changes, hidden/resume,
  refusal, whole-frame task validation and complete teardown. Network is forbidden.
- `npm run test:session-source-convergence-browser`: actual EvidenceMachine,
  WorkflowMapMachine, EngineBar, SyncIndicator and ReviewQueue in Chromium, using synthetic
  HTTP source data. Four concurrent sources, current reconnects, approval truthfulness,
  session/rationale clearing, stale manual/action responses, hidden/resume, refusal and unmount.
  Only the fixture origin is allowed. Captures live in `.test-runtime/`.
- `npm run test:session-source-convergence-native`: actual native transport and adapter,
  plus shipped main watch/speech functions executed verbatim in a VM with fake voice
  adapters. Refusal, delayed responses, mixed/late bytes, queued speech and held
  synthesis are proved without Electron or real network/audio/model effects.
- `npm run test:background-task-events`: real account/tenant HTTP stream, task registry
  and delayed execution lane; reconnect/deduplication, desktop delivery, approval/failure,
  output allowlist, backpressure and real idle session revocation. An authenticated
  response fixture with a shortened opening deadline exercises expiry cleanup; it is
  not a wall-clock eight-hour session acceptance run. Only the fixture origin is allowed.

Targeted integrated regressions cover operator status, cockpit source, resources,
committed album, first-run pull, CRM source/roster, task boundaries, workspace routing,
build authority/operating tenant and stub build workers. Machine lock remains unchanged.
These component/source proofs do not establish installed launch, real coder convergence,
memory ceilings, package acceptance, capstones or handover.

## Remaining mounted update loops

Source inspection after integration still finds engineering work:

- `GodsEyeSurface`: readiness/setup polling is now replaced by the nonce-bound iframe
  handshake and ROOT session-authorized setup producer stream. See
  [GODS-EYE-SOURCE-EVENTS.md](GODS-EYE-SOURCE-EVENTS.md). Scan counts now subscribe to the pinned upstream layer manager’s real
  acquisition/lifecycle events, including a patched teardown completion signal.
  The delayed post-scan count request is removed. Existing installed globes must
  receive the new patch through the owner setup flow; this dot does not update them.
- `PlaceIntelDossier`: renderer refresh interval is removed; a session-bound,
  shared and bounded media acquisition producer now publishes frame revisions,
  bytes and provenance while authorized visible viewers exist. See
  [CAMERA-CAPTURE-SOURCE.md](CAMERA-CAPTURE-SOURCE.md). Installed feed/memory
  acceptance remains owed.
- `RevenueEngineStatusCard`: 60-second remote revenue refresh. #258 documents the
  authenticated producer/consumer contract; the provider channel remains absent.
- `solomonNarrator`: recurring local voice warm-up is removed. Actual system
  speech worker events own readiness; demand starts bounded cancellable warming,
  and readiness watches do not retain idle workers. See
  [NARRATION-SOURCE.md](NARRATION-SOURCE.md). Desktop keeps its single voice owner;
  installed voice/memory acceptance remains owed.
- External Ollama idle changes: first-run now observes bounded manifest filesystem
  events and the existing loopback listener's actual kernel exit, alongside
  explicit checks and owned pull completion. Service-file metadata can discover
  replacement listeners without a readiness feedback loop. See
  [LOCAL-BRAIN-EXTERNAL-SOURCE.md](LOCAL-BRAIN-EXTERNAL-SOURCE.md). Quiet/unobservable
  restarts, supervisor restarts without an event file, remote endpoints, alternate
  model ownership and unavailable tooling still need explicit checks. Complete
  external process/model observability and installed acceptance remain owed;
  provider `/api/ps` reads during owned operations do not close those gaps.

Workflow/Titan/CodeGen elapsed clocks and dismiss-message timers only update presentation.
`LiveWorkspaceRuntime` still contains a fallback fetch loop but has no JSX mount in the
current app; removing it alone would not close the active launch contract. This list is
a scoped inspection of current Machine/dashboard/component paths, not a claim that all
repository polling has been eliminated.
