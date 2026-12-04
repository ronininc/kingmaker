// FREE NVIDIA NIM — generative MEDIA fallback (the media sibling of nim-provider.ts). Same NVIDIA_API_KEY,
// same SOLOMON_NIM_ENABLED kill-switch, same self-hosted-URL escape hatch. This is CLOUD EGRESS and is only
// ever reached as a FALLBACK behind the media router's egress + non-sensitive gate — never the default.
//
// It exists so the diffusion/photoreal tier (Seedance-class) can run on a real GPU somewhere when the local
// box can't (e.g. an 8GB M3). The router is AGNOSTIC: a local GPU node outranks NIM the moment its weights
// are materialized, so nothing here changes when local horsepower arrives — NIM simply stops being selected.
//
// NVIDIA hosts image models (FLUX, SDXL, SD3) on the genai base; text→video model availability varies by
// account, so the video path is honest — it runs only when an operator points SOLOMON_NIM_VIDEO_MODEL at a
// model their key can reach, and fails closed (never fakes an mp4) otherwise.

import { getNimApiKey, isNimConfigured } from './nim-provider.js';

// Image gen uses NVIDIA's genai host, distinct from the OpenAI-compatible /chat base. FLUX.1-schnell matches
// the project's chosen permissive image weight; override with SOLOMON_NIM_IMAGE_MODEL.
const DEFAULT_MEDIA_BASE_URL = 'https://ai.api.nvidia.com/v1/genai';
const DEFAULT_IMAGE_MODEL = 'black-forest-labs/flux.1-schnell';
// NVIDIA loads the model on first call and holds the connection until the image is ready — a cold start
// measured ~99s. Tolerate it (warm calls are fast); the router treats a timeout as a truthful failure.
const DEFAULT_TIMEOUT_MS = 180_000;

export function getNimMediaBaseUrl(): string {
  return (process.env.SOLOMON_NIM_MEDIA_BASE_URL || DEFAULT_MEDIA_BASE_URL).trim().replace(/\/+$/, '');
}
export function getNimImageModel(): string {
  return (process.env.SOLOMON_NIM_IMAGE_MODEL || DEFAULT_IMAGE_MODEL).trim();
}
/** A text→video model is only usable if the operator names one their key can reach — never assumed. */
export function getNimVideoModel(): string | null {
  const m = (process.env.SOLOMON_NIM_VIDEO_MODEL || '').trim();
  return m.length > 0 ? m : null;
}
export function isNimImageConfigured(): boolean { return isNimConfigured(); }
export function isNimVideoConfigured(): boolean { return isNimConfigured() && getNimVideoModel() !== null; }

// Test seam: inject a fetch stub so the fallback is unit-testable with no network/key.
type FetchImpl = typeof fetch;
let _fetch: FetchImpl | null = null;
export function __setNimMediaFetchForTests(f: FetchImpl | null): void { _fetch = f; }

export interface NimMediaResult {
  ok: boolean;
  model: string;
  /** Decoded artifact bytes (PNG for image, MP4 for video), when ok. */
  bytes: Buffer | null;
  contentType: 'image/png' | 'video/mp4' | null;
  latencyMs: number;
  error?: string;
}

function firstBase64(data: unknown): string | null {
  // NVIDIA genai responses vary: { artifacts:[{base64}] } | { image } | { b64_json } | { data:[{b64_json}] }.
  const d = data as Record<string, unknown> | null;
  if (!d) return null;
  const arts = d.artifacts as Array<{ base64?: string }> | undefined;
  if (Array.isArray(arts) && arts[0]?.base64) return String(arts[0].base64);
  if (typeof d.image === 'string') return d.image.replace(/^data:image\/\w+;base64,/, '');
  if (typeof d.b64_json === 'string') return d.b64_json;
  const dataArr = d.data as Array<{ b64_json?: string; url?: string }> | undefined;
  if (Array.isArray(dataArr) && dataArr[0]?.b64_json) return String(dataArr[0].b64_json);
  return null;
}

/** Generate a still image via NIM. Egress + non-sensitivity are the CALLER's gate (the media router). */
export async function runNimImage(
  prompt: string,
  options: { model?: string; timeoutMs?: number; width?: number; height?: number; steps?: number; cfgScale?: number; seed?: number } = {},
): Promise<NimMediaResult> {
  const model = (options.model || getNimImageModel()).trim();
  const started = Date.now();
  const key = getNimApiKey();
  if (!key) return { ok: false, model, bytes: null, contentType: null, latencyMs: 0, error: 'nim-unconfigured: no NVIDIA_API_KEY' };
  const fetchImpl = _fetch ?? (globalThis.fetch as FetchImpl | undefined);
  if (!fetchImpl) return { ok: false, model, bytes: null, contentType: null, latencyMs: 0, error: 'nim-no-fetch' };

  const controller = new AbortController();
  const timeoutMs = Math.max(1000, Number(options.timeoutMs) || DEFAULT_TIMEOUT_MS);
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(`${getNimMediaBaseUrl()}/${model}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', Authorization: `Bearer ${key}` },
      body: JSON.stringify({
        prompt,
        // FLUX.1-schnell is a distilled model that IGNORES classifier-free guidance — the API requires
        // cfg_scale <= 0. Non-distilled models (flux.1-dev) accept a positive value via options.cfgScale.
        cfg_scale: Math.max(0, Number(options.cfgScale) || 0),
        width: Math.max(256, Number(options.width) || 1024),
        height: Math.max(256, Number(options.height) || 1024),
        seed: Math.max(0, Number(options.seed) || 0),
        steps: Math.max(1, Number(options.steps) || 4),
        mode: 'base',
        samples: 1,
      }),
      signal: controller.signal,
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      return { ok: false, model, bytes: null, contentType: null, latencyMs: Date.now() - started, error: `nim-http-${res.status}: ${text.slice(0, 300)}` };
    }
    const b64 = firstBase64(await res.json().catch(() => null));
    if (!b64) return { ok: false, model, bytes: null, contentType: null, latencyMs: Date.now() - started, error: 'nim-no-image-in-response' };
    return { ok: true, model, bytes: Buffer.from(b64, 'base64'), contentType: 'image/png', latencyMs: Date.now() - started };
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    return { ok: false, model, bytes: null, contentType: null, latencyMs: Date.now() - started, error: controller.signal.aborted ? `nim-timeout:${timeoutMs}ms` : `nim-error:${msg}` };
  } finally {
    clearTimeout(timer);
  }
}
