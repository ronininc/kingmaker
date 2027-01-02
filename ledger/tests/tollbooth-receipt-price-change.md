# Agent Tollbooth — Price Change Receipt

**Ruling executed:** owner's order, 2026-12-20 19:22 MST — *"set the agent
crawl cost at 3 dollars per page, then open up bot traffic and collect."*

**What the price now is:** one page fetch by a classified agent/crawler =
**$3.00 = 3,000,000 USDC atomic units** (USDC on Base, 6 decimals), charged
through the existing x402 / HTTP 402 flow. The chargeable unit is the PAGE;
estimated tokens are no longer priced.

**Status: code change only. NOT deployed, NOT pushed.** Fixture-proven
13/13 (`npm test`, no network). Deploy still needs the owner's seat step
plus `TOLLBOOTH_PAYEE` (a fresh Base/EVM address he controls) — until a
payee is set the gate stays meter-only and never blocks, exactly as
designed. "Open up bot traffic and collect" takes effect at deploy +
payee; nothing in this change widens or narrows who is classified —
the metered lane is the same training crawlers / cloud agents /
generic agent UAs as before, and the free lane (humans, allowlisted
search & AI-input crawlers) is untouched.

---

## What changed

### `worker/tollbooth.mjs`
- **Header comment** — CHARGE step rewritten: chargeable unit is the page,
  price env named, ruling dated.
- **`readConfig`** —
  - `TOLLBOOTH_FREE_TOKENS` → **`TOLLBOOTH_FREE_PAGES`** (same rolling-buffer
    mechanism, denominated in pages).
  - `rateMicroPer1k` / `TOLLBOOTH_RATE_PER_1K_TOKENS_USD` → **`priceMicroPerPage`**
    from **`TOLLBOOTH_PRICE_PER_PAGE_USD`, default `"3"`**. Stored as integer
    micro-USD; since USDC atomic units are micro-USD, amount math stays exact
    integer arithmetic. Unparsable/negative price falls back to $3.00.
- **`amountAtomicForTokens` → `amountAtomicForPages(pages, priceMicroPerPage)`**
  = `pages × priceMicroPerPage` (min 1 atomic when pages > 0).
- **SQL** —
  - `SQL_GET_USAGE` now also selects `paid_pages`.
  - `SQL_MARK_PAID` now increments **`paid_pages`** (was `paid_tokens`).
  - `SQL_LOG_PAYMENT` now writes **`pages_settled`** (was `tokens_settled`).
  - The usage upsert is unchanged: `requests`, `bytes`, `est_tokens` still
    recorded per served page.
- **`paymentRequirements` / `paymentRequired` / `trySettle`** — take
  chargeable **pages**; the 402 body's `maxAmountRequired` and description
  ("N page(s) … at $3.00 per page") are page-priced; diagnostic headers
  renamed `x-tollbooth-unpaid-tokens`/`x-tollbooth-chargeable-tokens` →
  **`x-tollbooth-unpaid-pages`/`x-tollbooth-chargeable-pages`**. The x402
  response shape itself (version, `accepts[0]` fields, scheme/network/
  asset/payTo/timeout) is unchanged.
- **`handle`** — billable = `requests − paid_pages`; chargeable =
  `billable − freePages`. Settle zeroes the paid pages, logs the payment,
  serves — same flow as before.

### `migrations/0351_tollbooth_pages.sql` (NEW)
Follow-on to 0350, apply after it with the migrations folder:
- `ALTER TABLE tollbooth_usage ADD COLUMN paid_pages INTEGER NOT NULL DEFAULT 0;`
- `ALTER TABLE tollbooth_payments ADD COLUMN pages_settled INTEGER NOT NULL DEFAULT 0;`

### `test/tollbooth.test.mjs`
- Fake D1 carries `paid_pages` on usage rows, applies the `paid_pages`
  UPDATE, and records `pages_settled` on payments.
- Fixture payment header default amount updated to `"3000000"`.

---

## The allowance conversion decision

The free allowance was an **env var, not a stored value**
(`TOLLBOOTH_FREE_TOKENS`, default 0) — nothing in D1 denominated it, so
there was no stored allowance to migrate. It is replaced by
`TOLLBOOTH_FREE_PAGES` (default 0) with identical mechanics: a rolling
per-identity buffer subtracted from the unpaid quotient before pricing.

The **stored** quotient is where the conversion actually bites, and it
converted cleanly:

- **Accrued pages needed no new storage.** `tollbooth_usage.requests`
  already counts served metered page fetches (one per served metered
  GET; HEAD is never metered, as before). Accrued pages = `requests`.
  Pre-change rows therefore carry their page debt correctly with no
  backfill — a crawler with 50 metered fetches owes for 50 pages.
- **Settled pages needed one new column.** There was no page-denominated
  paid counter, so 0351 adds `paid_pages` (default 0), mirroring exactly
  what `paid_tokens` did in the token era. Any quotient accrued before
  this change starts with `paid_pages = 0`, i.e. fully unpaid — the
  conservative direction.
- **`est_tokens` / `paid_tokens` are kept, demoted to record.** Bytes and
  the bytes/4 token estimate are still metered per page (the owner's
  usage quotient record), and `paid_tokens` remains in the schema for
  pre-change history, but neither is priced or written by the charge
  path anymore. `tollbooth_payments.tokens_settled` likewise stays for
  old rows; new payments write `pages_settled`.

## Test results — 13/13 pass (`npm test`, node:test, no network)

Reshaped for the page unit:
- **Single page over allowance → 402 for exactly `"3000000"`**, with
  `x-tollbooth-unpaid-pages: 1` / `x-tollbooth-chargeable-pages: 1`, and
  the full x402 shape asserted (scheme, network, asset, payTo).
- **Allowance offset in pages:** 3 pages accrued with `TOLLBOOTH_FREE_PAGES=2`
  → all 3 served, 4th request 402s for exactly 1 page (`"3000000"`).
- **Settle flow:** 1 page accrued → 402 → valid X-PAYMENT settles via the
  mocked facilitator → `paid_pages = 1`, payment row `pages_settled = 1`,
  `amount_atomic = "3000000"`, content served, `X-PAYMENT-RESPONSE` set.

New:
- **Multi-page pricing:** 3 pages accrued in meter-only mode price at
  `"9000000"` (3 × $3.00) on the first request after a payee is set.
- **Payee unset with debt:** a pre-seeded 50-page debt is served and
  metered (requests 50 → 51), never 402ed, no payment rows.

Unchanged and still passing: human free pass, allowlisted search/AI-input
crawler free pass, metering record (requests/bytes/est. tokens), rejected
payment stays gated and marks nothing paid, the scope guard (pre-seeded
debt; /api, /download, /armor/latest.json, assets, admin all pass
unmetered), meter-only accrual, both Web Bot Auth tests.

## Entanglement — reported plainly

- **One new migration was unavoidable.** Page debt can be read from the
  existing `requests` counter, but settled pages cannot be derived from
  anything stored; `paid_pages` (and `pages_settled` for the books) had
  to be added. 0351 is additive-only with defaults, so 0350-era rows
  survive untouched. Deploys must apply 0350 **and** 0351.
- **BUILD-REPORT.md is now stale in three places** — its env table
  (`TOLLBOOTH_FREE_TOKENS`, `TOLLBOOTH_RATE_PER_1K_TOKENS_USD`), its
  "Amount math" section, and one proven-vs fixture line quoting token
  amounts. It was left as-is (it is the 2026-12-20 build record); this
  receipt supersedes those sections.
- **Diagnostic header names changed** (`-tokens` → `-pages`). Nothing in
  this workspace consumed the old names; anything external reading them
  (nothing known) would need the rename.
- **Nothing else entangled.** Classification, identity, Web Bot Auth,
  the never-gate scope list, the facilitator flow, and meter-only mode
  are byte-for-byte the same logic with the unit swapped.

## Not done (by instruction / by design)

- No deploy, no push, no other repo touched.
- `TOLLBOOTH_PAYEE` is still unset — the gate cannot collect until the
  owner supplies a fresh Base/EVM address (see BUILD-REPORT.md,
  "Outstanding owner input"). Rate and code are no longer blockers.
