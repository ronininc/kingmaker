# Tiny selective executor proof

This isolated branch adds a real CPU executor for exactly `kingmaker.dense-heads/1`: F32 row-major dense layers, optional ReLU, a shared trunk, and named alternative output heads. It consumes the selective tensor-range interface layer by layer. There is no model download, service activation, or release integration.

Actual local file fixture results:
- Full checkpoint:48bytes.
- Shared layer:24bytes; each output head:12bytes.
- Input `[2,3]`, shared output `[8,2]`.
- Head A output `[34]`; head B output `[-7]`.
- Each forward reads36bytes, never the12bytes belonging to the unused head.
- Largest per-layer payload24bytes; this is not total process RSS or all transient buffer memory.
- Six multiply-accumulate operations per forward.
- Additional input fixtures match the full-weight arithmetic baseline exactly.

The tests run actual positional file reads and actual numeric computation, not mocked inference. Corrupted weights, unknown heads, and incompatible shapes fail. Combined executor and selective-reader suite:6passed,0failed.

Limits: a tiny synthetic feed-forward reference executor, not an LLM, OpenJEV, GGUF loader, general transformer or proof of production-quality reasoning. It does not establish remote streaming or cross-model compatibility. Provider-wide readiness remains false; only this explicitly supported executor reports scoped inference readiness. Real model integration needs an appropriate architecture adapter, published tensor manifests, and live indexed selection. Repeated calls reread needed layers; no persistent tensor caching is claimed.

Files:
- `lib/selective-dense-executor.mjs`
- `test/selective-dense-executor.test.mjs`
- this document
