# External local-brain changes

The existing first-run snapshot stream now observes actual local host events while
visible readers retain its shared source. It keeps the Machine first-run surface,
the explicit Check again action and the existing owner-only, audited pull route.
Readiness still comes from sovereign Ollama checks and existing model licence
verification; observing a file or process does not establish readiness by itself.

## Producers and ownership

- Filesystem events observe the manifest directory under `OLLAMA_MODELS`, or
  `~/.ollama/models/manifests` by default. Missing ancestors, nested directories
  and replaced directory inodes are tracked. Enumeration reads directory metadata
  only: at most 256 directories, eight levels and 4096 entries. It never walks
  model blobs or reads manifest/log contents. Symlinked children, permission
  failures and exceeded budgets report partial or unavailable observation.
- For a loopback HTTP endpoint, read-only `lsof` finds a unique TCP listener.
  A small isolated Python helper waits for its actual kernel exit: macOS kqueue
  `NOTE_EXIT`, or Linux `pidfd`. Listener ownership is verified after attachment.
  There is no liveness sampling interval. Missing tools or unsupported platforms
  report unavailable process observation; they never install dependencies.
  The helper has a four-second registration deadline and no recurring timer once
  attached. See [Python kernel wait documentation](https://docs.python.org/3/library/select.html).
- Known service-log metadata events request listener discovery. On macOS these
  are the Ollama app server log, the two standard Homebrew logs and the existing
  Solomon launcher/setup temporary logs. Their contents are never opened. A log
  write alone cannot request readiness: the listener identity must change first.
  This prevents `/tags` logging from creating a readiness feedback loop.

`SOLOMON_OLLAMA_EVENT_FILES` optionally supplies up to eight `|`-separated event
file paths, replacing those defaults. `SOLOMON_STATUS_PYTHON` optionally selects
an existing helper interpreter; the default is `python3` on PATH. These are
nonsecret path settings. No environment file, token or installed configuration
is read or changed by this observer.

Manifest changes, listener exits and pull completions advance the same readiness
generation. A check captured before such an event is discarded before publication
and serialized again. Progress and observation metadata only project checked
facts. After the final viewer releases, watchers close and only the small observer
helper is terminated. Ollama remains untouched. An already active readiness query
may finish, but a disconnected source cannot publish it or start a follow-up check.
Reopening always checks afresh. Explicit checks also attempt listener attachment.

## Coverage limits

This is a partial external producer, not complete host service observability.
Remote endpoints, a different service user's model directory, unconfigured model
paths, unsupported/missing kernel tools and filesystem coverage failures still
need explicit checks. A quiet restart, a startup file written only before the
listener binds, or a supervisor-managed restart with no observable file can also
remain unavailable until Check again. Metadata events after binding can discover
the replacement; the observer never retries discovery on a recurring timer.
These limits appear silently in existing first-run detail text. The desktop
supervisor has no universal external restart subscription, and no claim is made
that its managed-child restarts are connected to this source.

Installed app packaging, default tool availability, actual Ollama app/Homebrew
log paths, real model directory ownership, idle memory and audibility acceptance
remain separate work. These local fixture proofs do not establish those results.

## Proof

- `npm run test:local-brain-external`: actual external synthetic daemon, actual
  filesystem and kernel waits, held-result rejection, root replacement, log-only
  traffic, listener exit/replacement, multiple viewers, helper cleanup, held-check
  disconnect, partial/unavailable coverage and shipped onboarding HTTP SSE.
  A quiet restart intentionally remains uncovered until the actual manual route
  checks and attaches it. Network is restricted to fixture origins. Unsupported
  kernel tools/platforms return SKIP, never PASS, without installing anything.
- `npm run test:local-brain-events`: shared real pull lifecycle, progress without
  readiness reads, completion verification, real ROOT/session allowlist/audits,
  audit refusal and reconnect freshness against isolated HTTP fixtures.
- `npm run test:local-brain-events-browser`: mounted first-run React view and
  actual stream transport; observation limits are visible and unspoken, alongside
  the existing progress/session/visibility/held-response/refusal proofs.
- Central runner names: `LOCAL-BRAIN-EXTERNAL` and `LOCAL-BRAIN-EVENTS`.
  `EVENTS-NOT-POLLING` now guards the first-run source and both new host helpers;
  `MACHINE-BOARD-LOCK` remains unchanged.
