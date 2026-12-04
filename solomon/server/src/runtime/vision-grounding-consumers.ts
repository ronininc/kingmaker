// VISION GROUNDING CONSUMERS — the three outcome-shaped helpers over the one grounding lane.
//
// Each returns the SAME normalized [x,y,w,h] (0..1) region contract, so a single grounding pass
// serves whichever consumer asked. All fail open: when the lane is unavailable they return an
// empty, honestly-labelled result — a consumer degrades to its text/no-op path, never to a
// fabricated box. See [[tss-vision-grounding-lane]].

import { groundRegions, type GroundedRegion, type GroundingResult } from './vision-grounding-lane.js';

export interface GroundedTarget {
  available: boolean;
  /** The model's FIRST region (top of the model-order ranking) — NOT a confidence-ranked pick, since
   *  Florence gives no calibrated confidence. null when none / unavailable. */
  best: GroundedRegion | null;
  /** All regions in model order (parallel-box: one pass returns them all); `score` is that ordering,
   *  not a probability — see GroundedRegion.score. */
  regions: GroundedRegion[];
  reason?: string;
  provider?: string;
  latencyMs?: number;
}

function toTarget(result: GroundingResult): GroundedTarget {
  return {
    available: result.available,
    best: result.regions[0] ?? null,
    regions: result.regions,
    reason: result.reason,
    provider: result.provider,
    latencyMs: result.latencyMs,
  };
}

/**
 * RESEARCH ASSOCIATION — given a captured page/screenshot image and the exact passage the answer
 * rests on, locate WHERE on the page that passage lives. The box lets the evidence surface draw the
 * highlight on the real pixels instead of guessing above-the-fold. Complements the text-fragment
 * (#:~:text=) steering in background-source-capture: the fragment steers the browser, this grounds
 * the region for offline/rasterized captures where no live DOM fragment exists.
 */
export async function associateResearchRegion(params: {
  imagePath?: string; imageBase64?: string; passage: string;
}): Promise<GroundedTarget> {
  return toTarget(await groundRegions({
    imagePath: params.imagePath, imageBase64: params.imageBase64,
    query: params.passage, task: 'phrase-grounding', maxRegions: 4,
  }));
}

/**
 * MAP / RENDER PLACEMENT — locate an asked object/place inside a scene or map image so the render
 * lane can position an overlay/marker correctly. Open-vocabulary so it is not tied to a fixed class
 * list ("the stadium", "the taco truck", "the river").
 */
export async function placeRenderTargets(params: {
  imagePath?: string; imageBase64?: string; classes: string;
}): Promise<GroundedTarget> {
  return toTarget(await groundRegions({
    imagePath: params.imagePath, imageBase64: params.imageBase64,
    query: params.classes, task: 'open-vocab-detection', maxRegions: 32,
  }));
}

/**
 * GHOST-OS UI GROUNDING — given a screenshot and a description of a control ("the Send button",
 * "the search field"), return its box so ghost-os can click/type at the region CENTER even when the
 * accessibility tree is opaque (a web app Chrome exposes as one AXGroup). ghost-os is a separate MCP
 * server; it calls this over the backend HTTP seam. Multiply the normalized center by the live
 * screen size to get the click point.
 */
export async function groundUiElement(params: {
  imagePath?: string; imageBase64?: string; description: string;
}): Promise<GroundedTarget> {
  return toTarget(await groundRegions({
    imagePath: params.imagePath, imageBase64: params.imageBase64,
    query: params.description, task: 'phrase-grounding', maxRegions: 8,
  }));
}

/** Center point [cx, cy] (0..1) of a region — the point ghost-os clicks / a marker anchors to. */
export function regionCenter(region: GroundedRegion): [number, number] {
  const [x, y, w, h] = region.box;
  return [x + w / 2, y + h / 2];
}
