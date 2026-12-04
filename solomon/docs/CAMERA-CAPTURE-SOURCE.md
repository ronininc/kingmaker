# Camera capture source

The place pane no longer changes image URLs on a 15-second renderer interval.
It opens an authenticated `/api/place-intel/camera-captures/events` viewport
for up to six camera IDs. The source acquires actual media, publishes metadata
on acquisition/refresh/failure, and retains only the latest image per camera.
The renderer downloads those already-acquired bytes by frame revision with the
same bearer header, then displays an owned object URL. Binary reads do not
start acquisitions. Discovery defers frame probes to this viewport, avoiding
another set of initial image downloads.

The capture source schedules media acquisition after completion (15 seconds),
with two concurrent requests, no overlapping per-camera acquisition, up to 24
camera entries/32 viewers, a 4 MB streaming response cap and a 16 MB retained
image budget. These are source budgets, not a measurement of whole-app memory.
There is one next-acquisition deadline, rather than a status polling timer.
Socket pressure uses the existing latest-snapshot stream; images stay outside
SSE. An obsolete image revision returns 404 rather than triggering a refetch.

The opening session holds its tenant/expiry/revocation lease. Image reads
require an active viewport held by that exact session, even if another session
is watching the same public camera. Foreign tenant headers/query claims cannot
choose the dossier's tenant. Dossier responses also retain their session lease
while awaited. Legacy explicit frame reads require session authority and abort
on closure. Cached map PNGs retain their existing static read policy; this
change does not certify every application request as private.

Online STANDARD posture and explicit `rest` approval are both required before
the loopback proxy can acquire external camera media. Policy changes cancel
held acquisition and remove cached capture bytes. Session replacement, hidden
documents, motion-paused views and disposal release the viewport, cancel held
image downloads and revoke object URLs. The last viewer removes the producer
entry/buffer and cancels its work. Provider redirects are refused and image
bodies are bounded while reading, before concatenating them.

Only confirmed image/Street View provenance is admitted. Synthetic placeholders,
unknown provenance and failed acquisition cannot become current frames. Failed
refreshes may retain the last image explicitly as stale. The renderer retains
the displayed image's old provenance while a newer revision is downloading;
new metadata cannot relabel older bytes. Street View is reference. An acquired
image without an agency observation timestamp is unconfirmed; the proxy's
capture time is not substituted for agency observation time. The live count
and caption follow these frame states, while focus/enlargement persist across
source changes. Errors remain visible and unspoken.

Proofs:

- `npm run test:camera-capture-source`: actual producer and frame reader, shared
  acquisition, concurrency/budgets, cancellation, policy gates, real session
  HTTP stream/revision reads/tenant/refusal/revocation, streaming size rejection.
- `npm run test:camera-capture-client`: actual renderer transport, held/newer
  image revisions, whole-frame/tenant validation, account replacement, visibility
  and motion suspension, terminal refusal and URL cleanup.
- `npm run test:camera-capture-browser`: actual mounted pane, actual session
  routes and producer in Chromium, synthetic acquired PNGs, failures/reference
  labels, held capture/account races, hidden/resume and default EvidenceMachine.
  All requests stay on the proof server; no installed engine is started.
- Place-intel/global/registry, layer/setup sources, session lifecycle, Machine
  lock and expanded events-not-polling guard; isolated worktree builds.

Fixtures and byte budgets establish local source/transport behavior. Installed
agency/Cesium/launch/memory/package acceptance remains unproven. Remote revenue,
voice warm-up and external Ollama idle changes still need source producers.
