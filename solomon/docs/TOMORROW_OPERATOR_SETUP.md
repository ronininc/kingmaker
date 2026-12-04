# Tomorrow Operator Setup

What an operator configures before Solomon can propose real connector actions.
Nothing here grants auto-execution: every write still requires a proposal,
operator confirmation, and an audit row in the [Mission Action Ledger](SOLOMON_MISSION_ACTION_LEDGER.md).
Missing credentials produce `CONFIG_REQUIRED`, never fake readiness.

## 1. Runtime stores (local, not committed)

The governed runtimes persist to a local `.test-runtime/` directory that is
`.gitignore`d. Override the paths if you keep state elsewhere:

| Env var | Default |
| ------- | ------- |
| `SOLOMON_CONNECTOR_ORCHESTRATION_STORE` | `.test-runtime/connector-orchestration-store.json` |
| `SOLOMON_MISSION_ACTION_LEDGER_STORE`   | `.test-runtime/mission-action-ledger-store.json` |

## 2. Native voice + internet

No provider token is required for native voice or native internet retrieval —
those use the device's own speech engine and network. TTS is opt-in
(`isSolomonVoiceEnabled`), and browser speech recognition may route audio to a
browser/OS service, so it is **not** claimed as on-device-only.

## 3. Connector credentials (per adapter, secret reference only)

Register each connector with a **reference** to a secret (e.g.
`env:GMAIL_TOKEN`) — never a raw secret. An `env:` reference resolves against
the environment of the running backend: `<userData>/runtime/.env` for
`npm run desktop:run` and the packaged app, `server/.env` for
`npm --prefix server run dev|start` (see [SETUP.md](../SETUP.md#where-things-live)). The runtime stores
`secretStored: false` and keeps only the reference.

| Adapter | Kind | Secret reference (example) |
| ------- | ---- | -------------------------- |
| `gmail` | send | `env:GMAIL_OAUTH_TOKEN` |
| `google_chat` | send | `env:GOOGLE_CHAT_TOKEN` |
| `sms_twilio` | send | `env:TWILIO_AUTH_TOKEN` |
| `clover` | apply | `env:CLOVER_API_TOKEN` |
| `os_terminal` | terminal-command | `env:SOLOMON_OS_TERMINAL_APPROVED` |

Register via `POST /api/connector-orchestration/credentials/register`. Until a
credential is registered and ready, the adapter reports `CONFIG_REQUIRED` and
any execution returns `CONFIG_REQUIRED` (not a fake success).

## 4. OS / terminal control

`SOLOMON_OS_TERMINAL_APPROVED` is not read by the server and is **not** a global
approval flag. It appears above only as an example *secret reference* for the
`os_terminal` adapter (`env:SOLOMON_OS_TERMINAL_APPROVED`). What gates terminal
control is the `os_terminal` credential registration (until it is registered and
ready the adapter reports `CONFIG_REQUIRED`) plus per-action operator confirmation.

## 5. Verify the operator setup

```bash
npm run solomon:connector-orchestration-proof
npm run test:connector-orchestration
npm run solomon:mission-action-ledger-proof
npm run test:mission-action-ledger
npm run solomon:tomorrow-deployment-gate
```
