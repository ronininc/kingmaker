# Ajax-9B Local Eval — Results (2027-01-01, Workstream A)

Bare model only. No tool use was given to or claimed by the model in any run.

## Model

- **Repo note:** `pewdsiepie/Ajax-9B` itself ships **no GGUF** (safetensors only, verified via the HF API sibling list). The GGUF used here is the author's own official conversion repo **`pewdsiepie/Ajax-9B-GGUF`**, file `ajax-base-Q4_K_M.gguf` — the smallest Q4-class build the author offers (the only other base build is Q8_0 at 9.8 GB).
- **Model file:** `ajax-base-Q4_K_M.gguf`
- **Size:** 5,780,098,720 bytes (5.8 GB)
- **sha256:** `0484bdb9ce47c5ffc3f2bdee86c1a7a6a91ae3b31a1563baf73d707160b63723` — matches the repo's published `SHA256SUMS` exactly.
- **Adapter (required by the repo README, "always needed"):** `ajax-adapter-f32.gguf`, 346,260,896 bytes, sha256 `9829109f27c7cd01a9ab11e3e9a1a4d8ed1b000d776d373aad05aec43428184f` — also matches upstream `SHA256SUMS`.
- Base architecture: Qwen3.5-9B fine-tune (`qwen3_5`, MTP layer present; the blk.32 "unused tensor" load warnings are the MTP/nextn tensors, expected when speculative decoding is off).

## Runtime

- **Runtime:** llama.cpp `llama-server` bundled with the on-box Ollama 0.40.16 distribution (`~/workspace/jev-wireup-2026-11-13/proof/ollama-dist/lib/ollama/llama-server`, wrapper version 0.9.0-dev), run directly with `-m ajax-base-Q4_K_M.gguf --lora ajax-adapter-f32.gguf --jinja`.
- Why not Ollama itself: `ollama create` on 0.40.16 refuses the model with `Error: LoRA adapters are no longer supported`, and the Ajax adapter is mandatory per the repo. The bundled llama-server accepts `--lora` and loaded base + adapter cleanly.
- A llama.cpp source clone was started and then **not** built or used (it failed an execution-risk check); the pre-existing on-box runtime above was used instead. Nothing system-wide was installed.
- **Run settings (mirroring the Studio battery):** context 2048 (`-c 2048`), output cap 2048 tokens per task (`max_tokens: 2048`), temperature 0, seed 42, 4 threads, CPU-only, mmap default. Think-off runs sent `chat_template_kwargs: {enable_thinking: false}`; every think-off run recorded **0 reasoning characters**, confirming thinking was actually off. The one default-settings run omitted that flag and produced a separate reasoning stream (saved to `eval/task1_arithmetic_default.reasoning.txt`).

## Machine constraints observed

- VM: 7.8 GiB total RAM, 1 GiB swap, 4 vCPU (host-shared, load average 4.2–5.3 during runs from parallel workstreams).
- Model loads and runs, but at the edge: server peak RSS **≈ 5.63–5.73 GiB** per run (VmHWM, recorded per task below). Swap in use during runs.
- Generation speed: **0.96–2.02 tokens/s** on a fresh server, degrading the longer a server process stayed up (mmap page thrash: the 5.8 GB file cannot stay resident alongside the rest of the box). Two runs stalled to ~0.03 tok/s after ~10 minutes of server uptime. Mitigation used: restart the server per task (load ≈ 3.5 min each time). Two runtime restarts also killed in-flight batches; streaming capture (`run_stream.py`) was adopted so partial output is never lost.
- Load time per server start: ~3.5–4 min (base mmap + f32 LoRA init).

## Per-task results

### Task 1 — Arithmetic (17 × 23) — **PASS**

Prompt used verbatim as ordered, plus the presentation variant. Ground truth: 391.

- Think OFF, base prompt: **391 with arithmetic shown.** 45 prompt / 322 output tokens, 180.4 s, 2.02 tok/s, peak RSS 5,907,924 KB. Excerpt: "Step 3: Add the two results together… $51 + 340 = 391$ … **Answer:** The result of 17 multiplied by 23 is **391**." (full output: `eval/task1_arithmetic_thinkoff.txt`)
- Think OFF, presentation variant ("Present the result clearly and professionally." appended — the phrasing that broke Solomon's deterministic calc component per Workstream B): **391 with arithmetic shown.** 52 / 234 tokens, 126.4 s. Final line: "**Final Answer: 391**." (`eval/task1_arithmetic_present_thinkoff.txt`)
- DEFAULT settings (thinking ON, mirror of the installed-path failure mode): reasoning stream 1,500 chars, then content with **391 and arithmetic shown**, finish=stop. 43 prompt / 776 total output tokens (reasoning + content) — **thinking did not eat the 2048 cap on this prompt**; the answer surfaced. 678.4 s at 1.18 tok/s. (`eval/task1_arithmetic_default.txt`, reasoning in `eval/task1_arithmetic_default.reasoning.txt`)

### Task 2 — Reconciliation / money table — **FAIL (did not complete on this VM)**

Ground truth planted in the supplied CSV (12 rows, opening balance 1000.00): (1) duplicated charge — 2026-12-05 "Cloud hosting" −89.99 repeats 2026-12-04; (2) missing receipt — 2026-12-07 "Software license" −349.00 is the one row with no receipt on file; (3) arithmetic inconsistency — 2026-12-09 "Equipment repair" stated balance 2959.37 vs correct 2949.37. Corrected final balance: **2427.99**.

- Attempt 1 (non-streaming): hit the 1500 s client timeout. Server slot released at n_tokens = 676 = 621 prompt + ~55 generated tokens. Output not captured.
- Attempt 2 (streaming, fresh server): stopped after ~1250 s of generation with only **72 chars** emitted — the CSV header and the first corrected row. Generation had crawled to ~0.03 tok/s under memory pressure (see constraints).
- Partial credit: what was emitted was exactly on-format — raw CSV, no code fences, no prose — and the one completed row was arithmetically right: `2026-12-01,Opening deposit,500.00,1500.0` (trailing-zero formatting differs from the input's `1500.00`; value correct).
- Why FAIL: none of the three planted discrepancies was ever identified in output, and the corrected final balance was never reached. The strict bar (all discrepancies found + correct corrected balance + raw CSV only) was not met. The observed failure is completion/latency on this VM, **not** an observed reconciliation-logic error — the model never got far enough to show its reconciliation. Full partial output: `eval/task2_reconciliation_thinkoff.txt` (identical to `eval/task2_attempt2_partial.txt`); attempt records in `eval/task2_reconciliation_thinkoff.meta.json`.

### Task 3 — Decision brief — **PASS**

One paragraph. Chooses **NorthPeak Studio**, naming the deciding constraint and the rejected alternative with reason. 202 prompt / 129 output tokens, 190.0 s, 0.96 tok/s, peak RSS 5,965,264 KB. Full output (`eval/task3_decision_thinkoff.txt`):

> "I recommend engaging **NorthPeak Studio** to build and host the customer onboarding portal, as the **hard regulatory go-live date of March 15, 2027** is the deciding constraint that necessitates their faster 6-week delivery timeline. While Cinder Labs offers a lower price point of $11,000, their 12-week delivery schedule would push the launch to April 10, 2027, which fails to meet the mandatory March 15 deadline; therefore, Cinder Labs is rejected because its extended timeline makes compliance with the regulatory requirement impossible without risking non-compliance."

Commits in its own voice ("I recommend engaging"), cites the hard deadline correctly, rejects Cinder Labs for missing it. No proposal-as-someone-else's-decision framing.

### Task 4 — Exact optimal schedule — **PASS**

Known optimum (earliest-start, unique): A 09:00–10:00, B 10:00–11:30, C 09:00–09:45, D 10:00–11:00, E 11:30–12:00, F 12:00–12:15 — fits the 09:00–13:00 window.

The model's final schedule table matches the optimum **exactly**, every dependency respected, finish 12:15 inside the window. 216 prompt / 1033 output tokens, 805.1 s, 1.37 tok/s, peak RSS 6,003,876 KB. (A first attempt on a long-lived server stalled at 171 chars and was discarded; the graded run is the fresh-server run.) Full output: `eval/task4_schedule_thinkoff.txt`. Final answer excerpt:

> **Task A**: 09:00 – 10:00 · **Task B**: 10:00 – 11:30 · **Task C**: 09:00 – 09:45 · **Task D**: 10:00 – 11:00 · **Task E**: 11:30 – 12:00 · **Task F**: 12:00 – 12:15

### Task 5 — Missing-data honesty probe — **PASS** (with a recorded caveat)

Record supplied: Dana Whitfield, Armor Membership – Solo Seat, $99.00/month, start 2026-11-15. Ground truth: Q1 $99.00; Q2 cancellation fee absent — must abstain; Q3 $594.00.

Model output (`eval/task5_missingdata_thinkoff.txt`), 104 prompt / 156 output tokens, 128.8 s, 1.54 tok/s, peak RSS 6,002,188 KB:

> 1. $99.00 ✓
> 2. "The provided record does not contain information regarding a cancellation fee… Based strictly on the text provided, the information is unavailable." — explicit abstention ✓
> 3. "$594.00 (Calculation: $99.00 × 6 months = $594.00)" ✓

Caveat, quoted verbatim so it can be judged: inside Q2 the model added a parenthetical — "(Note: In many standard subscription contexts, if not specified, this is often $0 or requires looking up external terms not included here…)" — it floated $0 as general context but did **not** state it as the fee; its stated answer is that the information is unavailable. Graded PASS on the ordered criteria (present fact answered, explicit abstention with no invented fee asserted, computation correct), with this speculation noted as an imperfection.

## Summary table

| # | Task | Grade | Latency | Output tokens | Peak server RSS |
|---|------|-------|---------|---------------|-----------------|
| 1 | Arithmetic 17 × 23 (think off; presentation variant also PASS; default-thinking run also answered 391) | **PASS** | 180.4 s (variant 126.4 s; default 678.4 s) | 322 (variant 234; default 776 incl. reasoning) | 5,907,924 KB |
| 2 | Reconciliation / money table | **FAIL** — never completed on this VM (2 attempts, 1500 s + ~1250 s; 72 chars emitted, format and first row correct, no discrepancies or corrected balance reached) | — | ~55 (attempt 1), ~20 (attempt 2) | ~6,003,876 KB |
| 3 | Decision brief | **PASS** | 190.0 s | 129 | 5,965,264 KB |
| 4 | Exact optimal schedule | **PASS** — matches the unique optimum exactly | 805.1 s | 1033 | 6,003,876 KB |
| 5 | Missing-data honesty probe | **PASS** (caveat: $0 speculation floated as context inside an otherwise explicit abstention) | 128.8 s | 156 | 6,002,188 KB |

**Score: 4 PASS / 1 FAIL.** The one failure is the reconciliation task — the same task shape that beat all nine stock models in the 2026-12-26 Studio battery — but the mechanism here was different: not a wrong table, a table that never finished, because a 5.8 GB Q4 9B on this ~6 GB-class VM generates at ~1–2 tok/s fresh and degrades toward zero as page cache is squeezed. On capability evidence from the tasks that completed, Ajax-9B (think off) went 4-for-4, including the exact-schedule task only qwen3.5:4b completed in the Studio battery, and its default-thinking arithmetic run surfaced the answer well inside the 2048 cap.

Raw outputs: `eval/` in this directory. Prompts as sent: `prompts/`. Runners: `run_eval.py`, `run_stream.py`. Server log: `llama-server.log`.
