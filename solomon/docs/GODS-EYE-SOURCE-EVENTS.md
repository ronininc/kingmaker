# God’s Eye setup and readiness sources

The God’s Eye pane used a two-second readiness probe and a 1.5-second setup
status fetch while installation ran. Setup now publishes its real child-process
start, complete output lines and final exit state. The pane subscribes to
`/api/gods-eye/setup/events`; it does not fetch status separately.

The endpoint requires ROOT and retains the opening session’s tenant, role and
expiry lease, including while the child is idle. Setup itself is a machine-wide
owner operation, as before: authorized owners observe the same installation.
Opening a stream never starts or restarts setup. POST remains an explicit action,
with the existing OFFLINE/SAFE_LOCAL refusal and one-child gate. An exit of zero
still requires the existing install check before reporting success.

Stdout and stderr have independent line tails, capped at 4,096 characters. A
fragmented phase line is published after its newline; final unterminated lines
are flushed before the outcome. History remains capped at 200 lines. Socket
pressure uses the shared latest-snapshot stream; callbacks detach when closed.
The renderer clears status/logs on session replacement, visibility suspension
and errors. Held POST replies cannot overwrite a newer source snapshot or restore
a previous session’s state. Bearers remain in request headers.

The upstream patch and renderer now use a one-shot `solomon.gev.hello` handshake
per frame load/explicit turn. The producer replies after the startup camera
settles; hello also recovers an already-ready frame without repeated probes.
Both sides require the correct window identity and origin. A fresh handshake
nonce binds ready/result replies to that connection. Reload/teardown cancels
pending renderer replies and clears their deadlines. A completed directive is
not replayed on frame reload; a new explicit turn can run once. Account loss
removes the iframe and requires another explicit request. Already dispatched
globe actions are not undone by cancelling their replies.

An older installed bridge lacks this handshake. A one-shot ten-second deadline
reports that its Solomon patch may need updating. The installed checkout is not
updated by these proofs; the owner must update it through the supported setup
flow after reviewing/merging the source. No live runtime, app or globe is started,
restarted, rebuilt or packaged by this change’s validation.

Proof commands:

- `npm run test:gods-eye-source-events`: actual setup producer, real session HTTP,
  refusal/revocation/reconnect, split lines and truthful failure; actual bridge
  extracted from the shipping patch in a VM with a synthetic upstream runner,
  plus the actual renderer adapter. This does not prove Cesium/live upstream feeds.
- `npm run test:gods-eye-source-events-browser`: actual pane, EngineBar and restored
  EvidenceMachine in Chromium, synthetic stream/iframe producer, held POST races,
  private clearing, hidden/resume, terminal refusal, reload/new-turn behavior and
  an unpatched bridge deadline. Fixture-origin requests only; no speech.
- Targeted regressions: God’s Eye fresh install, camera registry and voice,
  Machine board lock, session source convergence and events-not-polling.
- Worktree TypeScript and Vite build with environment files disabled.

Remaining Phase 0 work includes installed camera/capture acceptance, the authenticated remote revenue source, voice
warm-up lifecycle, and full installed launch/memory/package acceptance. This
milestone does not claim that every information surface is event-driven.

## Layer counts (follow-up)

The six-second post-scan wait/count request is removed. The pinned
[upstream manager](https://github.com/bilawalsidhu/gods-eye-view/blob/880a672b5e16ad3e41d318801d3a5203f9201923/src/data/manager.js)
already emits real activation, acquisition completion, refresh failure and
visibility events. The bridge subscribes once and posts a current snapshot on
readiness, then coalesces same-turn bursts into one latest snapshot. New nonce
handshakes reset a monotonic revision; the renderer rejects old revisions,
wrong windows/origins and malformed whole frames. Hidden views clear counts
and pending replies; resume receives a fresh snapshot without scan replay.
Disposal drops queued frames and detaches the upstream subscriber.

Pinned upstream teardown lacked a final source event. The shipping patch adds
destroy-transition, destroy-failed and destroyed notifications, and preserves
lifecycle uncertainty when teardown fails. A layer being destroyed is presented
as disabling; confirmed deletion disappears from the snapshot.

Counts carry upstream feed state, settled lifecycle, refreshing and uncertainty.
Loading is UPDATING, rather than NO DATA. Failed, stale, fallback and unavailable
feeds retain their status instead of becoming LIVE NOW. Only a settled nominal
zero-count feed is NO DATA. A handshake-capable older bridge remains usable for
commands but displays that layer updates need its patch upgraded.

`npm run test:gods-eye-layer-source` executes the full byte-verified pinned MIT
manager plus the actual shipping patch with synthetic acquisitions. It applies
the manager patch to the exact pin in an owned fixture before running it. Only
render/detection dependencies and DOM are stubbed; no periodic acquisition loops
are armed. The fixture keeps upstream license/provenance, contains code only
and needs no network during test execution. Browser coverage in
`test:gods-eye-source-events-browser` now includes immediate count updates,
provenance labels, hidden/resume and absence of the delayed count request.

The upstream’s own scheduled data acquisition is unchanged; the layer-count
proof removes UI status/read waits, not every upstream provider’s capture
cadence. The place pane's camera interval is now replaced by the actual bounded
[capture producer](CAMERA-CAPTURE-SOURCE.md), which publishes acquired bytes and
provenance while authorized visible viewers exist. Its deadline acquires media;
it does not poll status. Installed globe/capture/memory acceptance remains owed.
