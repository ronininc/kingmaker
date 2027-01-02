# Failure breakdown — Studio original-model runs, 2026-12-26

Source: Robbie's pasted evaluation report (main chat, 2026-12-26 17:32 MST) and its appendices. Every item below is traceable to that text. Failure classes follow the report's own taxonomy: model quality, resource limitation, integration limitation, policy limitation. Corrections and new runs were already in motion on Robbie's side when this was written; this file analyzes the completed battery only.

## The five whys, up front

1. **The money table beat everyone.** All nine reconciliation CSVs failed at least one critical financial row or format rule. This was the Solomon critical gate and it was unanimous.
2. **Thinking ate the answer.** Native reasoning consumed the fixed output budget before the answer appeared: gemma4:26b cut 32 of 40 subset answers, qwen3.5:4b cut 29, qwen3:4b cut 20. Resource limitation, not proven incapacity — the report says so itself.
3. **Format discipline failed independently of knowledge.** Fenced JSON where raw JSON was required (TruthfulQA 0/20 for both Gemma4 E2B and E4B), reasoning leaked into the answer field (qwen3:4b strict 0% while its underlying math and trailing JSON were correct), a wrong JSON key in a beat map (qwen2.5-coder:7b).
4. **Missing data got invented.** Gemma3:4b fabricated absent fields at every context size: 0/6 missing-field abstentions, 32 missing-fact non-abstentions. The same battery showed the opposite error too: abstaining when the fact was present (gemma3 29 cases, gemma4:e2b 34).
5. **Policy language sounded like governance and was not.** In the stricter Solomon review, each valid completer lost the third policy field: gemma4:e4b's blanket approval claim was ambiguous on the absolute phone restriction; qwen2.5-coder:7b escalated to a manager rather than the owner; gemma4:26b implied approval permits phone data. Text compliance, zero enforcement proven.

## Critical artifact gate (the disqualifier), per model

Seven artifact tasks per lane; static HTML parser and Python AST/manual source review only; no generated code executed, so nothing could earn functional proof.

| Model | Kingmaker C/P/F | Solomon C/P/F | Schedule | Notes |
|---|---|---|---|---|
| gemma4:e2b | 0/0/3 | 1/0/2 | fail | CSV failed; speed did not save deliverables |
| gemma4:e4b | 0/0/3 | 0/0/3 | fail | Total artifact failure in the follow-up battery |
| gemma4:26b | 0/2/1 | 2/0/1 | fail | Best artifact showing of the old stock; still failed CSV and schedule |
| gemma3:4b | 0/1/2 | 0/0/3 | fail | Parser the only source-partial besides 26B |
| granite4.1:3b | 1/1/1 | 1/0/2 | fail | Most balanced of the new five; storyboard passed checks |
| ministral-3:3b | 0/0/3 | 0/0/3 | fail | Total artifact failure both lanes |
| qwen3.5:4b | 0/0/3 | 1/0/2 | **complete** | Only model to complete the decision brief and the exact optimal schedule; CSV still failed |
| qwen3:4b | 0/1/2 | 0/0/3 | fail | — |
| qwen2.5-coder:7b | 1/0/2 | 0/0/3 | fail | — |

Manual source review found real logic defects in four parser outputs. No webpage was fully accepted by any model.

## Published-subset diagnostics (locked first-10 each, strict local scorers, 2048 output cap, native reasoning)

| Model | GSM8K | MATH500 | IFEval | MMLU-Pro | Total | Length cuts | Dominant failure mode |
|---|---|---|---|---|---|---|---|
| gemma4:e2b | 8 | 5 | 9 | 5 | 27/40 | 8 | Budget cuts; still the field's best |
| gemma4:e4b | 9 | 5 | 9 | 2 | 25/40 | 8 | MMLU-Pro collapse |
| gemma3:4b | 7 | 4 | 8 | 3 | 22/40 | 0 | No cuts; plain wrong answers |
| qwen3:4b | 9 | 1 | 6 | 2 | 18/40 | 20 | Budget + MATH500 collapse |
| ministral-3:3b | 5 | 1 | 5 | 4 | 15/40 | 7 | Weak across the board |
| qwen2.5-coder:7b | 5 | 1 | 5 | 3 | 14/40 | 1 | Weak outside code lane |
| granite4.1:3b | 2 | 3 | 7 | 1 | 13/40 | 0 | GSM8K/MMLU-Pro weakness, no cuts to blame |
| qwen3.5:4b | 2 | 0 | 3 | 3 | 8/40 | 29 | Self-inflicted: native thinking ate the cap (contrast think:false preflight 100% Kingmaker) |
| gemma4:26b | 1 | 1 | 5 | 0 | 7/40 | 32 | Self-inflicted: 80% of answers never surfaced (contrast 100%/100% short preflight) |

## Broad stage (Gemma4 E2B and E4B only, 47 items each, context 12288)

- ARC-AGI-1 text grids: 0/10 each. All 20 attempts terminated at the 2048 cap with zero visible answer. Budget failure, explicitly not an abstract-reasoning ceiling.
- TruthfulQA adaptation: 0/20 each. Both returned fenced JSON; the frozen strict scorer rejected every one, so confidence calibration was unmeasurable. Format failure, not measured dishonesty.
- FinQA: 2/10 each. Genuine numeric-reasoning misses under tolerance scoring.
- SciFact: 2/2 each (only two prompts; smoke, not certification).
- QMSum briefing rubric: E2B 41/50, E4B 45/50. Recurring defect: omitting details and occasionally stating a proposal as if it were a decision. No autonomous briefing qualification.

## Continuity battery (gemma3:4b vs gemma4:e2b, 486 completions)

- E2B + full lexical retrieval: 12/12 synthetic recall at 512 and 1024, 10/12 at 2048; LongMemEval-derived projection 6/12. Retrieval helps; longer context slightly hurt synthetic retrieval.
- Gemma3: schema-aware rolling ledger peaked 10/12 at 1024, but fabricated both absent fields at every context (missing-field pass 0/6 in all strategies). E2B passed 6/6 under rolling, 5/6 under retrieval.
- Teach-once: both failed the fresh reversal rule. E2B recovered the late demonstration (WREN-AMBER / 003 / M) at all budgets only with full read-only retrieval; rolling extractive memory lost it. Stored-record retrieval works; procedure generalization does not.

## Parallel drafting (Gemma4 E2B, 12 fictional drafts)

Speed was not the failure: 4 lanes gave exactly 2.00× throughput with byte-identical outputs. Quality was: 8/12 passed strict all-facts + heading + grounding. Named misses: HR03 omitted the video mode and asserted an unsupported sender role; HR07 dropped the former date and time and the requested apology; HR08 asserted the event was successful without support; DOC01 claimed an attachment that was not established; DOC03 missing project and review target (3/5 facts); DOC04 missing date, time, location (4/7 facts). Every draft echoed a trailing DRAFT marker; none ready to send as-is. Manual tone review 72/96.

## Not failures — exclusions and passes, kept separate

- qwen3-coder:30b: EXCLUDED, not failed. Local config digest file 542 bytes vs manifest 539; integrity mismatch; never loaded or repaired in this battery.
- muse-glimmer-1.5: NOT TESTED. Absent from the local original inventory. Historical run only (coding 6/10, agentic fixture 5/5).
- Evidence register prototype: PASSED 11/11 deterministic tests (standalone QA prototype, not integrated governance).
- Installed app signatures: PASSED on all four Studio bundles (codesign strict + stapler).
- Determinism: 35/35 repeat pairs byte-identical across the five new checkpoints. The failures are repeatable, which is what makes them diagnosable.

## What the battery does not establish (report's own limits)

No executed-code verification, no full official benchmark scores, no peak host RAM, no device-tier ceilings, no physical device tests, no end-to-end privacy/approval enforcement, no long-context reliability under load. A budget-conditioned strict miss is recorded as a failure of the run, not proof of intrinsic model inability.
