// LIVE MEDIA ACTIVATION — the seam where the real /turn showcase lane computes an
// outcome-engine-router plan for a real live transcript.
//
// outcome-engine-router.ts (routeOutcome / toCanonicalOverrides) was built to gate
// canonical-media-pipeline.ts, but that pipeline is TEST-ONLY and has zero live callers — the actual
// live media path is governed-conversation-service.ts's AGNOSTIC SCENE branch, which calls
// scene-media-producer.ts::produceSceneMedia directly. That live path has no God's-Eye / world-gen /
// neural-finish concept of its own today, so this module computes the REAL plan for the REAL live
// transcript and returns it to be surfaced (event/audit metadata) WITHOUT changing which engines
// produceSceneMedia/produceTitanMediaArtifact actually invoke — a fail-open, additive, shadow/
// log-only pass. Threading `overrides` into produceSceneMedia/produceTitanMediaArtifact so `dark`
// engines are structurally skipped is a follow-up (see PR "HONEST HOLDS" — those functions would
// need their own God's-Eye/world-gen selection logic first, which does not exist on the live path).
import type { MediaIntent } from './media-intent.js';
import { routeOutcome, toCanonicalOverrides, type EngineActivationPlan } from './outcome-engine-router.js';

export interface LiveMediaActivation {
  plan: EngineActivationPlan;
  overrides: ReturnType<typeof toCanonicalOverrides>;
}

/** Compute the real outcome-router plan for a live conversation turn's already-parsed media intent. */
export function deriveLiveMediaActivationPlan(intent: MediaIntent, transcript: string): LiveMediaActivation {
  const plan = routeOutcome(intent, { transcript });
  return { plan, overrides: toCanonicalOverrides(plan) };
}
