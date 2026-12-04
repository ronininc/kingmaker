# THE BLOCKCHAIN BUILD PIPELINE — Ronin / Kingmaker Ecosystem

**What this is:** the staged pipeline that PRODUCES Robbie's blockchain — the K-Bucks
currency ledger and the settlement chain under the Kingmaker ecosystem (4.4 Phases
3–6). It is not the chain. The chain is what comes out the far end of this pipeline,
one frozen, proven stage at a time.

**Ordered by Robbie, 2026-10-27** — his correction on the record: "The pipeline not
the actual fucking thing — I want you to write the pipeline for the blockchain."

**Controlling sources (read before building anything):**
- `~/workspace/kingmaker-4.4/BUILD-PLAN.md` — Phases 0–10; Phase 3 is the long pole.
- K-Bucks doctrine — Robbie, 2026-10-18/19 (`~/memory/2026-10-19.md`, `~/MEMORY.md`).
- Shadow-economy refinement — Robbie, 2026-10-25 (`~/memory/2026-10-25.md`).

---

## 0. Doctrine invariants (no stage may violate these)

1. **Proof-of-impact minting ONLY.** New units mint only when a program's real-world
   effect is verified on the audit chain (revenue in, jobs completed, problems
   solved). No speculation, no insider allocation, no hype premium. There is no
   mint function callable without a verified effect-receipt reference — in code,
   not just in policy text.
2. **The oracle is the house governance stack:** deterministic rules,
   receipts-not-claims, the audit chain as record, and **Robbie's tap as final
   attestation** for each issuance class.
3. **UBI floor.** Every opted-in Kingmaker install pre-loads K-Bucks (seed capital
   for the paid platforms). One download = one identity = one grant, enforced by
   the installer-hash identity layer. Fully offline = no participation.
4. **K-Bucks are a capability-gating flow metric, not a store of value.** The number
   is a score the machine reads to decide what an identity may access. No fixed
   peg; value is negotiated per trade and the ledger records what was agreed —
   negotiation history becomes emergent price discovery.
5. **Creators own what they build.** No platform cut, no listing authority, no
   takedown switch, no center to buy.
6. **The exchange never takes custody.** It is the market's TELLER: matching +
   recording, atomic settlement on the ledger, runnable by any node. Backing =
   **Solomon** (the white-hat product), made mechanical at Stage 5 — redemption
   floor (Ronin-controlled services first) + structurally auditable supply.
7. **Kingmaker = protected, never hidden. Ronin proprietary = hidden with armor.**
   Open-source code is never wrapped.
8. **Yin-yang:** Solomon code never enters the Kingmaker build. The only bridges
   are Scripture Armor and trickle-down skills. Solomon-side effect receipts are
   minting *evidence* (Stage 3) — evidence crosses, code does not.

## 0.1 Pipeline discipline (how every stage runs)

- **Handoff nodes, not zone defense.** Each stage is one specialized node: it takes
  the previous stage's frozen output, does its one job, and hands off a frozen,
  verified artifact. No stage reaches around another.
- **Assemble → freeze → test the assembled unit ONCE.** No proof rounds on loose
  pieces or on a tree still being edited. A flaky result is RED for the gate,
  never chased with re-runs hoping for green.
- **Tool-wiring doctrine.** A component is not done when it works standalone — it
  is done when it is registered with the calling layer (the Kingmaker brain's
  tool surface / MCP manifest) in the same build pass, with a wired / not-wired
  inventory and zero silent omissions.
- **Acceptance runs in the shipping layout only.** VM-starved or borrowed-runtime
  results are test-bed artifacts, not verdicts.
- **No fake PASS.** Every gate below names its drill. A gate that has not run its
  drill is OPEN, and the pipeline record says so.

## 0.2 Status key

- **REAL** — exists today; the file/artifact is named.
- **DESIGNED** — specified in the 4.4 BUILD-PLAN; not built.
- **NEW** — this pipeline introduces it; exists in neither the trees nor the plan.

---

## THE TWIN LOOP — the pipeline's proof engine (runs at every stage gate)

*Robbie's methodology, 2026-10-27: "construct, mimic, destroy, recreate, and then
hack." No component advances through a stage gate on its own say-so. It advances
by surviving its twin.*

For each stage's core component — the ledger core (Stage 2) above all, and
likewise the resolver, the mint gate, the settlement protocol, the wallet —
the gate sequence is:

1. **CONSTRUCT** — build a digital twin of the component: a local replica running
   the same code and the same frozen inputs as the reference build.
2. **MIMIC** — verify the twin against its reference **byte for byte**: artifact
   hashes compared, not behavior asserted. A hash mismatch stops the loop; an
   almost-identical twin is not a twin.
3. **DESTROY** — attack the twin locally with the RE stack (Ghidra / REA /
   CLI-Anything, the house pen-test lane): forge entries, replay, double-spend,
   tamper with the store, fuzz the doors. The twin takes the beating so the
   shipping build never has to. Findings are written, not summarized away.
4. **RECREATE** — rebuild the component hardened from the DESTROY findings. The
   recreated build becomes the new reference; the loop re-runs MIMIC against it.
5. **HACK** — the final adversarial pass on the recreated build, still local,
   still against the twin. Only a build that survives HACK is the artifact its
   stage hands off.

**The same loop is the recon methodology for existing chains** (Robbie's order,
2026-10-27, `~/workspace/blockchain-recon/`): construct a twin of a market chain
or client, prove byte-for-byte fidelity to the reference, break the *twin*
locally, and monetize the findings through **bounty-program disclosure**
(Immunefi-class programs, audits of open-source clients / contract bytecode).
**Scope line, standing: no exploits are fired at live networks outside a
program's authorization. The hack step happens on the twin; the money step is
disclosure.** A gate record for each loop run (reference hash, twin hash,
findings, recreation diff) is part of the stage's freeze record — **NEW** as a
pipeline artifact; the RE stack itself (Ghidra + JDK on the VM, the armor
pen-test batteries) is **REAL**.

---

## STAGE 0 — CONVERGENCE FREEZE (the ground every later stage stands on)

*Maps to 4.4 Phase 0. Executor: Muse build lane. Owner acts: none.*

- **Inputs:** the two armor lines — (a) the Oct-24 refit armor bundled in the 4.3/4.4
  merged tree (`~/workspace/kingmaker-4.4/work/merged-tree/`), (b) the public
  Scripture Armor v4 line (hybrid X25519+ML-KEM-768 seal, dual Ed25519+ML-DSA-65
  signatures, v1.1.1 fix pass; public repo `ronininc/scripture-armor`, production
  main `a4e13f08`); the engine armor trio (`armor-native.mjs`, `armor-egress.mjs`,
  `armor-bridge.mjs`).
- **Build:** fold the public v4 line into the merged geometry; re-point the trio;
  re-prove the airlock behaviors (sender pinning at the vault door, expiry beacons,
  claim-before-execution replay defense) against the converged code — never assume
  they survived the fold. `vaultd` ships under real service supervision
  (systemd / launchd / Task Scheduler) instead of a foreground `launch.mjs`.
- **Outputs:** ONE frozen converged tree + a freeze record (tree hash, battery
  results) that Stages 1–7 build against.
- **Gate (acceptance):** merged-geometry batteries green on the converged tree
  (integration / widening / restart-probe classes) **plus** the public armor battery
  (431/431 class) against the in-unit copy; a package wrapped by the public armor
  CLI opens inside the unit and vice versa, byte-identical; fresh install → reboot →
  daemon back, identity seal fingerprint unchanged, registry intact.
- **Status:** armor v4 line **REAL**; merged tree **REAL**; the fold + its acceptance
  **DESIGNED** (Phase 0.1/0.2 — merge work landed per the Phase 0 merge record, the
  plan's acceptance batteries on the converged tree have not been run as a gate).
  Pipeline freeze-record format **NEW**.

## STAGE 1 — IDENTITY BINDING (installer-hash → armor identity → resolver)

*Maps to 4.4 Phase 1 + the 2026-10-27 install-identity doctrine. Executor: Muse
build lane. Owner acts: none (identity ceremonies are per-install, automatic).*

- **Inputs:** Stage 0 frozen tree; the installer-hash identity layer (the launcher's
  private-hash verification: a client's installer hash matches their CRM record —
  **REAL**, named in `lib/ubi-grant.mjs`); the per-install identity pair (one hash
  minted into the Kingmaker vault, its mate into the Launcher; the pair generates
  the install's randomized 256-bit glyph-format hash set in sync — doctrine
  2026-10-27, **DESIGNED** as a mechanism, partially embodied in
  `~/workspace/k-office/lib/install-identity.mjs`, **REAL**); armor identities
  (seal/sign fingerprints, enrollment, address book, `classify()`) — **REAL** in the
  armor trees; `~/workspace/k-office/lib/owner-grant.mjs` + `install-identity.mjs`
  (three-way-bound owner grant) — **REAL**.
- **Build:** the daemon becomes the RESOLVER. Egress/issuance routes through the
  daemon registry and registration becomes binding (no issuance record, no flow).
  Responder pinning on every leg (no bare `openInbound` calls remain — grep-provable).
  The resolution tree: given a presented identity, walk the chain of responsibility
  from the owner's enrolled registry root to the leaf fingerprint → verdict
  RESOLVED (with chain) / UNRESOLVED / REVOKED. Unresolved ⇒ refused + cataloged,
  never served. Contact cartography: the existing append-only testimony (provenance /
  beacon / sent ledgers, `registry.json`, `estate-events.jsonl` — **REAL**) gains a
  reader and a per-contact verdict catalog (known / watch / hostile).
- **Outputs:** a resolver API every later stage calls; the verdict catalog; the rule
  that **no ledger entry, grant, mint, or trade is ever accepted from an unresolved
  identity**.
- **Gate:** shipped-layout drills — (a) two-hop introduced contact resolves with its
  chain printed; (b) swapped leaf key refuses (key-change-under-label); (c) a revoked
  mid-chain introducer collapses the branch; (d) a stranger gets refusal + a
  cartography entry and nothing else; (e) daemon stopped ⇒ egress refuses fail-closed
  and the refusal is beaconed.
- **Status:** identity pieces **REAL** (above); resolver, binding mediation, pinning
  generalization, cartography **DESIGNED** (Phase 1.1–1.5). Wiring the resolver
  verdict into the ledger's entry path is **NEW** (Stage 2 consumes it; the plan
  states the dependency, this pipeline makes it an explicit interface contract).

## STAGE 2 — LEDGER CORE (audit-chain native)

*Maps to 4.4 Phase 3.1 — the long pole. Executor: Muse build lane. Owner acts:
OD-6 decision (below) before the store format freezes.*

- **Inputs:** Stage 1 resolver (entries signed only by resolved identities);
  `lib/audit-chain.mjs` (append-only audit chain, merged tree) — **REAL**;
  `lib/kbucks-ledger.mjs` (merged tree: pure-function receipt replay → balances;
  deterministic; no I/O) — **REAL as a component**. Note the plan's own verdict,
  which this pipeline adopts: the Phase 3 currency ledger **does not exist today** —
  the replay module derives balances from grant receipts; it is not yet a
  hash-chained, persistent, transfer-capable currency ledger.
- **Build:** an append-only, hash-chained ledger in the armor's testimony pattern
  (M.26-style sealed log): accounts keyed by armor identity; entries signed by the
  acting identity; **balances DERIVED from entries, never stored as mutable
  numbers** (the replay module becomes the derivation engine); transfers require
  both parties' signatures; online double-spend refused by ledger check *before*
  commitment. Offline shape: bounded signed IOUs inside trust networks (credit-web),
  settling to the ledger at first connectivity — anonymous bearer cash is explicitly
  NOT the starting shape. Owner surfaces: balance, statement (every entry with
  counterparty + purpose), transfer (to a RESOLVED contact only — Stage 1 gates who
  can be paid), offline-IOU surface with trust bounds visible.
- **Gate:** shipped-layout drill — two nodes exchange units; balances derive
  correctly after restart (entries re-verified against the hash chain); a
  double-spend attempt (same entry spent twice, second node offline-forked) is
  refused at settlement and beaconed; a hand-edited ledger file fails chain
  verification and the failure names the entry. Owner completes the full cycle
  through the shipped doors alone (grant → transfer → statement consistent on both
  nodes → offline IOU settles exactly once on reconnect).
- **Named decision at this gate — OD-6 (Robbie's, OPEN):** the plan's recommendation
  is that M.1 (countersigned store) land WITH the ledger if its store is long-lived
  value — a silently rewritable ledger store undermines every economic claim above
  it. M.2 (threshold identity) may defer. The pipeline does not freeze the store
  format until OD-6 is answered.
- **Status:** audit chain **REAL**; replay/derivation component **REAL**; ledger core,
  IOU shape, owner surfaces **DESIGNED** (Phase 3.1/3.4); the derivation-engine
  promotion (replay module → the ledger's balance path) and the store-format freeze
  record **NEW**.

## STAGE 3 — ISSUANCE GATE (UBI floor first, then proof-of-impact minting)

*Maps to 4.4 Phases 3.2 + 3.3. Executor: Muse build lane. Owner acts: Robbie's tap
defines/attests each issuance class; production issuer key custody (below).*

- **Inputs:** Stage 2 ledger; `lib/ubi-grant.mjs` (merged tree + kingmaker-private
  `6f51c84`: signed, idempotent grant receipts; one verified installer identity =
  one grant; **emits receipts only — it does not mint**) — **REAL**, 5/5 tests at
  build; the effect-receipt surfaces that already exist across the house
  (revenue received, jobs completed, problems solved — each signed by the verifying
  surface and chained to the underlying work record).
- **Build, in order:**
  1. **UBI goes live (3.2):** the grant module posts real grants against the ledger
     at install/first-run for opted-in installs. Second install on the same
     installer-hash identity gets no second grant. Offline install gets none and
     is told why in plain terms.
  2. **Mint gate (3.3):** mint entries accepted ONLY against verified effect
     receipts. Issuance classes are defined (what counts as an effect, who may
     attest) with Robbie's tap as final attestation per class. No speculative
     issuance path exists in the code.
  3. **Issuer wiring:** the library-feeder issuer pattern (`~/workspace/library-feeder/
     lib/issue.mjs` — **REAL**, test-key issuance proven end-to-end 2026-10-27) is
     the model for signed issuance envelopes; production issuance requires the
     production install-cert private key, whose location is **NOT ESTABLISHED** —
     a named blocker, not a detail.
- **Outputs:** a live UBI floor on the ledger; a mint path that is physically
  incapable of minting without a receipt; the effect → receipt → mint chain visible
  to any auditor node.
- **Gate:** a mint attempt with no receipt is refused at the API level; a mint
  against a forged receipt fails signature verification; a mint against a real
  receipt lands with the full chain auditable. Fresh opted-in install shows its
  grant on the ledger with its signed receipt; duplicate-identity and offline cases
  behave per doctrine.
- **Status:** grant module **REAL**; issuer pattern **REAL** (test key only);
  grant-goes-live wiring, mint gate, issuance classes **DESIGNED** (Phase 3.2/3.3);
  production issuer key custody **NEW** (unestablished — owner decision).

## STAGE 4 — WALLET & WRAP SERVICE (the launcher becomes the wallet of programs)

*Maps to 4.4 Phase 4. Executor: Muse build lane. Owner acts: none.*

- **Inputs:** Stage 2 ownership records; Stage 3 ledger references; the launcher
  (catalog `apps.json`, keys, installs Kingmaker; holds no ownership record today);
  the entitlement pattern — **REAL**: `~/workspace/k-office/lib/entitlement.mjs`
  (ES256 envelope over exact payload bytes, pinned install cert, SKU +
  installId/deviceSha256 binding, mandatory expiry, revocation pattern) and
  merged-tree `lib/addon-entitlement.mjs`; the library-feeder packager
  (`~/workspace/library-feeder/bin/packager.mjs` — **REAL**: seals real skills/brains
  with the actual armor, size discipline enforced); armor wrap as CLI/daemon
  operations — **REAL**.
- **Build:** (4.1) wallet data model — per-user owned-program records as signed
  entitlement entries (program ID, version, content hash, seller identity, ledger
  entry reference), stored with the launcher, rendered as the user's library;
  Kingmaker operates the wallet, the launcher stays the dumb verifiable container.
  (4.2) Install + activation under matching-hash discipline: download (any carriage)
  → verify content hash against the signed manifest → verify manifest against the
  seller's RESOLVED identity (Stage 1) → armor-unwrap bound to THIS node's identity
  → install. (4.3) The seller-side wrap door in the launcher: select bundle → behavior
  scan gate → wrap → emit good + signed manifest (content hash, seller identity,
  version, license-terms hash), ready for Stage 6 listing. (4.4) One verification
  path for every manifest the launcher touches (release, catalog, goods).
- **Outputs:** a wallet that renders what a user owns; goods that exist as sealed,
  manifest-signed, listable artifacts.
- **Gate:** wallet with three entitlements renders identically after
  reinstall-from-backup; forged-seller entitlement refused at render, visibly;
  two-node drill — program wrapped for node B installs and runs on B, identical
  bytes refuse on C at activation, one-bit corruption dies at the hash gate with a
  beacon, seller offline throughout activation (no phone-home); wrap-door outputs
  pass the site-armor-test attack pattern (wrong key refused, skin decode yields
  AEAD bytes only, needle grep zero hits); unknown-key and swapped-hash goods
  manifests refused by the launcher with the refusal recorded.
- **Status:** entitlement pattern, packager, armor wrap **REAL**; wallet model,
  activation flow, wrap service, unified manifest verification **DESIGNED**
  (Phase 4.1–4.4).

## STAGE 5 — EXCHANGE / TELLER SETTLEMENT (the money rail + access gate)

*Maps to 4.4 Phase 5. Executor: Muse build lane. Owner acts: OD-2 terms (below).*

- **Inputs:** Stage 2 ledger; Stage 4 wallet + entitlements; Stage 1 resolved
  identities for both parties to any trade.
- **Doctrine shape:** the exchange is the market's **TELLER**, never a custodian.
  It matches and records; it never holds another node's units or goods — there is
  no exchange operator to corrupt, seize, or buy. It is also the settlement layer
  that solves the currency's inflation/backing problem (2026-10-25 refinement):
  price discovery is formalized here, and the backing is made mechanical here.
- **Build:** (5.1) peer trade protocol between wallets — offer (asset, amount,
  terms) → counter-offer/accept → **atomic settlement ON THE LEDGER** (both legs
  post in one chained operation or neither does). Negotiation history is recorded
  on the ledger = emergent price discovery, no fixed peg. Runnable by any node,
  including the parties' own. (5.2) Access gating: goods, Solomon seats, K Office
  seats (Phase 8 settles through here), and tutorial bundles purchasable in-unit;
  payment posts the buyer's entitlement in the same atomic settlement. Fiat
  on-ramp is NOT in the exchange core (Stage 6.6 / OD-7). (5.3) Backing made
  mechanical: redemption floor at published rates against **Ronin-controlled
  services first** (K Office time, tutorials, launcher goods, Ronin services —
  honor-able unilaterally); issuance discipline from Stage 3 makes circulating
  supply a function of verified effects, recomputable by any node from the ledger
  + mint-evidence chain (the **supply audit**); Solomon-side effect receipts are
  first-class minting evidence (Stage 3) — the white-hat product's real work is
  what the grey-hat economy's supply is built from.
- **Gate:** two-node trade drill in the shipped layout — negotiate (one
  counter-offer), settle, both wallets and the ledger agree; kill the matching
  node mid-trade: settles atomically or not at all, no units stranded, no partial
  entitlement; a third node audits the completed trade from the ledger alone.
  Buy-a-good drill: entitlement present → activation succeeds; unpaid node's
  activation refuses; refund/reversal restores both sides. Redemption drill:
  units redeem for a K Office entitlement at the published rate, entries close
  out; supply audit matches the stated supply exactly. The settlement protocol
  passes the **Twin Loop** (Stage 2's gate discipline applied to 5.1) before this
  gate counts as run.
- **Named decision — OD-2 (Robbie's, OPEN):** redemption against **Solomon**
  products needs JV consent (Solomon is 50% Orosolu JV property) or scoping to
  Ronin-controlled services. Mechanics are buildable now; Solomon-scoped terms
  are not inventable. Until OD-2 lands, the floor is Ronin-controlled services
  only and public copy says exactly that.
- **Status:** **DESIGNED** throughout (Phase 5.1–5.3) — no exchange code, order
  format, or settlement path exists today. (The Whop→Seeker notification wire,
  `~/workspace/whop-crm-notify/`, is **REAL** code, built 2026-10-27 and not yet
  landed — it is the fiat door's adjunct at Stage 6.6, not the exchange core.)

## STAGE 6 — MARKET INTERFACE (the bazaar on the nodes)

*Maps to 4.4 Phase 6. Executor: Muse build lane. Owner acts: OD-7 if the fiat
door is activated.*

- **Inputs:** Stage 1 seller identity + cartography; Stage 4 goods (wrapped,
  manifest-signed); Stage 5 settlement.
- **Build:** (6.1) signed listing record — goods manifest hash, seller armor
  identity, price terms (fixed in-unit or open-to-negotiation), license terms,
  metadata, seller's retraction key. A listing is valid iff its signature
  verifies against the seller's RESOLVED identity; **no approval step exists
  anywhere in the code path**. (6.2) gossip carriage — listings and seller-signed
  retractions join the estate mesh sync payloads; the catalog is the union of
  what a node has gossiped, filtered only by its own owner's view (filtering is
  local, never global; there is no delisting because there is no list-owner).
  (6.3) the anchor catalog — Robbie's software + tutorials through the Stage 4
  wrap door as the market's first goods (his storefront is the on-ramp). The
  comms training packages carry their named owner/legal gate (encryption/comms
  exports into Iraq sit in EAR/ITAR territory — decided by Robbie with a lawyer
  at execution, never silently self-serve to a flagged destination). (6.4) the
  free shelf — GitDiagram skill-library ingest (outline fetch → candidate
  extraction → verification against actual code → admission), listed as free
  goods through the same wallet path. (6.5) reputation derived from the record —
  settled trades, retractions, beacon history — computed locally from gossiped
  evidence, never assigned centrally. (6.6, optional/owner-gated) community
  storefront + fiat on-ramp: the apply-only Discord as on-ramp community; Whop
  (vetted WITH CONDITIONS — approval BEFORE charge is the hard rule) as the fiat
  door; fiat purchases land as wallet entitlements indistinguishable from
  in-unit purchases.
- **Extension, not a gate:** Bitchat roads (Phase 7) carry listings, retractions,
  and offline IOUs into phone-only territory after 6.1/6.2 formats exist. Its
  7.0 license vet is still outstanding; mesh cargo is coordination-class
  (listings, hashes, settlement notes), goods move at IP connectivity.
- **Gate:** a listing created on a fresh node with zero contact with Ronin
  infrastructure validates on a second node from the record + resolver alone;
  tampered goods hash or unresolved-identity signature refused and cataloged.
  Three-node drill: seller lists on A → B syncs from A → C syncs ONLY from B →
  listing purchasable at C with A offline; a seller-signed retraction propagates
  the same path and the good becomes unpurchasable (existing owners keep what
  they activated). Reputation: a drill seller's exact history (2 settled, 1
  retraction) shows at a gossip-only node; a sybil seller shows visible absence
  of history, not a borrowed score.
- **Status:** estate mesh sync view **REAL** (carries issuances, revocations,
  enrollment proofs today — not listings); GitDiagram ingest spec **REAL** as a
  parked spec (`~/workspace/goals/kingmaker-gitdiagram-skill-library-next-release/GOAL.md`);
  listing format, gossip carriage, anchor packaging, reputation surface, Bitchat
  roads **DESIGNED** (Phases 6.1–6.5, 7); 6.6 **DESIGNED** + owner-gated (OD-7).

## STAGE 7 — PROOF & SHIP GATES (the assembled chain line, proven once)

*Maps to 4.4 Phase 10 proofs + the 4.4 Ship Gates. Executor: Muse proof lane on
the frozen assembly. Owner acts: ship/no-ship is Robbie's word; version is
assigned by Muse at release time (chronological, standing rule).*

- **Inputs:** the frozen outputs of Stages 0–6, assembled as ONE system
  (Kingmaker + launcher + ledger + wallet + exchange + market — the one-system
  proof rule: a proof covering only part of it proves nothing).
- **The gates, in order:**
  1. Every stage's acceptance battery green **in the shipping layout**; a red
     item either fixes or ships named as a known gap with Robbie's ruling —
     never silently.
  2. **Twin Loop records complete** for the ledger core and the settlement
     protocol: reference hash, twin hash (byte-for-byte MIMIC), DESTROY
     findings, RECREATE diff, HACK pass — filed with the freeze record.
  3. The full re-gauntlet, 4.3 discipline: fresh install through the shipped
     doors only; brain gate first (ask → substantive answer; long instruction
     EXECUTES); then the chain drills — resolver, ledger, wallet, trade,
     gossip — as first-class gauntlet checks. **Run once, on the frozen unit.**
  4. Daemon audit re-run against the shipped tree (six doctrine elements
     re-scored); interop battery re-run.
  5. **Ghidra pen test on the FINAL binaries** before any public claim quotes
     it — a test on staging bytes is never quoted as a test on shipped bytes.
  6. Release mechanics as in 4.3: signed manifest, split parts, read-back +
     reassembly verification before the word "published" is used. The Phase
     10.1 physical estate proof is what turns "no center to buy" from arguable
     (Stage 6) to PROVEN.
- **Status:** the gauntlet/freeze discipline is **REAL** as practiced (4.3 rf5
  freeze + gauntlet record); the 4.4 gate set is **DESIGNED**; Twin Loop gate
  records are **NEW** (methodology addition, 2026-10-27).

---

## CRITICAL PATH

```
Stage 0  Convergence Freeze
   → Stage 1  Identity Binding (installer-hash → resolver)
      → Stage 2  LEDGER CORE  ← the long pole; everything economic is downstream
         → Stage 3  Issuance Gate (UBI floor → proof-of-impact mint)
            → Stage 4  Wallet & Wrap
               → Stage 5  Exchange / Teller Settlement
                  → Stage 6  Market Interface
                     → Stage 7  Proof & Ship Gates
```

The Twin Loop runs inside every gate. Stages 8 (K Office seats) and 9
(platform/OS) of the 4.4 plan hang off this path — K Office settles through
Stage 5 — and neither gates the chain. The order is not compressible: Stage 3
cannot start honestly until identities resolve (Stage 1) on the converged armor
(Stage 0), and no value may be built on unverified identity — the exact failure
the 4.3 gauntlet was invented to catch.

**Open owner decisions sitting on the path:** OD-2 (Solomon redemption terms —
Stage 5), OD-6 (M.1 countersigned store with the ledger — Stage 2), production
issuer key custody (Stage 3), OD-7 (fiat door — Stage 6.6, optional).

## FIRST EXECUTABLE STAGE

**Stage 0 — Convergence Freeze — can start now.** Both armor lines and the
merged tree already exist on disk; nothing external blocks it. Its first
concrete acts: freeze-record the merged tree (hash + inventory), fold the public
v4 armor line in, and run the plan's convergence acceptance set (merged-geometry
batteries + public battery against the in-unit copy + cross-line round-trip).
Stage 1's identity components are partially REAL already (installer-hash layer,
k-office install-identity), so Stage 1 preparation can be staged as a
handoff-ready input — but the pipeline order stands: no stage's gate is called
until its predecessor's freeze record exists.

## INVENTORY TALLY (named elements in this pipeline)

Counted from the stage lists above — a count of elements, not of effort (the
DESIGNED ledger core outweighs everything else on the page):

| Status | Count | Share |
|---|---|---|
| REAL (exists today, file named) | 17 | ~37% |
| DESIGNED (in the 4.4 plan, unbuilt) | 23 | ~50% |
| NEW (introduced by this pipeline) | 6 | ~13% |

REAL highlights: Scripture Armor v4 line; audit chain; ubi-grant receipts;
receipt-replay balance component; installer-hash identity; entitlement pattern;
library-feeder packager + issuer (test key); estate mesh sync; the RE stack.
DESIGNED highlights: the ledger core itself, the resolver, the mint gate, the
trade protocol, the market. NEW: the pipeline's freeze records, the
resolver→ledger interface contract, the derivation-engine promotion, the
production-issuer-key item, the Twin Loop as a formal gate, and this document's
stage-gate ledger itself.

*End of pipeline spec. The chain gets built by walking it, one frozen stage at
a time — and no stage's output is called real until its gate has actually run.*
