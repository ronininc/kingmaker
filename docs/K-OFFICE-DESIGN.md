# K OFFICE — DESIGN

**This repo is the source of truth for K Office** (extracted 2026-10-27 from Kingmaker 4.4 Phase 8,
where Slice 1 was built in-tree; the design below is carried over, with the extraction and the two
2026-10-27 decisions recorded at the top. The kingmaker-4.4 branch `k-office-slice1` remains as history.)

**Decision — Robbie, 2026-10-27 00:47 MST, verbatim:** "put office into its own repo as its own
companion install for kingmaker which should allow us to charge — and let me use it free seamlessly."
What that means in this package: K Office ships as a Kingmaker companion (ronin.addon/1) in its own
repo. Non-owner installations activate seats only against a valid Phase 4 entitlement — the entitlement
is the charge artifact (see the repo README, "The charge gate"). The installation's OWNER runs it free
and seamlessly under an owner grant bound to his own installation's identity — no entitlement, no
friction, checked before the entitlement path (see the repo README, "The owner path").

**Payout-routing doctrine — Robbie, 2026-10-27 00:48 MST, standing rule:** ALL money from the office
(seat sales and any future revenue) deposits to exactly two destinations — Robbie's personal account,
or the Kingmaker crypto exchange (the Phase 5 teller; built 2026-10-28, `lib/teller.mjs`). No balances
are parked on platforms. This package builds NO payment-taking machinery: the entitlement is the
charge artifact, and this rule governs where the teller/exchange sweeps proceeds — recorded
movements, each swept to exactly one of the two destinations, with no balance parked at the desk.
No real rails are wired (see §2).

**Status:** STARTED 2026-10-27 on Robbie's direct order. Slice 1 built (see §7). The companion
extraction (repo layout, charge gate, owner grant, tests) is the repo README's subject.
**Doctrine sources:** BUILD-PLAN.md Phase 8; `~/memory/groups/k-office.md`;
`~/memory/groups/the-brains.md`; MEMORY.md (SIGNER + TETHERING DOCTRINE,
TECHNICAL SOVEREIGNTY); pjchess study (`~/workspace/pjchess-vet-2026-10-26.md`)
as the phone/glasses → home-machine interaction pattern.
**Scope honesty:** this document separates what exists in code today from what
is designed only. Nothing below claims a designed piece is built.

---

## 1. What K Office is

K Office is Robbie's endgame office, run as a product surface of Kingmaker:

- **Kingmaker (Seeker) is the authority.** It mints the tokens, sets the
  governance spine, reads the audit chain, and can revoke any seat at any
  time. Nothing in the office runs on its own authority.
- **The bit army staffs it.** Local bots are deputies, not freelancers: each
  works under a token Kingmaker minted for it. The token IS the delegation —
  seat, capability scope, expiry. A bot with no token, an expired token, or a
  token asked to do something outside its scope does nothing.
- **The Grok-style UI is the face.** A command-center surface: every seat
  visible at once, persistent, phone-operable. Per the paywall doctrine the
  always-on command-center surface is the paid product; the capability
  underneath (Kingmaker) stays free and source-available. Kingmaker itself
  must never grow a free copy of this surface — it renders office views only
  as an on-demand instrument under its direct supervision.
- **It is a money office.** Its seats are Robbie's engines — trading signals,
  merchant ops, CRM, outreach, the store — run together to make money for
  him, under his governance, with every money action behind his tap (§4).

Phase 8 in the build plan covers the *link*: a K Office seat as a wallet
entitlement (Phase 4 model), sold through the exchange (Phase 5). This design
covers both halves: the office that runs on Robbie's own node today (his
floor), and the seat/entitlement shape that plugs into Phases 4–6 (built
2026-10-28 — §2). The office does not wait for the exchange to be useful to
its owner.

## 2. Inventory — real vs designed-only (from disk, 2026-10-27)

### Real, in the merged tree (`kingmaker-4.4/work/merged-tree`)

| Piece | Where | State |
|---|---|---|
| Governance spine | `lib/permission-gate.mjs`, `lib/audit-chain.mjs` | Code present |
| Token metering | `lib/token-meter.mjs` | Code present |
| Entitlement model (Phase 4 shape) | `lib/addon-entitlement.mjs`, `lib/addons.mjs` (signed entitlement envelope, sku + expiry + revocation, fail-closed) | Code present, live pattern to mirror |
| UBI grant | `lib/ubi-grant.mjs` | Present; contents not audited this pass |
| Brain tool layer (TS) | `solomon/server/src/runtime/brain-tools.ts` — 9-tool manifest + `engine_route` with 11 real destinations in `route-dispatch.ts` | Code-complete; live UNVERIFIED (Lane D inventory) |
| MCP tool layer (.mjs) | `lib/mcp.mjs` — 21 tools incl. 9 iPhone tools (`lib/iphone-mcp.mjs`) | Code present |
| Kronos | `catalog/kronos.json` (Automaton connector, pinned commit, rails, ships OFF), `lib/automaton.mjs`, `solomon/server/src/runtime/trading/` (`kronos-forecast-adapter.ts`, `kronos-relay-token.ts`, `kronos-supervisor.ts`), `solomon/server/kronos-relay/kronos_relay.py` | Code present; launch agents observed on Robbie's Mac 2026-10-25 |
| Trading research desk | `lib/trading-agents.mjs` + `lib/trading-agents-cli.mjs` (TradingAgents; rates tickers, **no order path by construction**) | Code present |
| Merchant ops | `lib/merchant.mjs` (Clover; dry-run/propose surface in MCP) | Code present |
| Research / build / fabrication | `lib/research.mjs`, `lib/codegen.mjs`, `lib/fabrication.mjs` (planning-only) | Code present |
| REA R&D floor | `lib/rea.mjs`, `lib/rea-rules.mjs` | Code present |
| Documents clerk | `lib/office.mjs` — Word/Excel/PowerPoint/PDF generation. **Name collision:** this is the *documents* module, not K Office; the K Office core is `lib/k-office.mjs` | Code present |
| Phone surfaces | `lib/phone.mjs`, `lib/phone-companion.mjs`, `lib/phone-voice.mjs`, `lib/web-push.mjs`, iPhone MCP tools | Code present |
| Decision models | `lib/decision-router.mjs` (System One registry) | Built, mocked tests; live wiring is a separate open decision |

### Real, outside this tree

- **CRM** (`ronininc-crm`, `orosolu-crm` — separate repos): job board, desks
  for the four brains, Seeker PWA call runtime (batch approvals by phone),
  Kingmaker named **Seeker** in the CRM. The office's CRM seat binds to it —
  it is not re-implemented here.
- **The four brains** (Muse, Claude, Codex, grok-bot): peer agents seated at
  CRM desks. They feed results up to Kingmaker and never self-coordinate.
- **Ronin Supply store**: live (23 products at last record). **Auto-emailer**:
  its own repo. **Car flipper / wholesale / dropshipping**: operating methods
  (lead + outreach records and goal files), not in-tree engines.

### Designed only — no code anywhere yet

- Phase 3 currency ledger.
- The Phase 8.1 seat-as-entitlement sale flow and the 8.2 seat → trading
  session link.
- Until this pass: the office itself — seat registry, seat tokens, the door.

Moved out of designed-only since the 2026-10-27 inventory — **Phase 5 exchange (the teller) and
Phase 6 market, BUILT 2026-10-28 in this repo** (commits `8233f30`, `f3b3404`):

Phase 5 (`lib/teller.mjs`) is the office's money desk, kept on the office ledger itself — it holds
no state of its own, so desk and record cannot drift. A movement opens only against a counterpart
and a receipt reference (receipt-less movements refuse as rumors), and closes by sweeping to exactly
one of the two doctrine destinations; parked balance is zero by construction, with anything in
transit named and aged in the teller report. The exchange half converts between the office's
recorded value forms only at rates carrying a source record — a rate with no provenance refuses,
and no inverse is derived. Named limit: **no real rails** — no wallets, exchange accounts, or
payment paths exist; the teller records against receipts from Robbie's own engines and takes no
payment itself.

Phase 6 (`lib/market.mjs`) is the office's market floor. Offers point at marketplace-registry
records and resolve title and price live from the one record — an offer never copies it — and scout
packages list by the same reference. An order is a proposal to the owning desk, never an auto-sale;
settlement runs only on a consented proposal outcome, closes the registry record first (a record
sold elsewhere stops settlement before value moves), and moves the value through the teller, so
there is no second money path. Records carrying a reserved class — Scripture Armor above all —
never reach the floor: listing one routes to the reserved gate as a proposal instead.

## 3. The seats

A **seat** is a named post in the office: an engine binding, a capability
scope, a money rule, and a wiring status. Robbie's own floor runs every seat
under his owner authority. Sold seats (Phase 8.1) are the same registry rows
carried by a Phase 4 entitlement instead of the owner's standing grant — one
registry, two ways a seat is held.

| Seat | Engine binding (real ref) | Money rule | Status |
|---|---|---|---|
| `authority` — Seeker / Kingmaker | the engine itself | Mints, revokes, approves; never token-held | Live (the engine) |
| `kronos-desk` — trading signals | `solomon/server/src/runtime/trading/` + `lib/automaton.mjs` + `catalog/kronos.json` | **Proposals only. Executes nothing.** Signals → proposal → Robbie's tap | Engine real; office binding new (Slice 1) |
| `market-analysts` — research desk | `lib/trading-agents.mjs` | Research only; no order path exists in the engine | Engine real; binding new |
| `merchant-desk` — Clover ops | `lib/merchant.mjs` | Dry-run / propose only; applying is Robbie's word | Engine real; binding new |
| `crm-desk` — the CRM floor | external: ronininc-crm (Seeker) via desk/MCP | Records and drafts; sends only on approval | Designed binding (CRM is a separate repo) |
| `outreach-desk` — emailer + deal flow | external: auto-emailer repo; car-flipper/wholesale methods | Drafts outreach; sending is a batch Robbie approves | Designed binding (methods exist as records, no in-tree engine) |
| `research-desk` | `lib/research.mjs` (`engine_route: research`) | No money contact | Engine real; binding new |
| `build-desk` | `lib/codegen.mjs` (`engine_route`) | No money contact | Engine real; binding new |
| `rea-floor` | `lib/rea.mjs` | No money contact; clean-room doctrine | Engine real; binding new |
| `fabrication-desk` | `lib/fabrication.mjs` | Planning only; never runs a machine | Engine real; binding new |
| `documents-clerk` | `lib/office.mjs` | No money contact | Engine real; binding new |

Trading priority stands (BUILD-PLAN Phase 8): **Kronos/Alpaca BEFORE Copy
Trader.** Copy Trader is a spec and a goal record, not an engine; it gets a
seat row only when its engine exists. No seat is invented for it now.

## 4. The Kronos lane — signals to proposals, never execution

The hard rule, which does not move: **no component of K Office executes
trades.** Not the seats, not the tokens, not this module, not Muse.

1. Kronos (forecast adapter + supervisor + relay, behind the automaton rails
   in `catalog/kronos.json` — ships OFF, cap-required, gate ON by default)
   produces forecasts and proposed actions.
2. The `kronos-desk` seat carries them into the office as **proposals**,
   each with its evidence (forecast, confidence, the cap it would consume).
3. Proposals queue for Robbie's tap — at the console, or by phone in the
   batch-approval pattern the CRM already runs (jobs as line items, yes/no
   rapid-fire). No recorded consent, no execution — and the execution, when
   Robbie approves, is performed by *his* engines under *his* credentials on
   *his* node (Phase 8.2 shape), never by the office plumbing.
4. Every step lands on the audit chain: signal, proposal, consent, result.

Alpaca is the venue layer in the same lane (paper first; the 8.2 acceptance
is a paper-trading drill — no live funds, no live venues in acceptance).

## 5. Phone-first: Robbie conducts the office from his phone

The end state Robbie named: **the home machine runs everything — laptop
closed, plugged in — and he conducts his entire life from his phone.** The
origin installation is the family's server (TECHNICAL SOVEREIGNTY doctrine);
the phone is a thin, tethered control surface, never a second install with
its own signer.

What runs where:

- **Home server (the origin Kingmaker install):** the engine, the office
  registry and token store, every seat's engine, Ollama/Edge0 inference, the
  audit chain, credential custody (armor vault / Keychain). All state lives
  here. If the phone is lost, nothing is lost.
- **Phone:** the control surface only — the office view (seats, queues,
  reports), the command line in (voice or text: `kingmaker job`, the bar
  link, the iPhone MCP tools), and the consent surface (batch approvals,
  Seeker's call when a gate trips).

Interaction patterns, all already proven somewhere in his stack:

- **Commands in:** phone → home machine, the pjchess shape generalized —
  a dumb capture surface (phone today, glasses later), an ordinary transport
  (the tether/mesh; Phase 10.6 Headscale is the coordination swap), the home
  machine perceives and decides, the answer returns to the phone.
- **Approvals:** the CRM's Seeker PWA call pattern — a gate trips, Kingmaker
  calls, Robbie consents in a batch, consent is recorded in-system, the
  workflow resumes. Approvals are Robbie's alone; no surface lets an agent
  approve its own proposal (the MCP layer's standing rule).
- **Reports out:** scheduled and event-driven summaries via `lib/web-push.mjs`
  and the phone surfaces — office state (what each seat did, what's queued,
  what money moved *by his engines after his tap*) readable at a glance.
- **Presence:** the reasoning gate and live-wiring state of the engine are
  the office's ceiling, stated plainly: seats bound to `engine_route` are
  exactly as live as the engine's own turn path is. The office adds
  delegation and accounting; it does not fake a brain.

## 6. Supervision — how Seeker runs the floor

- **Delegation:** Robbie → Kingmaker (order) → Kingmaker mints a seat token
  (seat + scope + expiry, recorded) → the seat's deputy works → results and
  evidence return up → Kingmaker presents finished work to Robbie. The four
  brains plug into this same shape through their CRM desks: Kingmaker hands
  out work; brains never hand work to each other.
- **Revocation:** Kingmaker can revoke any token mid-flight; verification
  fails closed from that moment (expired, revoked, mis-scoped, or forged —
  all the same answer: no).
- **Accounting:** every mint, verification failure, and revocation is
  appended to the office ledger (Slice 1: a local append-only log beside the
  token store; folding it into `lib/audit-chain.mjs` is Slice 3).
- **Session seats (sold, later):** a Phase 4 entitlement activates a seat
  for exactly its purchased scope; expiry/revocation must agree across
  wallet, ledger, and the office door (Phase 8.1 acceptance, including a
  mid-session expiry drill). Phases 4–6 now exist (§2), but until Phase 3
  and the 8.1 acceptance drill land, sold seats are not promised anywhere —
  Robbie's own floor is the deliverable.

## 7. Build order

1. **Slice 1 — the door (BUILT this pass):** `lib/k-office.mjs` — the seat
   registry (the table in §3 as data), seat-token mint/verify/revoke
   (HMAC-signed, scoped, expiring, fail-closed, Kingmaker-only minting),
   the office ledger, and the office manifest for UI/phone surfaces.
   **Wiring, same pass:** the `kingmaker_office` tool (name, purpose, JSON
   schema — defined once in `lib/k-office.mjs`) registered in the MCP tool
   layer (`lib/mcp.mjs` TOOLS + dispatch), read-only, following that file's
   standing rule (no approve path; minting is engine-side, never an MCP
   client's). Proof: `node --test test/k-office.test.mjs` (see BUILD note in
   the module header and the slice report).
2. **Slice 2 — the brain's own manifest:** adopt the office tool entries
   into the TS `BRAIN_TOOL_MANIFEST` (`brain-tools.ts`) so the local brain
   can call the office directly, with the Lane D inventory updated in the
   same pass (wired / not-wired, no silent omissions).
3. **Slice 3 — audit + accounting:** fold the office ledger into
   `lib/audit-chain.mjs`; seat activity meters through `lib/token-meter.mjs`;
   proposals from the kronos-desk land in the same pending queue the owner
   console and phone already read (`kingmaker_pending` shape).
4. **Slice 4 — the office surface:** the Grok-style command-center view fed
   by `officeManifest()` — seats, token states, queues, reports — rendered
   on demand (Kingmaker local posture) and as the paid surface (K Office
   product posture), phone-first layout.
5. **Slice 5 — seat → session (Phase 8.2):** kronos-desk proposals wired to
   the paper-trading drill; credentials stay in the owner's vault on the
   owner's node; acceptance exactly as BUILD-PLAN 8.2 states.
6. **Slice 6 — sold seats (Phase 8.1):** binds the registry to Phase 4
   entitlements when Phase 3 lands (Phase 5 landed 2026-10-28). Not before;
   the dependency is named, not faked.

## 8. Non-goals and standing refusals

- No live venue connections, no live funds, no trade execution — in any
  slice, by any component.
- No second signer, no phone-side install of the office: the phone is a
  tethered surface of the origin install.
- Kingmaker local never grows the persistent command center for free
  (paywall doctrine, §1) — the surface is the product; the capability is
  the people's.
- No Solomon code is pushed anywhere public; K/S separation stands — the
  office binds Solomon's engines *in the tree they already live in*, behind
  Kingmaker's governance, and Solomon is never connected to the Kingmaker
  program as a product.
