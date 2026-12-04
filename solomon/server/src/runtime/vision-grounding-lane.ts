// VISION GROUNDING LANE — the permissive, license-clean replacement for the outcome
// the operator wanted from nvidia/LocateAnything-3B.
//
// WHY THIS EXISTS (grounded 2026-09-19):
//   • LocateAnything-3B is DOUBLE-BLOCKED for us: its license is the NVIDIA
//     *non-commercial* license ("Commercial use is not permitted") — a hard NO under
//     our own license gate (same gate that rejected Fish Audio and qwen2.5-coder) — AND
//     it needs 11.7–35 GB of Ampere+ NVIDIA VRAM on Linux, which the 8 GB M3 does not have.
//   • Its VALUE is the CAPABILITY, not the weights: text/phrase → image regions, returned
//     in ONE pass (its "Parallel Box Decoding" — all boxes at once instead of token-by-token).
//   • We clean-room that OUTCOME with Microsoft Florence-2 (MIT, 0.23 B, fits 8 GB), whose
//     detection head already returns every region in a single pass. Copy nothing; match the
//     outcome. See [[tss-clean-room-capability-replication]] + [[tss-vision-grounding-lane]].
//
// ONE capability, three consumers (see vision-grounding-consumers.ts):
//   • research association — link a claim/passage to the REGION of a captured page/screenshot
//   • maps / render placement — locate an asked object/place inside a scene image
//   • ghost-os — ground a GUI element visually when the AX tree is opaque (web app = AXGroup)
//
// SEAM-FIRST, MODEL-LATER: this module is pure TS with an INJECTABLE provider. It is fully
// testable with a mock and costs ZERO compute until a real provider (the Florence sidecar) is
// registered. The heavy model is never on the voice critical path. Honest by construction: with
// no provider — or on any provider error — the lane returns { available:false } with a truthful
// reason and an EMPTY region list; it never fabricates a box.

import { logger } from '../utils/logging.js';

export type GroundingTask =
  /** A text phrase → the region(s) that depict it (research highlight, "the Send button"). */
  | 'phrase-grounding'
  /** A free-text class list → every matching box (map/scene objects). */
  | 'open-vocab-detection'
  /** Locate on-image text → its box(es) (screens, documents, signage). */
  | 'ocr-region'
  /** Propose + label salient regions with no query (dense region captioning). */
  | 'region-caption';

const KNOWN_TASKS: readonly GroundingTask[] = [
  'phrase-grounding', 'open-vocab-detection', 'ocr-region', 'region-caption',
];

export interface GroundingRequest {
  /** Exactly one of imagePath | imageBase64 must be supplied. */
  imagePath?: string;
  imageBase64?: string;
  /** The phrase/classes to ground. Required for every task except 'region-caption'. */
  query?: string;
  task: GroundingTask;
  /** Cap on returned regions (default 32, hard-capped at 128). */
  maxRegions?: number;
}

export interface GroundedRegion {
  label: string;
  /** Normalized [x, y, w, h] in 0..1 of the image — resolution-independent. */
  box: [number, number, number, number];
  /**
   * ORDERING signal in 0..1 — NOT a calibrated confidence. Florence-2 returns regions in model
   * order and gives no per-box probability, so its provider emits a synthetic descending value only
   * to preserve that order through sanitizeRegions' sort. Use it for ranking (`best` = model's first
   * region), never as a probability, and never surface it to the operator as a confidence.
   */
  score: number;
}

export interface GroundingResult {
  available: boolean;
  /** Every region, returned in a SINGLE pass (the parallel-box outcome), score-descending. */
  regions: GroundedRegion[];
  /** Optional generated text (a caption, or an OCR transcript). */
  text?: string;
  /** Truthful reason whenever available=false (or a partial/clamped result). */
  reason?: string;
  /** Which provider served it — provenance, never faked. */
  provider?: string;
  latencyMs?: number;
}

/** A grounding backend. The real one spawns the Florence sidecar; tests inject a mock. */
export interface GroundingProvider {
  readonly id: string;
  /** Cheap, honest readiness check — the model/venv actually present on this host. */
  isAvailable(): Promise<boolean> | boolean;
  /** Run ONE pass and return every region. Throwing is fine — the lane fails open. */
  ground(req: GroundingRequest): Promise<Omit<GroundingResult, 'available'>>;
}

const DEFAULT_MAX_REGIONS = 32;
const HARD_MAX_REGIONS = 128;

// Single active provider, process-wide. Null = capability genuinely absent (the honest default
// on a fresh host with no vision sidecar installed). Overridable so tests inject a mock and a
// packaged host registers the real Florence provider at boot.
let activeProvider: GroundingProvider | null = null;

export function registerGroundingProvider(provider: GroundingProvider | null): void {
  activeProvider = provider;
  logger.info('vision-grounding', provider ? `provider registered: ${provider.id}` : 'provider cleared');
}

export function getGroundingProvider(): GroundingProvider | null {
  return activeProvider;
}

/** True only when a provider is registered AND reports itself genuinely available. */
export async function isGroundingAvailable(): Promise<boolean> {
  if (!activeProvider) return false;
  try {
    return !!(await activeProvider.isAvailable());
  } catch {
    return false;
  }
}

function isFiniteNumber(n: unknown): n is number {
  return typeof n === 'number' && Number.isFinite(n);
}

function clamp01(n: number): number {
  return n < 0 ? 0 : n > 1 ? 1 : n;
}

/**
 * Normalize a provider's raw regions into the lane's contract: drop malformed boxes, clamp every
 * coordinate to the 0..1 image frame, keep boxes with positive area, sort score-descending, and
 * cap the count. Pure + defensive — a provider can be wrong without corrupting a consumer.
 */
export function sanitizeRegions(raw: unknown, maxRegions = DEFAULT_MAX_REGIONS): GroundedRegion[] {
  const cap = Math.max(1, Math.min(HARD_MAX_REGIONS, Math.floor(maxRegions) || DEFAULT_MAX_REGIONS));
  if (!Array.isArray(raw)) return [];
  const out: GroundedRegion[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const r = item as Record<string, unknown>;
    const box = r.box;
    if (!Array.isArray(box) || box.length !== 4 || !box.every(isFiniteNumber)) continue;
    let [x, y, w, h] = box as number[];
    x = clamp01(x); y = clamp01(y);
    // Clamp width/height so the box stays inside the frame; drop zero/negative area.
    w = clamp01(w); h = clamp01(h);
    if (x + w > 1) w = 1 - x;
    if (y + h > 1) h = 1 - y;
    if (w <= 0 || h <= 0) continue;
    const score = isFiniteNumber(r.score) ? clamp01(r.score) : 0;
    const label = typeof r.label === 'string' && r.label.trim() ? r.label.trim() : 'region';
    out.push({ label, box: [x, y, w, h], score });
  }
  out.sort((a, b) => b.score - a.score);
  return out.slice(0, cap);
}

function validateRequest(req: GroundingRequest): string | null {
  if (!req || typeof req !== 'object') return 'request must be an object';
  if (!KNOWN_TASKS.includes(req.task)) return `unknown task: ${String(req.task)}`;
  const hasPath = !!(typeof req.imagePath === 'string' && req.imagePath.trim());
  const hasB64 = !!(typeof req.imageBase64 === 'string' && req.imageBase64.trim());
  // The contract says EXACTLY one — reject both (the sidecar would silently prefer imagePath,
  // grounding a different image than a caller who passed both intended).
  if (hasPath && hasB64) return 'exactly one of imagePath | imageBase64 is allowed, not both';
  if (!hasPath && !hasB64) return 'one of imagePath | imageBase64 is required';
  // region-caption and ocr-region are QUERYLESS Florence tasks (invoked by the task token alone);
  // only phrase-grounding / open-vocab-detection require a query.
  if (req.task !== 'region-caption' && req.task !== 'ocr-region'
    && !(typeof req.query === 'string' && req.query.trim())) {
    return `task '${req.task}' requires a non-empty query`;
  }
  return null;
}

/**
 * Ground a phrase/classes to image regions in ONE pass. The single entry point every consumer
 * uses. Fail-CLOSED on a malformed request (structured reason, no provider call). Fail-OPEN on an
 * absent or throwing provider: { available:false, regions:[], reason }. Never fabricates a region.
 */
export async function groundRegions(req: GroundingRequest): Promise<GroundingResult> {
  const invalid = validateRequest(req);
  if (invalid) {
    return { available: false, regions: [], reason: `invalid_request: ${invalid}` };
  }
  // Capture the provider ONCE — registerGroundingProvider(null)/swap mid-call must not make a later
  // reference (including the error path's `provider.id`) read a different or null provider.
  const provider = activeProvider;
  if (!provider) {
    return { available: false, regions: [], reason: 'vision_grounding_unavailable: no provider registered' };
  }
  let ready = false;
  try {
    ready = !!(await provider.isAvailable());
  } catch (error) {
    return { available: false, regions: [], reason: `vision_grounding_unavailable: readiness check failed (${error instanceof Error ? error.message : String(error)})` };
  }
  if (!ready) {
    return { available: false, regions: [], reason: `vision_grounding_unavailable: ${provider.id} not ready (model/sidecar absent)` };
  }
  const startedAt = Date.now();
  try {
    const raw = await provider.ground(req);
    const regions = sanitizeRegions(raw?.regions, req.maxRegions);
    return {
      available: true,
      regions,
      text: typeof raw?.text === 'string' ? raw.text : undefined,
      reason: raw?.reason,
      provider: provider.id,
      latencyMs: Date.now() - startedAt,
    };
  } catch (error) {
    logger.warn('vision-grounding', `provider ${provider.id} threw`, {
      task: req.task, error: error instanceof Error ? error.message : String(error),
    });
    return {
      available: false, regions: [], provider: provider.id, latencyMs: Date.now() - startedAt,
      reason: `vision_grounding_failed: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}
