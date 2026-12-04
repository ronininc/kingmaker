# Workflow album source contract

The existing album reads `/api/workflow-album/stream?tenantId=…&snapshot=1`
through the shared bearer-authenticated SSE reader. Every frame is a complete
`workflow-album-v1` snapshot. The client replaces its records, so reconnects,
adapter removal and progress without a new timestamp cannot leave stale nodes.
There is no HTTP polling fallback. Transport retries belong to the shared reader;
a temporary disconnect visibly identifies the last received snapshot.

`workflow-album-source.ts` shares one observer per watched tenant. It subscribes
before reading, coalesces synchronous changes, discards an invalidated in-flight
build, and stops observing when its last reader leaves. Adapters read current
stores on invalidation rather than retaining a two-second cache. Sources are:

- Registry and evidence-graph changes, including adapter registration/removal.
- Production acceptance, claims, committed stage checkpoints, cancellation and
  resume. Publication follows the corresponding transaction or autocommit write.
- Showcase state after counters/status change, including jobs with no conversation.
  Capacity eviction invalidates the removed record's tenant as well.
- Committed isolated mission mutations, plus the bound tenant's turn feed.

The shared storage bus carries only frozen tenant and operation metadata. An
isolated child mutation has its own savepoint; a caught child failure rolls back
its rows, receipts and pending metadata. Events publish only after the outer
commit. A presentation listener cannot undo committed state.

The route checks both tenant claims, rejects invalid presented sessions, checks
the bound account on authority events and before sending, and closes at the
session expiry deadline. The existing optional local-primary guest read contract
remains. Same-window session setters emit a payload-free change event; the client
also observes cross-window storage changes. Tenant/session changes clear records,
hover and selected details before a fresh read. Old stream generations are ignored.
Every incoming envelope and row must belong to the requested tenant. A permanent
refusal clears private data; hidden tabs pause transport and read current state
when visible again. Unmount removes listeners and aborts the stream.

The explicit JSON read and default legacy delta stream retain their existing
contracts. Legacy timestamp deltas do not encode removals or unchanged-timestamp
progress; the renderer uses complete source snapshots. This change does not
replace the default Machine evidence board, workflow map, engine bar or program
takeovers. It changes the existing album's data path.

## Proof

Run with isolated runtime/data/secure paths, a nonexistent environment-file path,
and a worktree-local temporary directory. Browser builds require at least 3 GiB
free on `/System/Volumes/Data`; do not install dependencies or start live engines.

- `npm run test:workflow-album-events`: real SQLite mission/production stores,
  synthetic showcase executors, nested rollback, committed progress, capacity
  eviction, coalescing, idle/foreign activity, reference cleanup, real account
  middleware, two reconnects, sign-in, visibility, revocation and zero non-fixture
  network. Current proof: 18 checks passed.
- `npm run test:workflow-album-events-browser`: actual React canvas in Chromium,
  synthetic HTTP snapshots, selected progress, missed removals, tenant/session
  clearing before new data, foreign frame rejection, refusal, logout, unmount and
  silence. Current proof: eight checks passed; screenshot under `.test-runtime`.
- Existing `tests/workflow-album/run.ts`: nine checks, including the unchanged
  full-then-delta legacy contract. Machine lock: five checks. Event guard: 78.
- Production durability/cancellation/resume/notifications/recovery, mission
  durability, CRM wall source and shared snapshot-stream proofs retain their
  passing checks. The mission route suite needs its own isolated internet toggle
  rather than a forced `SOLOMON_INTERNET_ACCESS=0`; non-fixture fetches are denied.

This proves same-runtime source changes and component behavior. It does not prove
observation of another process editing a store, installed launch or full 8 GiB
Solomon/Kingmaker acceptance. Existing adapter/history display bounds remain.
Remote revenue events still require the complete producer/consumer path in
`REVENUE-SOURCE-EVENTS.md`; the revenue readiness timer remains open work.

The broader financial/mission storage suite passes its first five rollback/privacy
checks but fails its final requirement of at most six unauthorized storage files.
The scanner still reports the same eight files and mutation counts as the prior
milestone. Keep that failure visible; these source events do not close the storage
migrations or establish complete audited execution/rollback.
