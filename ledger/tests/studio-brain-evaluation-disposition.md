# Studio original-model evaluation — disposition (received 2026-12-26 17:32 MST)

Full report text: delivered by Robbie in main chat, 2026-12-26 17:32 MST. Raw receipts and per-request outputs remain on the Studio in the report's named QA folders. This file is the VM-side index of what it establishes.

## Final disposition
NOT QUALIFIED — all nine tested original stock candidates failed at least one critical deliverable requirement. No automatic selection, production routing, flagship, or governance authorization inferred. Kingmaker and Solomon scored on distinct fictional text lanes; actual governance/execution paths were NOT verified. APK work on hold.

## Host and method (as reported)
Apple M5 Ultra, 96 GiB, Ollama 0.40.21 native Metal, isolated localhost ports, one model resident at a time, temp 0 / seed 42, actual context 4096 for all preflight/subset calls, no downloads beyond the five verified stock checkpoints, no tools, no code execution, no real data. 1,201 local inference requests across distinct batteries.

## Published-subset diagnostics (locked first-10 each: GSM8K, MATH500, IFEval, MMLU-Pro; strict local scorers, not official scores)
- gemma4:e2b 27/40 (8 length cuts) — led the subsets
- gemma4:e4b 25/40 (8 cuts)
- gemma3:4b 22/40 (0 cuts)
- qwen3:4b 18/40 (20 cuts)
- ministral-3:3b 15/40 (7 cuts)
- qwen2.5-coder:7b 14/40 (1 cut)
- granite4.1:3b 13/40 (0 cuts)
- qwen3.5:4b 8/40 (29 cuts — native thinking ate the 2048 cap; think:false preflight was 100% Kingmaker / 83.3% Solomon)
- gemma4:26b 7/40 (32 cuts)

## Product qualification (7 artifact tasks per lane, static review only, no execution)
- All nine reconciliation CSVs failed at least one critical row/format. No webpage fully accepted. No parser runtime-verified (Gemma3 4B and Gemma4 26B parsers source-only partial after manual inspection).
- Qwen3.5 4B alone completed the decision brief and the exact optimal schedule.
- Gemma4 26B had the strongest customer draft + decision brief among old stock, still failed reconciliation and schedule.

## Continuity (separate battery, SHA c1f1d406…)
- Gemma4 E2B + read-only lexical retrieval: 12/12 synthetic record recall at 512 and 1024 context, 10/12 at 2048; LongMemEval-derived restricted projection 6/12; teach-once transfer 2/3. Strong candidate for simple static local record recall only.
- Gemma3 4B fabricated absent fields at every context (0/6 missing-field abstentions under rolling/retrieval).

## Parallel drafting (Gemma4 E2B, classical batching, SHA 9a4401da…)
- 4 lanes: 2.00× throughput vs serial (5.337 vs 2.664 drafts/sec), byte-identical outputs across cohorts; individual latency rose. 8/12 drafts met strict all-facts+heading+grounding; none ready to send as-is. Classical slots, not quantum.

## Evidence register prototype (SHA 396545af…)
- Standalone stdlib Python fictional-evidence register: 11/11 tests passed; corrections invalidate dependent conclusions; hash chain detects internal inconsistency only, no signature/provenance authority. QA prototype, not integrated production governance.

## Installed desktop signatures (2026-12-26 17:22 Phoenix, SHA 5d9fc889…)
- Launcher 0.4.2, Kingmaker 4.6.4, Scripture Armor 1.4.2, Solomon 1.0.0: codesign --verify --strict passed and stapler validate passed on all four installed Studio bundles. Proves the installed bundles only, not that latest repo work is in them.

## Exclusions and gaps named in the report
- muse-glimmer-1.5 was in the catalog but NOT among the nine tested (absent from local original inventory). The only Glimmer evidence remains the historical Studio run: coding 6/10, agentic fixture 5/5, context beyond 32K but not 1M — historical benchmark, not current integration proof.
- qwen3-coder:30b excluded: local config digest file length 542 bytes vs manifest 539; not repaired or loaded.
- Third-party checkpoint variants and modified models were not evaluated (so: no abliterated builds, no Open Jev in this battery — stock originals only).
- Not established: full published datasets/scorers, executed code verification, peak host RAM, device-tier ceilings, physical device tests, end-to-end privacy/approval enforcement, long-context reliability under load.
