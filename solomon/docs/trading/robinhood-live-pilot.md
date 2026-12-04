# Solomon's $50 Robinhood crypto pilot

Real money. **Off until you turn it on.** The CRM's paper Copy Trader stays the brain. This desk copies into your Robinhood account only the crypto positions the paper desk opened under its *live* rules (never practice opens) **and that a real Jev agreed with**. It sizes them down to a grant of at most $50 and checks them again on Solomon's machine before every order.

Code: `server/src/runtime/trading/` and `server/src/routes/live-trading.ts`. Proof: `tests/live-crypto-desk` (14 checks, against a fake Robinhood that verifies every signature).

## What it will and won't do

### Will
- **Limit orders only.** A buy is sized in dollars, a sell in coin.
- **Your rules:**
  - $50 is the most ever put in.
  - The red line (default: the whole $50) sells everything and halts.
  - Once in profit, your $50 is locked and only profit plays. If equity falls to $50 plus what was set aside, it sells everything.
  - 50% of each day's profit is set aside and never traded again.
- **Halts when unsure.** If an order's outcome is ever unknown (the connection dropped after sending), it halts and tells you to check the app. It never retries blind.

### Won't
- Deposit, withdraw, transfer, borrow, use margin, or trade derivatives. The client has no such call.
- Spend more than the account's settled buying power. It also keeps a 2% buffer.
- Touch coin it didn't buy. Your own holdings are invisible to it.

## "Trade" and forget: the whole chain on one switch

Say **"trade"** (or "start trading") to Solomon's verified voice or console, or call `POST /api/trading/autopilot/on`. This runs the chain:

1. **Kronos** starts on Solomon's machine. Solomon supervises the relay:
   - it checks what is missing first;
   - it never doubles your launch agent;
   - it restarts with backoff, and blocks with the relay's own last lines after repeated crashes.

   Each forecast pass goes to the CRM's Markets room.
2. **The paper desk** judges every batch the moment it lands: the live rules, then **Jev**, under your grant, the red line and your money rules.
3. **The Robinhood desk** buys only crypto that the live rules opened **and a real Jev agreed with** at its confidence floor. The offline stub never counts. If Jev is down, the desk buys nothing, but it does not dump what the paper desk still holds.
4. **The live desk's mode:**
   - It goes back to **live** only if you already typed the confirmation once and nothing changed or halted since.
   - Otherwise it runs a **dry run** and tells you what's missing.
   - A red line, an anomaly or an exit always needs you again.

**Other commands:**
- **"How's trading going"** (or `GET /api/trading/autopilot/status`) names every broken link and its fix.
- **"Stop trading"** works for anyone. It stops Kronos and turns the live desk off, though the desk still settles open orders.

The switch survives a restart.

**Kronos needs, on Solomon's machine:**
- Python 3.10+, set via `SOLOMON_KRONOS_PYTHON`.
- A Kronos checkout at `~/.solomon/kronos/Kronos` (or `SOLOMON_KRONOS_DIR`) with `pip install -r requirements.txt ccxt yfinance`.
- The relay token, which is the CRM's `ENRICH_RUNNER_TOKEN`. Either:
  - seal it with `POST /api/trading/autopilot/relay-token`, or
  - keep your Keychain setup (`RONIN_TOKEN_KEYCHAIN_SERVICE`).

**Jev needs** `JEV_API_KEY` (or `OPENROUTER_API_KEY`) on the CRM Worker. **In Station:**
- the Copy Trader belt must be started;
- **Crypto around the clock** must be on so crypto trades overnight.

## Setup (all yours; Solomon never sees a secret in chat)

1. **Make the keypair**: `POST /api/trading/live/keys` (owner). Solomon makes an Ed25519 keypair and seals the private half in his credentials vault. You get the **public** key back.
2. **Register it in Robinhood.** On the web (classic desktop site): crypto settings → API → *Add key*. Paste the public key. Allow reading and *placing crypto orders without fee tiers*, and nothing else. Robinhood then shows an **API key**.
3. **Attach the API key**: `POST /api/trading/live/api-key` with `{ "api_key": "…" }` (owner). It is write-only and never shown again.
4. **Verify**: `POST /api/trading/live/verify` (owner). This is read-only: it reads the account and the BTC-USD pair. Nothing trades until this has answered from Robinhood in the last 24 hours.
5. **Dry run**: `POST /api/trading/live/mode` with `{ "mode": "dry-run" }`. It reads the real account and quotes and records what it *would* do. Watch `GET /api/trading/live/status` for a day.
6. **Live**: `POST /api/trading/live/mode` with `{ "mode": "live", "confirm": "GO LIVE WITH $50" }`. The phrase must match exactly.

**Stop at any time** (any operator):
- `POST /api/trading/live/off` stops new orders. It still settles and cancels anything open.
- `POST /api/trading/live/exit` sells everything the desk bought, then halts.

## Settings in your Robinhood account (these close every debt path we found)

- **Use a cash account.** Either:
  - open Robinhood's Agentic account with the margin agreement **deselected**, or
  - switch your account to *Cash*.

  A cash account has no Instant Deposits. An instant deposit that bounces is the one path to a negative balance.
- **Fund it with $50 and let the deposit settle** before going live.
- **Keep these off:**
  - Gold
  - margin
  - options
  - crypto perpetuals (Robinhood announced up-to-10x crypto perpetuals after its 2026-09-29 Summit)
  - futures
  - the fee-tier (v2) API scope

## What is not verified yet

The research sandbox could not open Robinhood's pages, so these come only from search-index text and three third-party clients that agree:
- the API's paths;
- the signature scheme (Ed25519 over api key + timestamp + path + method + body);
- the response fields.

That is why step 4 exists, and why the desk halts on any answer it can't read. Before step 6, run step 5 and check that the dry-run plan matches what you see in the app.

Robinhood also has an official *Agentic Trading* MCP (crypto since mid-2026, per their newsroom), which runs in a separate cash Agentic account. If you would rather Robinhood enforce the $50 itself, fund an Agentic cash account with exactly $50. That route is not built here.
