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

The tests run actual positional file reads and actual numeric computation, not mocked inference. Corrupted weights, unknown heads, incompatible shapes, incomplete SafeTensors pins and incorrect container lengths fail. Combined focused suite: 8 passed, 0 failed. The machine-readable result is `selective-dense-test-report.xml`.

An additional lightweight fixture uses the standard SafeTensors container layout. The adapter reads and bounds the 8-byte length plus JSON header, validates shapes and contiguous data offsets, and combines that layout with externally pinned per-tensor hashes. The dense executor then reads 36 of the 48 tensor-data bytes and skips the unused 12-byte head. Header reads are reported separately from weight reads. SafeTensors headers are layout metadata, not authentication, so hashes are never derived from untrusted header content.

Limits: a tiny synthetic feed-forward reference executor, not an LLM, OpenJEV, GGUF loader, general transformer or proof of production-quality reasoning. SafeTensors compatibility is a strict non-empty, contiguous container/layout subset, not arbitrary architecture compatibility. It does not establish remote streaming or cross-model compatibility. Selective execution verifies every fetched tensor but deliberately does not fetch and rehash the complete checkpoint during a forward. Provider-wide readiness remains false; only this explicitly supported executor reports scoped inference readiness. Real model integration needs an appropriate architecture adapter, independently published tensor hashes/manifests, and live indexed selection. Repeated calls reread needed layers; no persistent tensor caching is claimed.

Files:
- `lib/selective-dense-executor.mjs`
- `test/selective-dense-executor.test.mjs`
- `lib/safetensors-range-manifest.mjs`
- `test/safetensors-dense-executor.test.mjs`
- `selective-dense-test-report.xml`
- this document
