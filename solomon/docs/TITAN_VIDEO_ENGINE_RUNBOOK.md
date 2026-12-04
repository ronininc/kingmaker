# Titan Video Engine Runbook

Titan video work is routed through Solomon's sovereign-video coordinator, never by importing a developer checkout directly into the desktop package.

## Adapter selection

- **LTX Video** is the low-memory default for preview, image-conditioned generation, video conditioning, and extension. On constrained workers Solomon selects the quantized or distilled 2B profile.
- **Wan VACE** is preferred for controlled video editing when a capable worker is available.
- **CogVideoX-Fun** is available for higher-memory image-to-video and video-to-video work.
- **AnimateDiff with ControlNet** is the strict-control fallback when camera motion or structure must remain constrained.

The adapter router chooses from task type, requested quality, worker capability, memory, trust, and availability. Model weights belong on the selected worker, not the coordinator.

## Governed execution loop

1. Record operator intent and immutable source hashes.
2. Evaluate policy, provenance, requested frame ranges, and manipulation risks.
3. Propose the adapter, model profile, prompt, controls, resolution, and delivery path.
4. Obtain explicit authorization for execution or external publication.
5. Execute in an isolated worker and retain source, prompt, parameters, receipts, and output hashes.
6. Run the video quality gate before accepting an artifact into trusted state.

On an 8 GB Apple Silicon coordinator, generation is distributed or uses the lightest qualified preview profile. Delivery can use a native-resolution preservation and upscaling path; an upscale must never be represented as native model detail.

## Failure behavior

Unavailable workers, missing weights, failed quality checks, interrupted jobs, or absent authorization remain visible as deferred or failed work. Solomon must not substitute a fabricated render receipt or silently lower resolution.
