# Revenue readiness source events: provider work still required

This is an implementation handoff, not a claim that the remote event path exists.
The operator card still reads revenue readiness every 60 seconds. Phase 0 is incomplete
until that read follows complete authenticated CRM source events and the timer is removed.

## Observed provider at a pinned revision

Read-only GitHub inspection of `ronininc/ronininc-crm` main at
`63abb654da097aabfdfdd095f966f581c393e349` on 2026-10-03 established:

- [Revenue readiness](https://github.com/ronininc/ronininc-crm/blob/63abb654da097aabfdfdd095f966f581c393e349/worker/revenue-readiness.ts)
  composes revenue workflow and wholesale batch state, daemon switches/runs, machine health,
  deliverability, campaigns, eight approval queues, payment readiness, Google readiness,
  secret presence and build identity. The MCP `revenue_readiness` tool is a read of this function.
- [Office notifications](https://github.com/ronininc/ronininc-crm/blob/63abb654da097aabfdfdd095f966f581c393e349/worker/office/hub-do.ts)
  publish meeting and showcase changes, guests and token revocation. They do not publish
  changes to the readiness inputs above. The meeting participant's office ticket is not a
  revenue change subscription.
- [Station publication](https://github.com/ronininc/ronininc-crm/blob/63abb654da097aabfdfdd095f966f581c393e349/worker/station/hub.ts)
  publishes runs, items, daemons, ledger, requests, desks and belts. Daemon publication can
  pause for a minute after the hub reports zero viewers. This alone cannot cover readiness.
  [Station live access](https://github.com/ronininc/ronininc-crm/blob/63abb654da097aabfdfdd095f966f581c393e349/worker/station/api.ts)
  requires an authenticated admin and a same-origin browser upgrade. It is not the existing
  scoped Solomon MCP credential path.
- [Revenue control](https://github.com/ronininc/ronininc-crm/blob/63abb654da097aabfdfdd095f966f581c393e349/worker/revenue-control.ts)
  commits start/stop and batch approvals without publishing a revenue source notification.
  [MCP registration](https://github.com/ronininc/ronininc-crm/blob/63abb654da097aabfdfdd095f966f581c393e349/worker/solomon-mcp.ts)
  registers the read tool but no readiness resource subscription or readiness notification.

The local `GenericMcpConnector` also explicitly disables the optional MCP GET notification
stream. Enabling that flag, reusing a meeting notification, moving the timer to the server,
or emitting an event after Solomon's own read cannot make external CRM edits observable.
No live credentials, CRM records or remote writes were used for this inspection.

## Required producer and consumer behavior

The CRM side must provide a read-only watch authenticated by the existing owner-bound
Solomon credential with `crm:read`. Its concrete transport must be implemented on both
sides and advertise support; do not guess an endpoint or treat a missing transport as current.
The watch must not join a meeting room or grant engine, send, approval or payment authority.

Publish metadata invalidations only after successful commits of each readiness input:
workflow/batch, switches and run outcomes, campaign/recipient state, each of the eight
approval queues, deliverability breakers and sender settings, connector readiness and
payment readiness observations. Provider build/config changes need a current snapshot on
connection. Observed external readiness and recorded expiries need their own producers or
one-shot deadlines. A cached result's elapsed TTL is not evidence of a new external state;
report unavailable/stale truth when observation is absent. No interval safety refresh.

An invalidation carries only a version and changed source category, never records, contact
details, draft bytes, secret values or credentials. Revocation and expiry close the watch.
Reconnect must establish the watch before reading the current readiness snapshot, and any
invalidation crossing an in-flight read must discard that stale read. Burst invalidations
coalesce; rollback publishes nothing. Subscribe/unsubscribe and last-subscriber teardown
must be explicit. Metadata from unrelated tenants cannot trigger a read or reach a client.

On the Solomon side, resolve the connection only for its configured owner tenant, recheck
the governed CRM egress policy on connection/read/reconnect, and share one observed source
per authorized connection. Publish readiness and its proposed operator plan together through
a bearer-authenticated local snapshot stream. Session tenant claims must agree; revocation
and expiry must clear private rendered data. Transient disconnect may retain explicitly
last-known data. Connection replacement must close the old transport. The Machine remains
the default surface, with silent status updates and every action still proposed.

## Proof required before removing the card timer

Use a synthetic loopback provider and actual source mutation handlers. Change each source
family from outside Solomon's read path and observe the card through the real authenticated
consumer, local router and renderer. Verify initial state, a change missed while disconnected,
concurrent read invalidation, rollback, bursts, token/session revocation, expiry, connection
replacement, tenant mismatch, policy refusal and last-subscriber teardown. Deny non-fixture
network and assert zero attempts. Verify no repeated readiness reads while inputs are idle;
keepalive traffic must not trigger reads. Run the unchanged Machine lock and targeted builds.

This is remaining CRM-provider and Solomon engineering, not a request for the operator to
design the channel. Live credential configuration, merge and deployment remain owner steps.
