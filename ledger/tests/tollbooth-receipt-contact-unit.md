# Agent Tollbooth — Contact-Unit Receipt

**Ruling executed:** owner's correction, 2026-12-20 19:25 MST — *"the
chargable unit needs to be contact with my site. please make sure that
even crawlers taking a basic search are getting charged for taking my
knowledge."*

**Price change executed mid-task:** owner's order 2026-12-20 19:27 MST
superseded the $3 figure — **the per-contact price is $10.00 =
10,000,000 USDC atomic units** (`TOLLBOOTH_PRICE_PER_CONTACT_USD`,
default `"10"`). All amounts below are at $10.00.

**What the chargeable unit now is:** one request from a classified
machine identity = **one contact = $10.00**, on **any path**, by **any
method** — a page fetch, a site-search query, a sitemap or robots
fetch, an asset pull, a HEAD probe. Contact is contact.

**Status: code change only. NOT deployed, NOT pushed.** Fixture-proven
15/15 (`npm test`, no network). Deploy still needs the owner's seat
step plus `TOLLBOOTH_PAYEE` — until a payee is set the gate stays
meter-only and never blocks, exactly as designed.

---

## The machine-vs-path rule, as implemented

Classification runs **first, on every request**, and is the only
scope there is:

- **Machine** = any identity the existing classification flags as a
  crawler / AI agent / scanner: the metered UA tables (training
  crawlers, cloud agents, generic agent markers, empty UA) **and**,
  new in this change, the search-crawler table (kind `"search"`) —
  **plus** Web Bot Auth identities (verified WBA signs under
  `wba:<host>`; unverifiable signatures fall back to UA identity,
  still metered).
- A machine's contacts meter and charge on **every path** — the old
  never-gate list (`/api/*`, `/download/*`, `/armor/latest.json`,
  admin/CRM, static assets, `/robots.txt`, `/sitemap.xml`) **no
  longer exempts a machine**. Its debt 402s its next contact on any
  of those paths just as on a content page.
- **Not a machine** (human browsers, unclassified visitors): behavior
  is exactly as before — never gated, never metered, on any path,
  including the formerly guarded ones.

## What changed

### `worker/tollbooth.mjs`
- **Header comment** — rewritten for contact semantics; both 2026-12-20
  rulings dated (correction 19:25, price 19:27); deploy note updated:
  the wrapper must now see **every** request (run_worker_first on all
  routes, not just content-path globs) or machine contacts on
  non-content paths never reach the gate.
- **Scope machinery deleted** — `HARD_EXCLUDED_PREFIXES`,
  `HARD_EXCLUDED_EXACT`, `ASSET_EXTENSION`, `isHardExcluded`,
  `isGatedPath`, `DEFAULT_GATED_PATHS`, and the `TOLLBOOTH_GATED_PATHS`
  env are gone. They were the page era's scope; under contact
  semantics they are dead weight and a wrong promise.
- **`FREE_UA_TOKENS` → `SEARCH_UA_TOKENS`** — search/AI-input crawlers
  (Googlebot, Bingbot, OAI-SearchBot, PerplexityBot, Claude-SearchBot,
  DuckDuckBot, Applebot, …) now classify **metered**, kind `"search"`,
  identity unchanged (`ua:<token>`). The free crawler lane is closed.
- **`readConfig`** — `TOLLBOOTH_FREE_PAGES` → **`TOLLBOOTH_FREE_CONTACTS`**
  (default `"0"` — charging starts at the first contact; knob and
  rolling-buffer mechanics kept); `TOLLBOOTH_PRICE_PER_PAGE_USD` →
  **`TOLLBOOTH_PRICE_PER_CONTACT_USD`**, default `"10"` →
  `priceMicroPerContact` = 10,000,000; unparsable/negative falls back
  to $10.00.
- **`amountAtomicForPages` → `amountAtomicForContacts(contacts, price)`**
  = `contacts × price` (min 1 atomic when contacts > 0).
- **SQL** — `SQL_GET_USAGE` also selects `paid_contacts`;
  `SQL_MARK_PAID` increments **`paid_contacts`**; `SQL_LOG_PAYMENT`
  writes **`contacts_settled`**. The usage upsert is unchanged:
  `requests` (now = contacts), `bytes`, `est_tokens` still recorded
  per served machine request.
- **`paymentRequirements` / `paymentRequired` / `trySettle`** — take
  chargeable **contacts**; the 402 description reads "N contact(s) …
  at $10.00 per contact"; diagnostic headers renamed
  `x-tollbooth-unpaid-pages`/`x-tollbooth-chargeable-pages` →
  **`x-tollbooth-unpaid-contacts`/`x-tollbooth-chargeable-contacts`**.
  The x402 response shape is unchanged.
- **`serveAndMeter`** — the HEAD exemption is removed: HEAD probes
  meter like any other contact.
- **`handle`** — flow is now: classify → free lane passes untouched →
  machine lane reads the quotient (`billable = requests −
  paid_contacts`, `chargeable = billable − freeContacts`) → 402/settle
  when a payee exists and debt exceeds the allowance → otherwise serve
  and meter. No path check, no method check.

### `migrations/0352_tollbooth_contacts.sql` (NEW — 0351 untouched)
Follow-on to 0350 + 0351, apply after them with the migrations folder:
- `ALTER TABLE tollbooth_usage ADD COLUMN paid_contacts INTEGER NOT NULL DEFAULT 0;`
- `ALTER TABLE tollbooth_payments ADD COLUMN contacts_settled INTEGER NOT NULL DEFAULT 0;`

### `test/tollbooth.test.mjs`
- Fake D1 carries `paid_contacts` on usage rows, applies the
  `paid_contacts` UPDATE, and records `contacts_settled` on payments.
- Fixture payment header default amount updated to `"10000000"`.

## The allowance default

`TOLLBOOTH_FREE_CONTACTS` defaults to **0** — there is no free
contact. A machine's first contact is served and accrues a $10.00
debt; its second contact draws the 402 for the first (this
accrue-then-charge cadence is the quotient design, unchanged since
the token era). The env knob remains for the owner to grant free
contacts later, with the same rolling-buffer mechanics, now
denominated in contacts.

## Storage conversion

- **Accrued contacts needed no new column.** `tollbooth_usage.requests`
  already counts served machine requests; under contact semantics it
  increments on every served machine request (any path, any method),
  so accrued contacts = `requests`.
- **Settled contacts needed one new column** — `paid_contacts` (0352),
  mirroring `paid_pages`/`paid_tokens` before it. Pre-change rows
  start at `paid_contacts = 0`: every contact accrued under the token
  and page eras counts as unpaid — the conservative direction, same
  as 0351. `paid_pages`, `paid_tokens`, `pages_settled`,
  `tokens_settled`, and `est_tokens` remain in the schema as history;
  none is priced or written by the charge path anymore.

## Test results — 15/15 pass (`npm test`, node:test, no network)

New / reshaped for contact semantics:
- **Basic search is charged:** a crawler's first contact
  (`GET /?s=post+quantum+security`) is served and accrues $10; its
  next contact 402s for exactly **`"10000000"`**, with
  `x-tollbooth-unpaid-contacts: 1` / `x-tollbooth-chargeable-contacts: 1`
  and the full x402 shape asserted.
- **Search crawlers are machines:** OAI-SearchBot, PerplexityBot and
  Googlebot each meter one contact, kind `"search"`, under their own
  identities (meter-only env).
- **No exempt paths for machines:** GPTBot with a pre-seeded debt is
  402ed on `/armor/latest.json`, `/api/booking`, `/download/kingmaker`,
  `/admin/crm`, an asset path, `/robots.txt` and `/sitemap.xml`; in
  meter-only mode a machine's contacts on `/armor/latest.json`,
  `/api/booking` and an asset path all meter (3 contacts).
- **Humans keep the old freedom:** browser fetches of those same
  formerly guarded paths are served, unmetered, never 402ed.
- **Any method counts:** a HEAD probe and a POST from GPTBot meter as
  2 contacts.
- **Multi-contact math:** 5 contacts accrued in meter-only mode price
  at exactly **`"50000000"`** (5 × $10.00) once a payee is set.
- **Allowance in contacts:** 3 accrued with `TOLLBOOTH_FREE_CONTACTS=2`
  → 4th contact 402s for exactly 1 contact (`"10000000"`).
- **Settle flow:** 1 contact accrued → 402 → valid X-PAYMENT settles →
  `paid_contacts = 1`, payment row `contacts_settled = 1`,
  `amount_atomic = "10000000"`, content served.

Unchanged and still passing: human free pass, GPTBot metering record
(requests/bytes/est. tokens), rejected payment stays gated and marks
nothing paid, meter-only accrual, payee-unset-with-debt served +
metered (50 → 51 contacts, no 402), both Web Bot Auth tests.

## Entanglement — reported plainly

- **The search-crawler free lane is closed — this reverses a standing
  policy.** The original build deliberately let search/AI-input
  crawlers ride free because they feed AI-search ranking for
  ronininc.org. The owner's 19:25 correction ("even crawlers taking a
  basic search are getting charged") targets exactly that lane, so it
  is now metered like every other machine. Kind `"search"` is
  preserved in the books, so the owner can see — and if he chooses,
  later exempt by kind — who the search crawlers are. Flagging it
  because it is the one behavior change with a real cost side:
  charging Googlebot $10/contact will, at deploy, trade crawl access
  for revenue unless the owner grants that kind free contacts.
- **Deploy wiring must change with this code.** The page-era
  integration ran the Worker first only on content-path globs. Under
  contact semantics the tollbooth must wrap **all** routes or machine
  contacts on APIs, assets, and the Armor feed never reach it. The
  hook point in BUILD-REPORT.md describes the old globs; the receipt
  for the deploy step needs the all-routes version.
- **One new migration was unavoidable** (0352, additive-only) — same
  reason as 0351: settled contacts cannot be derived from anything
  stored. Deploys must now apply 0350, 0351 **and** 0352.
- **BUILD-REPORT.md and PRICE-CHANGE-RECEIPT.md are historical** —
  their scope-guard, gated-path, free-lane, page-unit and $3 sections
  are superseded by this receipt. Left as-is as the build record.
- **Diagnostic header names changed again** (`-pages` → `-contacts`).
  Nothing in this workspace consumed either name.
- **Nothing else entangled.** Identity, Web Bot Auth, the facilitator
  flow, and meter-only mode are the same logic with the unit, scope,
  and price swapped.

## Not done (by instruction / by design)

- No deploy, no push, no other repo touched.
- `TOLLBOOTH_PAYEE` is still unset — collection starts only when the
  owner supplies a fresh Base/EVM address and the worker is deployed
  at his seat.
