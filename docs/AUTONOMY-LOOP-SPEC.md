# AUTONOMY LOOP — SPEC

**Rulings — Robbie, 2026-10-28 22:06 MST, verbatim in substance:**

1. "I honestly shouldn't even be interacting with it" — Robbie does not operate
   the CRM or the surfaces. The office works; he doesn't sit in it.
2. The K Office bots call HIM over the LAN with the approvals they need or the
   instructions they need — the office reaches out, not the other way around.
3. "My company needs to be autonomous and working for me, not stuck at
   permission gates."

**What this spec is:** the loop that makes those three sentences true on top of
what K Office already is — local pipeline daemons on local file pipelines, each
working under a seat token Kingmaker minted (see K-OFFICE-DESIGN.md). This spec
separates what exists in code today from what is designed here. Nothing below
claims a designed piece is built; §5 names the gaps plainly.

**The bots are not cloud agents.** A bot in this office is a local pipeline
daemon: it reads its stage's files, does its stage's work, writes its stage's
output files, and the next daemon in the pipeline picks them up. Operational
data and conclusions stay local. No daemon holds authority of its own — every
daemon works under a seat token, and the token is the delegation.

---

## 1. Standing authority — the default is RUN

A daemon holding a valid seat token executes its pipeline end-to-end **without
asking**. The token — seat, capability scope, expiry, minted by Kingmaker
alone, revocable at any moment, every mint and refusal on the office ledger —
**is the permission**. It is granted once, when Kingmaker seats the daemon.
It is never re-asked per step, per file, per action inside the token's scope.

- **Scope is the whole contract.** Inside the token's scope, the daemon runs.
  Outside it, the token verifies as nothing (expired, revoked, mis-scoped, or
  forged — all the same answer: no). A daemon that needs more scope doesn't
  improvise; it escalates (§3) or parks the item (§3, step 5).
- **Revocation is the brake, not a gate.** Kingmaker can revoke any token
  mid-flight and the daemon stops from that moment. Autonomy runs under a
  brake Robbie's authority holds — it does not run under a turnstile.
- **One representation.** Every item, setting, and record the office touches
  has exactly ONE representation (Robbie's rule, 2026-10-28) — one file, one
  registry row, one ledger. Daemons read the shared representation. No daemon
  keeps a private copy of a setting or a list "of its own"; a pipeline stage
  that needs a value reads the one place it lives. Duplicated state is how
  pipelines drift apart; this office does not drift.
- **The charge gate is not a permission gate.** The entitlement / owner-grant
  gate (README, "The charge gate") resolves once — at companion start and at
  every seat mint — whether seats may be seated at all on an installation.
  It says nothing per step. Standing authority begins where the mint ends.
- **Money engines keep their own rule.** Standing authority does not mint
  execution power that does not exist: no seat holds a `*:execute` capability
  and minting one throws. Kronos stays proposals-only (§2) — not because a
  gate stops the daemon each time, but because execution was never in its
  token. The loop below is how its proposals reach Robbie.

## 2. The reserved set — the only things that escalate

Everything **not** on this list runs autonomously. This list is drawn strictly
from Robbie's standing rulings; it is **Robbie's list** — he strikes from it or
adds to it, and the list itself lives in exactly one representation that every
daemon reads (per §1) so no daemon carries its own copy of what is reserved.

| Reserved item | Standing ruling it comes from |
|---|---|
| Money moving out — payouts, purchases, any spend leaving his accounts | Payout doctrine (2026-10-27); Kronos lane — proposals only, execution is Robbie's engines under his credentials after his consent, never the office plumbing |
| Key lifecycle and signing operations — minting, rotating, re-pinning keys; signing a release or a package | Signer doctrine: one installation, one signer; key operations are Robbie's tap, every time |
| Public publishing — anything posted, shipped, or released under his name or Hoid's | Show-first: public material is presented to Robbie before it goes out |
| Denylist-class decisions — admitting, refusing, or flagging a person where his denylist doctrine applies | Denylist doctrine: payment never overrides the list; refusals give no reason |
| Irreversible or destructive acts — deletions that cannot be undone, wiping state, acts with no rollback | Repair contract / standing care: what cannot be undone is decided by the owner, not the floor |

A reserved item does not make a daemon stop and wait at a gate. It makes the
daemon **write a proposal and keep working** (§3). The reserved set routes
decisions; it does not park pipelines.

## 3. The escalation loop — Seeker calls him

When a daemon's pipeline reaches a reserved item:

1. **Proposal.** The daemon writes the item to the office ledger as a proposal:
   what it is, which reserved class it falls in, the evidence behind it
   (following the Kronos proposal shape: the action, its evidence, what it
   would consume), and which pipeline stage is waiting on it. The proposal is
   the one representation of the pending decision — the call, the surface, and
   the daemon all read the same record.
2. **The call.** Seeker calls Robbie **over the LAN** — voice, on his tethered
   devices, per his vocal-consent pattern (2026-10-11). The call presents the
   pending items: each one spoken plainly, what it is and what it needs.
   Batching follows the pattern the CRM floor already runs — items as line
   items, answered rapid-fire — so one call clears the queue instead of one
   call per item.
3. **His word.** Robbie consents, denies, defers, or gives an instruction —
   out loud. His spoken word is the decision; no surface, agent, or daemon can
   consent in his place (the standing rule: no agent approves its own
   proposal).
4. **Write-back.** The spoken outcome is written back to the ledger against
   the proposal — consented, denied, deferred, or instructed, with the time —
   and folds into the audit chain with the rest of the office record (Slice 3
   fold-in; until it lands, the office ledger is the record).
5. **Resume or park — the item, never the floor.** On consent, the waiting
   stage proceeds (for money: execution is performed by Robbie's engines
   under his credentials, per the Kronos lane — the daemon carries the
   consent, it does not become the spender). On denial, the item closes. On
   deferral — or if Robbie is unreachable — **that item parks and the daemon
   continues every other stage of its pipeline.** A pending approval blocks
   one item. It never blocks the floor.
6. **Re-call.** Deferred items re-call every 3 hours until resolved (his
   existing pattern). Parked items stay on the ledger, visible in the office
   manifest, until their call resolves them.

## 4. Instruction calls — when no rule covers it

The same channel, the other direction of need: a daemon whose pipeline hits a
case **no standing rule covers** — not reserved, not clearly inside its scope —
calls and asks for instruction instead of guessing.

- The daemon presents the case the same way as a proposal (ledgered first,
  then the call), states what it ran into and what it needs to know.
- Robbie's answer is given on the call and written back, and the item
  proceeds under it.
- **The answer becomes a candidate standing rule**, recorded in the one place
  standing rules live (the same single representation the reserved set reads
  from, §2). Once recorded, the same case is covered: the daemon handles it
  under standing authority next time and never asks twice. A candidate rule
  holds until Robbie strikes it — striking a rule is itself a reserved-class
  act only if the rule touches a reserved class; ordinary rules are his to
  edit whenever he reads the record.

The measure of this section: the office's questions to Robbie should get
rarer over time, because every answer is kept.

## 5. Gap list and build order

### What already exists (verified from this repo and the CRM captures)

- **Slice 1 — the door** (this repo, tested 18/18): the seat registry (11
  seats with engine bindings and money rules), seat tokens (HMAC, scoped,
  expiring, revocable, Kingmaker-only minting), the append-only office ledger
  (`office-ledger.jsonl`: mint / revoke / verify-refused), the office
  manifest, and the `kingmaker_office` tool wired into the companion registry
  and handed to the host at load.
- **The gate that is not a permission gate:** owner grant / Phase 4
  entitlement resolution at companion start and every seat mint (this repo).
- **The Kronos proposal shape** (design §4): signal → proposal with evidence →
  queue for Robbie's tap. The proposal half of the loop exists as a pattern;
  the queue it lands in (Slice 3's pending-queue fold-in) is designed, not
  built.
- **CRM call machinery — named in the captures of ronininc-crm @ df0ca3d,
  contents NOT read, so internals are NOT ESTABLISHED here:** routes
  `/api/seeker/call-transport/` → `handleSeekerCallTransport` and
  `/api/owner-call/` → `handleOwnerCallTransport`, `ownerCallCron`, exported
  from `worker/seeker-pwa-call-runtime.ts` and `worker/owner-call.ts`;
  sibling modules `worker/seeker-call-escalation.ts`,
  `worker/seeker-alerts.ts`, `worker/seeker-spoken-receipt-writer.ts`,
  `worker/seeker-seat.ts`; Call Manager modules
  (`call-manager-relay.ts`, `call-manager-audio-transfer.ts`,
  `call-manager-commitments.ts`, `call-manager-synthesis-router.ts`,
  `call-speaker-registration.ts`) with route
  `/api/call-manager/speaker/evidence`; Seeker dock routes
  `/api/seeker/dock|undock|status`. The design doc names the pattern these
  serve: the Seeker PWA call runtime — batch approvals by phone, consent
  recorded in-system, the workflow resumes. Whether that cloud Worker
  machinery can carry the office's LAN call, or only stands as its reference
  pattern, is **NOT ESTABLISHED** from the captures.

### What is missing (named, not faked)

1. **Daemons that run.** No seat has executed a real job yet. Slice 1 built
   the door — registry, tokens, ledger, tool — but there is no pipeline
   daemon runner: nothing yet takes a seat token, works a file pipeline
   stage end-to-end, and writes results back. Until this exists, there is
   nothing to escalate *from*.
2. **Proposal records in the office ledger.** The ledger records mint /
   revoke / verify-refused today. Reserved-item proposals (§3 step 1),
   spoken outcomes (§3 step 4), instruction cases and their answers (§4)
   are new ledger event classes that do not exist yet — and the ledger's
   fold-in to `lib/audit-chain.mjs` (design Slice 3) is designed-only.
3. **The standing-rule record.** One representation for the reserved set and
   accumulated instruction answers (§2, §4) — a file the daemons read and
   the loop appends candidate rules to. Does not exist yet.
4. **The proposal→call bridge.** Nothing connects a ledgered proposal to a
   call: no component watches the proposal queue, assembles a batch, and
   asks Seeker to place the call. The escalation half of the loop is
   unbuilt end to end.
5. **The LAN call client (office side).** The office has no call client of
   its own. The CRM's call transport lives in the CRM's cloud worker;
   the office — local, on the origin installation, phone tethered over the
   LAN — needs its own client that presents items by voice, takes the
   spoken answer, and hands it to the bridge for write-back. Whether it
   reuses the CRM transport or speaks to the phone surfaces already in the
   tree is a build decision this spec deliberately does not fake an answer
   to: the CRM modules' internals are NOT ESTABLISHED from the captures.
6. **Re-call scheduling.** The 3-hour deferred re-call (§3 step 6) needs a
   timer on the office side. `ownerCallCron` exists by name in the CRM
   captures; an office-side equivalent does not exist.

### Build order

1. **Daemon runner** (gap 1) — one seat, one real file pipeline, end-to-end
   under a seat token: token verify → stage work → results + ledger record.
   The office's first real job.
2. **Ledger proposals + standing-rule record** (gaps 2, 3) — proposal and
   outcome event classes; the single representation for reserved set +
   standing rules, seeded with §2 exactly as ruled.
3. **Audit fold-in** (design Slice 3) — office ledger into the audit chain,
   so proposals, consents, and executions read as one chain before calls
   start landing on it.
4. **The bridge** (gap 4) — proposal queue → batch assembly → call request,
   with park-and-continue semantics: a queued proposal never stalls its
   daemon.
5. **The LAN call client** (gaps 5, 6) — Seeker places the call over the LAN,
   presents the batch, records consent/denial/instruction, writes back;
   deferred items re-call on the 3-hour timer. Acceptance: a reserved item
   raised by a running daemon reaches Robbie by voice, his spoken answer
   resumes or parks exactly that item, and the floor never stopped.
6. **Instruction calls** (§4) — the same bridge and client, the daemon as
   asker; answers land as candidate standing rules. Acceptance: the same
   case, raised twice, is asked once.

Slices 2–4 of the existing build order (brain manifest adoption, the office
surface) are unchanged by this spec; this loop is the office's reason to
exist, and its build order runs alongside them — the surface, when it comes,
renders this loop's ledger like it renders everything else: as a view of the
one representation, never a second copy of it.

## Addendum — the daily money call (Robbie, 2026-10-28 22:15 MST)

"i mean why isnt kingmaker out here looking for open source tools to put in my discord for paid services under his banner yet? k office should be calling me evefy day asking for permission to turn something into money"

The escalation channel is not defense-only. Once a day, Seeker calls the owner with the office's MONEY PROPOSALS batched, line-item style, same as the reserved-set call: each item is what a daemon found, what it would be turned into (a packaged paid service, a funnel target batch, a gig listing, a lead package), and what it needs — usually just his yes. Approved items execute under standing authority; denied items are recorded so they are not re-proposed. This is the reserved set used for offense: money decisions stay his, but they arrive as a daily call he answers out loud, never as a queue he must visit. Volume doctrine (his words): "its a volume game and you arent shooting enough shots" — the office's job is to keep the proposal pipeline full.

## Addendum 2 — the only interrupt is a buy (Robbie, 2026-10-28 22:21 MST)

"i only want to be bothered when theres moiney and then once the system is working i wont even need to do that" / "yup on the metric of when they buy i get a call and fufill the order"

The interruption metric is the PURCHASE EVENT, and his involvement tapers as the system proves itself:
- Phase A (build-out): the daily money call carries proposals — permission to turn things into money (Addendum 1).
- Phase B (the system is selling): no proposals, no status, no activity interrupts. The ONLY call is a buy: someone purchased → Seeker calls → the owner fulfills the order (crafted / made-to-order / high-touch fulfillment is his hand in this phase).
- Phase C (proven, working): fulfillment automates end-to-end and even the buy call retires — receipts accumulate silently and he reviews when he chooses. "Once the system is working i wont even need to do that."
Rule: nothing that is not money ever interrupts him; money interrupts only until the system has earned silence.
