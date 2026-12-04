// OLLAMA MODEL-LOAD GUARD — never ask Ollama to load a model that will melt this machine.
//
// Every local generate call that could make Ollama LOAD a model asks this guard first. A model that is
// already resident (/api/ps) is always admitted: using it loads nothing. A model that is NOT resident is
// refused when:
//   (a) it is on the hard denylist, or its weights exceed SOLOMON_MODEL_LOAD_MAX_FRACTION (default 40 %)
//       of physical RAM — gemma4:e2b is 7.2 GB and thrashes the 8 GB host; its tag even reads as "2b",
//       so the parameter-count estimate alone would let it through;
//   (b) the host is under OS memory pressure, or the available-memory estimate would not keep
//       SOLOMON_MODEL_LOAD_HEADROOM_MB free after the load (blob + KV/runtime overhead);
//   (c) it is HEAVY (> 1.5 GB of weights) and a DIFFERENT heavy model is already resident — two heavy
//       models resident at once is the swap lag the operator feels as a frozen voice.
// A refusal names the resident model to fall back to (the pinned fast model when it is resident) or
// none, so the caller either answers on what is already loaded or says honestly that there is not
// enough memory right now. Every refusal is logged ('model-load-guard').
//
// Telemetry that cannot be read never blocks: unknown residency skips (c), unknown memory skips (b);
// (a) needs no telemetry. The pinned fast tier (qwen3:0.6b, ~0.5 GB) is the floor every fallback lands
// on, so it is exempt from the headroom check — refusing it would leave no local model at all.

import os from 'node:os';
import http from 'node:http';
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { estimateModelFootprintGb, RUNTIME_OVERHEAD_GB } from './host-capacity.js';
import { logger } from '../utils/logging.js';

const GB = 1e9;
const MiB = 1024 * 1024;

export const DEFAULT_MODEL_LOAD_DENYLIST = ['gemma4:e2b'];
export const DEFAULT_MAX_MODEL_FRACTION_OF_RAM = 0.4;
export const DEFAULT_HEAVY_MODEL_BYTES = 1.5 * GB;
export const DEFAULT_LOAD_HEADROOM_BYTES = 384 * MiB;

export interface ResidentOllamaModel { name: string; sizeBytes?: number }

export interface ModelLoadGuardConfig {
  denylist: string[];
  maxFractionOfRam: number;
  heavyModelBytes: number;
  headroomBytes: number;
  /** The always-warm fast tier — exempt from the headroom check, preferred as fallback. */
  pinnedModels: string[];
}

export function modelLoadGuardConfig(env: NodeJS.ProcessEnv = process.env, pinnedModels: string[] = []): ModelLoadGuardConfig {
  const num = (v: string | undefined, min: number): number | null => { const n = Number(v); return Number.isFinite(n) && n >= min ? n : null; };
  const extra = String(env.SOLOMON_MODEL_LOAD_DENYLIST ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  return {
    denylist: [...new Set([...DEFAULT_MODEL_LOAD_DENYLIST, ...extra])],
    maxFractionOfRam: num(env.SOLOMON_MODEL_LOAD_MAX_FRACTION, 0.05) ?? DEFAULT_MAX_MODEL_FRACTION_OF_RAM,
    heavyModelBytes: (num(env.SOLOMON_HEAVY_MODEL_MB, 100) ?? DEFAULT_HEAVY_MODEL_BYTES / MiB) * MiB,
    headroomBytes: (num(env.SOLOMON_MODEL_LOAD_HEADROOM_MB, 0) ?? DEFAULT_LOAD_HEADROOM_BYTES / MiB) * MiB,
    pinnedModels,
  };
}

export interface ModelLoadGuardInput {
  model: string;
  /** /api/ps residents, or null when Ollama could not be asked. */
  resident: ResidentOllamaModel[] | null;
  /** On-disk bytes per installed model (/api/tags). */
  installedSizes: Record<string, number>;
  totalBytes: number;
  /** Available-memory estimate, or null when unreadable. */
  availableBytes: number | null;
  pressureLevel?: 'normal' | 'warning' | 'critical' | 'unknown';
  config: ModelLoadGuardConfig;
}

export type ModelLoadRefusal = 'denylisted' | 'too-large-for-host' | 'memory-pressure' | 'insufficient-headroom' | 'second-heavy-model'
  // Deferrals from the voice window load gate (voice-window-load-gate.ts), asked first by admitLocalModelLoad:
  // a batch/background load while the operator is talking on the 8 GB floor, or one shed under memory pressure.
  | 'voice-window-deferred' | 'pressure-shed';

export interface ModelLoadDecision {
  allow: boolean;
  model: string;
  /** Why admitted ('resident' | 'fits') or refused. */
  reason: 'resident' | 'fits' | ModelLoadRefusal;
  /** A RESIDENT model the caller may use instead (loads nothing), or null. */
  fallbackModel: string | null;
  detail: string;
  weightBytes: number;
  heavy: boolean;
}

/** "llama3.2" and "llama3.2:latest" are the same model to Ollama. */
export function normalizeModelTag(name: string): string {
  const t = String(name ?? '').trim();
  return t && !t.includes(':') ? `${t}:latest` : t;
}
const same = (a: string, b: string): boolean => normalizeModelTag(a) === normalizeModelTag(b);

/** Weight bytes: Ollama's reported blob, else the parameter-count estimate minus its runtime allowance. */
export function modelWeightBytes(model: string, installedSizes: Record<string, number>, resident?: ResidentOllamaModel[] | null): number {
  const key = Object.keys(installedSizes).find((k) => same(k, model));
  const reported = key ? installedSizes[key] : undefined;
  if (typeof reported === 'number' && reported > 0) return reported;
  const res = resident?.find((r) => same(r.name, model))?.sizeBytes;
  if (typeof res === 'number' && res > 0) return res;
  return Math.max(0.3, estimateModelFootprintGb(model) - 0.5) * GB;
}

const isEmbedding = (name: string): boolean => /embed/i.test(name);

function pickFallback(input: ModelLoadGuardInput): string | null {
  const resident = (input.resident ?? []).filter((r) => !isEmbedding(r.name) && !same(r.name, input.model));
  if (resident.length === 0) return null;
  const pinned = resident.find((r) => input.config.pinnedModels.some((p) => same(p, r.name)));
  if (pinned) return pinned.name;
  return resident
    .slice()
    .sort((a, b) => modelWeightBytes(a.name, input.installedSizes, input.resident) - modelWeightBytes(b.name, input.installedSizes, input.resident))[0].name;
}

/** Pure decision — no I/O. */
export function decideModelLoad(input: ModelLoadGuardInput): ModelLoadDecision {
  const { model, config } = input;
  const weightBytes = modelWeightBytes(model, input.installedSizes, input.resident);
  const heavy = weightBytes > config.heavyModelBytes;
  const base = { model, weightBytes, heavy };
  const gb = (b: number): string => `${(b / GB).toFixed(1)} GB`;

  if (input.resident?.some((r) => same(r.name, model))) {
    return { ...base, allow: true, reason: 'resident', fallbackModel: null, detail: `${model} is already resident` };
  }
  const refuse = (reason: ModelLoadRefusal, detail: string): ModelLoadDecision =>
    ({ ...base, allow: false, reason, fallbackModel: pickFallback(input), detail });

  const norm = normalizeModelTag(model);
  if (config.denylist.some((d) => norm === normalizeModelTag(d) || norm.startsWith(`${d}-`) || model === d)) {
    return refuse('denylisted', `${model} is on the load denylist for this host`);
  }
  if (input.totalBytes > 0 && weightBytes > input.totalBytes * config.maxFractionOfRam) {
    return refuse('too-large-for-host', `${model} is ${gb(weightBytes)}, over ${Math.round(config.maxFractionOfRam * 100)}% of this host's ${gb(input.totalBytes)} RAM`);
  }
  const pinned = config.pinnedModels.some((p) => same(p, model));
  if (!pinned && input.pressureLevel === 'critical') {
    return refuse('memory-pressure', `the OS reports critical memory pressure; not loading ${model}`);
  }
  if (heavy && input.pressureLevel === 'warning') {
    return refuse('memory-pressure', `the OS reports memory pressure; not loading heavy ${model} (${gb(weightBytes)})`);
  }
  if (heavy && input.resident) {
    const otherHeavy = input.resident.find((r) => !same(r.name, model) && !isEmbedding(r.name)
      && modelWeightBytes(r.name, input.installedSizes, input.resident) > config.heavyModelBytes);
    if (otherHeavy) {
      return refuse('second-heavy-model', `${otherHeavy.name} is already resident; loading ${model} (${gb(weightBytes)}) would hold two heavy models at once`);
    }
  }
  if (!pinned && typeof input.availableBytes === 'number') {
    const needed = weightBytes + RUNTIME_OVERHEAD_GB * GB;
    const left = input.availableBytes - needed;
    if (left < config.headroomBytes) {
      return refuse('insufficient-headroom', `${model} needs ~${gb(needed)} but only ~${gb(input.availableBytes)} is available`);
    }
  }
  return { ...base, allow: true, reason: 'fits', fallbackModel: null, detail: `${model} fits (${gb(weightBytes)})` };
}

// ── Live telemetry ─────────────────────────────────────────────────────────────────────────────────

/** macOS `vm_stat` → reclaimable estimate: free + inactive + speculative + purgeable pages. */
export function parseDarwinAvailableBytes(vmStat: string): number | null {
  const pageSize = Number(/page size of (\d+) bytes/.exec(vmStat)?.[1]);
  if (!Number.isFinite(pageSize) || pageSize <= 0) return null;
  const pages = (label: string): number => Number(new RegExp(`Pages ${label}:\\s+(\\d+)`).exec(vmStat)?.[1] ?? 0);
  const free = pages('free');
  if (!/Pages free:/.test(vmStat)) return null;
  return (free + pages('inactive') + pages('speculative') + pages('purgeable')) * pageSize;
}

const bounded = (file: string, args: string[]): Promise<string> => new Promise((resolve) => {
  execFile(file, args, { timeout: 1000, maxBuffer: 128 * 1024 }, (err, stdout) => resolve(err ? '' : String(stdout)));
});

export interface HostMemoryReading { totalBytes: number; availableBytes: number | null; pressureLevel: ModelLoadGuardInput['pressureLevel'] }

let _memCache: { at: number; reading: HostMemoryReading } | null = null;
export async function readHostMemory(now: number = Date.now()): Promise<HostMemoryReading> {
  if (_memCache && now - _memCache.at < 1_000) return _memCache.reading;
  let availableBytes: number | null = null;
  let pressureLevel: HostMemoryReading['pressureLevel'] = 'unknown';
  try {
    if (process.platform === 'darwin') {
      const [vm, level] = await Promise.all([bounded('/usr/bin/vm_stat', []), bounded('/usr/sbin/sysctl', ['-n', 'kern.memorystatus_vm_pressure_level'])]);
      availableBytes = parseDarwinAvailableBytes(vm);
      const flag = level.trim();
      pressureLevel = flag === '1' ? 'normal' : flag === '2' ? 'warning' : flag === '4' ? 'critical' : 'unknown';
    } else if (process.platform === 'linux') {
      const m = /MemAvailable:\s+(\d+)\s*kB/.exec(readFileSync('/proc/meminfo', 'utf8'));
      if (m) availableBytes = Number(m[1]) * 1024;
    } else {
      availableBytes = os.freemem();
    }
  } catch { /* unknown memory never blocks a load */ }
  const reading = { totalBytes: os.totalmem(), availableBytes, pressureLevel };
  _memCache = { at: now, reading };
  return reading;
}

export function fetchResidentOllamaModels(endpoint: string, timeoutMs = 1_000): Promise<ResidentOllamaModel[] | null> {
  return new Promise((resolve) => {
    let url: URL;
    try { url = new URL('/api/ps', endpoint); } catch { resolve(null); return; }
    const req = http.get({ hostname: url.hostname, port: Number(url.port || 80), path: url.pathname, timeout: timeoutMs }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c) => chunks.push(Buffer.from(c)));
      res.on('end', () => {
        try {
          const models = (JSON.parse(Buffer.concat(chunks).toString('utf8')) as { models?: Array<{ name?: string; model?: string; size?: number }> }).models;
          resolve(Array.isArray(models)
            ? models.map((m) => ({ name: String(m?.name ?? m?.model ?? ''), sizeBytes: typeof m?.size === 'number' ? m.size : undefined })).filter((m) => m.name)
            : null);
        } catch { resolve(null); }
      });
    });
    req.on('timeout', () => req.destroy());
    req.on('error', () => resolve(null));
  });
}

export interface ModelLoadGuardDeps {
  endpoint: string;
  installedSizes: Record<string, number>;
  pinnedModels: string[];
  fetchResident?: (endpoint: string) => Promise<ResidentOllamaModel[] | null>;
  readMemory?: () => Promise<HostMemoryReading>;
  env?: NodeJS.ProcessEnv;
  /** Who asked (logged on refusal). */
  caller?: string;
}

let _hostMemoryReaderForTests: (() => Promise<HostMemoryReading>) | null = null;
/** Test seam: pin the host memory reading so suites do not depend on the machine they run on. */
export function __setHostMemoryReaderForTests(fn: (() => Promise<HostMemoryReading>) | null): void { _hostMemoryReaderForTests = fn; }

let _lastRefusal: ModelLoadDecision | null = null;
export function lastModelLoadRefusal(): ModelLoadDecision | null { return _lastRefusal; }

/** Context handed to the refusal observer alongside the decision. */
export interface ModelLoadRefusalContext { caller: string; availableBytes: number | null; pressureLevel: ModelLoadGuardInput['pressureLevel'] }
let _refusalObserver: ((decision: ModelLoadDecision, context: ModelLoadRefusalContext) => void) | null = null;
/** One observer (compute-fallback.ts) hears every refused load — events, not polling. Must not throw or block. */
export function setModelLoadRefusalObserver(observer: ((decision: ModelLoadDecision, context: ModelLoadRefusalContext) => void) | null): void {
  _refusalObserver = observer;
}

/** Live guard: reads /api/ps + host memory, decides, logs a refusal. Never throws. */
export async function guardOllamaModelLoad(model: string, deps: ModelLoadGuardDeps): Promise<ModelLoadDecision> {
  const env = deps.env ?? process.env;
  const config = modelLoadGuardConfig(env, deps.pinnedModels);
  if (/^(?:0|false|off|no)$/i.test(String(env.SOLOMON_MODEL_LOAD_GUARD ?? '').trim())) {
    return { allow: true, model, reason: 'fits', fallbackModel: null, detail: 'guard disabled (SOLOMON_MODEL_LOAD_GUARD=off)', weightBytes: 0, heavy: false };
  }
  const [resident, memory] = await Promise.all([
    (deps.fetchResident ?? fetchResidentOllamaModels)(deps.endpoint).catch(() => null),
    (deps.readMemory ?? _hostMemoryReaderForTests ?? readHostMemory)().catch(() => ({ totalBytes: os.totalmem(), availableBytes: null, pressureLevel: 'unknown' as const })),
  ]);
  const decision = decideModelLoad({
    model, resident, installedSizes: deps.installedSizes, config,
    totalBytes: memory.totalBytes, availableBytes: memory.availableBytes, pressureLevel: memory.pressureLevel,
  });
  if (!decision.allow) {
    _lastRefusal = decision;
    logger.warn('model-load-guard', `Refused to load ${model}: ${decision.detail}`, {
      model, reason: decision.reason, fallbackModel: decision.fallbackModel, caller: deps.caller ?? 'unknown',
      resident: resident?.map((r) => r.name) ?? null, availableBytes: memory.availableBytes, pressureLevel: memory.pressureLevel,
      weightBytes: decision.weightBytes, heavy: decision.heavy,
    });
    try { _refusalObserver?.(decision, { caller: deps.caller ?? 'unknown', availableBytes: memory.availableBytes, pressureLevel: memory.pressureLevel }); } catch { /* observation never breaks a load decision */ }
  }
  return decision;
}

/** The honest sentence a caller surfaces when a load was refused and nothing resident can stand in. */
export function modelLoadRefusalMessage(decision: ModelLoadDecision): string {
  // A voice-window/pressure deferral is a hold, not a memory verdict: say what it is, and that it is retryable.
  if (decision.reason === 'voice-window-deferred' || decision.reason === 'pressure-shed') return `${decision.detail}; retry shortly`;
  return `not enough memory right now to load ${decision.model} (${decision.detail})`;
}

export function __resetModelLoadGuard(): void { _memCache = null; _lastRefusal = null; }
