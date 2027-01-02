# The Ledger — Ronin's published state

Published 2027-01-01 by the owner's order, ahead of outside scrutiny, so the honest state is on the record in the open: what was found, what was fixed and at what grade of evidence, what is still open, and the tests behind all of it.

## Contents

- **[LEDGER.md](LEDGER.md)** — the ecosystem audit-clearance ledger of 2026-12-26. Every finding from the audit carries a disposition: FIXED at a stated grade, SEAT, OWNER-ONLY, WALLED, or PREPARED. The A15 Armor publish gate is **not cleared** and the publish hold stands. Production readiness is **not** achieved. Published verbatim; only the framing header at the top was added for publication.
- **Lane dispositions** — the per-lane detail the ledger summarizes:
  [launcher](launcher/DISPOSITIONS.md) · [solomon](solomon/DISPOSITIONS.md) · [armor](armor/DISPOSITIONS.md) · [ronin-crm](ronin-crm/DISPOSITIONS.md) · [orosolu](orosolu/DISPOSITIONS.md) (+ [work orders](orosolu/WORK-ORDERS.md)) · [standalone](standalone/DISPOSITIONS.md) · [home-kingmaker](home-kingmaker/DISPOSITIONS.md) · [core-gates](core-gates/DISPOSITIONS.md)
- **[ACCEPTANCE-CHECKLIST.md](ACCEPTANCE-CHECKLIST.md)** — the 10-item acceptance checklist from the December 31, 2026 Kingmaker & Solomon handoff. It is the standard the stack is now governed by. All 10 items are open.
- **[tests/](tests/)** — the test and evaluation record, indexed below.

## How to read the grades

A grade names the strongest evidence actually behind a claim, and it is never upgraded after the fact. Fixture-grade means tests passed against fixtures or a VM tree. Source-grade means the fix exists as source a build seat must still compile and retest. A real-run result means the thing itself was executed and its output recorded. End-to-end means the installed product completed a real user task. Where a document states its own limits, those limits are part of the result.

## Test index

### Present — the artifact is in `tests/`

| Test / evaluation | Date | What it proves | Grade and limits |
|---|---|---|---|
| Studio brain evaluation — [disposition](tests/studio-brain-evaluation-disposition.md), [failure breakdown](tests/studio-brain-evaluation-failure-breakdown.md) | 2026-12-26 | Nine stock Brain Library candidates run on the Studio (Apple M5 Ultra, Ollama, 1,201 local requests): published-subset diagnostics, seven artifact tasks per lane, continuity and drafting batteries. Verdict: **NOT QUALIFIED** — all nine failed at least one critical requirement; every reconciliation CSV failed. | Real-run on Studio hardware. Static review only for generated code (nothing executed); the documents state their own exclusions (two candidates not tested, named in the files). |
| Ajax-9B local evaluation — [results](tests/ajax-9b-results.md), [diagnosis](tests/ajax-9b-diagnosis.md) | 2027-01-01 | An outside 9B model (PewDiePie's Ajax-9B, Qwen3.5-9B fine-tune) run bare against the same task shapes the Studio battery used: arithmetic **PASS**, decision brief **PASS**, exact optimal schedule **PASS**, missing-data honesty **PASS** with a recorded caveat, reconciliation **FAIL** (never completed on this machine). The diagnosis file maps the installed-path faults behind the December 31 Solomon failures. | Real-run, CPU-only VM at ~1–2 tokens/sec. The reconciliation failure is a completion failure on this VM, not an observed logic error; the model's reconciliation capability is ungraded until a Studio run. No tool use was given or claimed. |
| Dory looped-brain runner — [status](tests/dory-runner-status.md), [pilot results (JSON)](tests/dory-pilot-results.json) | 2026-12-27 | Loop-1 parity proof for the looped-brain distillation runner: max logit difference **0.0**, perplexity identical (13.266) between the stock path and the runner at loop 1, on Qwen2.5-Coder-1.5B-Instruct. Untrained loops ≥2 measured and quantified (fixed point after pass 2). | Real-run evidence on the 1.5B pilot. The pilot was substituted because the intended abliterated 27B source was unavailable in loadable form; the abliteration-retention gate is unexercised. Training stages are **not run** — they need a GPU seat, an open owner decision. |
| Twin scan of ronininc.org — [report](tests/twin-scan-report.md) | 2026-12-20 | A full scan of the public site with the Brain Library pin proven live: the pinned model answered all 48 brain-lane check-coverages. Findings include a HIGH (broken payment links) with executed proof. | Grade **PARTIAL**, per the report itself: 0 of 274 registered arsenal tools executed — structurally impossible on the Linux bundle; every non-firing tool is named with its reason in the report's activation table. |
| Agent tollbooth — [build report](tests/tollbooth-build-report.md), receipts: [contact unit](tests/tollbooth-receipt-contact-unit.md), [ledger report](tests/tollbooth-receipt-ledger-report.md), [payer appeal](tests/tollbooth-receipt-payer-appeal.md), [price change](tests/tollbooth-receipt-price-change.md) | 2026-12-20 | The pay-per-crawl gate's behavior against its fixture suite and unit receipts. | Fixture-grade, per the build report. **Not deployed.** |
| Kingmaker rewards plugin — [receipt](tests/rewards-plugin-receipt.md) | 2026-12-25 | The rewards engine run end to end locally: **17 passed, 0 failed**, with the exact commands recorded. | Real-run, local only. Proves the plugin's mechanics, nothing about a shipped product. |
| Overlay dismissal — [receipt](tests/overlay-dismissal-receipt.md) | 2026-12-25 | The overlay-dismissal module against local fixtures: **17/17 checks passed**, including proof of exactly what was and was not clicked. | Fixture-grade. No live site, ad network, or third-party service was touched. |
| Solomon declared-proof matrix — [release audit](tests/solomon-declared-proof-matrix-2026-08-02.md) | 2026-08-02 | 389 declared proof commands on the then-current Solomon flagship tree: **337 PASS, 0 FAIL, 52 DEFERRED** (deferred is never promoted to pass). | Real-run on that tree, which is an older tree than current source. Included with its date; it is not evidence about the current installed build. |
| Solomon governance round trip — [receipt](tests/solomon-roundtrip-receipt.md), [proof-run log](tests/solomon-roundtrip-proof-run.log) | 2026-12-20 | The Solomon → Kingmaker → Solomon round trip executed end to end in this VM: **21/21 checks PASS** (proof command exit 0) across four scenarios — a governed delivery with Solomon present, a governance canary blocked with nothing delivered to the user, six pre-governance delivery attempts all refused, and full-power Kingmaker-only operation with Solomon absent. (A different battery from the August proof matrix above.) | Real-run of a **purpose-built spine**: the routing, governance, signing, and delivery code executed live, but the workers behind the ports are **labeled test doubles**, and the governance/signing functions are a plain-JS port of the upstream TypeScript. **Not the installed TSS product** — it proves the spine's discipline, not the shipped Solomon. The receipt states these limits itself. |
| Launcher lane report — [report](tests/launcher-lane-report-2026-12-20.md) | 2026-12-20 | A **negative result**, published as-is: the Launcher's simultaneous-account (multi-tenancy) core was found built but never wired in the shipped tree — the account-profile owner is initialized `None` and never assigned — so multi-tenancy was **not** end-to-end proven in the shipped app. The report is the defect list and the fix. | Source-inspection and fixture grade. End-to-end proof of the shipped app is Mac-seat work and remains open (see L01/L06 in the ledger). A VM end-to-end proof of the session-index code itself exists — next row. |
| Launcher multi-tenancy VM proof — [artifacts](tests/launcher-vm-proof/) (`five_account_e2e.rs`, `account_session_index.rs`, and the compiled `five_account_e2e` and `session_index_test`) | 2026-12-20 | The Launcher's real session-index code run end to end in this VM against an in-memory Store: **five accounts live simultaneously, signing one out leaves four, parallel exit clean — PASS.** | Real-run, VM grade. Proves the session-index code, not the shipped app: what does not exist is Mac-seat end-to-end proof of the shipped Launcher (see Not present). |

### Not present — what is still missing

Listed here rather than reconstructed. Each line states exactly what exists and what does not:

- **Armor tool-wiring brain proof (14/14, 2026-12-21)** — the wired-tool count (267 of 274) lives in the tool registry itself; no standalone proof artifact was filed.
- **Launcher multi-tenancy — Mac-seat end-to-end proof of the shipped app** — does not exist. A VM end-to-end proof of the session-index code is published above; the shipped Launcher on the seat has never run multi-tenancy end to end, and the lane report above documents the wiring defect behind that.

### Lane-internal suites

The audit lanes ran their own suites (Ronin CRM 17/17 standard and 14/14 strict checks, OroSolu 29/29 patched tests, the standalone-app suites, Armor's 8/8 VM checks, the Launcher JS suite at 180/182). Their results are reported inside each lane's DISPOSITIONS.md, published above; the raw run logs are not separate artifacts.

## What this package is not

It is not a release, a certification, or a claim that any product is production-ready. It is the working record: findings, fixes at their true grades, the open checklist, and the tests — published so anyone can check the distance between the claims and the evidence for themselves.
