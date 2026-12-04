# Solomon Local-Device Fallback Orchestration

The rule is **not** "unsupported channels fail closed and stop forever." The rule
is:

> An unsupported connector channel fails closed **as that connector**, then
> Solomon may offer governed **local-device fallback** options if approved
> alternatives exist.

Connector fail-closed is still true. The fallback is a **separate governed
proposal path** — the user must approve the alternative channel, nothing is sent
in the background, only allowlisted apps are offered, demo candidates are
labeled, and real installed-app automation requires a future adapter proof.

## Example

> User: "Hey Solomon, send a message to my mom that says, would you like to come
> to dinner?"

If iMessage/SMS is unavailable, Solomon:

1. fails closed on the unavailable connector (never routes iMessage to Gmail),
2. discovers approved local-device alternatives,
3. shows matched contact candidates,
4. shows available app/channel candidates,
5. asks the user to approve the alternative channel,
6. creates a governed local-device proposal,
7. requires confirmation before sending,
8. audits the outcome.

Correct wording: *"I can't use iMessage directly right now. I can look for
approved local-device alternatives. I found a possible match for Mom and possible
channels. Choose one before I prepare the message."* Solomon says *"I can prepare
an Instagram DM proposal"* — never *"I can send it through Instagram"* — unless an
execution adapter is proven.

## Route / readiness states

`UNSUPPORTED_CHANNEL` (the requested connector itself is unavailable) →
`LOCAL_DEVICE_FALLBACK_AVAILABLE` (approved alternatives found) →
`LOCAL_DEVICE_FALLBACK_PROPOSED` → `LOCAL_DEVICE_FALLBACK_REQUIRES_CONFIRMATION` →
executed (proposal-only unless a real adapter is proven) or
`LOCAL_DEVICE_FALLBACK_UNAVAILABLE`.

## Contact matching

Contact matches come **only** from labeled `DEMO_CONTACT_MATCH` fixtures — no
private address book is read. States: `CONTACT_MATCH_REQUIRED`,
`CONTACT_MATCH_CONFIRMED`, `CONTACT_MATCH_AMBIGUOUS`, `CONTACT_MATCH_UNAVAILABLE`.
Ambiguous or low-confidence matches require clarification. No recipient is
substituted silently.

## Truth boundaries

- `localDeviceFallbackDoesNotBypassConnectors: true`
- `userMustApproveAlternativeChannel: true`
- `noSilentRecipientSubstitution: true`
- `noHiddenAppControl: true`
- `noBackgroundSendWithoutConfirmation: true`
- `allowlistedAppsOnly: true`
- `auditRequired: true`

Demo candidates are labeled `DEMO_LOCAL_DEVICE_CANDIDATE` /
`OBSERVED_LOCAL_APP_CANDIDATE`. Every allowlisted app is `adapterProven: false`
in the demo, so execution is **proposal-only** and fails closed; a real
installed-app adapter must be proven before Solomon can send through a local app.

## API

Mounted at `/api/local-device-fallback-orchestration` behind
`authSessionMiddleware`; the send-path endpoints (`/proposals`, `/approve`,
`/execute`) additionally require ROOT.

| Method | Path | Auth | Purpose |
| ------ | ---- | ---- | ------- |
| GET | `/readiness` | session | Allowlisted apps + posture |
| POST | `/discover` | session | Discover alternatives for an unsupported channel |
| POST | `/proposals` | ROOT | Create a governed proposal (requires a recipient) |
| POST | `/proposals/:id/approve` | ROOT | Approve the alternative channel |
| POST | `/proposals/:id/execute` | ROOT | Execute (proposal-only unless adapter proven) |
| GET | `/audits` | session | Governed audit trail |

## Verify

```bash
npm run solomon:local-device-fallback-proof
npm run test:local-device-fallback-orchestration
```
