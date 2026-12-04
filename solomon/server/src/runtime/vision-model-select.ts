// HOST-ELASTIC VISION MODEL SELECTION (shared by /api/vision-context/analyze and the conversation vision lane).
//
// Why shared: both the dedicated vision route and the turn-level vision lane must pick the SAME model — the
// largest installed vision-capable model that fits the host, else the qwen3.5:2b floor on an 8 GB box — so a
// phone turn isn't silently pinned to the 2B floor while the route uses a bigger installed model. env pin wins.

import { getInstalledOllamaModels } from './ollama-local-provider.js';
import { detectHostMemoryGb, modelFitsHost, modelFootprintGb } from './host-capacity.js';

// qwen3.5:2b is the installed lightweight multimodal lane — the honest floor for an 8 GB coordinator, which
// cannot hold the 7.2 GB Gemma vision model. On a bigger box this scales UP to the largest VISION-CAPABLE model
// installed (a general text model is never substituted — it cannot see the frame). SOLOMON_VISION_MODEL pins.
export const VISION_FLOOR_MODEL = 'qwen3.5:2b';
// Multimodal families we know can inspect an image frame. Text-only chat/coder models are deliberately excluded.
export const VISION_CAPABLE_RE = /vision|llava|bakllava|moondream|minicpm-?v|(?:^|[^a-z])vl(?:[^a-z]|$)|qwen2\.5-vl|qwen3\.5|gemma3|internvl|pixtral/i;

/**
 * Host-elastic vision model (pure/testable). env pin > largest fitting vision-capable model (big box) >
 * qwen3.5:2b floor (small box). Never returns a model that does not fit the host, and never a non-vision model.
 */
export function resolveVisionModel(input: {
  pin?: string;
  installed: string[];
  hostMemoryGb: number;
  sizes?: Record<string, number>;
}): string {
  const pin = input.pin?.trim();
  if (pin) return pin;
  const capable = input.installed.filter(
    (m) => VISION_CAPABLE_RE.test(m) && modelFitsHost(m, input.hostMemoryGb, input.sizes?.[m]),
  );
  const largest = capable
    .slice()
    .sort((a, b) => modelFootprintGb(b, input.sizes?.[b]) - modelFootprintGb(a, input.sizes?.[a]))[0];
  // Prefer ANY fitting installed vision model — including one SMALLER than the floor (e.g. moondream:1.8b on a
  // host without qwen3.5:2b) — over the floor, which may not be installed. The floor is only the last resort
  // when no installed candidate exists.
  return largest ?? VISION_FLOOR_MODEL;
}

/** The live host's vision model: env pin > largest fitting installed vision model > floor. */
export function selectVisionModel(): string {
  return resolveVisionModel({
    pin: process.env.SOLOMON_VISION_MODEL,
    installed: getInstalledOllamaModels(),
    hostMemoryGb: detectHostMemoryGb(),
  });
}
