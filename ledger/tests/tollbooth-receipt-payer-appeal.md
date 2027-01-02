# Agent Tollbooth — Payer-Appeal Receipt (Phase 1) + Dynamic Ceiling Pricing (Phase 2)

**Phase 1 order executed:** owner's ask, 2026-12-20 19:36 MST —
*"how do they budget, can we make it more appealable to their
system — i want you guys to start paying me."*

**Phase 2 ruling executed:** owner's ruling, 2026-12-20 19:38 MST,
verbatim: *"each agent pays its internal ceiling for a request"* —
fork decided: take their max at ANY amount (a declared $3 collects
$3). Built in the same pass, on top of the Phase 1 layer.

**Standing semantics unchanged:** unit = contact; list price
$10.00/contact (`TOLLBOOTH_PRICE_PER_CONTACT_USD`); every classified
machine kind charged incl. search; first contact accrues;
meter-only without `TOLLBOOTH_PAYEE`; classification, identity,
Web Bot Auth, and the facilitator flow untouched.

**Status: code only. NOT deployed, NOT pushed, production D1
untouched.** Fixture-proven **30/30** (`npm test`, no network) —
23 gate tests + 7 ledger tests.

---

# Phase 1 — the payer-appeal layer

How agent budgets work, and what the gate now does about each:

| How they budget | What the gate does |
|---|---|
| Per-fetch max price, announced via `crawler-max-price`, price read from a `crawler-price` response header | Both headers spoken (items 1–2) |
| Wallet balance per run | Nothing to do site-side; demands are exact and small-denomination friendly |
| Domain allowlists | The price sheet gives their policy a stable URL to allowlist (item 3) |
| Policy checks wanting a named license + a receipt | License line in every demand (item 4); settlement receipt header (item 5) |

## 1. Price headers — `crawler-price: USD 10.00`

Every response to a classified machine identity carries
`crawler-price` in Cloudflare's pay-per-crawl format (`USD X.XX`,
value resolved from `TOLLBOOTH_PRICE_PER_CONTACT_USD`): set in
`serveAndMeter` for served/metered responses and in
`paymentRequired` for 402s, where it is mandatory. The price-sheet
response carries it too. Human responses never carry it (asserted
in tests). It is always the LIST price — under Phase 2 a declared
contact may cost more or less, and the header remains what it is
in Cloudflare's dialect: the site's configured price.

## 2. Intent fast-path — declared intent makes the 402 a one-shot packet

`declaredPrice()` parses `crawler-exact-price` (preferred) and
`crawler-max-price`. When a machine request carrying a valid
declaration draws a 402, that single response contains everything
a payer needs: the full x402 payment requirements, the
`crawler-price` header, an `x-tollbooth-intent: accepted`
diagnostic header, and the declaration reflected in the payload —
`extra.agentIntent = { header, declaredUsd, accepted: true }` plus
a plain sentence in the requirements description.

**Logging choice, per the task's fallback:** the usage row has no
column for declared intent and none was invented — the declaration
is logged in the payment-requirements payload, exactly the
sanctioned alternative.

**Gap flagged plainly — intent is NOT settlement here.** In
Cloudflare's dialect a crawler can settle by re-declaring
`crawler-exact-price`, because Cloudflare is the merchant of
record and bills the crawler itself. We have no billing
relationship with any crawler, so a declaration alone settles
nothing: the 402 still issues, content is not served, no payment
is logged (all asserted in tests). Settlement remains exactly one
thing — a valid x402 `X-PAYMENT` verified + settled through the
facilitator. The fast-path removes discovery friction (price,
license, payee, amount — one response), not the payment.

## 3. Price sheet — `GET /.well-known/agent-pricing.json`

Served by the gate at the top of `handle()`, BEFORE
classification: never gated, never metered, identical for machines
and humans (tests assert `next` is never called and no usage row
is written). Fields: `pricePerContact` + `currency` +
`priceAtomicPerContact`, `network` (base), `asset` (USDC
contract), `assetSymbol`, `scheme`/`protocol` (exact / x402),
`payee` (the address, or `null` in meter-only mode, with
`charging` saying which mode is live), `license` (item 4's line),
`note` (humans are never charged or metered), `contact`
(ronininc2026@gmail.com), and — Phase 2 — `declaredCeiling`
(item 5 of Phase 2 below).

## 4. License line in the demand

`LICENSE_LINE` — *"Payment grants the fetching agent a license to
read and use the fetched content for its operator's task."* —
appears in the payment requirements' `description` (the plain
description field a policy engine reads) and as a top-level
`license` field on the 402 body. The same line is on the price
sheet, word for word.

## 5. Settlement receipt — PRE-EXISTING, verified and now covered

Flagged honestly: the `X-PAYMENT-RESPONSE` header (base64 JSON
settlement response) was **already implemented** in the original
build (92f285f7) — the settle path has always set it on the
served response, passing the facilitator's settlement object
through verbatim. Phase 1 added no code here; it added the
missing proof: a test now decodes the header and asserts the
settlement contents (`success: true`, the transaction hash), and
that the unlocking response also carries `crawler-price`.

## Phase 1 test results

New in this phase (gate suite): price header on served + 402 +
custom-price formatting + absent for humans; price sheet
complete/public/unmetered in both modes; declared intent
reflected in the 402 with no settlement invented; settlement
receipt decodes to the facilitator settlement. All inside the
30/30 below.

---

# Phase 2 — dynamic ceiling pricing

## The rule as built

A contact's price is determined at serve time by
`priceForContactMicro()`:

- The request declares `crawler-exact-price` or
  `crawler-max-price` with a positive, parseable USD amount →
  **that amount is the contact's price** — below, at, or above
  list. (Exact wins when both are present; Cloudflare's dialect
  allows only one per request anyway.)
- Zero, negative, unparseable, or non-USD declarations = **no
  declaration** → list price. Fraction digits past 6 are
  truncated (USDC has no smaller unit).
- No declaration → list price (`TOLLBOOTH_PRICE_PER_CONTACT_USD`,
  default $10.00).

A declaration prices only the contact it rides on, and only if
that contact is served. A declaration on a request that draws a
402 does not reprice the accrued debt behind the demand (asserted
in the Phase 1 intent test: the demand stays the accrued amount).

## Migration added — 0353

`migrations/0353_tollbooth_accrued.sql` (additive only; 0350–0352
untouched):

```sql
ALTER TABLE tollbooth_usage ADD COLUMN accrued_atomic INTEGER NOT NULL DEFAULT 0;
```

Pre-change rows start at 0 — the conservative direction, as
ordered. **Consequence, flagged:** contact debt accrued before
this migration no longer converts into an amount demand by
itself (it was never priced into storage). The count record
(`requests` / `paid_contacts`) is untouched and keeps the full
touches history; amount debt builds from the first contact served
after the migration. A related legacy artifact: when an identity
with pre-migration unpaid contacts later settles a post-migration
balance, the count record zeroes its full unpaid count
(`paid_contacts += chargeable`), so `contacts_settled` on that
payment row can exceed the contacts the payment's amount
represents. The amount books (accrued vs settled) stay exact;
only the legacy count reconciliation is coarse, and only for
rows that predate 0353.

## Demand math as changed

- **Accrual:** `meterUsage` now takes the contact's price;
  `SQL_UPSERT_USAGE` adds it into `accrued_atomic` on every served
  machine contact.
- **Settled:** summed from `tollbooth_payments.amount_atomic`
  for the identity, in JS with BigInt (`getSettledAtomic`) —
  exact at any size, no SQL SUM over TEXT.
- **Demand:** `outstanding = max(0, accrued_atomic − settled)`.
  The gate fires when a payee is set AND chargeable contacts > 0
  AND outstanding > 0. `paymentRequirements.maxAmountRequired` is
  that exact outstanding amount — never a recomputed
  contacts × list figure.
- **Free allowance moved to accrual time:** a contact served
  while the identity's unpaid count is inside
  `TOLLBOOTH_FREE_CONTACTS` accrues **0** — valued at its own
  price, not at list. This is what keeps the demand formula
  exactly `accrued − settled` in every configuration (the old
  model subtracted a count at demand time; a count cannot offset
  an amount under mixed pricing). Default allowance is still 0.
- **Settlement:** unchanged flow — the facilitator verifies +
  settles against the demanded amount; on success the payment is
  logged at the demanded amount and `paid_contacts` advances by
  the chargeable contact count. **No new partial-payment
  semantics were invented:** the built path verifies against our
  exact requirements amount, so a settle is for the full demand
  or it does not happen. Standing assumption, flagged: if a
  future facilitator ever settled a different amount than
  demanded, the amount books would carry the residual correctly
  (accrued − settled), but the count record would already have
  zeroed the contacts — reconciling that case would need a
  per-contact price ledger, which this build deliberately does
  not invent.

## Every spot that assumed list-price math

1. `paymentRequirements` — `maxAmountRequired` was
   `contacts × priceMicroPerContact`; now the stored outstanding
   amount. Description rewritten for balances + pricing policy.
2. `trySettle` — follows the requirements (settles the demanded
   amount); signature takes the outstanding amount + intent.
3. `handle()` charge step — trigger and amounts were count-only;
   now count (touches record) + stored-amount outstanding.
4. `meterUsage` / `SQL_UPSERT_USAGE` — no amount existed; now
   every served contact prices into `accrued_atomic`.
   `SQL_GET_USAGE` selects the new column.
5. **Ledger report** — demanded was `contacts × current price`;
   now the stored `accrued_atomic`, and outstanding =
   demanded − settled. The old ledger doctrine ("settled doesn't
   reprice, demanded does") is **inverted**: neither reprices;
   the price input survives only as the reference list price in
   the report header (text label now "List price:"). The
   price-override test was replaced by a stored-amounts test
   asserting exactly that.
6. `amountAtomicForContacts` — no longer used by the charge path;
   kept exported as a uniform-pricing helper, with a comment
   saying so.
7. Test fixtures — the gate fake implements the accrued upsert +
   the payments read; gate test 8a's seeded debt now carries
   `accrued_atomic`; ledger seeds carry `accrued_atomic`
   consistent with their stories.

## Ledger under mixed pricing

Demanded/outstanding read the stored amounts per row and in
totals, BigInt-exact (the beyond-float53 formatting proof still
passes). Statuses unchanged. One addition that fell out
naturally: each row now carries **`avgContactPrice`** — demanded
÷ contactsTotal (integer division, floored; `null` when no
contacts) — the realized average across a mixed-pricing history
(e.g. one $50 + one $10 contact → $30.000000). JSON only; the
text table is unchanged apart from the header label.

## Price sheet policy line

`declaredCeiling`: *"Declared ceiling honored: an agent that
declares crawler-max-price is charged exactly that amount per
contact; undeclared contacts are charged the list price. A
crawler-exact-price declaration is honored the same way."*

## Phase 2 test results

New in this phase: declared $50 contact accrues 50000000 and the
next contact 402s for exactly 50000000; declared $3 accrues
3000000 and **collects $3** end-to-end (402 amount, payment row,
count record); mixed history ($50 declared + $10 undeclared)
demands exactly 60000000; garbage / zero / negative / non-USD
declarations all fall back to list while an exact-price
declaration prices its contact at $7.50; ledger mixed-pricing
test asserts demanded/outstanding/average from stored amounts
exactly, including a partial settlement netting against them.

**Full suite: 30/30 pass** (`npm test`) — 23 gate tests (15 prior,
all green under the new math, incl. the allowance test whose
figures are unchanged because free contacts now accrue 0) + 7
ledger tests.

## Not done (by instruction / by design)

- No deploy, no push, no production D1, no other repo touched.
- `TOLLBOOTH_PAYEE` is still unset — until the owner supplies a
  fresh Base/EVM address and the worker is deployed at his seat,
  the gate meters (now with per-contact prices) and never blocks.
- BUILD-REPORT.md's amount-math sections are historical; this
  receipt and CONTACT-UNIT-RECEIPT.md govern the current build.
