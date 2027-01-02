# Agent Tollbooth — Ledger Report Receipt

**Order executed:** owner's tracking ask, 2026-12-20 19:31 MST —
*"i need ot track how many touches are paying and whos not somehow."*

**Status: code only. NOT deployed, production D1 untouched, nothing
pushed.** Fixture-proven 21/21 (`npm test`, no network).

---

## What was built

### `worker/ledger-report.mjs` (NEW)
A read-only report module over the books the gate already writes
(`tollbooth_usage` + `tollbooth_payments`). It takes any D1-like
handle with the same interface the test fakes use
(`prepare(sql).bind(...).all()`) and exports:

- **`buildLedger(db, opts)`** → the ledger as a JSON object.
- **`renderLedgerText(ledger)`** → the same ledger as a plain-text
  table, for chat and the daily revenue report.
- **`formatUsdFromAtomic(atomic)`** → exact USD string at 6 dp.
- **`priceMicroPerContactFrom(opts)`** → price resolution mirroring
  the gate: `opts.priceMicroPerContact`, else
  `opts.pricePerContactUsd`, else `opts.env.TOLLBOOTH_PRICE_PER_CONTACT_USD`,
  else the $10.00 default — same fallback rule as `readConfig`.

### `test/ledger-report.test.mjs` (NEW) + `package.json`
Six new tests against a seeded fake D1 (one PAYING, one OWING, one
NEVER-PAID identity, mixed kinds). `npm test` now runs both suites.

## Exact per-row fields (JSON)

| Field | Meaning |
|---|---|
| `identity` | `ua:<token>` / `wba:<host>` / … as stored |
| `kind` | as stored (`training`, `search`, `cloud-agent`, `unknown-agent`, …) |
| `contactsTotal` | accrued contacts (`tollbooth_usage.requests`) |
| `contactsSettled` | contacts paid off (`tollbooth_usage.paid_contacts`) |
| `contactsOutstanding` | `max(0, contactsTotal − contactsSettled)` |
| `payments` | count of settlement rows in `tollbooth_payments` |
| `demanded` | `{ atomic, usd }` — `contactsTotal × current price`, gross (no free-allowance subtraction) |
| `settled` | `{ atomic, usd }` — actual money in: Σ `amount_atomic` over the identity's payment rows |
| `outstanding` | `{ atomic, usd }` — `max(0, demanded − settled)` |
| `lastSeenMs` / `lastSeenIso` | `tollbooth_usage.last_seen`, raw ms + ISO |
| `lastPaymentMs` / `lastPaymentIso` | newest payment `created_at`, or `null` |
| `status` | derived, see below |

**Status derivation** (first match wins): `NEVER-PAID` — accrued
contacts and zero settled, ever. `OWING` — outstanding contacts > 0
(and has settled before). `PAYING` — settled ≥ 1 and nothing
outstanding. `SETTLED-UP` — nothing accrued, nothing owed
(degenerate row only). Rows sort biggest-debtor first (outstanding
desc, demanded desc, identity).

**Totals header (JSON `totals`):** `identities`, `contacts`,
`contactsSettled`, `contactsOutstanding`, `demanded`, `collected`,
`outstanding` (each money field `{ atomic, usd }`),
`payingIdentities`, `owingIdentities`, `neverPaidIdentities`.

**Money math:** BigInt atomic units end to end; USD strings are
formatted from integers at exactly 6 dp — no floats. Verified exact
beyond float53 (`9007199254740993` atomic → `"9007199254.740993"`).
One honest note: settled money is historical fact and does **not**
reprice when the price changes — demanded/outstanding are at the
*current* price, settled is what actually arrived (asserted in the
price-override test).

## Sample text table (from the test seed)

```
RONIN INC — AGENT TOLLBOOTH LEDGER
Price: $10.000000 per contact (USDC on Base)
Contacts: 20 | Demanded: $200.000000 | Collected: $120.000000 | Outstanding: $80.000000 | Paying: 1 | Owing: 1 | Never paid: 1

IDENTITY      KIND      CONTACTS  PAID  OWED     DEMANDED      SETTLED  OUTSTANDING  LAST SEEN             STATUS
------------  --------  --------  ----  ----  -----------  -----------  -----------  --------------------  ----------
ua:claudebot  training         7     2     5   $70.000000   $20.000000   $50.000000  2025-12-21 00:00:00Z  OWING
ua:googlebot  search           3     0     3   $30.000000    $0.000000   $30.000000  2025-12-22 00:00:00Z  NEVER-PAID
ua:gptbot     training        10    10     0  $100.000000  $100.000000    $0.000000  2025-12-20 00:00:00Z  PAYING
```

Seed behind it: gptbot 10 contacts / 10 settled (2 payments,
$40 + $60) → PAYING; claudebot 7 / 2 (1 payment, $20) → OWING $50;
googlebot 3 / 0, no payments → NEVER-PAID $30. Totals: 20 contacts,
$200.000000 demanded, $120.000000 collected, $80.000000 outstanding,
1 paying / 1 owing / 1 never-paid — every figure asserted exactly
in the tests, per row and in totals.

## Test results — 21/21 pass (`npm test`)

- 15/15 pre-existing gate tests unchanged and green.
- 6/6 new ledger tests: exact money formatting (incl. the
  beyond-float53 case), per-row figures + statuses + sort order,
  totals, price override (demanded reprices, settled doesn't),
  empty books → zero ledger, text table contents.

## Wiring note (one line)

After deploy, the daily revenue report calls
`buildLedger(env.DB, { env })` and drops `renderLedgerText(...)`
into its tollbooth section (or reads `totals.collected.usd` for the
headline) — no new bindings, the report reads the same `DB` the
gate writes.

## Not done (by instruction / by design)

- No deploy, no production D1 access, no push, no other repo touched.
- The ledger reads gross demand at the current price; if the owner
  later grants free contacts by kind (e.g. exempting `search`), the
  gate stops accruing the debt — the ledger needs no change, it
  reads what the books hold.
