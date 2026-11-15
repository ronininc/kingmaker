# Compatible weight adaptation: bounded executable first slice

`python3 scripts/convert-compatible-weights.py SOURCE.safetensors NEW.safetensors --sha256 SOURCE_HASH`

This offline converter actually writes tensors, unlike `planForge`, which only produces a training plan. It supports F32/F16/F64 floating input to F16/F32, preserves names/shapes and supported integer/bool tensors, and keeps metadata. Unsupported encodings fail closed. It does not translate architectures, invent a tokenizer, train, merge incompatible models, convert GGUF quantization blocks, or admit/publish a model. The output is an unapproved precision candidate, not a claim of runtime compatibility or equivalent task quality.

Requires installed Python and NumPy. No downloads, pickle, source execution, network calls, credentials or model service changes. A hash pin is mandatory, output cannot overwrite files, malformed/overlapping/gapped data is rejected, nonfinite values/overflow/error-tolerance violations fail, and disk reserve is checked. Default maximum input/output 64 MiB, hard cap 256 MiB. Memory use can exceed file size during conversion; do not use as an unbounded large-model converter. The generic primitive requires separate architecture/operator/tokenizer validation and task benchmarks before use in a runtime. It is intentionally not automatically connected to model admission.

## Verified on installed real weights

Local cached NeoQuasar Kronos-Tokenizer-base checkpoint: 96 tensors, 15,842,368-byte source. Converted complete checkpoint to 7,925,964-byte safetensors. Source SHA256 `59d85f6af76a2c3b8240ea06cb21db4213b4eeca053f246b23e29cf832fc6bee`; output SHA256 `24c5930b17b6d99ac27c7ab9b0d9d737934bb08644b88813b372014d9953d1b8`.

Independent Node binary parser checked every tensor name, shape and value. Both nonfloating tensors were identical. Maximum floating weight absolute error: 0.0029993057250976562. NumPy executed the original F32 output-head projection; independent Node executed converted F16-decoded output-head projection, maximum output error 0.00005890027770383277. This is a real checkpoint conversion and a single-layer numerical test, NOT full model inference or training. Source and converted checkpoint remain outside git, in local evidence only; no redistribution license claim is made.

MLX full-reader attempt aborted before loading data with `No Metal device available`, despite selecting CPU. No further MLX/GPU retry was made. That independent engine validation and full-model task quality remain blocked/unverified. GGUF is not intrinsically Linux-only; a suitable runtime still needs compatible architecture/operators and local resources.

Tests: `python3 test/compatible_weights_test.py`. Independent evidence script: `node scripts/verify-compatible-weights.mjs SOURCE OUTPUT NUMPY_REFERENCE.json` (supports the F32/F16/I64 dtypes present in this checkpoint). Large-model distillation, incompatible-architecture synthesis and universal custom weights remain unimplemented. Training plans must not be reported as completed training.

## Real bounded streaming execution proof (no downloads)

`scripts/prove-range-weight-execution.mjs SOURCE.safetensors NUMPY_REFERENCE.json` starts an ephemeral loopback-only range server over the existing checkpoint and closes it on completion. The client fetches only six 256-element output-head rows and its six bias values, verifies each range hash before execution, and accumulates the projection locally. It does not fetch or materialize the full checkpoint. The server uses bounded file reads, not a full-checkpoint memory buffer. Only the selected ranges are served.

Observed: 7 successful range requests, 6,168 weight bytes transferred from the existing 15,842,368-byte checkpoint; largest weight chunk 1,024 bytes. This chunk size is not a claim about total process RAM. All seven range hashes verified, an intentionally corrupted chunk was rejected, and an unselected range request returned 416. Independently generated NumPy F32 projection differed by at most 8.803642415067259e-8. Evidence is `weight-adaptation-evidence/streamed-projection.json` outside git. No external model downloads, no inference service, and no GPU were used.

This proves selected-weight streaming plus local numerical execution for one real projection layer. It does not establish streaming the complete Kronos model, attention/KV-cache handling, tokenizer behavior, an LLM, or an Ollama/GGUF runtime. It is a proof script, not yet a general production streaming runtime. Range hashes here are derived from a locally trusted existing source in the same process; production remote use requires an independently pinned/authenticated manifest rather than trusting hashes supplied alongside remote data. Local Python has NumPy and MLX but not Torch or the standalone safetensors package. The original full-model CPU implementation was not run or validated. No dependencies were installed.
