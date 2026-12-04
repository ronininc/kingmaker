# Solomon Env Setup Checklist

## Start Here: Which File?

Solomon reads a different file depending on how you start it:

| How you start Solomon | Settings file |
|---|---|
| `npm run desktop:run` or the packaged desktop app | `<userData>/runtime/.env`, written on first launch, plus credentials added in **Settings → Connectors**. `server/.env` is ignored. |
| `npm --prefix server run dev` / `npm --prefix server start`, or the Windows `.bat` launcher | `server/.env` (copy `server/.env.example`). `npm --prefix server start` also runs without one. |

`<userData>` is `~/Library/Application Support/solomon-desktop` (macOS), `~/.config/solomon-desktop`
(Linux) or `%APPDATA%\solomon-desktop` (Windows). See [SETUP.md](SETUP.md#where-things-live).

## Fresh-Install Posture (sovereign local-owner)

On the owner's own machine, with nothing configured:

- **Owner = ROOT, no password.** A request from this machine's own loopback is the owner. Requests
  relayed from a tunnel or another device are not. `GET /api/config` reports
  `operatorAuth.status: ENFORCED`, because account authentication is on and the owner account exists.
- **Owner account:** created on first start as `SOLOMON_PRIMARY_OWNER_EMAIL`, or `owner@solomon.local`
  when that is unset. Set it **before the first start** (desktop: export it before the first
  `npm run desktop:run`; server mode: put it in `server/.env`).
- **Licence:** active locally. `licenseActivation.activationState: ACTIVE`, `licenseType: MASTER`,
  `licenseId: sovereign-local-owner`, `requiresActivation: false`. No activation token is needed.
- **High-risk actions** are allowed (`highRiskModeAllowed: true`) but never automatic. Each one is
  proposed, confirmed by you, and audited.
- **Web research** is on by default. `SOLOMON_INTERNET_ACCESS=0` forces Solomon fully local.

To require a password even on this machine, set `SOLOMON_REQUIRE_LOGIN=1`.
`SOLOMON_DEPLOYMENT_PROFILE=public-saas` also turns local-owner mode off.

`OPERATOR_API_KEY` is still in the templates and is loaded into the server config, but no
authentication path checks it today. Account login is what protects the API.

## Safe Defaults

- `SOLOMON_MODE=local`
- `SOLOMON_EXECUTION_MODE=standard`
- `SOLOMON_LICENSE_MODE=` blank (full depth)
- local connector only (`SOLOMON_PROVIDER=local`)
- no outside keys

## Optional Connector Keys

Set these only when you are ready to prove a real outside connector (desktop: Settings → Connectors or
the runtime `.env`; server mode: `server/.env`):

- `ANTHROPIC_API_KEY`
- `OPENAI_API_KEY`
- `OLLAMA_API_KEY` (Kimi overflow via Ollama Cloud)
- `SEARCH_API_KEY` (Tavily)

Full list: [docs/SOLOMON_KEYS_TO_SET.md](docs/SOLOMON_KEYS_TO_SET.md).

## Before Turning On A Connector

Make sure:

- the connector draft is complete
- the required auth fields are filled in
- the health test passes
- Solomon says activation is allowed

## Back Up The Sealing Keys

Saved logins and connector credentials are encrypted with keys created on first start in
`~/.solomon-secure/keys/` (Windows: `%LOCALAPPDATA%\SolomonSecure\keys\`): `runtime-seal.key` and
`credentials-vault.key`. Back that folder up. To use your own keys, set `SOLOMON_SEALING_KEY` /
`SOLOMON_VAULT_KEY` (32 bytes, hex or base64) before the first start.

## Quick Check

After startup (the desktop app listens on `SOLOMON_DESKTOP_PORT`, default 3001):

- `/api/health` works
- `/api/config` works
- `operatorAuth.status` is `ENFORCED`
- `licenseActivation.activationState` is `ACTIVE` (`sovereign-local-owner`), unless you turned local-owner mode off
- `systemMode` matches your setup
