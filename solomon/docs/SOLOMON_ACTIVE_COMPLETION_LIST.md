# Solomon Active Completion List

This is the live list of gaps between the current build and the intended Solomon runtime. Final delivery requires proof of the complete loop, not merely the presence of a component.

## Current execution order — September 13, 2026

The operator directed completion of the unfinished capabilities in section 2 of the September 12 baseline **before making a new Solomon app**. Follow [SOLOMON_SECTION2_CLOSURE_PLAN.md](SOLOMON_SECTION2_CLOSURE_PLAN.md) for the full work map, prerequisites and acceptance criteria. Do not create a new `.app`, installer, release bundle or replacement installation while prerequisite capability work remains open. Work through source/runtime implementation and real engine/workflow proofs first. Final package-specific acceptance remains deferred and must not be marked passed from source tests.

Current results and all outstanding acceptance: [September 13 fourth-pass register](../reports/solomon-section2-pass4-2026-09-13.md), covering durable retry/confirmation history and completion-inbox delivery. [Third-pass results](../reports/solomon-section2-pass3-2026-09-13.md), [second-pass results](../reports/solomon-section2-pass2-2026-09-13.md) and [first-pass results](../reports/solomon-section2-execution-2026-09-13.md) remain preserved. Provider prerequisites: [connector proof matrix](SOLOMON_CONNECTOR_PROOF_MATRIX.md).

The older items below remain historical gap records to reconcile against that plan; their wording does not override the new execution order.

## P0 — Restore Solomon's personality end to end

- Remove the packaged voice path's hard-coded `personalityProfile: 'professional'` fallback.
- Move the operator's saved personality settings across the renderer/Desktop boundary into every governed voice turn.
- Apply the same personality presentation envelope to typed answers, spoken answers, status narration, questions, confirmations, and engine suggestions.
- Preserve the existing context safety ceilings without silently resetting ordinary private/operator conversations to Professional.
- Prove persistence across restart, voice/typed parity, barge-in continuity, and claim/evidence invariance at multiple personality levels.
- Treat a professional-only spoken response when a different private profile is selected as a release-blocking failure.

## P0 — Add an eight-gigabyte video fallback lane

- [x] Install pinned ComfyUI and GGUF execution sources and make quantized `ltxv-2b-0.9.8-distilled` the first local candidate on 8 GB Apple MPS workers.
- [x] Keep FP8 restricted to hardware that supports it; the Apple preview profile uses GGUF Q3/Q4 instead.
- [x] Install pinned Wan2.1 VACE source and add separate 1.3B and 14B CUDA-worker profiles for controlled editing.
- [x] Keep full 2B/13B LTX, CogVideoX-Fun, AnimateDiff, and ControlNet profiles available for stronger distributed workers.
- [x] Add frame, shot-boundary, temporal-motion, SSIM-preservation, immutable-hash, and bounded-correction gates.
- [x] Execute and verify a real local 256×192×9-frame preview on the 8 GB MPS worker; elapsed inference was 256.9 seconds and the temporal quality gate passed.
- [x] Make verified 1080p preservation followed by a governed 4K upscale attempt the default delivery ladder for new video created on an 8 GB Mac; refuse silent source-resolution loss on edits.
- Benchmark short 480p generation/editing before declaring this 8 GB Mac capable; storage availability alone is not an inference-memory proof.

## P1 — Operator-owned model and artifact storage

Source: `server/src/runtime/artifact-store/` (node:crypto/http/fs only). Proof: `npm run test:artifact-store` (hermetic, 80 assertions, wired into `tests/run-all.ts`). Source/hermetic proof only — no real Garage cluster, Syncthing peer or multi-machine run has been exercised yet.

- [x] Add an S3-compatible Garage adapter for a lightweight store hosted only on operator-owned machines. (`s3-garage.ts`: hand-rolled SigV4 checked against AWS published vectors, path-style PUT/GET/HEAD/ListObjectsV2, proven against an in-process SigV4-verifying fake S3 on 127.0.0.1. Not yet run against a real Garage deployment.)
- [x] Add a simpler Syncthing transport option when full S3 semantics are unnecessary. (`sync-folder.ts`: writes objects + signed manifests into a sync folder; import verifies signature, tenant, address and hash before accepting and rejects unsigned/forged/tampered entries. Syncthing itself is not installed or configured by Solomon.)
- [x] Store immutable model objects and generated artifacts by content hash, with signed manifests and tenant boundaries. (`local-store.ts` + `manifest.ts`: sha256 addresses, atomic writes, re-hash on every read with quarantine, Ed25519 manifests verified only against trusted signers, tenant scoped by path + signed manifest + GCM AAD.)
- [x] Keep only active weights and a bounded cache on each worker; evict and reacquire through the governed model-acquisition step. `routes/distribution.ts` resolves the signed model catalog, the worker `/v1/models/acquire` path verifies the signed content hash and uses the bounded cache, active jobs hold leases rather than permanent pins, and release/TTL makes weights evictable again. Proof: `npm run test:artifact-store` — 188/188 assertions on 2026-10-03.
- [x] Encrypt sensitive artifacts before replication and keep decryption keys inside Solomon's local sealed storage. (AES-256-GCM per-object DEK wrapped by a KEK held in `storage/sealed-storage.ts` scope `artifact-store`; the Ed25519 signing key lives there too. Replication ships stored ciphertext only; 0600 keyfile fallback for bare workers.)
- [x] Never describe third-party free-tier storage as operator-owned infrastructure. (`classifyStorageEndpoint`: known third-party hosts are refused by default, labelled `third-party-hosted — NOT operator-owned` when explicitly allowed, and declaring one operator-owned is refused; `operator-owned` requires the operator's declaration on a non-third-party host.)
- [x] Mount `routes/artifact-store.ts` in `server/src/index.ts`. It is mounted behind authenticated `ROOT` access; the operator-route assertions are included in `npm run test:artifact-store`.

## Current package gate

- [x] The historical uploaded-context-marker timeout is no longer present. The stale package first failed health and was rejected; a new package was built from commit `4b067f596` with `SOLOMON_MAC_TARGET=dir npm run package:mac`. `npm run solomon:smoke:packaged` then passed health, governed merchant routing, fallback refusal, Ask Solomon, session persistence, upload catalog and LOCAL_ONLY against that exact packaged binary.
- [x] The current `.app` passes deep strict codesign verification with the stable private `Solomon Local` identity, hardened runtime, microphone/camera entitlements, packaged voice-runtime verification, `npm run solomon:mac-artifact-proof`, and `npm run solomon:packaged-health-proof`.
- [ ] Relocation voice replay remains unaccepted: `npm run solomon:relocation-proof` correctly skipped because its deterministic wake/STT fixture set is absent. The built voice runtime is present and signed, but a skip is not a relocation pass.
- [ ] The controlled build is self-signed for the owner's Mac; it is not Apple Developer ID signed or notarized for unrelated Macs.

## Durable execution cancellation

- [x] Queued and running productions support a durable, idempotent operator cancellation request.
- [x] Cancellation reaches executors through `AbortSignal`, launches no new stages, preserves confirmed completed artifacts, and labels stopped/unstarted stages `CANCELLED` rather than `FAILED` or fake-complete.
- [x] Titan/Blender, Godot and the ffmpeg boundary stop their child process groups. Proof: `npm run test:production-cancellation`, `npm run test:production-cancellation-store`, `npm run test:production-cancel-titan-executor`, and `npm run test:production-cancel-godot-lane`.
