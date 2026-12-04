# D1 SETTLEMENT — Stage 0 discrepancy D1 (armor byte-set convergence evidence)

**Settled:** 2026-10-28 ~01:35 MST, by Muse (parent-ordered under Robbie's "Do them all," 2026-10-28).
**Question:** does the production armor tree (commit `a4e13f0855c9481aa96140ae475ecfc4b47eae30`, living on Robbie's Mac at `~/scripture-armor`, present in NO local git repo) match the local `scripture-armor-v2` tree (`c53282112bbe893ad18279e775ecd6e957aa47e5`)?
**Method:** device bridge `files.upload` (Mac → VM, read-only; nothing written to the Mac) pulled the four key files from the Mac tree; sha256 computed locally on the uploads and on every local byte-set. Cross-checked against the Stage 0 freeze record (`STAGE-0-FREEZE.md`, commit `37d6c33`).

## Verdict table (sha256, measured this session)

| File | Mac production (`~/scripture-armor`) | v2 (`c532821`) | Standalone (v1.0.0) | In-unit (merged-tree) | Verdict: Mac = v2 | Verdict: Mac = standalone | Verdict: Mac = in-unit |
|---|---|---|---|---|---|---|---|
| `armor.mjs` | `d5365c48e93488090136a2f5ba860209936eeae7f043eb9a45545c38f71f2365` (125,143 B) | `d5365c48…` (125,143 B) | `712dc3ca…` (44,712 B) | `ea2ff10e…` (119,210 B) | **MATCH** | DIVERGE | DIVERGE |
| `vaultd.mjs` | `c85289bab4a8c1f50e82e77b690cd6617b0d330f6f6e84a120585ccf510400df` (197,631 B) | `c85289ba…` (197,631 B) | `d68eca69…` (23,779 B) | `f5457278…` (177,260 B) | **MATCH** | DIVERGE | DIVERGE |
| `airlock.mjs` | `d7a6880e0b144217974d4ad85d2c88712d393dd2d203c76f87059e857dadcc59` (18,961 B) | `d7a6880e…` (18,961 B) | *absent from tree* | `7435188e…` (16,326 B) | **MATCH** | DIVERGE (absent) | DIVERGE |
| `package.json` | `1759a77cd84809b028163dff63a7411497ca2dc418553df1b63e7c57e7f12a7d` (846 B) | `1759a77c…` (846 B) | `bc0e9fda…` (550 B) | `96c8bc39…` (795 B) | **MATCH** | DIVERGE | DIVERGE |

Versions: Mac production `package.json` = **1.1.1**; v2 = 1.1.1; in-unit = 1.1.1 (same version string, different bytes — version does not identify the byte-set); standalone = 1.0.0.

## D1 verdict: SETTLED — production == v2

On every file compared, the Mac's production tree is **byte-identical** to the local `scripture-armor-v2` tree at `c532821`. The Stage 0 record's open question ("whether v2@c532821 equals production a4e13f08 is UNVERIFIED") is answered: **it does**, for the load-bearing files. The freeze's D3 finding stands and is sharpened: exactly **two** divergent armor byte-sets remain in play, not three unknowns —

1. **Production/v2 set** (the true line): `armor.mjs d5365c48…`, `vaultd.mjs c85289ba…`, `airlock.mjs d7a6880e…`.
2. **In-unit set** (merged-tree `scripture-armor/`, 156 files at freeze): smaller/older bytes (`armor.mjs ea2ff10e…`); this is the set inside the 4.4 payload of record (`7bbe9b5f…`).
3. **Standalone set** (v1.0.0): a separate, older line — it is the tree VM vaultd runs from; different role, not a fold candidate.

**Scope note (honest):** this settlement covers the four key files pulled from the Mac, not a full 82-file manifest of the Mac tree. The Mac checkout's identity as `a4e13f08` rests on the 2026-10-26 deployment verification; the tree was read as it stands today. A full-tree Mac manifest would require a shell pass on the Mac (Robbie's terminal) and is not needed for the F-04 fold decision, which turns on the load-bearing files.

## Implication for F-04 (evidence for Robbie's ruling — the fold is NOT performed here)

- **Fold target is unambiguous:** when the 4.4 assembly converges its armor, it folds to the **production/v2 byte-set** (`d5365c48…` line). The in-unit copies are the divergent set and are the ones replaced at fold time; nothing in the production line needs to change to meet them.
- **This evidence does not decide F-03:** as of 2026-10-28, Scripture Armor is commercial/private (Robbie's licence change). Whether production armor bytes may ride inside the free Kingmaker payload at all — grandfather or pull — is Robbie's F-03 ruling. D1 only establishes *which bytes are production-true* if they do.
- **Standalone tree:** untouched by this question; it remains the vaultd runtime set on the VM.

*Method artifacts: uploads landed under `~/uploads/` (bridge copies); all hashes above were recomputed locally this session, not carried from the freeze record (freeze values agree where they overlap: v2 `armor.mjs d5365c48…`, standalone `armor.mjs 712dc3ca…`, standalone `vaultd.mjs d68eca69…`, in-unit `armor.mjs ea2ff10e…`).*
