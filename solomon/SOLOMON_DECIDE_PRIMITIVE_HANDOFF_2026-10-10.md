# Handoff — decide(): Solomon's local "System One" decision primitive (2026-10-10)

Branch `feat/decide-primitive` (TSS). Inspired by the pattern behind TypeSafe's Jev; Solomon-native, not a Jev dependency.

## What was built

| Piece | Where |
|---|---|
| `decide(state, questions) → [{answer, probabilities, confidence, escalate, …}]` | `server/src/runtime/decide/decide.ts` |
| Typed questions: **choice** (one label, full probability map), **score** (ordered rubric 2–9 levels + probability-weighted level), **verdict** (yes/no with P(yes)) | same |
| Thresholds the chain acts on: `gateDecision(r, {proceedAt, escalateBelow})` → proceed / review / escalate | same |
| Cold-by-default lifecycle: `prewarmDecider()`, 45 s burst keep-alive (`SOLOMON_DECIDE_KEEP_ALIVE`), `releaseDecider()` unloads at once | same |
| The chain's typed questions + Decision-step hook + audit rows | `server/src/runtime/decide/governance.ts` |
| Optional Jev adapter, OFF by default (`SOLOMON_DECIDE_JEV=1` + `JEV_API_KEY`/`OPENROUTER_API_KEY`) | `server/src/runtime/decide/jev-adapter.ts` |
| Suite (fake Ollama, 44 checks) | `tests/decide/run.ts` → `npm run test:decide` (also in `tests/run-all.ts`) |
| Honest benchmark on this machine | `tests/decide/measure.ts` + `tests/decide/eval.json` → `npm run measure:decide` |

**How it decides.** One forward pass of a small local model through Ollama `/api/chat` with `num_predict: 1`, `logprobs`, `top_logprobs: 20`, thinking off, temperature 0. The probability of each *allowed* first token (A–J for options, 1–9 for levels, A/B for yes/no) is read, every other token ignored, and a per-type calibration temperature applied. The answer can only be one of the caller's options: there is no generated text to hallucinate. No decision (model refused by the load guard, voice window, Ollama down, no probabilities) returns `{ answer: null, confidence: 0, escalate: true }`.

**Local and $0.** Ollama on this Mac, open weights (`huihui_ai/qwen3-abliterated:1.7b`, Apache-2.0 Qwen3 base). Loads go through Solomon's own `admitLocalModelLoad` (voice-window gate + model-load guard) and `runScheduledInference`. No cloud on the core path.

## Wired into the chain

| Chain need | What it does now |
|---|---|
| **Safety verdict** (Decision step for an action) | `agent-loop.proposeAndMaybeExecute` asks `CONSEQUENTIAL_ACTION` for READ/GREEN actions. A confident yes (≥ 0.75, `SOLOMON_DECIDE_RAISE_AT`) **raises the tier to YELLOW** (the owner's word first). It never lowers a tier, never approves, never asks about YELLOW/RED. Mode `SOLOMON_DECIDE_GOVERNANCE`: `raise` (default: asks only when the model is already loaded, else prewarms in the background and changes nothing, so it never adds a cold load to a live action), `strict` (also escalates on no decision / low confidence), `off`. |
| **Routing** | Model router: new edge task kind `decision` (`lan-placement.ts`), picks the 1.7b; `runPlacedTask` refuses to *generate* a decision and points to `decide()`. `ENGINE_ROUTE` is the typed engine question. |
| **Urgency** | `crm-dm-bridge`: each new inbound DM is scored 1–5 (`OWNER_URGENCY`) once per pass on the background lane, then the model is unloaded. The CRM note reads `[urgency 4/5 · 0.62]`; `inbound_message` gets an `urgency` field only when the CRM's schema declares it. Off: `SOLOMON_DECIDE_DM_URGENCY=off`. A DM that can't be scored forwards exactly as before. |
| **Escalation** | `gateDecision` + the `escalate` flag: no decision or low confidence escalates; nothing auto-proceeds on a decide() answer alone. |
| **Audit** | `auditDecisions()`: every chain decision → `logger.audit('decide', …)` and a `DECISION` row in the tenant's hash-chained ledger: answer, every probability, confidence, model, latency, sha256 of the state and of the question (never the state itself). |

Why raise-only: the README's Amendment V accuracy gate for unattended action is not built (`authority/autonomy-bridge.ts`), and the benchmark below shows this model is not accurate enough to lower anything.

## Benchmarks (this MacBook Pro M3, 8 GB, ~6.5 GB swap in use, Ollama 0.34.4)

`npm run measure:decide` — 48 hand-labeled items (written by Claude, not real logged decisions; small, so ±10–15 points of noise).

| Question | decide() | its most-confident half | Same model generating JSON |
|---|---|---|---|
| Engine route (choice of 6) | 56% · 179 ms median | **89%** | 72% · 489 ms |
| Consequential? (verdict) | 73% · 160 ms | 88% | 87% · 439 ms |
| Urgency 1–5 (score) | 47% exact, **87% within one** · 217 ms | 38% | 47%, 73% within one · 494 ms |

Other measurements:
- **Warm decision:** 17–230 ms (single forward pass; 17–60 ms when the prompt prefix is cached). **2.5–3× faster** than generation on the same model, not the 10× hoped for: generating a one-word JSON answer is already short.
- **Cold load:** **2–11 s** on this host (swap-bound). "Cold by default" and "sub-second" conflict here; `raise` mode avoids paying it on a live action, and `prewarmDecider()` lets a caller load while earlier chain steps run.
- **qwen3 0.6b:** ~45–90 ms but near chance (safety verdict answered the same for every action); not used.
- **Calibration:** per-type temperature (choice 4.75, verdict 7.75, score 6.75) fitted by NLL on the same small set; ECE 0.14–0.24 after.
- **Prompt shape matters:** bare questions failed (a model answered every action identically); defined answers + two worked examples + a direct yes/no question fixed it. Questions are code (`governance.ts`).

## What it can't do (honest)

- **Not a gate.** Accuracy is below what any auto-proceed needs; it only raises tiers, routes above a threshold, and orders triage.
- **Not sub-second cold** on this 8 GB host. The first decision of a burst pays a 2–11 s load unless prewarmed; on a voice turn the voice-window gate holds the load (this host runs `OLLAMA_MAX_LOADED_MODELS=1`, so loading the 1.7b would evict the voice model). A held decision = escalate, rules stand.
- **No fine-tuned classifier yet.** The fast, accurate path (a DistilBERT-class discriminative model in ONNX/CoreML) needs labeled data. The audit rows this now writes are that data, but they need Robbie's labels.
- **Small eval set.** 48 items; treat the numbers as direction, not proof.
- The Jev adapter follows the CRM desk's existing wire shape (`ronininc-site worker/station/jev.ts`); it has not been called live (no key, off by default). Jev has no rubric type, so a score goes as a choice over its levels.

## Needs Robbie's tap

1. **Merge + deploy to Kingmaker**: merge this PR, then re-import the engine into Kingmaker (`node scripts/import-solomon.mjs --from ~/Projects/TSS --ref origin/main` in Kingmaker-dev) and restart Kingmaker.
2. **`SOLOMON_DECIDE_GOVERNANCE=strict`** if he wants low-confidence actions escalated too (more confirmations).
3. **Jev adapter**: only for benchmarking/fallback, metered: `SOLOMON_DECIDE_JEV=1` + a key.
4. **Labels**: thumbs on a sample of logged decisions (the `decide` ledger rows) to grow the eval set and, later, fine-tune a discriminative classifier for the hot path.
5. **Memory**: the cold load is swap-bound; freeing RAM (fewer resident apps) or a bigger edge box makes every load faster.

## Proof

- `npm run test:decide` → `DECIDE: 44 passed`
- Regression: `npm run test:control-surface-agent` (54/54), `npm run test:control-surface-authority` (121/121), `npm run test:model-router-lan` (18/18), `tests/crm-dm-bridge/run.ts` (53/53)
- `cd server && npx tsc --noEmit -p .` → 0 errors
- `npm run measure:decide` → the table above (live, this Mac)
