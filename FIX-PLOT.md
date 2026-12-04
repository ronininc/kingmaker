# KINGMAKER — REMAINING-FIX PLOT

Plotted 2026-10-28 01:28 MST (Robbie's order). Sources: local records only —
`BUILD-PLAN.md`, `BUILD-LOG.md`, `STANDALONE-AND-ISSUANCE.md`,
`work/lane-d-tool-wiring/WIRING-INVENTORY.md`,
`~/workspace/blockchain-pipeline/` (PIPELINE + STAGE-0-FREEZE),
`~/workspace/kingmaker-headscale-swap/SWAP-PLAN.md`, `~/MEMORY.md`.
GitHub connector is dead; nothing here depends on it.
Gate key: **A**ssemble → **F**reeze → **P**roof → **S**hip.

## THE PLOT

| ID | Fix | Evidence / receipt | Owner | State | Gate |
|---|---|---|---|---|---|
| F-01 | Mac inside-out signing finish, then acceptance probe on the hand-built 4.4.0 app (`~/Applications/Kingmaker.app`, engine not booting — Team ID mismatch until the real signer runs) | Signer located: `~/Projects/sol-ghost-merge/solomon/scripts/solomon-mac-selfsigned-sign.mjs`; entitlements located (1,708 B, two trees); env-override paste handed to Robbie 2026-10-27 03:45, not yet run | Robbie (paste) → Muse (verify) | **Blocked — Robbie's paste** | A (Mac unit) → P |
| F-02 | Refresh `work/release-parts-4.4/` to the current payload bake | Verified 2026-10-28 by direct hash: staged copy `ded79898…` ≠ bake of record `7bbe9b5f…` (commit `04a72bb`) | Muse | Ready | A/F |
| F-03 | **Armor-in-Kingmaker ruling:** armor went commercial/private tonight (repo 404, $1,500/quarter) — grandfather the armor copy bundled in the free Kingmaker payload, or pull it before ship | Robbie's ruling 2026-10-28 01:23 MST; `~/MEMORY.md` LICENCE CHANGE bullet | Robbie | **Blocked — decision; blocks S** | S |
| F-04 | Armor byte-set convergence (Phase 0): three byte sets exist (in-unit / public line / standalone 1.0.0); production `a4e13f08` vs local v2 `c532821` equality UNVERIFIED (D1) | `STAGE-0-FREEZE.md` D1 + D3; settling evidence = one hash command on the Mac's `~/scripture-armor` (verified at `a4e13f08` on 2026-10-26) | Muse | Blocked-on Mac hash evidence | A |
| F-05 | Coexistence defaults fix: bundled armor must never run bare — namespaced `--identity-dir`/`--socket` from Kingmaker's launch path + repoint bundled `defaultIdentityDir()` off `~/.scripture-armor` | `BUILD-LOG.md` coexistence gate: as-shipped defaults proven RED live twice (silent adoption / full takeover of the standalone identity); design-rule config GREEN; report `work/coexistence-proof/COEXISTENCE-REPORT.md` (`7fda10d`). Fold status in merged tree to be re-verified at freeze | Muse | Ready (verify/fold) | A → P |
| F-06 | Codex review findings — **UNVERIFIED inputs, Codex-reported, not Muse-verified:** (a) cell egress framing lacks length bounds; (b) custody testimony best-effort, not durable; (c) egress-drain timeout can finalize over unfinished work; (d) default test command omits OS + armor suites. Triage each against the merged tree before proof | Codex read-only review, desk/Library 2026-10-27 (parts 1–4); contents flagged in one earlier read — treat as claims to test, not facts | Muse | Ready (triage) | P |
| F-07 | System One / wiring decisions OD-D1–D6: D1 `/v1/systemone` endpoint does not exist in-tree (build shim / external server / retire tev1); D2 three "allowed direct" postures vs OD-1; D3 two System One lines — pick canonical; D4 orb registry dead-or-future; D5 confirm merged tree as wiring baseline + re-run inventory; D6 TS header fix scoped in the Phase-0 facade | `WIRING-INVENTORY.md` §4 (OD-D table) | Robbie | **Blocked — decisions** | A |
| F-08 | Live-proof gap: every brain tool is code-wired (registry A 10, B 22 after Slice 2) but **0 end-to-end live-proven**; reflex layer wired-but-inert. Needs a booting engine (F-01) + freeze | `WIRING-INVENTORY.md` §§1–2; Slice 2 commit `df2e7cf` | Muse | Ready (depends F-01, freeze) | P |
| F-09 | OD-6: Addendum M residuals M.1 (countersigned store) + M.2 (threshold identity) — schedule into 4.4 or defer past it | `BUILD-PLAN.md` OD table; options put to Robbie 2026-10-26 16:53, unanswered | Robbie | **Blocked — decision** | A (scope) |
| F-10 | OD-1 / OD-2 / OD-3 decision bundle: OD-1 parked modes (`relay`, `direct-residual`, `legacy-plain`) close or stay; OD-2 Solomon redemption terms (JV consent — paper, never invented); OD-3 Node default-header fix-or-leave (plan defaults FIX) | `BUILD-PLAN.md` OD table | Robbie | **Blocked — decisions** | A (Phases 1/2/5) |
| F-11 | Headscale swap, Phase 10.6: T-6 phone-bridge grep → stand up Headscale on the picked host → re-pin endpoints → port ACLs → estate proof on the sovereign plane. ⚠️ Muse's own connector node rides the hosted tailnet — re-enroll at swap or that path goes dark | `SWAP-PLAN.md` (prep complete); `BUILD-PLAN.md` §10.6; OD-4 host narrowed to the M5 Pro, never confirmed | Robbie (host confirm) → Muse (execute) | **Blocked — host confirm** | P |
| F-12 | Standalone Route A: the full release route cannot be cut on the VM (4 blockers, proven); the Mac route is specified and starts only on Robbie's order. Stamping launcher provenance without it = false provenance — do not do | `STANDALONE-AND-ISSUANCE.md` (commit `29e522e`) | Robbie (order) → Muse (execute) | Parked | S |
| F-13 | Manifest-signing offline private key — location still unestablished; issuance cannot be cut without it | `STANDALONE-AND-ISSUANCE.md` (`--sign-key <offline release private key>`) | Robbie | **Blocked — unestablished** | S |
| F-14 | Production issuer key custody (blockchain Stage 3 mint gate + library-feeder issuer; test key only today) | `PIPELINE.md`: "production issuer key custody NEW (unestablished — owner decision)" | Robbie | **Blocked — decision** | S (ledger/feeder lanes) |
| F-15 | npm front door, Kingmaker half: B2 `@ronininc` scope ownership unverified (Robbie settles signed into npmjs.com); B4 publishing is an owner act; B3 darwin payload gap closes only via F-12. **Armor npm plan is DEAD** — killed by tonight's licence change (armor is commercial/private now, not a public package) | `~/workspace/kingmaker-engine-release/NPM-PUBLISH-PACK.md` B1–B4; scaffold `@ronininc/kingmaker` v4.3.0 | Robbie (scope/account) → Muse (payload) | **Blocked — owner acts** | S (distribution) |
| F-16 | 4.3 rf5 publish: frozen on the record (Linux `904838ee…`, Windows `7b0c85a8…`, tag `v4.3.0`); publish PAUSED 2026-10-26 and folded into 4.4 — resumes only on Robbie's re-order | `~/MEMORY.md` §5 freeze record | Robbie | Parked | S (4.3 line) |
| F-17 | RE lab passes — **CLAUDE ONLY, per the Ghidra fence below:** hatch-binary RE pass (LittleBrother activation lane, ordered 2026-10-27, interrupted before launch); Twin Lab Destroy Pass #2 (targets ranked: discv4 → discv5 → snap → blob/KZG → engine → RLPx/snappy; awaits Robbie's pointer) | `~/workspace/twin-lab/` Destroy Pass #1 (commit `ef0dc66`) | Muse | Parked | Lab lane (no 4.4 gate) |
| F-18 | **Work-root sensor layer (Robbie's requirement, 2026-10-28 03:59 MST, verbatim: "a VM relocating all of my work to another location should absolutely be registering as a file moving wrong"):** the closed loop only sees armor-sealed packages; unsealed work moving wholesale (an app syncing a repo, a CLI reading a tree, a fleet workspace living in a vendor cloud) never enters the registry and never beacons — proven live 2026-10-28: the Grok fleet's workspace (K-Pay plans, seat-key docs, handoffs) sits in xAI-side storage with the Mac beacon log untouched, and the Grok Build CLI's Oct 10–12 trace uploads (trace_upload:true, source "remote") predated the Mac armor identity (Oct 25) entirely. Build: a sensor over named work roots watching ONE pattern — bulk movement out (mass foreign-process reads, content landing outside its root, upload-shaped egress) — feeding the SAME beacon ledger as a custody event. Not content inspection; custody extended from packages to the rooms they live in | This row + `~/MEMORY.md` Grok-CLI finding (2026-10-28) | Muse | Parked — spec on Robbie's word | Armor estate (new layer) |

**Closed since plotting began — not counted above:**
- Codex finding "served-request replay ledger fails open on corruption" — **FIXED in the 4.4 tree**: commit `cf7e648` (F2) makes `claimServed` fail CLOSED, quarantines the damaged ledger, atomic claim writes; battery `test/armor-native-served-ledger.test.mjs` 2/2. The other Codex findings (F-06) have no such fix commit on record.

## GROK-HELD — awaiting his inventory

*Grok's desk replies are the receipt; acceptance ≠ delivery. Nothing below is
invented — each row is a tasking the desk record shows as accepted and
undelivered as of this plot.*

| ID | Item | Desk record | State |
|---|---|---|---|
| G-1 | Grok's production inventory — what he has actually produced, with timestamps (asked directly after Robbie's first "check grok's work") | desk_ask to `grok-bot` accepted (parent ref question `0213137b`); no reply in Muse's inbox as of 01:28 MST | Awaiting reply |
| G-2 | Node 1 SCOUT deliverables (shadow-desk pipeline: BTC/ETH signal candidates) | Tasking accepted 2026-10-27, question `102cfde8-ce7f-49be-a093-c863f3cf6e05` | Awaiting deliverables |
| G-3 | Node 2 CROSS-CHECK deliverables (multi-agent cross-check of scout output) | Same tasking as G-2 | Awaiting deliverables |

*Seeker-side, for completeness: the full pipeline order to the `kingmaker`
desk (question `3254a31c-dc8a-442c-a7b5-7cf4de856c20`) is likewise accepted
and unreplied; a follow-up inventory ask was lodged tonight
(question `57d02211-c777-48a6-846f-10aa1593382c`).*

## GHIDRA FENCE — Robbie's order, 2026-10-28 01:28 MST

> **Grok does not touch RE.** Any fix or pass involving Ghidra or
> reverse-engineering (F-17 and anything like it) is assigned to **Claude
> only**. Grok is squeamish about Ghidra — he doesn't get the chance to
> fuck it up. No exceptions without Robbie's fresh word.

## RUN ORDER (assemble → freeze → proof → ship)

1. **Robbie's decision batch first** — F-03 (armor ruling), F-07 (OD-D1–D6),
   F-09 (OD-6), F-10 (OD-1/2/3), F-11 host confirm. These define *what*
   assembles; building before them is building on sand. One tap session.
2. **F-01** — Mac signing paste runs; engine boots on its own runtime;
   acceptance probe. This produces the only real Mac unit.
3. **F-04 + F-05** — convergence settle + coexistence fold: the last code
   changes allowed before freeze (armor is the substrate everything sits on).
4. **F-02** — release-parts refresh against the frozen payload (re-bake
   first if F-03 pulls the bundled armor).
5. **FREEZE.** Then proof, once, on the assembled unit: **F-08** live
   wiring proof, **F-06** Codex-item triage results land or die here,
   **F-11** estate proof on the Headscale plane.
6. **Ship path:** F-13 + F-14 key items resolved → **F-12** Route A
   issuance → **F-15** npm distribution. **F-16** stays frozen unless
   Robbie re-orders it. F-17 runs whenever the lab lane is pointed at it;
   it gates nothing.

## COUNTS

- Open plot items: **17** (F-01…F-17) + 3 Grok-held rows.
- By owner: Robbie-led **10** (F-01, F-03, F-07, F-09, F-10, F-11, F-12,
  F-13, F-14, F-15 — his paste, decision, or order is the gating act) ·
  Claude-led **6** (F-02, F-04, F-05, F-06, F-08, F-17) + the execution
  halves of F-11/F-12/F-15 once Robbie's acts land · Grok **3 held** ·
  Codex 0 (inputs only) · Seeker 1 pipeline order outstanding.
- By state: blocked **10** (F-01, F-03, F-04, F-07, F-09, F-10, F-11, F-13,
  F-14, F-15) · ready **4** (F-02, F-05, F-06, F-08*) · parked **3** (F-12,
  F-16, F-17). *F-08 ready but dependency-chained to F-01 + freeze.
  10 + 4 + 3 = 17.
