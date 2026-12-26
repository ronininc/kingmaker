# Model assets, benchmark evidence and Kingmaker source

Kingmaker is the owner of its model acquisition, residency, verification, task selection and execution implementation. The [Brain Library](https://github.com/ronininc/kingmaker-brain-library) is its versioned catalog and evidence register; it is not an executable update or approval authority.

## Ownership and trust

- Keep model bytes, split parts, digests, licences, private QA archives and restoration manifests in the appropriate artifact store. A release tag with no payload, a checksum alone, a catalog pointer, or a receipt referring to local bytes is not a backed-up model. Never delete the original on that basis.
- Keep reviewable source and runnable, synthetic benchmark harnesses in the application repo: `lib/brain-library.mjs`, `lib/brain-shards.mjs`, `lib/model-residency.mjs`, `lib/gguf-loader-layout.mjs`, `lib/open-jev.mjs`, and `catalog/bench/`. These are code, not weights. The loader's repaired tensor-layout checks and the readiness probe remain part of the runtime contract; see [8 GB Class Layout](8GB-CLASS-LAYOUT.md).
- Solomon/TSS owns its own governed model router, voice and user-facing workflows, and consumes reviewed catalog evidence without copying model blobs into its source or bypassing readiness/approval. The two applications do not share implicit authority.
- A non-model tool image is a tool artifact, not a model or application source. Its identity and approval remain in the tool catalog; a stored archive does not authorize deployment or execution.

## December 24–25, 2026 Colosseum

The sanitized machine-readable [Memphis Palace review records](https://github.com/ronininc/kingmaker-brain-library/pull/8) contain 23 terminal runs, 224 attempted cases and 222 recorded outputs across isolated Studio CPU-VM profiles. The recorded output cap, exact checkpoint/runtime, guest RAM, virtual CPU/thread policy, correctness, truncation, availability and timing are essential to interpretation. The records are a separate schema from earlier class/VM benchmarks. No tested model passed all tasks; the smaller notes-only repeated passes cannot certify mixed-workload performance. The CRM-shaped screening and holdout are likewise evidence for review, not a live-agent or production-policy approval.

Keep full raw receipts separately. Use the reviewed public evidence to support a candidate routing recommendation; recheck current device resources, exact checkpoint compatibility, task-specific behavior and authorization before applying any change. Do not automatically download, promote, expose a cloud credential, or treat a published score as an authority to execute an action.
