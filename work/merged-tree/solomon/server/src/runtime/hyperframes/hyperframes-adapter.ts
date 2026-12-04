// HyperFrames — deterministic, sovereign video render lane.
//
// Integrates HeyGen HyperFrames (github.com/heygen-com/hyperframes, Apache-2.0):
// "write HTML/CSS/JS, render a deterministic MP4." It is registered as the
// `media.hyperframes_video` adapter (GOVERNED_CONFIRMATION_REQUIRED) and mirrors
// the godot-adapter discipline:
//
//   1. Doctor, never config-trust — resolve real binaries; report AVAILABLE /
//      CONFIG_HOLD / RENDERER_UNAVAILABLE truthfully. Capture is proven by a real
//      render, never asserted from this report.
//   2. Contract-validate before execution — fail closed: reject unknown fields,
//      path traversal, remote schemes; force governance.networkAccess === 'DENIED'
//      and providerTokenRequired === false.
//   3. Determinism — output is a pure function of the spec; the input hash is
//      stable across calls.
//   4. Independent verification — re-derive every published field (existence,
//      sha256, byteSize) from bytes on disk; COMPLETED only when verified.
//   5. Never a fake artifact — with no render executor wired (this build), the
//      lane returns BLOCKED with an honest reason; it never invents an MP4. This
//      is NOT a video-model / movie generator (a forbidden non-capability): it is
//      a deterministic local render lane only.
//
// Live render execution (spawning headless Chromium + ffmpeg) is an operator-gated
// follow-up, injected via `deps.executor`. Until then the lane is contract- and
// doctor-complete and fails closed.

import { createHash } from 'node:crypto';
import { existsSync, statSync, readFileSync } from 'node:fs';

export const HYPERFRAMES_ADAPTER_ID = 'media.hyperframes_video';
export const HYPERFRAMES_CONTRACT_SCHEMA_VERSION = 'hyperframes-video-v1';

export const HYPERFRAMES_TRUTH_BOUNDARY =
  'Deterministic local render lane (HTML/CSS/JS -> MP4). Not a generative video model, '
  + 'not movie generation, not a Titan runtime. Output is a derived visualization, never production-final.';

export type HyperframesToolchainStatus =
  | 'AVAILABLE'
  | 'CONFIG_HOLD'
  | 'RENDERER_UNAVAILABLE'
  | 'FAILED_VALIDATION';

export interface HyperframesDoctorReport {
  status: HyperframesToolchainStatus;
  chromium: string | null;
  ffmpeg: string | null;
  contractSchemaVersion: string;
  captureModeNote: string;
  reason: string;
  probedAt: string;
}

export interface HyperframesGovernance {
  networkAccess: 'DENIED';
  providerTokenRequired: false;
}

export interface HyperframesAssetRef {
  name: string;
  reference: string;
}

export interface HyperframesRenderRequest {
  schemaVersion: string;
  compositionHtml: string;
  width: number;
  height: number;
  fps: number;
  frames: number;
  governance: HyperframesGovernance;
  assets?: HyperframesAssetRef[];
}

export interface ContractValidation<T> {
  ok: boolean;
  errors: string[];
  value: T | null;
}

export interface VerifiedArtifact {
  artifactId: string;
  artifactType: 'video/mp4';
  filename: string;
  mimeType: string;
  byteSize: number;
  sha256: string;
  reference: string;
  verified: true;
}

export interface HyperframesRenderResult {
  status: 'COMPLETED' | 'BLOCKED';
  produced: boolean;
  adapterId: string;
  inputHash: string;
  frameCount: number;
  artifact: VerifiedArtifact | null;
  qualityReport: { productionReady: false; truthBoundary: string };
  reason: string;
}

const KNOWN_TOP_LEVEL = new Set(['schemaVersion', 'compositionHtml', 'width', 'height', 'fps', 'frames', 'governance', 'assets']);
const KNOWN_GOVERNANCE = new Set(['networkAccess', 'providerTokenRequired']);
const KNOWN_ASSET = new Set(['name', 'reference']);
const MAX_REQUEST_BYTES = 2_000_000;
const MAX_FRAMES = 36_000; // 10 min @ 60fps ceiling

function isUnsafeReference(reference: string): boolean {
  if (reference.includes('..')) return true;
  if (/^([a-zA-Z]:\\|\/)/.test(reference)) return true; // absolute (win/unix)
  if (/^[a-z][a-z0-9+.-]*:/i.test(reference)) return true; // any scheme: http/https/file/data/ftp...
  return false;
}

/**
 * Fail-closed contract validation. No dependency, rejects unknown fields, unsafe
 * references, and any governance posture other than fully network-denied.
 */
export function validateHyperframesRequest(input: unknown): ContractValidation<HyperframesRenderRequest> {
  const errors: string[] = [];
  const push = (message: string): void => { errors.push(message); };

  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, errors: ['request must be an object'], value: null };
  }
  const raw = input as Record<string, unknown>;

  const byteSize = Buffer.byteLength(JSON.stringify(raw));
  if (byteSize > MAX_REQUEST_BYTES) push(`request exceeds ${MAX_REQUEST_BYTES} bytes`);

  for (const key of Object.keys(raw)) {
    if (!KNOWN_TOP_LEVEL.has(key)) push(`unknown field: ${key}`);
  }

  if (raw.schemaVersion !== HYPERFRAMES_CONTRACT_SCHEMA_VERSION) {
    push(`schemaVersion must be ${HYPERFRAMES_CONTRACT_SCHEMA_VERSION}`);
  }
  if (typeof raw.compositionHtml !== 'string' || raw.compositionHtml.trim().length === 0) {
    push('compositionHtml must be a non-empty string');
  }
  for (const dim of ['width', 'height', 'fps', 'frames'] as const) {
    const value = raw[dim];
    if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) push(`${dim} must be a positive integer`);
  }
  if (typeof raw.frames === 'number' && raw.frames > MAX_FRAMES) push(`frames exceeds ${MAX_FRAMES}`);

  const gov = raw.governance;
  if (!gov || typeof gov !== 'object' || Array.isArray(gov)) {
    push('governance must be an object');
  } else {
    for (const key of Object.keys(gov as Record<string, unknown>)) {
      if (!KNOWN_GOVERNANCE.has(key)) push(`unknown governance field: ${key}`);
    }
    if ((gov as Record<string, unknown>).networkAccess !== 'DENIED') push("governance.networkAccess must be 'DENIED'");
    if ((gov as Record<string, unknown>).providerTokenRequired !== false) push('governance.providerTokenRequired must be false');
  }

  if (raw.assets !== undefined) {
    if (!Array.isArray(raw.assets)) {
      push('assets must be an array');
    } else {
      raw.assets.forEach((asset, index) => {
        if (!asset || typeof asset !== 'object') { push(`assets[${index}] must be an object`); return; }
        for (const key of Object.keys(asset as Record<string, unknown>)) {
          if (!KNOWN_ASSET.has(key)) push(`assets[${index}] unknown field: ${key}`);
        }
        const name = (asset as Record<string, unknown>).name;
        const reference = (asset as Record<string, unknown>).reference;
        if (typeof name !== 'string' || !/^[A-Za-z0-9._-]+$/.test(name)) push(`assets[${index}].name is unsafe`);
        if (typeof reference !== 'string' || isUnsafeReference(reference)) push(`assets[${index}].reference is unsafe (no traversal, absolute, or remote schemes)`);
      });
    }
  }

  if (errors.length > 0) return { ok: false, errors, value: null };
  return { ok: true, errors: [], value: raw as unknown as HyperframesRenderRequest };
}

function canonicalize(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(canonicalize).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalize(v)}`).join(',')}}`;
}

/** Deterministic input hash — the same spec always hashes identically. */
export function computeInputHash(request: HyperframesRenderRequest): string {
  return createHash('sha256').update(canonicalize(request)).digest('hex');
}

function resolveBinary(envKeys: string[], candidates: string[]): string | null {
  for (const key of envKeys) {
    const value = process.env[key];
    if (value && existsSync(value)) return value;
  }
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

/**
 * Truthful toolchain doctor. Resolves headless Chromium + ffmpeg. Never claims a
 * capture works from configuration alone — that is proven only by a real render.
 */
export function hyperframesDoctor(now: () => string = () => new Date().toISOString()): HyperframesDoctorReport {
  const chromium = resolveBinary(
    ['HYPERFRAMES_CHROMIUM_BIN', 'PLAYWRIGHT_CHROMIUM_BIN'],
    [
      process.env.PLAYWRIGHT_BROWSERS_PATH ? `${process.env.PLAYWRIGHT_BROWSERS_PATH}/chromium` : '',
      '/opt/pw-browsers/chromium',
      '/usr/bin/chromium',
      '/usr/bin/chromium-browser',
      '/usr/bin/google-chrome',
    ].filter(Boolean),
  );
  const ffmpeg = resolveBinary(['SOLOMON_FFMPEG_BIN', 'HYPERFRAMES_FFMPEG_BIN'], ['/usr/bin/ffmpeg', '/usr/local/bin/ffmpeg', '/opt/homebrew/bin/ffmpeg']);

  const captureModeNote = 'Capture is proven by a real render, never asserted from this report.';
  const probedAt = now();
  if (!chromium && !ffmpeg) {
    return { status: 'RENDERER_UNAVAILABLE', chromium, ffmpeg, contractSchemaVersion: HYPERFRAMES_CONTRACT_SCHEMA_VERSION, captureModeNote, reason: 'Neither headless Chromium nor ffmpeg resolved.', probedAt };
  }
  if (!chromium || !ffmpeg) {
    return { status: 'CONFIG_HOLD', chromium, ffmpeg, contractSchemaVersion: HYPERFRAMES_CONTRACT_SCHEMA_VERSION, captureModeNote, reason: `Missing ${!chromium ? 'headless Chromium' : 'ffmpeg'}; render is on hold.`, probedAt };
  }
  return { status: 'AVAILABLE', chromium, ffmpeg, contractSchemaVersion: HYPERFRAMES_CONTRACT_SCHEMA_VERSION, captureModeNote, reason: 'Chromium and ffmpeg resolved. Capture still proven only by a real render.', probedAt };
}

/**
 * An operator-gated render executor. Given a validated request, produce an MP4 on
 * disk and return its path. Injected so the governed lane can stay deterministic
 * and offline-provable; not wired to real Chromium+ffmpeg in this build.
 */
export type HyperframesExecutor = (
  request: HyperframesRenderRequest,
  context: { inputHash: string; outDir: string },
) => Promise<{ filePath: string; mimeType: string }>;

export interface HyperframesRenderDeps {
  doctor?: () => HyperframesDoctorReport;
  executor?: HyperframesExecutor;
  outDir?: string;
}

function blocked(inputHash: string, frameCount: number, reason: string): HyperframesRenderResult {
  return {
    status: 'BLOCKED',
    produced: false,
    adapterId: HYPERFRAMES_ADAPTER_ID,
    inputHash,
    frameCount,
    artifact: null,
    qualityReport: { productionReady: false, truthBoundary: HYPERFRAMES_TRUTH_BOUNDARY },
    reason,
  };
}

function safeFilename(name: string): boolean {
  return /^[A-Za-z0-9._-]+$/.test(name) && !name.includes('..');
}

/**
 * Render a HyperFrames composition. Fails closed on contract rejection or an
 * unavailable renderer, and — when an executor IS wired — independently verifies
 * the produced file before reporting COMPLETED. Never invents an artifact.
 */
export async function renderHyperframesVideo(input: unknown, deps: HyperframesRenderDeps = {}): Promise<HyperframesRenderResult> {
  const validation = validateHyperframesRequest(input);
  if (!validation.ok || !validation.value) {
    return blocked('', 0, `CONTRACT_REJECTED: ${validation.errors.join('; ')}`);
  }
  const request = validation.value;
  const inputHash = computeInputHash(request);

  const doctor = (deps.doctor ?? hyperframesDoctor)();
  if (doctor.status !== 'AVAILABLE') {
    return blocked(inputHash, request.frames, `RENDERER_UNAVAILABLE: ${doctor.reason}`);
  }
  if (!deps.executor) {
    return blocked(inputHash, request.frames, 'RENDER_EXECUTION_DEFERRED: operator-gated render executor is not wired in this build.');
  }

  let produced: { filePath: string; mimeType: string };
  try {
    produced = await deps.executor(request, { inputHash, outDir: deps.outDir ?? '.' });
  } catch (error) {
    return blocked(inputHash, request.frames, `RENDER_FAILED: ${error instanceof Error ? error.message : String(error)}`);
  }

  // Independent verification: never trust the executor's word.
  const filename = produced.filePath.split(/[\\/]/).pop() ?? '';
  if (!safeFilename(filename)) return blocked(inputHash, request.frames, 'ARTIFACT_REJECTED: unsafe filename');
  if (!existsSync(produced.filePath)) return blocked(inputHash, request.frames, 'ARTIFACT_MISSING: executor reported a file that does not exist');
  const bytes = readFileSync(produced.filePath);
  const byteSize = statSync(produced.filePath).size;
  if (byteSize === 0 || bytes.length === 0) return blocked(inputHash, request.frames, 'ARTIFACT_EMPTY');
  const sha256 = createHash('sha256').update(bytes).digest('hex');

  const artifact: VerifiedArtifact = {
    artifactId: `hf-${inputHash.slice(0, 16)}`,
    artifactType: 'video/mp4',
    filename,
    mimeType: produced.mimeType || 'video/mp4',
    byteSize,
    sha256,
    reference: `hyperframes://${inputHash}/${filename}`,
    verified: true,
  };
  return {
    status: 'COMPLETED',
    produced: true,
    adapterId: HYPERFRAMES_ADAPTER_ID,
    inputHash,
    frameCount: request.frames,
    artifact,
    qualityReport: { productionReady: false, truthBoundary: HYPERFRAMES_TRUTH_BOUNDARY },
    reason: 'Render completed and independently verified.',
  };
}
