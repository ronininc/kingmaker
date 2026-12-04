# S1 · MODEL & CODEGEN — handoff 2026-08-06 (line-lead authored; station predated the protocol)

**Job:** swap commercial CodeGen off the non-commercial `qwen2.5-coder:3b` to the Apache-2.0 `qwen2.5-coder:7b`.

**Key finding:** the 7B swap was **already live** — `selectOllamaModel('codegen', …)` in `sovereign-ollama-orchestrator.ts` already prefers `qwen2.5-coder:7b` and denylists the NC `:3b` via `NON_COMMERCIAL_MODEL_DENYLIST` (+ variant/quant tags). No selector change needed; the gate already holds.

| Change | File | Effect |
|---|---|---|
| comment `3b (NC)` → `1.5b (Apache-2.0)` | `server/src/runtime/coding/local-model-provider.ts` | removes a stray NC reference |
| fixture `qwen2.5-coder:3b` → `:1.5b` (Apache) | `tests/apple-silicon-capacity/run.ts` | capacity planner test no longer "selects" an NC model |
| (merge) kept HEAD's richer OLL-01J granite + OLL-01K variant-tag gate tests | `tests/ollama/run.ts` | S1's simpler OLL-01J was subsumed; not taken |

**Verified (merged tree):** `tests/ollama` 15/15, `apple-silicon-capacity` PASS, `tsc --noEmit` 0. Manifest kept at HEAD baseline (regen is a real-build step, not a worktree merge).

**Operator one-time step:** `ollama pull qwen2.5-coder:7b` to install the Apache-2.0 weights.

**Next S1 pickups:** sweep for any remaining stray `:3b` references outside the failure-classifier fixture; for 24 GB+ Macs, offer `qwen3-coder:30b-a3b` (Apache MoE, ~3B-speed) as the stronger tier; keep `qwen3:0.6b` for the fast reasoning lane.
