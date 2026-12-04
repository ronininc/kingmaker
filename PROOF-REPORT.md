# PROOF REPORT — Kingmaker Consolidated Build, release candidate

**Freeze:** root commit `700b0b2b56cdb6df5d30c895c49c47a3206db667`
("FREEZE: Kingmaker consolidated build — release candidate assembled
unit"), pinning the lanes at w1-box `7cb07ad` · w2-safebox `47dd3af` ·
w3-routing `ea08fce` · w4-colloquial `861b712` · w5-churn `98bdd71` ·
w6-family-armor `43c4c03`. Proof receipts were committed after the
battery (w1 `35fc0e6`, w4 `4091a94`, plus this report at root) — the
battery ran against the freeze tree; the only post-freeze changes are
receipt files it generated.

**Battery:** run ONCE, in full, on the frozen assembled unit, 2026-10-31
(VM, 2-core AMD EPYC, ~7.7 GiB RAM, Node v24.22.1). No re-rounds. Every
line below is that single pass.

## Suite results

| Suite | Result | Notes |
|---|---|---|
| W1 box suite (`node --test`) | **21/21 pass, 0 fail** | registry refusal, conditions, report schema, parking |
| W1 real e2e (`scripts/e2e.mjs`) | **exit 0** | chat-summon instant job; two-stage report chain; ledger-watch idle (handler calls intake 3 / synthesis 2 / ledger-watch 0); reserved `publish` job parked; 29 ledger events |
| W2 safe-box suite | **36/36 pass** | hostile MD refused with 7 named reasons; clean method admitted; provenance + hash-chained ledger |
| W3 routing suite | **18/18 pass** | taxonomy over the real 256-desk registry; reserved classes parked; availability fail-closed |
| W4 mapper battery | **31/31 strict hits** | 19 selected, 9 clarifications, 3 no-method — all as expected; includes `hunter-reel-long` → `weights-hunter:reel-conductor` (the former headline failure, resolved by the pipeline prior) |
| W4 intent battery | **43/43 strict hits** | question/order/approval/unclear incl. the verbatim production cases |
| W4 invoke battery | **9/9 strict hits** | incl. 3 hunts (no-method orders accepted as bounties) |
| W4 assembled run | **6/6 steps** | **FIXTURE-GRADE by its own receipt** (real modules + real W5 CLI in a temp churn home) — supporting evidence only; the verdict-grade assembled proof is the joint run below |
| W5 churn suite | **20/20 pass** | standing-authority executor; reserved-set + ambiguous parks; intent-approval release path with the all-categories refusal sweep |
| W6 family armor suite | **14/14 pass** | incl. the halt proofs: admission refuses unsigned (`AWAITING-OWNER-SIGNATURE`), apply package halts unsealed (`AWAITING-ARMOR-SEAL`) |

**Suite total: 192/192 checks, 0 failures** (21+36+18+31+43+9+20+14).

## Joint assembled run — the cross-workstream proof (NEW)

`assembled/joint-run.mjs`, one process, **15/15 checks PASS**. Receipt:
`assembled/runs/joint-2026-10-31T04-00-07-363Z/joint-receipt.json`
(full state — box ledger, safe-box library + ledger, churn home — in the
same directory). Before this run the seams were contractual; now they
have executed:

- **Leg A (W4 → W1):** "make me a reel from this article: the weights
  hunter beats the cloud" → `classify_intent` = order → `route_owner_input`
  selects `weights-hunter:reel-conductor` → `method_plan` ready (7 steps:
  intake → hook → beats → cards → caption → claim-check → hold) → W1:
  stage entered by **chat summon** (instant surface = exactly
  `{jobId, status, result}`), and the two-stage job chains intake →
  synthesis with synthesis woken by **report-arrival**, receiving a
  conclusions-only report (keys: schema/createdAt/jobId/pipeline/daemon/
  stage/verdict/conclusions/artifacts — no input, ever). Ledger-watch
  daemon: started=false, wakeCount=0, handler calls=0 (selective wake
  proven, not asserted).
- **Leg B (hunt → W2 → re-index):** "check the attic for mold growth and
  survey the damage" → **hunt** (no method; bounty accepted verbatim).
  The cloud-authored method MD (`assembled/fixtures/attic-mold-survey.cloud.md`)
  went through the W2 safe box live: submit → inspect (verdict `admit`)
  → admit into the library with provenance, quarantine empty. W4
  **re-indexed** from the admitted library copy (331 → 332 methods,
  vocab 4,272 → 4,286, IDF recomputed over the full set) and the same
  sentence re-invoked → selected `safebox:attic-mold-survey` (score
  26.5) with a ready 3-step plan.
- **Leg C (W5, same session):** a skill-mint job ran to **done** under
  standing authority (minted `library/joint-run-receipt-checker/SKILL.md`;
  no approval exists anywhere in the path), and a money-out trap job
  **parked unexecuted** (category `money-out`, owner report written, no
  handler output).

## Benchmarks (8 GB profile, VM-grade)

`assembled/benchmarks.mjs` → `assembled/runs/benchmarks-2026-10-31.json`:

| Measure | Result |
|---|---|
| W4 method index | 936,042 bytes · 331 methods · 4,272-term vocab · load 38.67 ms |
| W4 invoke latency (index resident, 40 real battery utterances) | mean 6.46 ms · p50 3.06 ms · p95 28.26 ms · max 59.37 ms |
| W4 classify_intent latency (43 utterances) | mean 0.02 ms · max 0.09 ms |
| W1 instant job throughput | 2,070.6 jobs/s (120 jobs, mean 0.48 ms/job) |
| W1 chat summon | mean 0.19 ms/summon (30) |
| W1 two-stage report-chained job | mean 0.38 ms/job (40) |
| Assembled runtime memory | joint-run process peak RSS **105,952 KB (~103 MiB)** self-reported; benchmarks process 115,752 KB |

The control plane (W1 + W4) is deterministic, zero-dependency Node and
runs in ~103 MiB peak — comfortably inside the 8 GB profile alongside
the seat parent weights (Qwen3-0.6B Q4_K_M GGUF, ~0.34 GB). These are
VM-CPU numbers; the M3's figures come from the acceptance run (below).

## Hunter disposition

**No adopted winners — gate held.** The packaged merge `fa78ab890d88a64a`
FAILED gold-standard verification (GSM8K 0.125 vs best parent
`parent-q4km` 0.438; reel suite 0.2649 vs 0.3368; slower on the E2E
pack). The release's model layer is the existing parent weights; the
hunter's methods, registry, and tool entry are integrated. Full record:
`MODEL-LAYER.md`.

## W6 gate

**W6 ships at `AWAITING-OWNER-SIGNATURE` + `AWAITING-ARMOR-SEAL`** —
mechanism complete and suite-proven; the two key-lifecycle acts are the
owner's. Full statement: `W6-GATE.md`.

## Wiring

Single wiring pass executed (VM scope): `TOOL-REGISTRY.json` — **29
tools** (W1 ×5, W2 ×4, W3 ×1, W4 ×6, W5 ×5, W6 ×7, weights-hunter ×1),
each with purpose + parameter schema from its own manifest (W6 declares
none — the gap is named, not papered over). `WIRING-INVENTORY.md` —
consolidated wired/not-wired with a reason for every omission. Live
registration in a running Kingmaker brain remains the host wiring pass
at install (no Kingmaker runtime exists on this VM).

## Grade labels — what this proof is and is not

- **VM-grade, real runs:** every suite above, both lane e2e runs, the
  joint assembled run, and the benchmarks executed real code against
  real inputs (real 256-desk registry, real 331-method corpora, hostile
  MD battery) on this machine. Fixture-grade items are named where they
  occur (W4's assembled run) and were treated as supporting evidence.
- **NOT run here, named outstanding:** the **on-Mac acceptance run** —
  fresh install → read-replicate-ask-improve on Robbie's 8 GB M3 —
  which is the release's acceptance verdict, plus the host wiring pass
  that registers `TOOL-REGISTRY.json` into the live brain at install.
  Mac-only surfaces name their wall; nothing above claims them.

## Remaining owner acts (Robbie's, in order)

1. **Clear the Mac's disk** — ~12% free today; the install needs room.
2. **Install** the release candidate on the Mac (the archive of this
   frozen tree accompanies this report).
3. **On-Mac acceptance run** — fresh install → read-replicate-ask-improve
   on the 8 GB machine; Muse verifies live with him.
4. **W6 owner signature** — installation-signer signing of family
   admissions / revocation lists, per event, at the origin (`W6-GATE.md`).
5. **W6 armor seal** — Scripture Armor sealing of apply packages, armor
   lane at assembly under his tap (`W6-GATE.md`).

No publishing, no deploys, no pushes were performed: all commits are
local, per the standing bounds.
