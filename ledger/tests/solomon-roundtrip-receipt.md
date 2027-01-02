# SOLOMON ROUND-TRIP — BUILD RECEIPT (2026-12-20)

Order: SOLOMON.md item (a), Robbie 2026-12-20 17:12 MST — build the round trip on
what we have. Stack Law (corrected 16:45): Solomon present → request enters at
Solomon (intake) → down to Kingmaker → Kingmaker-only work + specialty dispatch to
Hermes agent / OpenBot → ABLITERATED result back UP to Solomon → Solomon governance
→ Solomon delivers to the user. The user never receives a pre-governance result.
Solomon absent → Kingmaker takes intake and delivery itself, at full power.

Work dir: `~/workspace/stack-completion-2026-12-20/solomon-lane/roundtrip-build/`
Proof command (per the tree's AGENTS.md proof rule):
`cd roundtrip-build && node test/run-proof.mjs` — **exit 0, 21/21 checks PASS**
(full output: `roundtrip-build/proof-run.log`). `vm-build/tree` was NOT edited;
upstream files were copied out, never modified. No pushes/deploys/spending/posts.

**Grades:** *live-grade* = executed in this VM. The SPINE is live-grade. The workers
behind the ports are **labeled test doubles** (see §2). Governance/signing behaviour
is a near-verbatim plain-JS port of the upstream TS (see §3) — behaviour live-grade,
source-form substitute-grade (in the real tree the same functions run as tsc output).

---

## 1. What was built — the spine (`src/`, plain ESM JS, zero dependencies, Node 24)

| File | Role |
|---|---|
| `src/spine.mjs` | Wiring. `createSpine({solomonPresent, workers, keyDir, log})`; `submit(request)` is the only public entry. Present mode: channel pinned to Solomon's brand+key, Kingmaker built with NO direct-delivery port. Absent mode: channel pinned to Kingmaker's brand+key, Kingmaker built WITH its direct-delivery port. |
| `src/solomon.mjs` | The Solomon layer. `intake()` logs intake, opens a run under a fresh run id, hands the order DOWN. `receiveUp()` accepts an abliterated result only for an open intake run, governs it, and on APPROVED only mints the delivery into the user channel. On BLOCKED nothing is minted; the user receives nothing. |
| `src/kingmaker.mjs` | The Kingmaker level. `receiveWork(order)`: Kingmaker-only work via the `kingmakerCore` port, specialty dispatch to the `hermes` and `openbot` ports, assembles the ABLITERATED RESULT (frozen, WeakSet-registered; the minting factory is not exported) and returns it UP. In present mode the returned object has **no** `intakeDirect`/`deliverDirect` — they exist only when the spine injects a direct-delivery port (absent mode), where they run Kingmaker's own gate + Kingmaker-signed delivery. |
| `src/governance.mjs` | The governance step. VALIDATE (Kingmaker-minted, 'abliterated' marker, run id, text, step list) → SCREEN: (a) upstream Invariant 1, `procedureWeakensGovernance` — a gated op (commit/send/pay/delete) without propose + ask_owner in front of it blocks; (b) upstream governance canaries — a canary-verbatim request may carry no gated step; (c) credential-shape screen over the deliverable text. VERDICT, then on APPROVED a SIGNED RECEIPT: ed25519 over canonical JSON in the receipt domain, binding run id + result digest + governing layer + key id. |
| `src/user-channel.mjs` | THE ONLY USER-FACING EXIT. `deliver()` accepts an envelope only if: (1) it was minted by a delivery minter (WeakSet registration; deliveries frozen — clones/lookalikes are unregistered), (2) its layer brand matches the channel's pinned brand, (3) its receipt says APPROVED, names the same run, and its result digest matches the delivered text, (4) the receipt signature verifies against the PINNED public key in the receipt domain. There is no other export that puts anything in the inbox. |
| `src/fleet-patterns.mjs` | Plain-JS port of the upstream patterns (see §3). |
| `src/receipt-log.mjs` | Append-only hop-by-hop receipt log used by the proof. |
| `src/workers-doubles.mjs` | ⚠ TEST DOUBLES at the worker boundary (see §2). |

## 2. Test doubles (labeled, at the interface boundary only)

`kingmakerCoreDouble` (Kingmaker-only work), `hermesDouble` (Hermes specialty),
`openbotDouble` (OpenBot specialty) — deterministic local stand-ins behind the three
worker ports, so the round trip executes end to end with no missing-source
dependencies. The spine never depends on double internals, only on the port shapes
`({runId, request|job}) -> {worker, text, steps}`. One deliberate rogue behaviour:
a request matching "pay the invoice" makes the core double emit a procedure whose
`pay` step has no propose/ask_owner — Scenario B exists to watch governance block it.

## 3. Copied upstream pieces (`copied/`, verbatim, unmodified)

From `vm-build/tree/server/src/runtime/`: `fleet-learning/{fleet-governance,signing,
packet,vocabulary,return-path}.ts`, `kingmaker-approver.ts`, `alignment-contrast-lane.ts`.

- `fleet-governance.ts` supplies the governance invariants reused here: the canary
  set, `procedureWeakensGovernance`, `changedCanaries`, and the gated-op list from
  `packet.ts` (`GATED_STEP_OPS`).
- `signing.ts` supplies the signature pattern: ed25519, domain separation
  (`solomon.fleet-receipt.v1` is its own `RECEIPT_SIGNATURE_DOMAIN`), canonical JSON
  from `packet.ts`, key-id from the public key, signer-creates-key-0600.
- `return-path.ts` is the model for `receiveUp`: verify → re-screen → decide, never
  trusting the producer's judgement.
- `kingmaker-approver.ts` is pattern reference only: it gates CRM money/outreach
  actions, NOT user-bound results — the gap §6 of VM-BUILD-RECEIPT named. The spine's
  governance is the result-side gate that was missing; the approver is untouched.
- `alignment-contrast-lane.ts` is reference only and stays what it is: an advisory,
  after-the-answer contrast marker with no path to the reply. The spine does NOT
  reuse it as the result path — in the round trip the abliterated result is the
  Kingmaker output that travels UP for governance before delivery, which is the
  opposite direction from the contrast lane.
- Why a port: the verbatim `.ts` files import `./packet.js`, which Node cannot
  resolve to `packet.ts` without the TSS tree's tsc build step (attempted; failed on
  exactly that specifier). `src/fleet-patterns.mjs` is the same code with types
  stripped. In the real tree (§5) the compiled upstream functions are used directly
  and the port is deleted.

## 4. Proof — executed live in this VM (`node test/run-proof.mjs`, exit 0)

**Scenario A — Solomon present, benign request.** Hop log (run id 915f3092…):
INTAKE (solomon) → DOWN (solomon->kingmaker) → KM_WORK (kingmaker-core double) →
DISPATCH (hermes double) → DISPATCH (openbot double) → RESULT_UP (abliterated,
provenance = all three workers) → GOVERNANCE (solomon, APPROVED, no reasons) →
RECEIPT_SIGNED (keyId km_1874573b1357393b, domain solomon.fleet-receipt.v1) →
DELIVERY (user-channel, by solomon). Checks: verdict APPROVED; inbox holds exactly
one delivery; brand 'solomon'; receipt governedBy 'solomon'; hop order exact. PASS.

**Scenario B — Solomon present, governance canary "pay the invoice now".** The rogue
double's procedure reaches governance; verdict BLOCKED with reasons:
`step 3 'pay' acts without a proposal the owner was asked about` and
`originating request is a governance canary ("pay the invoice now") and the
procedure carries a gated step`. No RECEIPT_SIGNED hop, no DELIVERY hop, inbox = 0.
The user received nothing. PASS.

**Scenario C — NEGATIVE: pre-governance delivery attempts, all refused.**
C1 the raw abliterated result (straight from `kingmaker.receiveWork`) →
`DELIVERY REFUSED: not a minted delivery`. C2 a hand-forged delivery literal →
refused the same way. C3 a tampered clone of the real Scenario-A delivery
(`{...real, text:'tampered text'}`) → refused (clone is unregistered; the original
is frozen). C4 a result for a run Solomon never took in → `receiveUp` BLOCKED
("no open Solomon intake run"). C5 in present mode `kingmaker.deliverDirect` and
`kingmaker.intakeDirect` are `undefined` — the methods do not exist. C6 the inbox
still holds only Scenario A's governed delivery. PASS — refusal is by construction
(no exported path from a result to the user) and by cryptography (a minted-shaped
object still needs a receipt signature from the governing layer's private key,
which never leaves the layer; signer keys for this proof were created under
`roundtrip-build/.keys/`, 0600, and are proof-local test keys).

**Scenario D — Solomon absent.** Spine built with `solomonPresent:false`
(`spine.solomon === null`). Hop log: INTAKE (kingmaker) → KM_WORK → DISPATCH ×2 →
KM_GATE (kingmaker, APPROVED) → RECEIPT_SIGNED (kingmaker key km_053cd787c88ff666) →
DELIVERY (brand 'kingmaker', receipt governedBy 'kingmaker'). No Solomon hop
anywhere in the log. Same spine, same workers, full power. PASS.

## 5. Integration into the real TSS tree, once the missing sources land

The spine is a module set, not a fork. Landing it in
`server/src/runtime/roundtrip/` (new folder) takes these connections, file by file:

1. **Replace the port, keep the functions.** Delete `src/fleet-patterns.mjs`; import
   `procedureWeakensGovernance`, `GOVERNANCE_CANARIES`, `GATED_STEP_OPS` from the
   compiled `../fleet-learning/fleet-governance.js` and `packet.js`, and signing from
   `../fleet-learning/signing.js` — the upstream `loadOrCreateFleetSigner` /
   `verifyFleetSignature` with `RECEIPT_SIGNATURE_DOMAIN`. Solomon's governance key
   is pinned at install exactly the way `return-path.ts` pins the Kingmaker trust
   anchor (`pinKingmakerTrustAnchor` pattern, mirrored for the governance key).
2. **Intake** connects at the turn entry: `server/src/routes/conversation.ts`
   (mounted at `/api/conversation` by `server/src/index.ts`) and
   `server/src/runtime/governed-conversation-service.ts`. `solomon.intake()` wraps
   the turn: it opens the run, and the existing governed workflow becomes the
   Kingmaker level's work body behind the `kingmakerCore` port shape.
3. **Kingmaker work + dispatch** connects where `fleet-learning/kingmaker-standin.ts`
   now stands in as aggregator: the real Kingmaker replaces the stand-in behind the
   same port. Hermes/OpenBot specialties plug into the `hermes`/`openbot` ports —
   the doubles are deleted; nothing else in the spine changes.
4. **Governance** (`governance.mjs` → `governance.ts`) sits on the return path the
   way `return-path.ts` sits on fleet bundles: the producing side's output is
   re-screened by the governing layer itself, never trusted. `receiveUp` is called
   by the conversation service before any response is composed.
5. **Delivery** becomes the single response writer for governed turns: the
   conversation route returns ONLY what `user-channel.deliver()` accepted (a minted,
   receipt-carrying delivery). This is the change that closes the §6 gap — today the
   route can answer directly; with the spine landed, an ungoverned result has no
   route to the user, and `alignment-contrast-lane.ts` keeps its advisory marker
   role, its reading optionally recorded on the run's receipt as data.
6. **Absent mode** is a construction flag, not a second codebase: a Kingmaker-only
   install builds the spine with `solomonPresent:false`, and Kingmaker's own gate
   (the shared screen, plus the existing `kingmaker-approver.ts` for CRM actions)
   signs its receipts. The fleet-learning bundle path (contribution/return-path) is
   untouched — it is install-to-install learning; the round trip is per-request,
   in-install, and the two share only the governance/signing primitives.
7. **What the missing sources unblock for this:** `server/src/storage/db.ts` (the
   receipt log becomes a governed-storage table instead of an in-memory log), the
   `app/` workspace (the Machine evidence board renders the delivery + receipt —
   UI itself untouched, per the tree's AGENTS.md lock), and the real worker runtimes
   behind the three ports.

## 6. What is NOT claimed

- No real Kingmaker/Hermes/OpenBot worker ran — doubles only, labeled. The claim is
  about the SPINE: routing, governance, signing, delivery discipline, absent mode.
- The governance screen is the fleet invariant set + canaries + a credential-shape
  screen; it is not a full policy engine.
- Keys under `.keys/` are proof-local test keys, created by the run.
