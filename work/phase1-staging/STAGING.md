# PHASE 1 STAGING — daemon-as-resolver (PREPARED, NOT BUILT)

Prepared by the 4.4 build coordinator, 2026-10-26, during the Phase 0 opening pass.
Phase 1 opens only when the Phase 0 entry criteria below are met. Nothing in this
document is built; it exists so Phase 1 can start the moment Phase 0 reports.

Source of scope: BUILD-PLAN.md Phase 1 (items 1.1–1.5).

## Entry criteria (all must hold before Phase 1 build starts)

1. Lane A FOLD-REPORT.md in: merged geometry carries the converged public armor line
   (v4 + v1.1.1 + the 2026-10-26 v2-fix delta), engine trio re-point list recorded.
2. Lane B SWAP-REPORT.md in: seal swap classified (wholesale vs surgical), compat
   risks named, swap checklist available for the merge.
3. Lane C SERVICE-REPORT.md in: vaultd supervision state verified (not per the plan's
   stale premise — per the actual linux/mac/windows trees), remaining gaps listed.
4. Lane D WIRING-INVENTORY.md in: tool registry complete; TS-runtime gap list known
   (Phase 0.3's Phase-0-closable part identified).
5. The Phase 0 merge itself (fold applied to the real src-private line, trio re-points
   applied) is a SEPARATE coordinator step with its own verification — Phase 1 builds
   on the merged line, never on a lane copy.
6. Acceptance batteries enumerated by path before any merge: merged-geometry batteries
   (integration 36/36 class, widening 11/11 class, restart probe) + public battery
   (431/431 class) + cross-line round-trip. Proof counts only in the shipping layout.

## Decisions that must be taken AT Phase 1 build start (recorded, not pre-made)

- **1.1 mediation point (the plan's own fork):** engine egress routes THROUGH the
  daemon, OR the daemon's registry folds into the egress path. One mediation point,
  chosen at build start and recorded in the Phase 1 build record. Not chosen here.
- **2.7 frame version (spills into Phase 1's registry work):** frame v5 vs a
  v4-compatible extension for canary-free return-match — plan leaves it to build
  start; Phase 1 staging does not pre-decide it, but the choice affects 1.2's
  implementation and is flagged as a Phase 1/2 boundary decision.

## OD encounters staged (flagged, never defaulted)

- **OD-1 (parked modes — relay / direct-residual / legacy-plain):** Phase 1
  completeness and Phase 2 uniform-refusal completeness are explicitly blocked by
  OD-1 per the plan. Phase 1 staging therefore scopes 1.1–1.5 to the non-parked
  modes and records parked-mode handling as OD-1-pending in every Phase 1
  deliverable. The public claim "blocks everything except the one thing it's
  looking for" cannot be made at full strength until OD-1 resolves.
- **OD-3 (Node default headers):** plan defaults to FIX in 2.4 pending Robbie's
  word; Phase 1 staging notes the resolver owns the surfaces 2.4 closes, so the
  Phase 1 design must not bake header behavior in anywhere 2.4 would have to
  rip out. No default taken here beyond the plan's own.
- **OD-2 / OD-4 / OD-5 / OD-6 / OD-7:** no Phase 1 encounter expected. OD-2 is
  Phase 5 paper (JV terms — flag only, never invent). OD-4 gates Phase 10
  addressing. OD-6 (M.1/M.2) gates 10.5; the plan's recommendation (M.1 lands
  with Phase 3) is noted for the Phase 3 staging, not decided here.

## Phase 1 work breakdown (as staged lanes, to be spawned at open)

- **1.1 Mediation:** binding registration; no issuance record, no egress;
  fail-closed drill shape (daemon stopped → refusal + beacon, never a log line).
- **1.2 Responder pinning:** grep-provable end state — zero bare `openInbound`
  call sites; relay opener authenticates sender + checks `frame.expiry` pre-serve.
- **1.3 Resolution tree:** resolver API on the daemon (RESOLVED with chain /
  UNRESOLVED / REVOKED); `classify()` and serving surfaces consume the verdict.
- **1.4 Cartography:** contact-keyed catalog as a VIEW over existing ledgers
  (testimony formats unchanged); `estate-events.jsonl` gains a reader; verdicts
  (known / watch / hostile) per contact with rule-or-owner attribution.
- **1.5 Beacon homing:** beacon events into `buildSyncView`; mesh beacon message
  type; reporting-node fingerprint added to beacon records. Sight, not strike —
  no automated retaliation anywhere in the design.

## Assembly discipline for Phase 1

Phases assemble before they test: 1.1–1.5 land as one assembled daemon build on
the converged line, frozen, then the plan's drills run once against the shipping
layout (daemon-stopped egress refusal, forged-responder battery on every leg,
resolution drills a–d, two-node beacon-arrival drill). No proof rounds on loose
pieces.
