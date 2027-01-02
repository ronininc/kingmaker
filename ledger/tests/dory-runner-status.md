# Runner Build Status — Dory Distill, Kingmaker Looped-Brain Runner

Continuation of the build approved by Robbie 2026-12-26 17:29 MST. First attempt died during environment setup without filing anything. This file is the receipt: a stage with no entry here did not happen.

## Start state (recorded 2026-12-27 00:40 UTC, before any work)

- Folder `~/workspace/dory-distill-2026-12-26/` holds METHOD.md, TARGET-27B.md, LIBRARY-SWEEP.md, RECEIPT.md (morning build) and `runner/` containing ONLY a Python venv at `runner/.venv`. No runner code exists.
- Host (this VM): 4 CPUs, ~8 GB RAM total (~6.4 GB free at start), 61 GB disk free, no GPU. CPU-only work is the only option here; anything needing a GPU seat is a wall to record, not to route around.
- Plan per METHOD.md Stage 0 and the RECEIPT.md wake-up order:
  1. Verify the existing venv (python, torch, transformers). Install CPU torch if missing. Do not rebuild the venv unless broken.
  2. Build the looped-brain runner (safetensors stack + loop sidecar; block applied k times; full-attention KV from last pass only; recurrent state carries across passes; positions fixed across passes).
  3. Loop-1 parity proof (Stage 0 gate) BEFORE any looped run. Parity failing means stop and fix the splice, never proceed.
  4. If parity passes: the 1.5B coder pilot per METHOD.md / LIBRARY-SWEEP.md.
  5. Final entry: what is built, what is proven, what is open, exact walls.

## Stage log

### Stage 1 — venv verification (2026-12-27 00:41 UTC) — PASS

Existing venv at `runner/.venv` is intact and complete; nothing installed, nothing rebuilt.

- python: 3.12.3
- torch: 2.16.0+cpu (already present; CUDA not available, as expected on this VM — CPU torch install was NOT needed)
- transformers: 5.27.1 (imports clean)
- safetensors: 0.8.0
- accelerate: 1.16.0
- numpy: 2.5.5

Evidence grade: real-run (imports executed in the venv).

### Stage 3 — loop-1 parity proof + 1.5B coder pilot (2026-12-27 01:13 UTC) — PARITY PASS, EXACT

Pilot executed end to end on CPU (BF16, batch 1, no cache, greedy) against Qwen/Qwen2.5-Coder-1.5B-Instruct with the sidecar block at layers 8-19. Full numbers in `runner/pilot_results.json`, log in `runner/pilot.log`.

Splice cross-check: analytic per-layer count 46,797,824 equals the actual safetensors tensor count for every one of the 28 layers (single unique value, match: True). The splicer's config math is verified against the real stack.

**Parity (the Stage 0 gate): PASS, and exact, not within noise.**
- All 4 probe prompts: max abs logit diff 0.0, mean abs logit diff 0.0, argmax agreement at every position, identical next tokens (stock path vs runner at loop 1).
- Held-out text perplexity: stock path vs runner loop 1 diff 0.0 (base PPL 13.266).
- Loop-1 schedule identity check: True (expanded schedule at loops=1 is the original module objects in the original order).
- This is METHOD.md's arithmetic claim measured: a weight-shared block run once is the original network, and the runner + sidecar plumbing introduces zero drift. Gate 5's loop-1 clause (serving output matches base) is satisfied by the same measurement.

**Drift at loops >= 2 (pre-training measurement, expected, now quantified):**
- Held-out perplexity: loops 1 = 13.266; loops 2 = 3941.606; loops 3 = 3941.606; loops 4 = 3941.606.
- Greedy generations: loop 1 clean and correct on all probes (fibonacci code, "Paris", "42"). Loops 2 and 4 produce identical garbage text. An untrained splice does not loop usefully, exactly as METHOD.md states; this is the gap Stage 1 loop stabilization exists to close.
- Fixed-point finding (verified by a follow-up diagnostic, not assumed): schedule lengths are correct (28 / 40 / 52 / 64 layers for loops 1/2/3/4), max logit diff loops2-vs-3 = 0.0 and loops3-vs-4 = 0.0, while loops1-vs-2 = 26.8125. After the second pass, the block's transformation reaches an exact fixed point in BF16: further passes are bitwise no-ops on this stack. Passes 3 and 4 therefore add cost and change nothing until training breaks the fixed point. Recorded as a measured property of the untrained splice, not a runner defect.

Evidence grade: real-run throughout (executed inference on the real weights, hash-verified).

### Final entry — what is built, what is proven, what is open (2026-12-27 01:15 UTC)

BUILT (all in `~/workspace/dory-distill-2026-12-26/runner/`):
- `splice.py` — cadence-aware block splicer emitting `kingmaker-loop-sidecar/v1` sidecars; weights never modified.
- `looped_runner.py` — the Kingmaker looped-brain runner: safetensors + sidecar loading, per-request loop count (sidecar default 2), weight sharing by construction, METHOD.md state rules in full-sequence form.
- `pilot.py` + `pilot_results.json` + `pilot.log` — the Stage 0 / pilot driver and its recorded output.
- Pilot weights: Qwen/Qwen2.5-Coder-1.5B-Instruct BF16, SHA-256 verified against the published oid, with sidecar (block layers 8-19) at `models/qwen2.5-coder-1.5b-instruct/loop_sidecar.json`.

PROVEN (real-run evidence):
- The existing venv was intact (torch 2.16.0+cpu, transformers 5.27.1); nothing needed installing.
- Splice math: analytic per-layer parameters match the real tensors on all 28 layers.
- **Loop-1 parity: exact. Max logit difference 0.0 across all probes; perplexity difference 0.0.** The Stage 0 gate passes on the pilot stack.
- The runner executes loop counts 1-4 with correct schedules, and the untrained splice's failure mode is measured, not guessed: perplexity 13.266 -> 3941.606 at loop 2, garbage generations, and an exact BF16 fixed point that makes passes beyond 2 no-ops until training.

OPEN / WALLS (named precisely, nothing tuned around):
1. **Training (METHOD Stages 1 and 2) not run — compute wall.** Loop stabilization and depth self-distillation are training runs. This VM is CPU-only with ~8 GB RAM and no GPU; the RECEIPT.md wake-up order sequences training behind the pilot on a GPU seat, and the seat decision (Studio time, a DGX Spark class node, or rented H100s) is Robbie's. The pilot's drift and fixed-point measurements are the inputs Stage 1 starts from. No training was attempted here and none is claimed.
2. **Gate 3 (abliteration retention) unexercised — source wall.** The catalog pilot is the huihui abliterated build; its BF16 source is unretrievable (HF repo gone, verified against the full 161-repo author listing) and its library copy is a GGUF, which METHOD.md bars as a conversion input. The pilot therefore ran on the recorded base model; every mechanics result transfers, no abliteration claim does.
3. **Hybrid qwen3_5 state rules implemented but unproven.** The runner honors the DeltaNet/KV state rules in full-sequence form, but no hybrid model has run through it. The Qwen3.5-2B abliterated shakedown is the next step in the RECEIPT order and is the first real test of those rules.
4. **Eval gates 1, 2, 4 (behavioral battery, benchmark subsets, perplexity-vs-base on a trained model) not run** — they grade an upgraded (trained) model, and no model has been trained yet. Gate 5's loop-1 clause is proven above; its loop-selectability clause is proven by the drift runs.

Nothing was pushed, merged, deployed, published, or sent anywhere. All work is local to this folder.

### Stage 2a — pilot weights sourcing (2026-12-27 00:44 UTC) — deviation recorded, with reason

The pilot named by LIBRARY-SWEEP.md is `huihui-ai-qwen2.5-coder-abliterate-1.5b` (dense Qwen2.5-Coder 1.5B, abliterated). Facts established before choosing weights:

- The Brain Library catalog records this model's only library copy as an Ollama GGUF (sha256 4f3f998a…, 1,117,321,376 bytes) and states "the Hugging Face repo is gone."
- Verified directly: HF API lists 161 huihui-ai repos; none is a Qwen2.5-Coder 1.5B build. The abliterated BF16 safetensors source is not publicly retrievable.
- METHOD.md is explicit: a GGUF cannot be trained and every conversion starts from the BF16 safetensors source. Dequantizing the library GGUF would fabricate weights the model never had; that route was rejected.
- The catalog records the pilot's base as `Qwen/Qwen2.5-Coder-1.5B-Instruct` (Apache 2.0), whose BF16 safetensors are public and whose config is the pilot's architecture exactly.

Decision: the pilot runs on the recorded base model, `Qwen/Qwen2.5-Coder-1.5B-Instruct` BF16. This validates the splice, the runner, and the gate mechanics end to end, which is the pilot's stated purpose. What it does NOT exercise: Gate 3 (abliteration retention) and any claim about the abliterated build itself. Those wait on the abliterated BF16 source being in hand. This substitution is recorded here rather than made silently.

Evidence grade: real-run (catalog read + HF API query executed this stage).

### Stage 2b — runner and splicer built (2026-12-27 00:47 UTC)

Code in `runner/`, alongside the venv:

- `splice.py` — reads a model's config.json, computes analytic per-layer parameters from the config, derives the architecture cadence from config.layer_types when present (period 1 for uniform stacks), chooses the middle block on cadence boundaries mirroring Dory's 14/24/14 proportions, and emits the loop sidecar. Weights are never modified; the sidecar is the only artifact.
- `looped_runner.py` — the Kingmaker looped-brain runner. Loads safetensors + sidecar, expands the backbone layer list for one forward call (pre-block layers once, the block's own module objects repeated k times, post-block layers once), calls the model's stock forward, restores the original list. Weight sharing is by construction (same module objects, parameters stored once). State rules honored in full-sequence form: no persistent KV across passes (last pass only flows onward), recurrent layers reprocess per pass with state computed within the pass, positions derived once per forward and fixed across passes. Loop count is per-request; sidecar default 2.
- `pilot.py` — the Stage 0 + pilot driver: splice cross-check against real tensor counts, parity proof, drift perplexity at loops 1-4, greedy generation samples. Stops before any looped run if parity fails.

Splice executed on the pilot base (config: qwen2, 28 layers, hidden 1536, intermediate 8960, 12 heads / 2 KV heads, tied embeddings, BF16): block = layers 8-19 (12 layers, 561,573,888 analytic params of a 1,310,339,072-param stack), cadence period 1 (uniform full attention, no hybrid state in this stack). Sidecar written to `models/qwen2.5-coder-1.5b-instruct/loop_sidecar.json`.

Evidence grade: real-run for the splice (executed, sidecar on disk); the runner itself is unproven until the pilot executes it.

### Stage 2c — weight download stall and recovery (2026-12-27 00:52 UTC)

- The `hf download` of Qwen/Qwen2.5-Coder-1.5B-Instruct stalled at exactly 768,000,000 bytes of the 3,087,467,144-byte model.safetensors (HF anonymous-download throttling warning was issued; the transfer then stopped advancing, mtime frozen ~6 minutes). Small files (config, tokenizer, vocab, merges) all landed.
- Recovery: killed the stalled transfer, kept its partial file as a byte prefix, resumed with `curl -C -` against the resolve URL. Integrity is not assumed: when the transfer completes, the file's SHA-256 must equal the published LFS oid c1b9b30e907950516ba3c646bdf570d8084c25a6410a0cdca80cf04b11bc13a8 before the pilot runs. A hash mismatch means a fresh full download, not a patch-up.
- Outcome (2026-12-27 01:07 UTC): transfer completed at exactly 3,087,467,144 bytes; SHA-256 verified = c1b9b30e907950516ba3c646bdf570d8084c25a6410a0cdca80cf04b11bc13a8, an exact match to the published oid. The resumed file is byte-perfect and was moved into place as model.safetensors. Full pilot model directory is complete (config, tokenizer, vocab, merges, generation_config).
