# assembled/ — the assembly lane of the Kingmaker Consolidated Build

This is where the five workstreams stop being parallel builds and become
one system. Before this lane existed, the seams between workstreams were
contractual and test-asserted pairwise; nothing had executed them jointly.

| File | What it is |
|---|---|
| `joint-run.mjs` | The joint assembled run: one process driving W4 -> W1 (leg A), hunt -> W2 -> W4 re-index (leg B), and W5 churn under standing authority (leg C), with assertions on real outputs. Receipts land in `runs/` (official) or a `--state` dir. |
| `build-registry.mjs` | The single wiring pass (VM scope): generates `../TOOL-REGISTRY.json` and `../WIRING-INVENTORY.md` from the workstreams' own manifests. |
| `benchmarks.mjs` | 8 GB-profile benchmarks: W4 invoke/classify latency, method-index load time + size, W1 job throughput, assembled-runtime memory footprint. |
| `fixtures/attic-mold-survey.cloud.md` | The cloud-authored method MD used by joint-run leg B — written to be admitted through the W2 safe box, then indexed by W4. |
| `runs/` | Official run receipts (joint run + benchmarks) from the freeze battery. |

The verdict document for the release candidate is `../PROOF-REPORT.md`.
