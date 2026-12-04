// Open-Gen-AI — local, deterministic image render lane.
//
// Integrates Open-Generative-AI (github.com/anil-matcha/open-generative-ai, MIT).
// Its "run 200+ models, no API bills" pitch is only partly local, so Solomon
// splits it honestly along the provider boundary:
//
//   • LOCAL lane (sovereign): sd.cpp (SD1.5/SDXL/Z-Image, and FLUX.1-schnell as
//     'flux-local' — four hash-pinned component files, flux-sdcpp-lane.ts) and a
//     self-hosted Wan2GP server (Wan/Hunyuan/LTX). Deterministic by seed,
//     offline, governed. This is the only lane that can PRODUCE in-repo.
//   • CLOUD lane (Kling/Sora/Veo/Nano-Banana/cloud-Flux via the paid Muapi.ai
//     gateway): a governed external PROVIDER, held at CONFIG_HOLD exactly like the
//     sovereign-video engine. It never executes here and is never a hidden call.
//
// Registered as `media.open_gen_image` (GOVERNED_CONFIRMATION_REQUIRED). Mirrors
// the HyperFrames/godot discipline: truthful doctor, fail-closed contract,
// deterministic input hash, and INDEPENDENT artifact verification. Never invents
// an image; never claims a cloud provider is active.

import { createHash } from 'node:crypto';
import { existsSync, statSync, readFileSync } from 'node:fs';
import { sdcppRasterReadiness, createSdcppRasterExecutor, type SdcppRasterReadiness } from './sdcpp-raster-lane.js';
import { fluxLocalReadiness, createFluxSdcppExecutor, type FluxLocalReadiness } from './flux-sdcpp-lane.js';
import { isOpenGenExecutionDeferred } from './open-gen-deferral.js';

export const OPEN_GEN_ADAPTER_ID = 'media.open_gen_image';
export const OPEN_GEN_CONTRACT_SCHEMA_VERSION = 'open-gen-image-v1';
export const OPEN_GEN_TRUTH_BOUNDARY =
  'Local deterministic image render lane (sd.cpp / Wan2GP). Cloud models '
  + '(Kling/Sora/Veo/Nano-Banana/cloud-Flux) are a governed provider held at '
  + 'CONFIG_HOLD, never a hidden call. Output is a derived asset, never production-final.';

export type OpenGenModel =
  | 'sd15' | 'sdxl' | 'z-image'
  | 'flux-local' | 'wan' | 'hunyuan' | 'ltx'
  | 'kling' | 'sora' | 'veo' | 'nano-banana' | 'flux-cloud';

export type OpenGenLane = 'LOCAL_SDCPP' | 'LOCAL_WAN2GP' | 'MUAPI_CLOUD';

// flux-local runs on stable-diffusion.cpp (--diffusion-model/--clip_l/--t5xxl/--vae), not on Wan2GP.
const LOCAL_SDCPP: ReadonlySet<OpenGenModel> = new Set<OpenGenModel>(['sd15', 'sdxl', 'z-image', 'flux-local']);
const LOCAL_WAN2GP: ReadonlySet<OpenGenModel> = new Set<OpenGenModel>(['wan', 'hunyuan', 'ltx']);
const CLOUD: ReadonlySet<OpenGenModel> = new Set<OpenGenModel>(['kling', 'sora', 'veo', 'nano-banana', 'flux-cloud']);

export function classifyModelLane(model: OpenGenModel): OpenGenLane | null {
  if (LOCAL_SDCPP.has(model)) return 'LOCAL_SDCPP';
  if (LOCAL_WAN2GP.has(model)) return 'LOCAL_WAN2GP';
  if (CLOUD.has(model)) return 'MUAPI_CLOUD';
  return null;
}

export type OpenGenToolchainStatus = 'AVAILABLE' | 'CONFIG_HOLD' | 'RENDERER_UNAVAILABLE';

export interface OpenGenDoctorReport {
  status: OpenGenToolchainStatus;
  sdcpp: string | null;
  wan2gpEndpoint: string | null;
  contractSchemaVersion: string;
  captureModeNote: string;
  reason: string;
  probedAt: string;
}

export interface OpenGenGovernance {
  networkAccess: 'DENIED';
  providerTokenRequired: false;
}

export interface OpenGenRenderRequest {
  schemaVersion: string;
  model: OpenGenModel;
  prompt: string;
  width: number;
  height: number;
  /** Required for determinism — same spec+seed always hashes identically. */
  seed: number;
  steps: number;
  outputName: string;
  governance: OpenGenGovernance;
}

export interface ContractValidation<T> { ok: boolean; errors: string[]; value: T | null }

export interface VerifiedImageArtifact {
  artifactId: string;
  artifactType: 'image/png';
  filename: string;
  mimeType: string;
  byteSize: number;
  sha256: string;
  reference: string;
  verified: true;
}

export interface OpenGenResult {
  status: 'COMPLETED' | 'BLOCKED' | 'CONFIG_HOLD';
  produced: boolean;
  adapterId: string;
  lane: OpenGenLane | null;
  model: OpenGenModel | null;
  inputHash: string;
  artifact: VerifiedImageArtifact | null;
  qualityReport: { productionReady: false; truthBoundary: string };
  missingConfig?: string[];
  reason: string;
}

const KNOWN_TOP_LEVEL = new Set(['schemaVersion', 'model', 'prompt', 'width', 'height', 'seed', 'steps', 'outputName', 'governance']);
const KNOWN_GOVERNANCE = new Set(['networkAccess', 'providerTokenRequired']);
const MAX_REQUEST_BYTES = 1_000_000;

export function validateOpenGenRequest(input: unknown): ContractValidation<OpenGenRenderRequest> {
  const errors: string[] = [];
  const push = (m: string): void => { errors.push(m); };
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, errors: ['request must be an object'], value: null };
  }
  const raw = input as Record<string, unknown>;
  if (Buffer.byteLength(JSON.stringify(raw)) > MAX_REQUEST_BYTES) push(`request exceeds ${MAX_REQUEST_BYTES} bytes`);
  for (const key of Object.keys(raw)) if (!KNOWN_TOP_LEVEL.has(key)) push(`unknown field: ${key}`);

  if (raw.schemaVersion !== OPEN_GEN_CONTRACT_SCHEMA_VERSION) push(`schemaVersion must be ${OPEN_GEN_CONTRACT_SCHEMA_VERSION}`);
  if (typeof raw.model !== 'string' || classifyModelLane(raw.model as OpenGenModel) === null) push('model must be a known Open-Gen model');
  if (typeof raw.prompt !== 'string' || raw.prompt.trim().length === 0) push('prompt must be a non-empty string');
  if (typeof raw.outputName !== 'string' || !/^[A-Za-z0-9._-]+$/.test(raw.outputName)) push('outputName is unsafe');
  for (const num of ['width', 'height', 'steps'] as const) {
    const v = raw[num];
    if (typeof v !== 'number' || !Number.isInteger(v) || v <= 0) push(`${num} must be a positive integer`);
  }
  if (typeof raw.seed !== 'number' || !Number.isInteger(raw.seed) || raw.seed < 0) push('seed must be a non-negative integer (required for determinism)');

  const gov = raw.governance;
  if (!gov || typeof gov !== 'object' || Array.isArray(gov)) {
    push('governance must be an object');
  } else {
    for (const key of Object.keys(gov as Record<string, unknown>)) if (!KNOWN_GOVERNANCE.has(key)) push(`unknown governance field: ${key}`);
    if ((gov as Record<string, unknown>).networkAccess !== 'DENIED') push("governance.networkAccess must be 'DENIED' (local lane)");
    if ((gov as Record<string, unknown>).providerTokenRequired !== false) push('governance.providerTokenRequired must be false');
  }

  if (errors.length > 0) return { ok: false, errors, value: null };
  return { ok: true, errors: [], value: raw as unknown as OpenGenRenderRequest };
}

function canonicalize(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(canonicalize).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalize(v)}`).join(',')}}`;
}

export function computeInputHash(request: OpenGenRenderRequest): string {
  return createHash('sha256').update(canonicalize(request)).digest('hex');
}

function resolveBinary(envKeys: string[], candidates: string[]): string | null {
  for (const key of envKeys) { const v = process.env[key]; if (v && existsSync(v)) return v; }
  for (const c of candidates) if (existsSync(c)) return c;
  return null;
}

export function openGenDoctor(now: () => string = () => new Date().toISOString()): OpenGenDoctorReport {
  const sdcpp = resolveBinary(['SOLOMON_SDCPP_BIN', 'OPEN_GEN_SDCPP_BIN'], ['/usr/local/bin/sd', '/usr/bin/sd', '/opt/sd.cpp/sd']);
  const wan2gpEndpoint = process.env.OPEN_GEN_WAN2GP_ENDPOINT ?? null;
  const captureModeNote = 'Capture is proven by a real local render, never asserted from this report.';
  const probedAt = now();
  if (!sdcpp && !wan2gpEndpoint) {
    return { status: 'RENDERER_UNAVAILABLE', sdcpp, wan2gpEndpoint, contractSchemaVersion: OPEN_GEN_CONTRACT_SCHEMA_VERSION, captureModeNote, reason: 'No local sd.cpp binary and no Wan2GP endpoint configured.', probedAt };
  }
  if (!sdcpp) {
    return { status: 'CONFIG_HOLD', sdcpp, wan2gpEndpoint, contractSchemaVersion: OPEN_GEN_CONTRACT_SCHEMA_VERSION, captureModeNote, reason: 'Only Wan2GP endpoint present; sd.cpp local engine missing.', probedAt };
  }
  return { status: 'AVAILABLE', sdcpp, wan2gpEndpoint, contractSchemaVersion: OPEN_GEN_CONTRACT_SCHEMA_VERSION, captureModeNote, reason: 'Local sd.cpp resolved. Capture still proven only by a real render.', probedAt };
}

export type OpenGenExecutor = (
  request: OpenGenRenderRequest,
  context: { inputHash: string; outDir: string; lane: OpenGenLane },
) => Promise<{ filePath: string; mimeType: string }>;

export interface OpenGenRenderDeps {
  doctor?: () => OpenGenDoctorReport;
  executor?: OpenGenExecutor;
  outDir?: string;
  /** Readiness probe for the built-in sd.cpp raster lane; injected for tests. */
  rasterReadiness?: () => SdcppRasterReadiness;
  /** Override for the built-in sd.cpp raster executor; injected for tests. */
  rasterExecutor?: OpenGenExecutor;
  /** Readiness probe for the flux-local sd.cpp lane (binary + four pinned components); injected for tests. */
  fluxReadiness?: () => Promise<FluxLocalReadiness>;
  /** Override for the built-in flux-local executor; injected for tests. */
  fluxExecutor?: OpenGenExecutor;
}

function base(inputHash: string, model: OpenGenModel | null, lane: OpenGenLane | null): Omit<OpenGenResult, 'status' | 'produced' | 'artifact' | 'reason'> {
  return { adapterId: OPEN_GEN_ADAPTER_ID, lane, model, inputHash, qualityReport: { productionReady: false, truthBoundary: OPEN_GEN_TRUTH_BOUNDARY } };
}

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export async function renderOpenGenImage(input: unknown, deps: OpenGenRenderDeps = {}): Promise<OpenGenResult> {
  const validation = validateOpenGenRequest(input);
  if (!validation.ok || !validation.value) {
    return { ...base('', null, null), status: 'BLOCKED', produced: false, artifact: null, reason: `CONTRACT_REJECTED: ${validation.errors.join('; ')}` };
  }
  const request = validation.value;
  const inputHash = computeInputHash(request);
  const lane = classifyModelLane(request.model);

  // CLOUD models are a governed provider held at CONFIG_HOLD — never executed here.
  if (lane === 'MUAPI_CLOUD') {
    return {
      ...base(inputHash, request.model, lane),
      status: 'CONFIG_HOLD',
      produced: false,
      artifact: null,
      missingConfig: ['MUAPI_API_KEY', 'external-provider-unlock'],
      reason: 'EXTERNAL_PROVIDER_CONFIG_HOLD: cloud model routes through the paid Muapi.ai gateway; held as a governed provider, not run here and never a hidden call.',
    };
  }

  const doctor = (deps.doctor ?? openGenDoctor)();
  if (doctor.status !== 'AVAILABLE') {
    return { ...base(inputHash, request.model, lane), status: 'BLOCKED', produced: false, artifact: null, reason: `RENDERER_UNAVAILABLE: ${doctor.reason}` };
  }
  // Local render dispatch. The LOCAL_SDCPP lane is wired to a built-in sd.cpp low-res
  // generate -> lanczos upscale executor (mirroring the sovereign video delivery path).
  // It is gated on real readiness: when the sd.cpp binary or SD1.5 weights are absent the
  // lane degrades to an honest DEFERRED — never a fabricated image — and activates
  // automatically once SD1.5 is present in the host env.
  let executor = deps.executor;
  if (!executor) {
    if (lane === 'LOCAL_SDCPP' && request.model === 'flux-local') {
      // FLUX.1-schnell on sd.cpp: every one of its four files must clear the hash-pinned gate first.
      const readiness = await (deps.fluxReadiness ?? (() => fluxLocalReadiness()))();
      if (!readiness.ready) {
        return {
          ...base(inputHash, request.model, lane), status: 'BLOCKED', produced: false, artifact: null,
          // HASH_NOT_SPENT is not missing config (the file is pinned; it was just not read without a binary).
          missingConfig: readiness.components.filter((c) => !c.allowed && c.stage !== 'HASH_NOT_SPENT').map((c) => `${c.manifestId}:${c.stage}`).concat(readiness.sdcpp ? [] : ['SOLOMON_SDCPP_BIN']),
          reason: `RENDER_EXECUTION_DEFERRED: flux-local sd.cpp lane not ready — ${readiness.reason}`,
        };
      }
      executor = deps.fluxExecutor ?? createFluxSdcppExecutor({ readiness });
    } else if (lane === 'LOCAL_SDCPP') {
      const readiness = (deps.rasterReadiness ?? sdcppRasterReadiness)();
      if (!readiness.ready) {
        return { ...base(inputHash, request.model, lane), status: 'BLOCKED', produced: false, artifact: null, reason: `RENDER_EXECUTION_DEFERRED: local SD1.5 raster lane not ready — ${readiness.reason}` };
      }
      executor = deps.rasterExecutor ?? createSdcppRasterExecutor({ readiness });
    } else {
      return { ...base(inputHash, request.model, lane), status: 'BLOCKED', produced: false, artifact: null, reason: 'RENDER_EXECUTION_DEFERRED: operator-gated local render executor is not wired for this lane in this build.' };
    }
  }

  let produced: { filePath: string; mimeType: string };
  try {
    produced = await executor(request, { inputHash, outDir: deps.outDir ?? '.', lane: lane! });
  } catch (error) {
    // An executor that decided not to run (typed deferral) is reported with the status it named — CONFIG_HOLD
    // or BLOCKED — and its RENDER_EXECUTION_DEFERRED reason; only a real execution error is RENDER_FAILED.
    if (isOpenGenExecutionDeferred(error)) {
      return {
        ...base(inputHash, request.model, lane), status: error.status, produced: false, artifact: null,
        ...(error.missingConfig.length ? { missingConfig: [...error.missingConfig] } : {}),
        reason: error.message,
      };
    }
    return { ...base(inputHash, request.model, lane), status: 'BLOCKED', produced: false, artifact: null, reason: `RENDER_FAILED: ${error instanceof Error ? error.message : String(error)}` };
  }

  const filename = produced.filePath.split(/[\\/]/).pop() ?? '';
  if (!/^[A-Za-z0-9._-]+$/.test(filename) || filename.includes('..')) {
    return { ...base(inputHash, request.model, lane), status: 'BLOCKED', produced: false, artifact: null, reason: 'ARTIFACT_REJECTED: unsafe filename' };
  }
  if (!existsSync(produced.filePath)) {
    return { ...base(inputHash, request.model, lane), status: 'BLOCKED', produced: false, artifact: null, reason: 'ARTIFACT_MISSING: executor reported a file that does not exist' };
  }
  const bytes = readFileSync(produced.filePath);
  const byteSize = statSync(produced.filePath).size;
  if (byteSize === 0 || bytes.length === 0) {
    return { ...base(inputHash, request.model, lane), status: 'BLOCKED', produced: false, artifact: null, reason: 'ARTIFACT_EMPTY' };
  }
  if (!bytes.subarray(0, 8).equals(PNG_MAGIC)) {
    return { ...base(inputHash, request.model, lane), status: 'BLOCKED', produced: false, artifact: null, reason: 'ARTIFACT_REJECTED: not a PNG (magic mismatch)' };
  }
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const artifact: VerifiedImageArtifact = {
    artifactId: `og-${inputHash.slice(0, 16)}`,
    artifactType: 'image/png',
    filename,
    mimeType: produced.mimeType || 'image/png',
    byteSize,
    sha256,
    reference: `opengen://${inputHash}/${filename}`,
    verified: true,
  };
  return { ...base(inputHash, request.model, lane), status: 'COMPLETED', produced: true, artifact, reason: 'Local render completed and independently verified.' };
}
