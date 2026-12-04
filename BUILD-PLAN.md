# KINGMAKER 4.4 — BUILD PLAN

**Order:** Robbie Glover, 2026-10-25 18:18 MST — "publish 4.3 and finish, then publish 4.4 so this shit is actually true."
**What this document is:** a buildable spec. Sequenced by dependency, every item scoped against the recorded state, every item closed by an acceptance test. No code in this document.
**What 4.4 is for:** the ecosystem explainer script (`~/workspace/content-engine/scripts/ecosystem-explainer-01-script.md`) makes public claims in its "What's coming" beat — a market, an exchange, roads that run without internet, a wallet of programs sealed in armor. 4.4 is the release that makes those claims true. The final section maps each script claim to the items that make it true, in order.

**House rules that bind every phase:**
- Proof counts only in the shipping layout — acceptance tests run against the built 4.4 units in the merged geometry (layout (a): `scripture-armor/` at repo root, engine trio at `lib/`, `armor-bridge.mjs` at `surface/kernel/`), never against source trees alone.
- One GitHub lane; local-first; push-files over per-file writes; a 429 stops the attempt.
- Every acceptance failure is written into the phase's verification file, not smoothed over. The release ships on a verification file with failures written in and gates green, same as 4.3.
- Key lifecycle operations (mint, rotate, re-pin, sign) need Robbie's fresh per-event word. Nothing in this plan pre-authorizes them.

**Grounding documents:** `~/workspace/scripture-armor-daemon-audit-2026-10-25.md` (all six daemon-doctrine elements PARTIAL), `~/workspace/kingmaker-armor-native/INTEROP-REPORT.md` (27 passed / 3 failed / 7 observations), `~/workspace/kingmaker-armor-native/TWO-ENDPOINT-PROOF.md` (Rung 1, VM, 20/20 after the airlock fix), `~/workspace/kingmaker-engine-release/FIX-REPORT-4.3.md` + `PUBLISH-PREP-4.3.md` (what 4.3 actually ships), `~/workspace/kingmaker-platform-audit-2026-10-25.md`, `~/workspace/kingmaker-headscale-swap/SWAP-PLAN.md`, design record in `~/memory/2026-10-25.md` (ecosystem session, 17:25–18:18 MST), K-Bucks doctrine in `~/memory/2026-10-18.md` + `~/memory/2026-10-19.md`.

---

## OWNER DECISIONS THAT GATE THE BUILD

These are Robbie's calls. Each one blocks named work; the plan proceeds around them where it can and stops where it can't.

| # | Decision | Blocks | State |
|---|---|---|---|
| OD-1 | **Parked modes:** are `relay`, `direct-residual`, and `legacy-plain` permanent doctrine exceptions, or do they close in 4.4? (Daemon audit §4: each is a designed hole in default-block.) | Phase 1 completeness; Phase 2 uniform-refusal completeness; any public claim of "blocks everything except the one thing it's looking for" | OPEN since 4.4 scoping, 2026-10-25 |
| OD-2 | **Exchange backing instrument:** doctrine says the backing is Solomon (Robbie, 2026-10-25 17:55). The mechanics proposed in Phase 5 need his confirmation of (a) the redemption floor's terms and (b) scope — Solomon is 50% Orosolu JV property, so redemption against Solomon products needs either JV consent or scoping to Ronin-controlled services | Phase 5 build start (mechanics can be built; terms cannot) | Doctrine answered; instrument terms OPEN |
| OD-3 | **Node default-header exposure:** Node fetch default headers ride OUTSIDE the armor wrap on the HTTP leg (found in the armor-native live-fire, carried as a 4.4 leakage item). Fix (headers inside the wrap) or leave? | Phase 2.4 only | OPEN; this plan defaults to FIX (see 2.4) pending his word |
| OD-4 | **Mesh vault host pick:** which of Robbie's machines hosts the mesh vault (identity backup's home) | Phase 10 addressing; the Mac assembly runbook's Step order | OPEN |
| OD-5 | **Apple Developer enrollment** (Individual path; purchase at payday Oct 30 / Nov 1) — gates the Endpoint Security entitlement | Phase 9.4 Mac jailbreak lane only | Scheduled by Robbie |
| OD-6 | **Addendum M residuals M.1 (countersigned store) + M.2 (threshold identity):** schedule into 4.4 or defer past it | Phase 10.5; recommendation in place | OPEN |
| OD-7 | **Whop activation** as the fiat on-ramp for the Discord/market (vetted WITH CONDITIONS; Robbie's hard rule: approval BEFORE charge) | Phase 6.6 only; optional | Vetted; activation is his tap |

---

## PHASE 0 — CONVERGENCE (the two armor lines become one; the daemon becomes a service)

*Depends on: 4.3 shipped. Unblocks: every later phase (all daemon, wallet, and wrap work must land on the line that ships).*

### 0.1 Armor line convergence
- **Exists today:** two armor lines. The 4.3 units bundle the Oct-24 refit armor from `kingmaker-private @ 9142d2e3` (the FIX-REPORT states the scripture-armor-v2 tree was deliberately NOT folded into 4.3). The public line is ahead: Scripture Armor v4 (hybrid X25519+ML-KEM-768 seal, dual Ed25519+ML-DSA-65 signatures) plus the v1.1.1 Gemini-fix pass (public repo @ `683db5b2`, battery 431/431): outbox recovery, IPC budgets, verify-open, HMAC-tagged stores.
- **Builds:** fold the public armor line (v4 + v1.1.1 fixes) into the engine's merged geometry, replacing the Oct-24 refit bundle. Engine-side armor trio (`armor-native.mjs`, `armor-egress.mjs`, `armor-bridge.mjs`) re-pointed at the converged tree; the airlock-fix behaviors already proven in the merged line (sender pinning at the vault door, expiry beacons, claim-before-execution replay defense) re-proven against the converged code, not assumed to survive the fold.
- **Acceptance:** the merged-geometry batteries from the 4.3 merge re-run green on the converged tree (integration 36/36 class, widening 11/11 class, restart probe), PLUS the public armor battery (431/431 class) run against the in-unit copy. A package wrapped by the public armor CLI opens inside the shipped unit and vice versa (cross-line round-trip, byte-identical).

### 0.2 The daemon ships as a real always-on service
- **Exists today:** `vaultd` is a genuine daemon but runs only while someone keeps the `launch.mjs` foreground process alive (audit §1). No systemd unit, launchd plist, or Task Scheduler entry exists anywhere in the armor tree. No background/autostart equivalent exists on Linux/Windows at all (platform audit §2: `lib/background.mjs` is macOS-only).
- **Builds:** service supervision per platform — systemd user unit (Linux), launchd agent (macOS), Task Scheduler / service registration (Windows) — installed by the unit installer, owner-controllable (start/stop/status through the shipped doors), crash-restart with the daemon's state intact. Engine background-enable gains the Linux/Windows equivalents the platform audit found absent.
- **Acceptance:** fresh install in the shipping layout → reboot (or service-kill) → daemon is back, identity seal fingerprint unchanged, pending queue and registry intact; `kingmaker stop` still reaps everything it owns and nothing it doesn't (the 4.3 stop proof re-run).

### 0.3 TypeScript runtime wiring
- **Exists today:** the `solomon/server` TypeScript runtime is unwired (carried residual from the armor-native base proof).
- **Builds:** the TS runtime wired to the same daemon/egress doors the `.mjs` line uses — one mediation path, not a second unarmored one.
- **Acceptance:** a TS-runtime-originated call traverses the resolver (Phase 1) and appears in provenance with the same fields as an engine-originated call; no TS path reaches the network except through the governed doors (grep + live-fire refusal drill).

---

## PHASE 1 — THE DAEMON BECOMES THE RESOLVER (scripture-armor audit item 1)

*Depends on: Phase 0. Unblocks: Phase 2 (leakage closures assume the resolver owns the surfaces), Phase 6 (seller identity/reputation), Phase 7 (beacon summaries), Phase 10 (estate proof means something). Doctrine source: Robbie, 2026-10-25 02:58 — the scanner RESOLVES what a counterparty actually is before anything flows; root = owner's enrolled registry; chain of responsibility to the leaf fingerprint; a contact that doesn't resolve doesn't get served.*

### 1.1 Mediation: the daemon stands in the traffic
- **Exists today:** the daemon guards the file-package vault loop only. Kingmaker's live egress is mediated by an engine library (`armor-egress.mjs`); daemon registration from the engine is explicitly non-binding ("registration failure NEVER blocks egress," audit §1), and response trust rests on the engine's own sent-ledger, not the daemon's registry.
- **Builds:** engine egress routes through the daemon (or the daemon's registry folds into the egress path — one mediation point, chosen at build start and recorded). Registration becomes binding: no issuance record, no egress. The daemon's registry is the single return-match authority for every leg (vault, package, relay, fleet, flow).
- **Acceptance:** live-fire drill in the shipped layout with the daemon stopped: egress refuses (fail-closed), nothing leaves unwrapped, the refusal is beaconed. Daemon restarted: the same call completes. The 4.3-era "synced: 0, queued: 1" outcome becomes impossible to reach silently — it surfaces as a refusal, not a log line.

### 1.2 Responder pinning on every leg
- **Exists today:** pinning is proven on the vault/package path (airlock fix, shipped in 4.3: `openInbound` passes `expectSenderSignFp` from local enrollment; mismatch beacons before throwing). The audit §2 gap stands on the engine's generic package/relay legs: both call sites invoke `openInbound` bare, so a responder is verified by canary return-match only — and the canary travels in cleartext in the frame (audit §2, interop §3). The interop battery confirmed the relay opener also serves expired packages and packages from never-enrolled senders.
- **Builds:** (a) every `openInbound` call site passes the enrolled peer's expected sign fingerprint — no bare calls remain (grep-provable); (b) the relay opener authenticates the sender against enrollment and checks `frame.expiry` before serving anything; (c) the fleet leg's pinned-host verification (the one leg that does it today) becomes the pattern, not the exception.
- **Acceptance:** forged-responder battery in the shipped layout: a response sealed to the engine's key, correctly canaried, signed by an unenrolled key is refused BEFORE open and beaconed as `package-unexpected-sender` on every leg (vault, package, relay, fleet). Expired-package and never-enrolled-sender cases against the relay: refused. The airlock battery's pinning cases re-run green.

### 1.3 The resolution tree
- **Exists today:** enrollment + address book + `classify()` deciding mode from enrollment before a byte leaves (audit §2) — a flat check, not a resolution. M.17 trust exists in the armor (recorded introductions, pairing SAS over full key material, key-change-under-label refusal).
- **Builds:** a resolver API on the daemon: given a presented identity (fingerprint, introduction chain, or mesh hello), it walks the chain of responsibility from the owner's enrolled registry root to the leaf fingerprint and returns a verdict — RESOLVED (with the chain), UNRESOLVED, or REVOKED. `classify()` and every serving surface consume the verdict; unresolved ⇒ refused + cataloged, never served.
- **Acceptance:** drills in the shipped layout: (a) a contact introduced through a two-hop recorded introduction resolves with its chain printed; (b) the same contact with a swapped leaf key refuses (key-change-under-label); (c) a revoked mid-chain introducer collapses the whole branch's resolutions; (d) a total stranger gets refusal + a cartography entry and nothing else.

### 1.4 Contact cartography with hostility verdicts
- **Exists today:** thorough testimony, no catalog (audit §3). Append-only ledgers (provenance / beacons / sent-ledger, daemon `vaultd.log`, `registry.json`) exist; `estate-events.jsonl` is write-only — no code reads it. The word "hostile" appears nowhere in the armor tree. The closest mechanism is a per-issuance Tier-2 anomaly flag.
- **Builds:** a contact-keyed catalog aggregated from the existing ledgers: per contact — first/last contact, surfaces touched, issuances, returns, beacons by reason class, and a recorded VERDICT (known / watch / hostile) with the rule or owner act that set it. Verdicts are per-contact (the anomaly mechanism generalizes from per-issuance). `estate-events.jsonl` gains a reader and feeds the catalog. Owner read surface: one door that answers "everything that has touched us, and what each contact is."
- **Acceptance:** after the Phase 1 drills, the catalog answers for every drill contact with correct counts and verdicts, including the forged responder (hostile, rule-named) and the stranger (watch). Catalog survives restart byte-consistently; the underlying ledgers are unchanged in format (testimony stays testimony — the catalog is a view with verdicts, not a rewrite).

### 1.5 Beacon homing via mesh sync
- **Exists today:** beacons fire reliably and carry the attempt's identity — into local files only (audit §6). Beacon events are NOT in the estate sync view; the daemon's mesh vocabulary has no beacon message type; the only transmitted signal is a signed refusal addressed to the breacher.
- **Builds:** beacon events enter the estate sync view (`buildSyncView` extension) and a mesh message type carries beacon reports between enrolled nodes; the owner node surfaces arrived beacons through the catalog (1.4) and the owner status door. Beacon records keep their current fields (canary, reason class, presented path, receiving surface) and gain the reporting node's fingerprint. Sight, not strike: beacons inform; no automated retaliation of any kind.
- **Acceptance:** two-node drill in the shipped layout (VM rung acceptable for this phase; the physical rung is Phase 10): a breach attempt against node B (forged package, replayed canary, bit-flipped flow packet) produces a beacon that ARRIVES at node A through normal sync — not by reading B's files — with the attempt's identity intact. The two silent breach paths the audit named (vault wrong-key open; generic-leg open failure) fire beacons after this phase (see also 2.5).

---

## PHASE 2 — LEAKAGE CLOSURES (audit §5/§7 + interop findings)

*Depends on: Phase 1 (the resolver owns the surfaces being closed). Unblocks: any public "answers only to you" claim at full strength; Phase 6 (strangers' nodes will probe these surfaces).*

### 2.1 Vault reply minimization
- **Exists today:** beacon/refusal replies to the presenter carry the loop's expected values — `expected_digest`, `expected_sender_sign_fp`, `expected_expiry`, scan verdicts, claim IDs, return timestamps (audit §7.1). A presenter is handed cartography of the loop.
- **Builds:** replies carry the reason class and nothing else. Expected values stay in the local testimony log (owner-visible), never on the wire or the socket response.
- **Acceptance:** the audit §7.1 enumeration re-run as a battery: for each beacon class, the reply is captured and diffed against an allowlist (reason class only). Zero expected-value fields.

### 2.2 Owner-gating the pending queue and dock surfaces
- **Exists today:** the daemon serves `pending` on EITHER channel with full entries (IDs, canaries, digests, file paths, sender fingerprints, provenance, revocation notices) — any local requester can enumerate the loop's inbound traffic (audit §5, §7.3). `dock-open/send/close` are requester-callable without the owner token. Public `status` on the requester channel discloses counts and probe results (deployment fingerprinting, §7.4).
- **Builds:** `pending`, `dock-*`, and full `status` move behind the owner channel + token on the server side (not just in the official CLI's routing). The requester channel gets a minimized status (up/down, nothing countable).
- **Acceptance:** requester-socket probes for each surface return refusal with no entry data; owner-channel calls return the full data as before. The 4.3 owner flows (approve, dock under owner command) re-run green.

### 2.3 Uniform refusals — no oracle
- **Exists today:** three oracles. (a) Refusal strings distinguish `recipient-mismatch` / `quarantined` / `reseal-overdue` / `legacy-*` / `approval-timeout` (audit §7.2). (b) The relay's HTTP surface returns 5 distinguishable failure signals including a ~240 ms vs ~5 ms served/refused timing split (interop §3, case 11e). (c) Mesh refusals are signed and distinguish six causes incl. revocation state (audit §7.5).
- **Builds:** one refusal shape per surface: identical body, identical timing envelope (refusals padded to the served-class timing band or a fixed refusal latency), no cause named to the presenter — causes live in local testimony + beacons. Mesh refusals become unsigned-uniform or silent per surface policy (flows already refuse silently — that becomes the model).
- **Acceptance:** interop case 11e re-run: the 8 variants produce ONE distinguishable signal (timing distributions overlap within noise). Mesh probe battery: a caller who is not enrolled cannot distinguish untrusted / key-mismatch / revoked / wrong-recipient from the replies.

### 2.4 Node default headers inside the wrap
- **Exists today:** Node fetch default headers ride OUTSIDE the wrap on the HTTP leg (armor-native live-fire finding, carried into 4.4 scope). Robbie's fix-or-leave call is OD-3; this plan builds the FIX: with a market and exchange running over these legs, default headers fingerprint the product and the platform to every counterparty — that contradicts "invisible to everything except your target." If Robbie rules LEAVE, this item closes as a documented exception instead.
- **Builds:** request construction moves inside the sealed envelope: the relay/last hop receives the full intended header set from within the package; the outer transport carries only what the transport itself requires.
- **Acceptance:** wire capture on the HTTP leg (the interop harness pattern): no Node-default or product-identifying headers outside the envelope; the interop battery's header-dependent cases (rate-limit visibility etc.) still pass engine-side.

### 2.5 Transit-kill beacons on the package/relay leg
- **Exists today:** on the HTTP leg, bit-flip kills happen silently (thrown error / bare 400) — no beacon on either side (interop §3). Flow mode beacons this class; the package/relay leg doesn't.
- **Builds:** relay and engine both record + report (via 1.5) transit-kill events: tampered request at the relay, tampered response at the engine. Relay-side kills beacon through the relay's own estate channel.
- **Acceptance:** interop transit battery re-run: every kill class produces a beacon record on the correct side, and (post-Phase-1) the beacon arrives at the owner node via sync.

### 2.6 A real streaming path
- **Exists today:** the relay buffers to completion; never-closing streams (real SSE) die at the 20 s egress timeout; websockets have no path on this leg at all; redirect chains are followed invisibly on the last hop (interop §1, §4).
- **Builds:** a chunked sealed streaming path: response segments sealed and return-matched incrementally (per-segment canary chain), so SSE-class feeds flow without buffering to close; a websocket carriage decision implemented (wrapped socket frames over the flow substrate, or an explicit governed refusal — built, not absent). Redirect chains recorded into provenance (hops, statuses, locations) even when followed automatically.
- **Acceptance:** a never-closing SSE fixture runs through the wrap for 120 s with incremental delivery engine-side (first byte arrives before stream close — the 4.3-era drip test inverted); interop streaming cases re-run; provenance for a 3-hop redirect shows all 3 hops.

### 2.7 Return-match without a cleartext canary
- **Exists today:** the deepest named flaw (audit §2 + interop §3): the frame travels as cleartext JSON with the canary visible, and generic-leg return-match trusts that canary. Combined with absent pinning it was exploitable; 1.2 closes the pinning half. This item closes the canary half.
- **Builds:** return-match re-based on the keyed commitment (already in the frame design) instead of the visible canary: a responder must prove possession of material derived from the original issuance, not merely echo a public string. Frame v5 (or a v4-compatible extension, decided at build start — downgrade-refusal discipline from the v4 line applies either way).
- **Acceptance:** the audit §2 attack reproduced as a battery: an on-path observer with the full request capture (canary included) mints a response — refused, beaconed, on every leg. Legitimate round-trips (interop + integration batteries) re-run green.

### 2.8 Boot wall rules: install them or stop generating them
- **Exists today:** `bootWallRules()` generates nftables/pf/Windows-Firewall boot rulesets (policy drop, control-plane only) as TEXT — nothing installs, loads, or verifies them (audit §4.5).
- **Builds:** the installer lays the rules down on owner opt-in and the daemon verifies them at start (rules present and matching the generated set → status line; absent/drifted → owner-visible warning). Kernel-lane BPF-LSM enforcement stays designed-only in 4.4 except where Phase 9.4's Linux lane enables it.
- **Acceptance:** fresh install with opt-in: rules verified live (`nft list` / platform equivalent diffed against the generated set); a hand-deleted rule is caught at daemon start and reported to the owner.

---

## PHASE 3 — THE CURRENCY LEDGER (the missing piece under everything)

*Depends on: Phase 1 (identities resolve; receipts are signed by resolved identities). Unblocks: Phase 4 (ownership), Phase 5 (settlement), Phase 6 (payment), Phase 8 (seats). Doctrine: K-Bucks, Robbie 2026-10-18/19 — proof-of-impact issuance (new units mint only when a program's real-world effect is verified on the audit chain), UBI pre-load with every install, one identity = one grant enforced by the installer-hash identity layer, negotiated per-trade value (no fixed peg; the ledger records what was agreed and negotiation history becomes price discovery), fully offline = no participation, creators own what they build (no platform cut).*

### 3.1 Ledger core
- **Exists today:** no ledger. `lib/ubi-grant.mjs` (built 2026-10-18, 5/5 tests, in kingmaker-private) emits signed grant RECEIPTS only — its own record states nothing mints until the currency ledger exists.
- **Builds:** an append-only, hash-chained ledger in the armor's testimony pattern (M.26-style sealed log): accounts keyed by armor identity; entries signed by the acting identity; balances DERIVED from entries, never stored as mutable numbers; transfers require both parties' signatures; online double-spend is refused by ledger check before commitment. Offline shape per the shadow-economy design (2026-10-25): bounded signed IOUs inside trust networks (credit-web), settling to the ledger at first connectivity — anonymous bearer cash is explicitly NOT the starting shape.
- **Acceptance:** shipped-layout drill: two nodes exchange units; balances derive correctly after restart (entries re-verified against the hash chain); a double-spend attempt (same entry spent twice, second node offline-forked) is refused at settlement and beaconed; a hand-edited ledger file fails chain verification and the failure names the entry.

### 3.2 UBI grant goes live
- **Exists today:** the grant module + the sybil rule (one download = one identity = one grant, installer-hash enforced).
- **Builds:** the grant module posts real grants against the ledger at install/first-run for opted-in installs (offline installs receive nothing, per doctrine). Grant amount and any pre-load of spendable balance follow the 2026-10-18 design (seed capital for the paid platforms).
- **Acceptance:** fresh install (opted in) shows the grant on the ledger with its signed receipt; a second install reusing the same installer-hash identity receives no second grant; an offline install receives none and is told why in plain terms.

### 3.3 Proof-of-impact minting
- **Exists today:** the doctrine and the oracle pieces — the governance stack (audit chain as record, receipts-not-claims) exists across the house; no minting code exists.
- **Builds:** mint entries accepted only against verified effect receipts: revenue received, jobs completed, problems solved — each receipt signed by the verifying surface and chained to the underlying work record. Issuance classes are defined (what counts as an effect, who may attest) with Robbie's tap as the final attestation for a class, per doctrine. No speculative issuance path exists in the code (no mint function callable without a receipt reference).
- **Acceptance:** a mint attempt with no receipt is refused at the API level (not just by policy text); a mint against a forged receipt fails signature verification; a mint against a real receipt lands, and the ledger shows the full chain (effect → receipt → mint) to any auditor node.

### 3.4 Owner surfaces
- **Exists today:** nothing — there is no balance, statement, or transfer door.
- **Builds:** owner doors in the shipped product: balance, statement (every entry with its counterparty and purpose), transfer (to a RESOLVED contact only — Phase 1's resolver gates who can be paid), and the offline-IOU surface (issue/accept/settle) with trust bounds visible.
- **Acceptance:** an owner completes the full cycle through the shipped doors alone: grant received → transfer to a resolved contact → statement shows both sides consistently on both nodes after sync → an IOU issued offline settles when connectivity returns, exactly once.

---

## PHASE 4 — LAUNCHER AS WALLET OF PROGRAMS + THE WRAP SERVICE

*Depends on: Phase 0 (converged armor), Phase 3 (ownership records). Unblocks: Phase 6 (goods need a delivery mechanism). Doctrine: Robbie, 2026-10-25 17:50 — the launcher is a wallet of programs and the crypto exchange, Kingmaker manipulates it with the matching hash, Scripture Armor included. Plus the standing wrapping rule: Kingmaker = protected, never hidden; Ronin proprietary = hidden with armor, unwrap only on the matching device.*

### 4.1 Wallet data model
- **Exists today:** the launcher carries a catalog (apps.json @ `c3d5965b`) + keys and installs Kingmaker; it holds no record of what a user OWNS. 4.3's own catalog gap: Windows/Linux entries still marked "planned" with no download URL (closed as a 4.3 publish act; 4.4 inherits the flipped state).
- **Builds:** the wallet: per-user owned-program records as signed entitlement entries (program ID, version, content hash, seller identity, ledger entry reference), stored with the launcher, rendered as the user's library. Kingmaker (the engine) is the operator: it reads the wallet, installs, updates, and activates — the launcher itself stays the dumb, verifiable container.
- **Acceptance:** a wallet with three entitlements renders identically after reinstall-from-backup (identity restore pattern from the 4.3 armor proof); an entitlement with a forged seller signature is refused at render time and the refusal is visible, not silent.

### 4.2 Install + activation under matching-hash discipline
- **Exists today:** release carriage already works this way for Kingmaker itself (split parts + signed manifest + pinned-key verification, per PUBLISH-PREP). Programs in general have no equivalent path; wrapped-manifest verification in the launcher is OPEN (Robbie's standing order).
- **Builds:** the general flow: download (any carriage — mesh, Bitchat hand-off, plain internet) → verify content hash against the signed manifest → verify manifest against the seller's resolved identity → armor-unwrap bound to THIS node's identity (activation) → install. A package that unwraps on node B refuses on node C by construction (sealed to B's identity), and a bit-flipped package dies at the hash gate before any unwrap attempt.
- **Acceptance:** two-node shipped-layout drill: program wrapped for B installs and runs on B; the identical bytes on C refuse at activation; a one-bit corruption refuses at the hash gate with a beacon; the whole drill runs with the seller node offline after publication (no phone-home in the activation path — verified by running C/B drills with networking to the seller blocked).

### 4.3 The wrap service (seller side)
- **Exists today:** armor wrapping exists as CLI/daemon operations for files; there is no seller-facing service that takes a program or tutorial bundle in and produces a listable, wrapped, manifest-signed good. This is the named 4.4 wrap service from the original scope split.
- **Builds:** in the launcher (per doctrine — armor ships in the launcher as a downloadable program Kingmaker uses to layer proprietary code for its users): a wrap door — select a built program/tutorial bundle → scan gate (malware classified by BEHAVIOR, per armor doctrine) → wrap with Scripture Armor → emit the good + its signed manifest (content hash, seller identity, version, license terms hash) ready for Phase 6 listing. Solomon-class proprietary goods are wrapped HIDDEN (code visible nowhere in delivery); open-source goods are never wrapped (standing rule).
- **Acceptance:** a sample program and a sample tutorial bundle each go through the door and come out as goods whose manifests verify; the wrapped program's code is unrecoverable from the good without the buyer's activation (the site-armor-test attack battery pattern re-run against the good: wrong key refused, skin decode yields AEAD bytes only, needle grep zero hits); the scan gate refuses a behavior-flagged fixture.

### 4.4 Launcher manifest verification (closing the standing open item)
- **Exists today:** the launcher verifies the KINGMAKER release manifest (pinned public key) for its own updates; wrapped-goods manifests (4.3) have no launcher-side verifier.
- **Builds:** one verification path for all manifests the launcher touches — release, catalog, goods — same pinned-trust discipline, same refusal behavior.
- **Acceptance:** a goods manifest signed by an unknown key, and one with a swapped part hash, are both refused by the launcher with the refusal recorded; the 4.3 release-manifest verification re-runs green unchanged.

---

## PHASE 5 — THE EXCHANGE (money rail + access gate)

*Depends on: Phase 3 (ledger), Phase 4 (wallet/entitlements). Unblocks: Phase 6 paid settlement, Phase 8 seat sales. Doctrine: Robbie, 2026-10-25 17:47–17:49 — the exchange solves the inflation and backing problem; it is a way for them to move money and get access to my programs; backing = Solomon (17:55). Value doctrine stays per 2026-10-18: negotiated per trade, no fixed peg, the ledger records what was agreed.*

### 5.1 Trade mechanics — matching without custody
- **Exists today:** nothing. No exchange code, no order format, no settlement path.
- **Builds:** a peer trade protocol between wallets: offer (asset, amount, terms) → counter-offer/accept → atomic settlement ON THE LEDGER (both legs post in one chained operation or neither does). The exchange function is matching + recording, runnable by any node (including the parties' own); NO node ever takes custody of another's units or goods — there is no exchange operator to corrupt, seize, or buy (script Beat 6: "no center to buy" is an architectural property here, not a slogan). Negotiation history is recorded on the ledger, producing emergent price discovery per doctrine.
- **Acceptance:** two-node trade drill in the shipped layout: negotiate (one counter-offer), settle, both wallets and the ledger agree; kill the matching node mid-trade — the trade settles atomically or not at all, no units stranded, no partial entitlement; a third node can audit the completed trade from the ledger alone.

### 5.2 Access gating
- **Exists today:** nothing gates program access by payment; entitlements (Phase 4) are the mechanism this item spends.
- **Builds:** goods, Solomon seats, K Office seats (Phase 8), and tutorial bundles are purchasable in-unit through the trade protocol; payment posts an entitlement to the buyer's wallet in the same atomic settlement. Fiat on-ramp (cards etc.) is NOT this item — it is Phase 6.6/OD-7 territory and stays outside the exchange core.
- **Acceptance:** buy a test good in-unit → entitlement present → activation succeeds on the buyer's node (Phase 4 drill re-run with payment in the loop); an unpaid node's activation attempt refuses; a refund/reversal entry restores both sides consistently.

### 5.3 The backing, represented mechanically
- **Doctrine (answered):** the backing is Solomon — the governed, sold-in-the-open product trained by Kingmaker (Robbie, 2026-10-25 17:55: "solomon is the product that makes us undeniable and proves we arent fishy… thats the whole backing behind this").
- **Proposed mechanics (built in this item; terms confirmed under OD-2):**
  1. **Redemption floor:** units are redeemable for real services at published rates — Ronin-controlled services first (K Office time, tutorials, launcher goods, Ronin services), which Ronin can honor unilaterally. This is the floor that exists without anyone else's consent.
  2. **Issuance discipline:** beyond proof-of-impact minting (3.3), no issuance exists; the circulating supply is therefore a function of verified effects, and the ledger makes supply auditable by any node at any time. Inflation control is structural, not promised.
  3. **Solomon linkage:** Solomon-side effect receipts (deployments delivered, revenue received) are first-class minting evidence (3.3) — the white-hat product's real work is what the grey-hat economy's supply is built from. If OD-2 confirms JV-scoped terms, Solomon seats/services join the redemption floor; until then the floor is Ronin-controlled services only and public copy says exactly that.
- **Acceptance:** redemption drill — units redeem for a K Office entitlement at the published rate, the entitlement activates, the units' ledger entries close out; a supply audit (any node recomputes circulating supply from the ledger and the mint-evidence chain) matches the exchange's stated supply exactly.

---

## PHASE 6 — THE MARKET (the bazaar on the nodes)

*Depends on: Phase 1 (seller identity + reputation), Phase 4 (goods + delivery), Phase 5 (settlement). Bitchat carriage (Phase 7) extends it but does not gate it — listings gossip over the estate mesh first. Doctrine: Robbie, 2026-10-25 17:27–17:47 — a permissionless software marketplace attached to the Kingmaker community; anyone lists, anyone buys, any software, no listing approval, no platform gatekeeper, no takedown switch; listings gossiped node-to-node = a catalog no one can delist; anchor seller = Robbie (his software + tutorials for new ways to use Kingmaker are the on-ramp); the GitDiagram skill library is the free shelf of the same bazaar.*

### 6.1 Listing format
- **Exists today:** nothing. (The launcher catalog is a curated, signed, single-publisher catalog — the opposite shape, and it stays that way for Kingmaker itself.)
- **Builds:** a signed listing record: goods manifest hash (Phase 4), seller armor identity, price terms (fixed in-unit price or open-to-negotiation per Phase 5), license terms, tutorial/product metadata, seller's retraction key reference. A listing is valid if its signature verifies against the seller's RESOLVED identity (Phase 1) — no approval step exists anywhere in the code path.
- **Acceptance:** a listing created on a fresh node with no contact with any Ronin infrastructure validates on a second node purely from the record + resolver; a listing with a tampered goods hash or a signature from an unresolved identity is refused and cataloged.

### 6.2 Gossip carriage
- **Exists today:** the estate mesh sync view carries issuances, revocations, enrollment proofs (and beacons after Phase 1.5) — no listings.
- **Builds:** listings (and seller-signed retractions) join the sync payloads; nodes store and re-serve listings they've seen; the catalog a node presents is the union of what it has gossiped, weighted by its own resolver verdicts (a node's owner can filter their OWN view — filtering is local, never global; there is no delisting because there is no list-owner).
- **Acceptance:** three-node drill: seller lists on A; B syncs from A; C syncs ONLY from B; the listing validates and is purchasable at C with A offline. A seller-signed retraction propagates the same path and the good becomes unpurchasable (existing owners keep what they activated — ownership is not revocable by gossip).

### 6.3 The anchor catalog (Robbie's storefront)
- **Exists today:** the goods exist in pieces — Robbie's software (the Kingmaker line, armor, tools) and the tutorial pipeline (Discord syllabus plan; the Hoid content system) — none of it packaged as market goods.
- **Builds:** Robbie's software + tutorials wrapped and listed through the Phase 4 wrap service as the market's first catalog, priced in-unit (and fiat where 6.6 is active). The comms training packages (the Saudi/Singapore/Iraq wedge, 2026-10-25 17:48) are listings in this catalog; their FULFILLMENT carries the named owner/legal gate (encryption/comms exports into Iraq sit in EAR/ITAR territory — flagged at design time, decided by Robbie with a lawyer at execution, never silently listed as self-serve to a flagged destination).
- **Acceptance:** the anchor catalog installs through the ordinary buyer path (6.2 drill with a real tutorial bundle as the good); every anchor listing's manifest verifies against Hoid/Ronin identities as published.

### 6.4 The free shelf — GitDiagram skill library
- **Exists today:** the parked next-release spec (`~/workspace/goals/kingmaker-gitdiagram-skill-library-next-release/GOAL.md`, goal_d0cd92351a66): scan gitdiagram.com diagram outlines (NOT videos) in weekly churn groups of 100, mine repos for candidate skills, users pick skills to download and load on demand — nothing bundled. Verified at filing: the `.md` outline layer covers public repos generally. Caveat on record: a diagram reads the public surface (~40%) — triage only; Kingmaker verifies against actual code before any skill is admitted.
- **Builds:** the ingest pipeline per the parked spec (outline fetch → candidate skill extraction → code verification against the actual repo → admission) with admitted skills listed on the market as free goods through the same wallet path (Phase 4 activation, price zero).
- **Acceptance:** one churn group (100 repos) processed end-to-end with the admission log public in the build record: candidates found, verified, admitted, rejected (with reasons); an admitted skill installs through the wallet and runs; a candidate whose code contradicts its diagram is rejected and the rejection is recorded.

### 6.5 Reputation
- **Exists today:** armor identities + (after Phase 3) a public ledger of settled trades; no reputation surface.
- **Builds:** seller standing derived from the record: trades settled, retractions, beacon history from the contact catalog (Phase 1.4) — presented to buyers at the listing, computed locally from gossiped evidence, never assigned by a central authority.
- **Acceptance:** a drill seller with two settled trades and one retraction shows exactly that history at a fresh node that only received gossip; a sybil seller (fresh identity, no history) is visibly history-less — the surface shows absence of history, not a borrowed score.

### 6.6 Community storefront + fiat on-ramp (optional, owner-gated)
- **Exists today:** the apply-only Kingmaker Discord (post-release community home; family/friends free, strangers pay only after Robbie personally approves them). Whop vetted WITH CONDITIONS (`~/workspace/kingmaker-discord-paywall/WHOP-VETTING.md`) against the hard rule "they don't get charged until approved."
- **Builds:** nothing in the market core depends on this. If Robbie taps it (OD-7): the Discord remains the on-ramp community; Whop (or successor) provides the fiat door with approval-before-charge enforced; fiat purchases settle into entitlements through the same wallet path.
- **Acceptance (if activated):** a stranger's purchase cannot charge before an approval event exists (the vetting condition, demonstrated); an approved purchase lands as a wallet entitlement indistinguishable from an in-unit purchase.

---

## PHASE 7 — BITCHAT ROADS (the market reaches phone-only territory)

*Depends on: Phase 6.1/6.2 (listing + settlement formats exist to be carried). Unblocks: script Beat 6's "roads that run even when the internet doesn't." Doctrine: Robbie, 2026-10-25 17:25 — Bitchat is ADOPTED as the shadow economy's transport substrate because the mesh already exists; Kingmaker does not rebuild the mesh. Bandwidth honesty (standing): mesh is coordination-class, not broadband — listings, hashes, and settlement notes are the expected cargo; goods themselves move when nodes reach IP connectivity.*

### 7.0 THE VET — first step, gates everything in this phase
- **Exists today:** adoption by doctrine; zero verification. The license class is recollection, not verified.
- **Vet scope (per the house tool-vetting discipline — license from the LICENSE file, claims from code):** (a) license, read from the repo's LICENSE file verbatim; (b) protocol: message types, size limits, channel/group model, store-and-forward semantics, multi-hop behavior; (c) extension surface: can third-party payloads (listing records, IOU notes, beacon summaries) ride as first-class messages, or is it chat-text only with conventions layered on top; (d) geohash/Nostr interop (its internet-side reach path); (e) phone-home/telemetry behavior of the apps; (f) identity model — how a Bitchat identity could bind (or refuse to bind) to an armor identity.
- **The verdict question, exactly:** can Bitchat's protocol carry listing/goods-reference traffic between nodes — or only chat?
- **Acceptance:** a vet report on file answering (a)–(f) with file/line or doc evidence, and the verdict question answered in one sentence. If the answer is "chat only, no extension surface," this phase re-plans around gateway nodes (7.1 becomes a translation bridge) and Robbie is told before any build starts.

### 7.1 Node ↔ Bitchat bridge
- **Exists today:** nothing.
- **Builds:** a gateway function (on a Kingmaker node with a phone/companion endpoint): listings, retractions, beacon summaries, and settlement IOUs published into the mesh; mesh-carried records validated on arrival (signature + resolver verdict) before entering the node's catalog/ledger view — the mesh is an UNTRUSTED carriage, everything it brings docks in the airlock like any other return.
- **Acceptance:** field drill with internet disabled at the node: a listing published by a phone-only seller crosses two hops and validates at the node; a forged listing injected into the mesh is refused at the airlock and cataloged; nothing mesh-originated executes or installs without the full Phase 4 checks.

### 7.2 Offline trade shape
- **Exists today:** the design (2026-10-25): signed IOUs bounded by trust inside known networks, settling at first internet contact.
- **Builds:** IOU records in the Phase 3 format carried over Bitchat: buyer-signed, seller-countersigned, bound by per-contact trust limits the owner sets; on reconnection, IOUs present to the ledger for settlement; double-presentment refused by canary-style claim-before-settlement (the airlock replay pattern applied to value).
- **Acceptance:** offline drill: phone-only buyer acquires a good's activation promise via IOU across the mesh; seller's node settles it when connectivity returns, exactly once; a re-presented copy refuses; an IOU beyond the buyer's trust bound is refused at issuance by the seller's own node policy.

---

## PHASE 8 — K OFFICE LINK (the paid floor plugs into the ecosystem)

*Depends on: Phase 3 (billing/ledger), Phase 5 (seat sales). Engines follow the standing trading priority: Kronos/Alpaca BEFORE Copy Trader. Standing rule that does not move: Muse never executes trades; the bots are Robbie's engines and this phase is product plumbing — seats, entitlements, session access — not trade execution.*

### 8.1 Seat entitlement
- **Exists today:** K Office is defined (Kingmaker under the Grok UI, an army of token-minted local bots operating with Kingmaker's powers — REA's R&D floor; group record `~/memory/groups/k-office.md`) and named in the 2026-10-18 UBI design as a paid platform where pre-loaded K-Bucks get spent. No seat, billing, or access-gating code connects it to the ecosystem.
- **Builds:** a K Office seat = a wallet entitlement (Phase 4 model), sold in-unit through the exchange (Phase 5) and/or by fiat where 6.6 is active; the seat activates time-boxed or standing access per the product terms Robbie sets.
- **Acceptance:** a seat bought in-unit activates K Office access for exactly the purchased scope; expiry/revocation states stay consistent between wallet, ledger, and the K Office door (shown by drill, including a mid-session expiry).

### 8.2 The trading link
- **Exists today:** the trading line exists as Robbie's engines in build priority order (Kronos first — the engine; Alpaca — the platform; Copy Trader after). Kronos launch agents were observed on his Mac in the 2026-10-25 armor scan inventory. No link from a paid seat to a trading session exists.
- **Builds:** seat → session: an entitled user opens a trading session against the bot floor; the session runs under the USER'S OWN brokerage/exchange credentials, held in armor-vault custody on their node (keys never transit the market, the exchange, or Ronin's infrastructure); bot selection and risk limits are the user's, set in their own office.
- **Acceptance:** paper-trading drill end-to-end: seat purchased (in-unit) → session opens → Kronos/Alpaca paper session executes its test cycle → session closes with a complete local record. No live funds, no live venues in acceptance. Credential custody check: session credentials appear in no log, no ledger entry, and no network leg outside the user's own node → venue connection.

---

## PHASE 9 — PLATFORM CONFORMANCE (the Windows pair, the jailbreak lanes, the OS)

*Depends on: the 4.3 units (exists). Largely independent of Phases 1–8 and can run as a parallel track from Phase 1 onward; it ship-gates with the rest. Doctrine: multi-platform (Robbie, 2026-10-25 02:22) — Mac-native framing retired; jailbreak support is a product lane per platform (2026-10-25 10:50); Kingmaker IS the OS (14:20); the OS layer is the SMALLEST layer (16:19); the Linux OS is an in-program closed-loop option (16:58); Mac default posture = keep macOS + terminal download (17:02). Grounding: `~/workspace/kingmaker-platform-audit-2026-10-25.md`, runbook `~/workspace/kingmaker-mac-kernel-lane/RUNBOOK.md`.*

### 9.1 Windows full-mode: the OS-swap presentation
- **Exists today:** ABSENT (platform audit verdict table). The doctrine exists — full mode uninstalls Windows and installs Linux so Kingmaker gets the kernel lane; the product never says so anywhere a user would meet it.
- **Builds:** the full-mode path presented inside the Windows unit's own doors: what full mode is, what it does to the machine (Windows is removed — stated in plain words, not euphemism), preconditions (backup verified, owner-typed acceptance in the armor's activation style), the walk-away points, and the honest rollback truth (returning to Windows is a reinstall, media required). On-top mode remains the default door.
- **Acceptance:** a fresh Windows install walks the presentation to the decision point with NO swap executed (presentation drill): every claim in the presentation is verified against the actual swap procedure in the runbook; the acceptance is typed, recorded, and abortable at every step before the point of no return, which is named as such before it is reached.

### 9.2 Windows on-top: telemetry awareness surface
- **Exists today:** ABSENT — zero surface (platform audit). Doctrine: on-top mode "can't do anything about the built-in spyware there other than make you aware of it" — awareness IS the product on this lane.
- **Builds:** a scanner surface in the Windows unit (modeled on the Mac breach-scan pattern that shipped with the armor): inventories the built-in telemetry/spyware state — telemetry services, diagnostic data level, advertising ID, activity history, bundled third-party data collectors, outbound endpoints observed — and renders verdicts per item (present / reduced / owner-actionable), with the owner actions that exist (settings flips the user can make) distinguished from what cannot be changed from on-top. It reports; it does not pretend to remove.
- **Acceptance:** runs on a live Windows machine (Ramiro's, 9.3, or any live Windows host): the report matches a hand-checked inventory of the same machine item-for-item; every "owner-actionable" item's stated action is performed and the re-scan shows the item changed; no item claims removal the platform doesn't permit.

### 9.3 First live Windows run (closes 4.3's static-only residual)
- **Exists today:** the Windows unit is static-verified only (fresh unzip, manifest exit 0); first live Windows run = Ramiro Alfred's machine (Ryzen 5 / RTX 3050 / 16 GB) with Robbie walking him through personally — his lane, his distribution test case #1.
- **Owner acts:** Robbie schedules and runs the sitting (install-day security pack already written: `~/workspace/your_files/ramiro-rc2-install-day-security-pack-2026-10-24.md`).
- **Acceptance:** the full 4.3-class acceptance loop on the live Windows unit (install → launch → brain turn → skill run → stop), plus 9.2's scan, with the transcript filed. Any Windows-only failure found here is fixed in the 4.4 line, not patched on his machine.

### 9.4 Jailbreak lanes, per platform (supported, owner-opt-in)
- **Exists today:** doctrine + the Mac runbook (prep only, nothing executed). Linux kernel lane: eBPF observation shipped + pinned; enforcement (BPF-LSM / tc-XDP / cgroup) designed-only. Mac deep lane = Endpoint Security system extensions (`kingmaker-es` NOTIFY sensor designed; AUTH enforcement designed-only/shipped dark); the ES entitlement rides OD-5 (Developer enrollment).
- **Builds:**
  - **Mac lane:** execute runbook Path A on Robbie's M3 AFTER the 4.3 acceptance sitting on stock config (his sequencing): Reduced Security + `csrutil disable`, armor identity backed up off-machine first (mesh vault, OD-4), `kingmaker-es` sensor feeding `armor-bridge.mjs`, tiered bloat strip with the DO-NOT-STRIP table (iPhone link services) enforced. Owner acts: every recovery-mode/sudo step is Robbie's hands (runbook marks them `[Robbie]`).
  - **Linux lane:** the root/kernel lane formalized as a supported owner-opt-in: BPF-LSM enforcement moves from designed-only to shipped-dark → owner-enabled, with the kernel objects pinned against the manifest (the 4.3 kernel-lane proof pattern).
  - **Windows lane:** the full-mode OS swap (9.1) IS the Windows jailbreak; no separate lane is built.
- **Acceptance:** per lane, proof in the shipping layout: Mac — sensor events from the ES lane appear in the armor bridge and a detect drill (unaccounted egress) beacons; the iPhone link survives the strip (continuity checks in the runbook pass). Linux — with enforcement enabled, a drill process's unaccounted egress is DENIED (not merely detected), and disabling the lane restores the observe-only posture. Both lanes: rollback paths in the runbook executed once each and verified.

### 9.5 The Kingmaker distro / OS build
- **Exists today:** the doctrine and the Mac runbook's Path B design (DESIGNED-ONLY): Kingmaker as PID 1, minimal rootfs, the shipped Linux unit as payload, light-runtime surface as the only screen, vaultd as boot-level services, A/B image updates, no package manager. The Asahi/M3 hardware layer facts are recorded in the runbook (GPU + Thunderbolt WIP, sleep partial, SEP absent on Path B — keys live in the armor vault, never the Enclave).
- **Builds, in order:**
  1. **x86 image first** (near-term buildable): minimal base at the size bar (OS shell in TENS of MB — kernel + drivers + init + surface; the payload is separate and is not counted as OS), boots to Kingmaker only.
  2. **Linux in-program closed-loop option:** a shipped Kingmaker on a Linux host offers/applies its own OS layer from inside the program — image hashes verified, A/B slot laid down (the old Linux remains the fallback slot until the owner burns it), identity + armor state carried across via the proven backup/restore pattern; reboot lands in Kingmaker-as-OS with the same identity.
  3. **Mac Path B** stays behind 9.4 and the runbook: stub volume docked (hash-registered at install, re-measured every boot, mismatch beacons — sight, not strike), B2 sub-option (stub + retained macOS at Full Security) is the recommended shape; stub/Asahi execution begins only on Robbie's separate go.
- **Acceptance:** the x86 image boots on real hardware or a full VM to the Kingmaker surface and the brain answers a question (the 4.3 acceptance loop, OS edition); image size printed against the bar; the closed-loop drill: ordinary Linux install → in-program OS option → reboot → Kingmaker-as-OS, identity seal fingerprint IDENTICAL before and after, armor state intact, fallback slot boots on demand.

---

## PHASE 10 — ESTATE PROOF, REFIT RESIDUALS, HEADSCALE (the capstone)

*Depends on: Phases 1–2 (the claims being proven), Phase 9.4 where hardware lanes are involved. This phase converts VM-rung proofs into physical-world receipts — the level of proof the public claims get quoted at.*

### 10.1 M.7 — physical two-machine estate proof (TWO-ENDPOINT Rung 2)
- **Exists today:** Rung 1 proven — real QEMU VM, 20/20 after the airlock fix. Two PHYSICAL machines across the open internet: unproven (the audit's and the proof doc's named residual).
- **Builds:** nothing new in code — this is an execution: Robbie's two Macs (paired M3 8 GB + M5 Pro 24 GB) enrolled as separate armor identities on separate networks, running the shipped 4.4 units: wrap → resolve → approve → unwrap across the WAN; beacon homing (1.5) exercised machine-to-machine; mesh sync over the internet leg. Owner acts: both machines are his; enrollment and any sudo/recovery steps are his hands, Muse verifies via files.
- **Acceptance:** the Rung-1 battery re-run across the WAN with zero LAN/VM shortcuts: 20/20 class result, beacon from machine B's breach drill readable on machine A, seal fingerprints stable across the exercise. The proof document replaces "unproven" with receipts.

### 10.2 M.5 — HARD-cell (hypervisor-only cells)
- **Exists today:** UNPROVEN — no /dev/kvm in the build/VM environment; the HARD-cell (Firecracker-class) claims are designed, not exercised.
- **Builds:** an execution host with /dev/kvm (a commodity node or a Linux VM on Robbie's hardware), then the cell battery: untrusted candidate skill runs in the HARD cell; escape attempts refused; cell teardown leaves no residue; the SPACE sandbox layer's per-task microVM claims proven or corrected.
- **Acceptance:** the cell battery passes on the kvm host in the shipping layout, or the HARD-cell claim is REMOVED from public copy and the cell ships labeled SOFT with its real boundary stated. Either outcome is a pass for honesty; only an unexamined claim fails.

### 10.3 M.15 — live cold-boot fixture
- **Exists today:** designed, not run.
- **Builds:** the fixture executes: cold boot → daemon service up (0.2) → vault locked until owner unlock → keys memory-resident post-unlock → first governed call succeeds; timing and state recorded.
- **Acceptance:** fixture transcript on file; any boot-order failure found is fixed and the fixture re-run clean.

### 10.4 M.19 — forged-RPC fuzz acceptance
- **Exists today:** the daemon budgets shipped (v1.1.1: per-channel socket budgets, shed-and-counted); the 10,000-forged-RPC fuzz acceptance is UNRUN (register item 19 stays open until this runs).
- **Builds:** the fuzz: 10,000 forged/malformed RPCs across the daemon's channels at rate; budgets shed and count; legitimate owner traffic interleaved must still complete; daemon survives with state consistent.
- **Acceptance:** fuzz report: shed counts match budget math, zero forged requests executed, owner operations during the fuzz all succeeded, register item 19 closes.

### 10.5 M.1 + M.2 — countersigned store / threshold identity (OD-6)
- **Exists today:** designed in Addendum M, not built. The v1.1.1 HMAC tags are tamper-EVIDENCE, not countersigning (named in the Gemini-fix report).
- **Recommendation (Robbie decides):** M.1 lands WITH Phase 3 if the ledger's store is long-lived value — a ledger whose store can be silently rewritten undermines every economic claim above it. M.2 can defer past 4.4 without weakening a public claim.
- **Acceptance (if scheduled):** store entries verify against countersignatures from the estate; a single-node store rewrite is detected and refused at load; threshold recovery drill restores an identity without any single machine holding the whole secret.

### 10.6 Headscale swap execution
- **Exists today:** prep complete (`~/workspace/kingmaker-headscale-swap/SWAP-PLAN.md`); zero code touchpoints in the local trees (the swap is documentation + infrastructure: the coordination server moves to Robbie's own host; data plane unchanged). The order is already on record (Robbie, 2026-10-24). One open verification (T-6): the shipped phone bridge must be grepped for hosted-service assumptions before execution. Flagged adjacency from the plan: Muse's own connector node rides the hosted tailnet — it must be re-enrolled into the Headscale mesh at swap time or that access path goes dark.
- **Builds:** execute the swap plan: T-6 check → Headscale stood up on the host Robbie picks (OD-4) → endpoints re-pinned (`estate.mesh_listen` values re-issued by the new control plane) → ACL policy ported 1:1 from console to server file → iPhone spec wording made control-plane-agnostic → estate proof (10.1) runs on the sovereign plane.
- **Acceptance:** every estate device re-enrolled and reachable by its new mesh address; vault reachability rule verified (only Robbie's devices reach the vault path); a mesh RPC round between two endpoints post-swap verifies with armor identities unchanged (the swap moved coordination, not trust).

---

## 4.4 SHIP GATES (the release itself)

1. Every phase's acceptance battery green IN THE SHIPPING LAYOUT, with failures written into `~/workspace/kingmaker-4.4/` verification files as they happen — a red item either fixes or ships named as a known gap with Robbie's ruling, exactly as TTS was handled in 4.3.
2. The full re-gauntlet, 4.3 discipline: fresh install through the shipped doors only; brain gate first (ask → substantive answer; long instruction EXECUTES; `kingmaker job` clean); then the 4.4 drills (resolver, ledger, wallet, trade, gossip) as first-class gauntlet checks.
3. Daemon audit re-run against the shipped tree: the six doctrine elements re-scored; the plan's target is CONFORMS on 1, 2, 3, 5, 6 and a named, owner-ruled state on 4 (which is OD-1's call, not the code's).
4. Interop battery re-run: the two genuine doctrine failures closed, the oracle reduced per 2.3, streaming per 2.6.
5. Ghidra pen test on the FINAL 4.4 binaries before any public claim quotes it (the 4.3 rail: the tool wielded by us, never implying the NSA itself; a test on staging bytes is never quoted as a test on shipped bytes).
6. Version and release mechanics as in 4.3: chronological version assigned by Muse at release time, signed manifest, split parts, read-back + reassembly verification before the word "published" is used.

---

## THE SHORTEST PATH — FROM 4.3-LIVE TO "THE SCRIPT IS TRUE"

The script's claims, the items that make each true, and the order they fall. Claims already true at 4.3 are marked — the path counts only the delta.

| Script claim | Made true by | State |
|---|---|---|
| "Kingmaker is free — for individuals. It lives on your machine, answers only to you" (Beat 2) | The 4.3 units themselves; "answers only to you" reaches full strength at Phase 2 (leakage closures) | TRUE at 4.3 in substance; hardened in Phase 2 |
| "The grey hat… learns from every owner who chooses to teach it. It is never sold" (Beat 3) | Opt-in federation design (shipped posture); the Kingmaker-trains-Solomon loop is Solomon-side and outside this plan's items — the script's Beat 4 claim stands on the existing loop | TRUE as designed at 4.3; no 4.4 item gates it |
| "Solomon… is the proof none of this is fishy" + "Kingmaker trains Solomon" (Beat 4) | Solomon the product (existing line) + Phase 5.3 making the backing MECHANICAL (redemption floor + auditable supply) | Doctrine true at 4.3; mechanically true at Phase 5 |
| "The Ronin Launcher — a wallet for programs. Kingmaker works the wallet" (Beat 5) | Phase 4.1 + 4.2 | Phase 4 |
| "Nothing moves unless the matching hash proves it's genuine" (Beat 5) | Release carriage already works this way at 4.3; generalized to all programs at Phase 4.2 + 4.4 | TRUE for Kingmaker itself at 4.3; TRUE for everything at Phase 4 |
| "Every program travels sealed in Scripture Armor: untampered, or it doesn't arrive" (Beat 5) | Phase 4.3 (wrap service) + Phase 1.2/2.7 (pinning + canary fix make "untampered" hold against a live attacker, not just corruption) | Phase 4, hardened by Phases 1–2 |
| "A market where anyone can sell what they build" (Beat 6) | Phase 6 (listings + gossip), standing on 4 (goods), 5 (settlement), 1 (identity) | Phase 6 |
| "An exchange, so value moves between people without a bank's permission" (Beat 6) | Phase 5, standing on Phase 3 (the ledger is the root — nothing economic exists before it) | Phase 5 |
| "Roads that run even when the internet doesn't" (Beat 6) | Phase 7 (7.0 vet → bridge → offline IOUs); the estate mesh half is Phase 1.5/10.6 (Headscale) | Phase 7 |
| "Headless. Faceless. Nothing to corrupt — no center to buy" (Beat 6) | A property, not a feature: no-custody exchange (5.1), no listing authority (6.2), per-node resolver (1.3) — proven, not asserted, by the Phase 10.1 physical estate proof | Arguable at Phase 6; PROVEN at Phase 10 |

**The critical path, in one line:** Phase 0 convergence → Phase 1 resolver → Phase 2 closures → **Phase 3 ledger** → Phase 4 wallet/wrap → Phase 5 exchange → Phase 6 market → Phase 7 roads → Phase 10 proof. Phases 8 (K Office) and 9 (platform/OS) hang off the path — 8 settles through 5, 9 runs parallel — and neither gates the script's truth. The single longest pole is the ledger: every economic claim in the script is downstream of Phase 3, and Phase 3 cannot start honestly until identities resolve (Phase 1) on the converged armor (Phase 0). That is the order, and it is not compressible without building value on unverified identity — the exact failure the 4.3 gauntlet was invented to catch.
