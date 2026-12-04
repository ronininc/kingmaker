# Model layer — weights-hunter feed disposition (release candidate)

**Disposition: NO ADOPTED WINNERS — the gate held. The release's model
layer is the hunter's registered PARENT weights, unchanged.**

## What the hunter produced

The weights hunter (`~/workspace/weights-hunter/`, RUN-REPORT 2026-10-30)
ran a deterministic weight-synthesis search over three quantizations of
Qwen3-0.6B and packaged two merge finalists for the reel-conductor task:

| Candidate | Kind | Hunt record |
|---|---|---|
| `e4bb9d5adafdcbcdadc7` | linear merge, coefficients [0.1266, 0.1577, 0.7156] over [q4km, q5km, q8] parents | the hunt's declared winner — on a quality+production *selection blend* carried by its 19.84 tok/s, not suite superiority |
| `fa78ab890d88a64a49c1` | linear merge, coefficients [0.2453, 0.5051, 0.2496] | the finalist Robbie's conditional yes named; the one put through gold-standard verification |

## What verification found (VERIFY-REPORT, 2026-10-30, gold standard)

**Verdict: FAIL — adoption NOT executed.** The pre-registered gate, clause
(i) — no material regression vs best parent on industry benchmarks —
failed on local measurements alone:

| Benchmark | fa78 (merge) | parent-q4km (best parent) | Margin |
|---|---|---|---|
| GSM8K (n=16, identical items) | 0.125 | 0.438 | **−31.3 pts — material regression** |
| MMLU (n=20) | 0.200 | 0.200 | tie |
| HumanEval pass@1 (n=12) | 0 | 0 | tie at floor |
| Reel-conductor suite (fresh re-run) | 0.2649 | 0.3368 | −0.0719 (−21.4%) |
| E2E variety pack (7 real tasks) | mean 0.306, 646.2 s | mean 0.385, 539.4 s | parent ahead on score AND wall-clock |

Clauses (ii)/(iii) (flagship-brain parity/speed) were unprovable from this
VM — every flagship route is blocked (Ollama Cloud sign-in is the owner's
account act) — and irrelevant: clause (i) fails on its own. The merge
beats its best parent on nothing measured. The hunt's winner pin
(`runs/reel-conductor/winner/combination.json`) stands **`adopted: false`,
unsigned**, untouched.

## What this release therefore integrates

The hunter's **declared interfaces**, against the **existing parent
weights** — nothing unverified crosses:

- **Parents (the model layer):** `parent-q4km` (Qwen3-0.6B Q4_K_M GGUF,
  Apache-2.0, sha256 `ac2d97712095a558e31573f62f466a3f9d93990898b0ec79d7c974c1780d524a`
  — the estate seat parent), `parent-q5km` (Q5_K_M), `parent-q8` (Q8_0).
  Best parent on the gold standard: **parent-q4km**. Registry:
  `weights-hunter/registry/parents.json` + per-task bindings.
- **Methods:** `weights-hunter/methods/reel-conductor.method.md` and
  `engine-ops.method.md` — already indexed by W4 (2 of its 331 methods)
  and exercised by the joint assembled run (leg A selects
  `weights-hunter:reel-conductor`).
- **Tool entry:** `kingmaker_weights_hunt`
  (`weights-hunter/wiring/brain-tool-entry.json`) — carried in
  `TOOL-REGISTRY.json` as artifact-ready, not live-wired; the last mile
  is the host brain manifest at install.
- **Standing test inherited:** the grievance-mining suite
  (`weights-hunter/suites/grievance-mining.suite.json`) is the standing
  case every future pool candidate must run.

## The gate, stated for the next hunt

A future merge enters this release's model layer only with local
gold-standard receipts proving it beats its best parent (no material
regression on identical items), and adoption itself — pin signing with
the offline key — is the founder's act on any verdict. On the verify
report's evidence, the current recipe (uniform linear averaging across
quantizations of one base) is expected to need a change before
re-verification; re-running the same recipe would predictably reproduce
the GSM8K regression.
