# Solomon Connector Permission Grants

Owner-confirmed connector **access** grants for the Decision Console. This is
the governance layer that lets the owner say (or type) *"Yes, until I revoke it"*
to give Solomon access to a connector — while keeping execution behind the
existing proposal → approval → audit gates.

## Who can confirm: principal-derived, never body-claimed

A grant is confirmed by **who is on the request**, not by what the request says
about itself. The confirming principal is the control-surface principal
(`server/src/runtime/control-surface/contracts.ts`):

1. the **turn principal** (`currentTurnPrincipal()`) when the request runs inside a
   conversation turn, otherwise
2. the **PrincipalVerifier**'s `fromHttpRequest(req)` (registered by the authority
   spine), otherwise
3. **none** → `403 OWNER_REQUIRED` (fail closed).

The recorded flags are derived from that principal:

- `voiceConfirmed = (principal.kind === 'owner_voice')` — a fresh, HMAC-attested,
  transcript-bound owner decision from the desktop owner gate;
- `typedFallbackConfirmed = (principal.kind === 'operator_typed')` — the desktop
  nonce, or a real bearer session.

Any `voiceConfirmed` / `typedFallbackConfirmed` flag in the request **body is
ignored**. A local process, an unverified voice (a stranger, the TV, an echo) or a
request with no resolvable principal gets `403 OWNER_REQUIRED` and the grant is not
changed. Saying **no** (deny / revoke) stays open to anyone — that is the safe
direction. Earlier builds described this layer as "voice-authenticated" while
taking the voice flag from the request body; that claim is withdrawn — the body
never authenticated anything.

## Core distinction

**Permission to access a connector is not permission to execute every action.**

- A granted permission means Solomon does not have to ask for connector *access*
  every time.
- The operator can revoke it later.
- Write actions still require the correct **scope**, an explicit **confirmation**,
  and an **audit** entry. `permissionGrantDoesNotExecuteAction: true`.

> When a requested channel has **no connector adapter** (e.g. iMessage), it fails
> closed as that channel — never routed to Gmail — and Solomon may then offer a
> separate **governed local-device fallback**. See
> `docs/SOLOMON_LOCAL_DEVICE_FALLBACK_ORCHESTRATION.md`.

## Model

- **Scopes** (`PermissionGrantScope`): `connector_read`, `connector_write`,
  `draft_create`, `send_message`, `calendar_read`, `calendar_write`,
  `terminal_diagnostics`, `terminal_command`, `clover_read`, `clover_apply`,
  `evidence_fetch`, `browser_capture`, `external_llm`.
- **Connectors** include `mcp_generic` (any user-connected MCP server through the
  governed MCP lane; see `docs/SOLOMON_MCP_HUB.md`). It was previously unknown, so a
  grant could be neither given nor denied and `check()` always answered `none`.
- **Durations** (`PermissionGrantDuration`): `once`, `session`,
  `persistent_until_revoked`, `expires_at`.
- **Statuses** (`PermissionGrantStatus`): `pending_voice_confirmation`,
  `granted`, `denied`, `revoked`, `expired`, `config_required`, `blocked`,
  `clarification_required`.

## Truth boundaries (never relaxed)

- `voiceGrantDoesNotBypassGovernance: true`
- `persistentAccessIsRevocable: true`
- `connectorWritesRequireScope: true`
- `noRawAudioStored: true` — no raw audio is ever accepted or stored.
- `noSilentPermissionGrant: true` — every grant/deny/revoke is audited.
- `noPermissionFromUnreviewedTranscript: true`
- `permissionGrantDoesNotExecuteAction: true`

A vague/ambiguous response ("sure", "whatever", "do it") is **not enough** for
persistent or write-capable access — it fails closed to
`clarification_required`. Raw audio payloads are rejected (`blocked`). Unknown
connector/scope/duration fail closed.

## Voice responses recognised

- **Grant**: "Yes", "Yes, until I revoke it", "You have permission until I say
  otherwise", "Allow Gmail", "Allow Gmail drafts only", "Allow SMS for this
  session", "Only once".
- **Deny**: "No", "Not now", "Deny", "Don't allow that".
- **Revoke / show**: "Revoke Gmail access", "Forget SMS access", "Stop using
  Clover", "Show my permissions".
- **Ambiguous** (require clarification for persistent/write): "Maybe",
  "Whatever", "Do it", "Go ahead", "Sure".

## Persistence

The demo build uses a **session-only, in-memory** store
(`persistenceMode: SESSION_ONLY_IN_MEMORY`) — grants **do not** survive a server
restart, and this is labeled honestly in the UI. Set
`SOLOMON_PERMISSION_GRANTS_STORE=<path>` to use a durable local store; only then
does `persistentGrantsSurviveRestart` become true. No raw audio, no raw secrets,
and no unreviewed transcript are ever persisted.

## API

Mounted at `/api/connector-permission-grants`, behind
`authSessionMiddleware` + `requireRoles(['ROOT'])`:

| Method | Path | Purpose |
| ------ | ---- | ------- |
| GET | `/` | List grants + active + persistence posture |
| GET | `/:grantId` | Read one grant |
| GET | `/audits` | Governed audit trail |
| GET | `/connector-readiness` | Combined config + permission readiness board |
| POST | `/request` | Create a pending permission request |
| POST | `/:grantId/voice-confirm` | Confirm with a reviewed response; flags derived from the principal (`403 OWNER_REQUIRED` without an owner principal) |
| POST | `/:grantId/revoke` | Revoke one grant |
| POST | `/revoke-by-connector` | Revoke all grants for a connector |
| POST | `/check` | Non-executing permission check (fails closed) |
| POST | `/classify` | Preview-classify a response (no state change) |

## Verify

```bash
npm run solomon:connector-permission-grants-proof
npm run test:connector-permission-grants
```
