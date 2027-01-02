# Agent Tollbooth — Build Report

**What this is:** Robbie's own pay-per-crawl for ronininc.org — the workaround for
Cloudflare's Pay Per Crawl, which is a closed beta and pays out only through a
Stripe Connect account created in Cloudflare's dashboard. This gate runs inside
our own Worker, needs no beta enrollment and no Stripe, and settles through the
open **x402** protocol in **USDC on Base**, paid directly to a wallet the owner
controls.

**Status: STAGING ONLY.** Built in `~/workspace/agent-tollbooth-2026-12-20/`.
Not deployed, not pushed, the live site and the owner's Mac untouched.
**Grade: fixture-proven (11/11). Fixture-grade is not live-grade** — see
"Proven vs unproven" before anyone calls this done.

Owner's spec, in his words: *"It should build their usage quotient"* and *"The
tokens used by visiting my site should result in monetary value for me when it
comes from a cloud agent."*

---

## Files

| File | What it is |
|---|---|
| `worker/tollbooth.mjs` | The gate. Framework-free ESM middleware, zero dependencies. |
| `migrations/0350_tollbooth.sql` | D1 migration (numbers after the site repo's 0349): `tollbooth_usage` + `tollbooth_payments`. |
| `test/tollbooth.test.mjs` | Fixture suite (node:test, no network): fake D1, mocked facilitator, mocked WBA key directory, stub origin. |
| `package.json` | `npm test` → the fixture suite. |

---

## How it works

### 1. Classify (per request to a gated path)
- **Human** (ordinary browser UA, no agent signals) → served free, never metered.
- **Allowlisted search & ai-input crawlers** — OAI-SearchBot, PerplexityBot,
  Claude-SearchBot, Googlebot, Bingbot, DuckDuckBot, Applebot, and other search
  indexers → served free. These feed the site's AI-search ranking; charging them
  would shoot the SEO/AEO strategy in the foot.
- **Metered lane** — training crawlers (GPTBot, ClaudeBot, CCBot,
  Google-Extended, Applebot-Extended, Bytespider, Meta-ExternalAgent, …),
  user-behalf cloud agents (ChatGPT-User, Claude-User, Perplexity-User),
  generic agent/tool UAs, and empty UAs. Identity is `ua:<token>`.
- **Web Bot Auth** — if the request carries RFC 9421 `Signature` /
  `Signature-Input` headers, the gate fetches the agent's
  `/.well-known/http-message-signatures-directory`, resolves its Ed25519 key,
  rebuilds the signature base, and verifies with WebCrypto. Verified agents are
  metered under the stronger identity `wba:<host>`. **Honest grade:** the
  Ed25519 math and base reconstruction are real and fixture-tested end-to-end;
  the directory document's *own* signature is not verified (key authenticity
  rests on TLS to the agent's own host), and only the common covered-component
  subset is supported (`@authority`, `@method`, `@path`, `@query`,
  `signature-agent`, `content-type`). Anything unresolvable or unverifiable
  **falls back to UA identity** and is still metered — never silently trusted.

### 2. Meter (the usage quotient)
Each metered response served adds to the identity's row in `tollbooth_usage`:
`requests + 1`, `bytes += response bytes`, and
**`est_tokens += ceil(bytes / 4)` — an ESTIMATE, not a tokenizer count**,
labeled as such in the schema, the 402 body, and this report.
The unpaid quotient is `est_tokens − paid_tokens`. It accrues as **debt**.
Metering writes ride `ctx.waitUntil` and are wrapped so a metering failure can
never break the page. Blocked (402) requests are not metered; the request that
settles a debt is served and metered normally. A first visit is always served —
the debt accrues from it and the gate applies from the next request on.

### 3. Charge (x402)
When `unpaid > TOLLBOOTH_FREE_TOKENS` and a payee is configured, the gate
answers **HTTP 402** (content is NOT served) with an x402 v1 body:

```json
{ "x402Version": 1, "error": "…", "accepts": [{
  "scheme": "exact", "network": "base",
  "maxAmountRequired": "<USDC atomic units>",
  "resource": "<url>", "payTo": "<TOLLBOOTH_PAYEE>",
  "asset": "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
  "maxTimeoutSeconds": 300, "extra": { "name": "USD Coin", "version": "2" }
}]}
```

A retry carrying an `X-PAYMENT` header is sent to the facilitator
(`POST {FACILITATOR_URL}/verify`, then `/settle`, standard x402 payloads).
On success: the paid portion of the quotient is zeroed
(`paid_tokens += chargeable`), a row is written to `tollbooth_payments`
(tokens settled, amount, tx hash, facilitator response), the content is
served, and an `X-PAYMENT-RESPONSE` header carries the settle receipt.
On any failure — bad payload, facilitator rejection, facilitator unreachable —
the gate returns a fresh 402 with the reason. Nothing is marked paid on a
failure path.

**Meter-only safe default:** if `TOLLBOOTH_PAYEE` is unset, the gate counts
and never blocks. It can only start charging once the owner supplies a wallet.

### Amount math
```
chargeable_tokens = max(0, unpaid_tokens − TOLLBOOTH_FREE_TOKENS)
amount_atomic     = max(1, ceil(chargeable_tokens × rate_micro_per_1k / 1000))
rate_micro_per_1k = round(TOLLBOOTH_RATE_PER_1K_TOKENS_USD × 1,000,000)
```
All integer arithmetic — no float drift. At the default rate ($0.01 per 1k
tokens), 1,000 chargeable tokens = 10,000 atomic units = $0.01 USDC.
(Design note: the spec's "amount = quotient × rate" is applied to the portion
of the quotient **above** the free allowance, so the allowance is genuinely
free. With the default allowance of 0 the two readings are identical.)

### 4. Scope guard (hard-coded, before any config)
The gate can only ever see content paths — default `/`, `/blog*`, `/build*`,
`/armor`, `/local-ai*` (overridable via `TOLLBOOTH_GATED_PATHS`, but the
exclusions below are NOT overridable). It **never** gates or meters:
`/api/*`, `/download/*`, `/armor/latest.json`, `/admin*`, `/mcp*`, `/office*`,
`/portal*`, `/companion*`, `/m/*`, `/maptiles/*`, `/media/*`, `/store*`,
`/robots.txt`, `/sitemap.xml`, `/favicon.ico`, and any static-asset extension
(css/js/img/fonts/media/pdf/archives/`*.json`/`*.xml`/…). Non-GET/HEAD
requests pass through untouched. The CRM is unreachable by this gate, period.

---

## Env vars

| Var | Required | Default | Meaning |
|---|---|---|---|
| `TOLLBOOTH_PAYEE` | **Yes, to charge** | *(unset → meter-only)* | Base address the owner controls; USDC settlement destination. **The one outstanding owner input.** |
| `TOLLBOOTH_FREE_TOKENS` | No | `0` | Rolling free allowance per identity, in estimated tokens. |
| `TOLLBOOTH_RATE_PER_1K_TOKENS_USD` | No | `"0.01"` (placeholder) | USD price per 1,000 estimated tokens. |
| `FACILITATOR_URL` | No | `https://x402.org/facilitator` | x402 facilitator base URL (`/verify` + `/settle`). |
| `TOLLBOOTH_GATED_PATHS` | No | `/, /blog, /build, /armor, /local-ai` | Comma list; `*` suffix = prefix match. Hard exclusions still win. |
| `DB` (binding) | Yes | — | The existing ronin-crm D1 binding. No new database. |

---

## Integration into the ronininc Worker (deploy-time steps — NOT done here)

1. **Copy the module** to `worker/tollbooth.mjs` in the CRM repo
   (`~/ronininc-crm-deploy` checkout; wrangler `main` is `worker/index.ts`,
   D1 binding is `DB` → `ronin-crm`). It's plain ESM JS; wrangler/esbuild
   bundles mixed JS/TS without ceremony.
2. **Hook it at the top of the fetch handler**, wrapping the existing logic:
   ```ts
   import { createTollbooth } from "./tollbooth.mjs";
   const tollbooth = createTollbooth();
   // inside fetch(request, env, ctx):
   return tollbooth.handle(request, env, ctx, () => existingHandler(request, env, ctx));
   ```
   `next()` must be the Worker's current behavior (routing + `env.ASSETS.fetch`
   fall-through). Free and out-of-scope requests cost one classification pass
   and nothing else.
3. **Add `run_worker_first` globs** in `wrangler.jsonc`. Today only
   `/api/*`, `/blog*`, `/armor*` and friends invoke the Worker; `/`, `/build*`
   and `/local-ai*` are served straight from assets and would never reach the
   gate. Add: `"/"`, `"/build"`, `"/build/*"`, `"/local-ai"`, `"/local-ai/*"`.
4. **Apply the migration with the folder**, like every migration there:
   `npx wrangler d1 migrations apply ronin-crm --remote`
   (file `migrations/0350_tollbooth.sql`).
5. **Set vars/secrets** (deploy runs need the shell token stripped, per the
   2026-12-20 lesson — `env -u CLOUDFLARE_API_TOKEN npx wrangler …`):
   `TOLLBOOTH_PAYEE` once the owner supplies the address; leave unset to ship
   in meter-only mode first — **that is the recommended first deploy**: watch
   the quotient build for a few days, then set the payee and a real rate.
6. Deploy is the owner's seat step, as always: `npx wrangler deploy` from the
   repo root.

---

## Proven vs unproven

**Fixture-proven (11/11, `npm test`, no network):**
- Human passes free, unmetered; allowlisted search/ai-input crawlers pass free.
- Training crawler metered with exact request/byte/estimated-token accounting.
- 402 shape and amount math, including the free-allowance offset (500 free of
  1,000 accrued → 402 for exactly 5,000 atomic units).
- Mocked facilitator verify+settle unlocks, zeroes exactly the quoted portion,
  logs the payment, serves, and sets `X-PAYMENT-RESPONSE`; a rejected payment
  stays gated and marks nothing paid.
- Scope guard holds against a pre-seeded six-figure debt (API, downloads,
  Armor feed, assets, admin all pass unmetered).
- Meter-only mode accrues and never blocks.
- Web Bot Auth: a real Ed25519 keypair signs a request; the module fetches the
  (mocked) directory, verifies, and meters under `wba:<host>`; a corrupted
  signature falls back to a UA identity and is still metered.

**Needs a live deploy to prove (do not call these done):**
- Real D1 executing the migration + upsert (standard SQLite syntax, high
  confidence, unproven live).
- Real settlement on Base **mainnet**: `x402.org/facilitator` is the public
  facilitator; mainnet `exact`-scheme settlement may require a mainnet-capable
  facilitator (e.g. Coinbase CDP's). `FACILITATOR_URL` is a var for exactly
  this reason. No real USDC has moved through this code.
- Real bot key directories: production agents' actual
  `/.well-known/http-message-signatures-directory` documents and the covered
  components they really sign. Unverifiable agents degrade to UA identity by
  design, so this fails safe, but the verified lane is unproven against a
  live third-party agent.
- The `run_worker_first` glob additions and end-to-end behavior on
  ronininc.org, including the metering cost (one body clone + one D1 write
  per metered response).
- Whether the big labs' crawlers will *pay* a 402 at all. The gate earns only
  from agents equipped to settle x402; for the rest it functions as a priced
  wall — which is still the owner's stated fallback ("blocks a lot, with a
  price on the door").

---

## Outstanding owner input (one item)

**`TOLLBOOTH_PAYEE`** — a **Base-network (EVM) address the owner controls**,
to receive USDC. Until it exists, the correct ship shape is meter-only.
Note: the owner's BlueWallet vault is a **Bitcoin** wallet and its seed was
exposed — it is the wrong network and compromised besides; **do not use it**.
A fresh EVM wallet (e.g. created in a wallet app that supports Base) is
what's needed, and creating it is the owner's act.
