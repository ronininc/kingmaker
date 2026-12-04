import http from 'node:http';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { hostModelBudgetGb, modelFitsHost, modelFootprintGb } from './host-capacity.js';
import { detectModelHostMemoryGb } from './model-memory.js';
import { runScheduledInference, heavySlotLaneForInference, type InferenceLane } from './inference-scheduler.js';
import { parseResidencyCap, planResidencyEviction, type ResidencyEvictionPlan, type ResidentModel } from './ollama-residency-cap.js';
import { planResidentModels } from './progressive-model-load-plan.js';
import { acquireHeavySlot, type HeavySlotRelease, type OllamaEvictionOutcome } from './heavy-slot-manager.js';
import { heavyJobsDeferred } from './memory-pressure-guardrail.js';
import { recordGenerationThroughput } from './reasoner-tier.js';
// Import cycle by design (the guard reads this module's residency/size probes): both sides only touch the
// other's bindings inside functions at call time, never during module evaluation (the guard's module-level
// constants are literals for exactly this reason).
import { guardFloorModelLoad, type FloorModelGuardDecision } from './floor-model-load-guard.js';
import { getDataRoot } from '../utils/runtime-paths.js';
import { guardOllamaModelLoad, modelLoadRefusalMessage, type ModelLoadDecision } from './ollama-model-load-guard.js';
import { voiceModeActive, voicePinEnabled, voicePinKeepAlive, voicePinnedModel } from './voice-model-pin.js';
import { chatKeepAlive } from './runtime-profile.js';
// Same cycle discipline as the floor guard: the gate reads pinnedFastTierModels from here at call time only.
import { gateVoiceWindowLoad, type VoiceWindowLoadLane } from './voice-window-load-gate.js';
import { logger } from '../utils/logging.js';
import { adoptedRoleModel } from './model-trials/role-adoption.js';

export type OllamaLocalProviderStatus = {
  ok: boolean;
  endpoint: string;
  providerLane: 'SELF_HOSTED_LOCAL' | 'LOCAL_PROVIDER_UNAVAILABLE';
  modelCount: number;
  models: string[];
  /** Authoritative on-disk size in bytes per model name, as reported by /api/tags. */
  modelSizes?: Record<string, number>;
  selectedModel: string | null;
  error?: string;
};

const DEFAULT_ENDPOINT = 'http://localhost:11434';

export function getOllamaEndpoint(): string {
  return process.env.SOLOMON_OLLAMA_ENDPOINT || DEFAULT_ENDPOINT;
}

// ── Installed-aware model selection ──────────────────────────────────────────
// The old hard default `'llama3.2'` errored (HTTP 404) on any box that didn't have
// exactly that tag installed, so every server-side reasoning call failed silently to
// the deterministic fallback. We instead cache the ACTUAL installed models (populated
// by getOllamaLocalProviderStatus, called on readiness checks) and pick the fastest
// capable general chat model — never an embedding model, and never the Gemma-3n
// "e2b"/"e4b" MatFormer variants, which stream ~zero tokens/sec here and are unusable
// for an interactive turn.
let _installedModels: string[] = [];
let _installedModelSizes: Record<string, number> = {};
let _bestGeneralModel: string | null = null;

const EMBED_RE = /embed/i;
function generalModelScore(name: string): number {
  const s = String(name || '').toLowerCase();
  if (EMBED_RE.test(s)) return 999;             // never an embedding model
  if (/e2b|e4b/.test(s)) return 95;             // Gemma-3n MatFormer — too slow for a turn
  // Small hosts try their fast local model first. The reasoning router considers
  // NIM only after local capacity admission or a real bounded attempt fails.
  if (/^qwen3:0\.6b/.test(s)) return 0;
  if (/^qwen3:1\.7b/.test(s)) return 1;
  if (/^qwen2\.5:0\.5b/.test(s)) return 2;
  if (/^(qwen3|qwen2\.5):1\.5b/.test(s)) return 3;
  if (/^llama3\.2:1b/.test(s)) return 4;
  if (/^llama3\.2/.test(s)) return 5;
  if (/^qwen3\.5:2b/.test(s)) return 8;
  if (/^llama3(\.1)?(:|$)/.test(s)) return 5;
  if (/^(qwen3|qwen2)/.test(s)) return 9;
  if (/^phi3(\.\d)?:mini/.test(s)) return 7;
  if (/coder/.test(s)) return 20;               // coder models: usable but heavier for chat
  if (/^gemma[23](:|$)/.test(s)) return 40;     // classic gemma (non-3n)
  return 30;                                     // unknown general model
}

// A general chat model must not be an embedding model, and must not be one of the
// Gemma-3n MatFormer variants (stream ~zero tokens/sec here). Coder models are the
// codegen lane's job, not the general/voice chat surface, so they are excluded from
// the "largest that fits" elastic pick too (a bare coder can still be the fail-open
// fallback of last resort when it is the only usable model installed).
function isGeneralChatModel(name: string): boolean {
  const s = String(name || '').toLowerCase();
  return !EMBED_RE.test(s) && !/e2b|e4b/.test(s) && !/coder/.test(s);
}

/**
 * Fastest capable general chat model among those installed, made HARDWARE-ELASTIC.
 *
 * The historical behaviour ranked small models best by NAME (qwen3:0.6b first) —
 * correct on an 8 GB box, but it meant a big machine with a 14B/70B installed still
 * got the 0.6B. Selection is now host-aware:
 *   • small host  (physical RAM ≤ 8 GiB): keep the fast/cool
 *     small-first ranking — qwen3:0.6b stays the pick, thermals and latency win.
 *   • bigger host (budget > 4 GB): prefer the LARGEST general chat model that still
 *     FITS the host budget; a bigger box automatically gets a bigger brain, no code
 *     or env change. Ties break to the better-ranked (faster) general model.
 * Models too large for the host are never returned (they would swap and crash the
 * box), and the small-hardware path is never removed. `sizes` (Ollama's reported
 * on-disk bytes, when known) makes the fit + size comparison use the real footprint.
 */
export function pickBestGeneralModel(
  models: string[],
  opts: { hostMemoryGb?: number; sizes?: Record<string, number> } = {},
): string | null {
  const usable = (models || []).filter((m) => m && !EMBED_RE.test(m));
  if (usable.length === 0) return null;

  // Model memory, not raw RAM: on a discrete GPU a model must fit in VRAM (see model-memory.ts).
  const hostMemoryGb = typeof opts.hostMemoryGb === 'number' ? opts.hostMemoryGb : detectModelHostMemoryGb();
  const sizes = opts.sizes ?? {};
  const bySmallFirst = (list: string[]): string =>
    list.slice().sort((a, b) => generalModelScore(a) - generalModelScore(b) || a.length - b.length)[0];

  // Only ever hand back a model that FITS this host — never one that would swap.
  const fitting = usable.filter((m) => modelFitsHost(m, hostMemoryGb, sizes[m]));
  if (fitting.length === 0) {
    return null;
  }

  // os.totalmem is converted to decimal GB: a physical 8 GiB Mac reports
  // 8.589934592, not 8. Comparing its remaining budget to 4 misclassified it
  // as a large host and selected the largest model. Keep the boundary in
  // the same units as detectHostMemoryGb.
  if (hostMemoryGb <= (8 * 1024 ** 3) / 1e9) {
    return bySmallFirst(fitting);
  }

  // Bigger host: prefer the LARGEST general chat model that fits. Coder/embedding/
  // MatFormer models are excluded from this pool; if only those are usable, fail open
  // to the small-first ranking so a working model is still returned.
  const chatPool = fitting.filter(isGeneralChatModel);
  const pool = chatPool.length > 0 ? chatPool : fitting;
  return pool
    .slice()
    .sort((a, b) => {
      const fa = modelFootprintGb(a, sizes[a]);
      const fb = modelFootprintGb(b, sizes[b]);
      if (fb !== fa) return fb - fa;                 // largest fitting model first
      return generalModelScore(a) - generalModelScore(b); // tie → faster general model
    })[0];
}

// The reflex/CLASSIFICATION lane, distinct from the conversational tier above. A schema-
// constrained classifier (route planning, slot filling) only has to pick an enum value —
// correctness comes from the schema + Solomon's own validation, not model size — so it
// must run on the fastest small model (qwen3:0.6b, ~300ms warm), NOT the 1.7B chat tier.
// The 1.7B's ~10s cold load alone blows the planner's 8s budget and the turn's 20s budget,
// which is what stalled every conversational voice turn (governed_http:0). This ranking
// puts the small models first; the 1.7B is a last-resort fallback, never the pick.
function classificationModelScore(name: string): number {
  const s = String(name || '').toLowerCase();
  if (EMBED_RE.test(s)) return 999;             // never an embedding model
  if (/e2b|e4b/.test(s)) return 95;             // Gemma-3n — too slow for a live turn
  if (/^qwen3:0\.6b/.test(s)) return 0;         // the reflex lane — fastest capable classifier
  if (/^qwen2\.5:0\.5b/.test(s)) return 1;
  if (/^(qwen3|qwen2\.5):1\.5b/.test(s)) return 2;
  if (/^llama3\.2:1b/.test(s)) return 3;
  if (/^qwen3:1\.7b/.test(s)) return 5;         // usable, but its cold load blows the budget
  if (/coder/.test(s)) return 20;               // coder models: heavier, still classify fine
  if (/^(qwen3|qwen2)/.test(s)) return 9;
  return 30;                                     // unknown model — usable fallback
}

/** Fastest capable CLASSIFIER among those installed — the reflex lane, not conversational. */
export function pickFastClassifierModel(models: string[]): string | null {
  const usable = (models || []).filter((m) => m && !EMBED_RE.test(m));
  if (usable.length === 0) return null;
  return usable.slice().sort((a, b) => classificationModelScore(a) - classificationModelScore(b) || a.length - b.length)[0];
}

/**
 * Resolve the fast classifier model for latency-critical structured classifiers (the
 * live-voice route planner). Honors SOLOMON_OLLAMA_CLASSIFIER_MODEL; otherwise picks the
 * fastest small model installed, falling back to the general model only if none is found.
 */
export async function resolveFastClassifierModel(): Promise<string> {
  const pinned = process.env.SOLOMON_OLLAMA_CLASSIFIER_MODEL;
  if (pinned && pinned.trim()) return pinned.trim();
  if (_installedModels.length === 0) {
    try { await getOllamaLocalProviderStatus({ timeoutMs: 800 }); } catch { /* fall back below */ }
  }
  // The operator's word on this device (a measured trial winner) comes before the built-in ranking.
  const adopted = adoptedRoleModel('classifier', getInstalledOllamaModels());
  if (adopted) return adopted;
  return pickFastClassifierModel(getInstalledOllamaModels()) || getOllamaModel();
}

/** Last-known on-disk bytes per installed model (from the most recent status probe). */
export function getInstalledOllamaModelSizes(): Record<string, number> {
  return { ..._installedModelSizes };
}

/** Last-known installed model list (from the most recent status probe). */
export function getInstalledOllamaModels(): string[] {
  return _installedModels.slice();
}

/** Ollama's reported on-disk bytes for one installed model (from the most recent status probe), if known. */
export function getInstalledOllamaModelSize(model: string): number | undefined {
  const n = _installedModelSizes[model];
  return typeof n === 'number' && n > 0 ? n : undefined;
}

export function getOllamaModel(): string {
  const pinned = process.env.SOLOMON_OLLAMA_MODEL;
  if (pinned && pinned.trim()) return pinned.trim();
  // The operator's word on this device (a measured trial winner), only while it is installed.
  const adopted = _installedModels.length ? adoptedRoleModel('general', _installedModels) : null;
  if (adopted) return adopted;
  return _bestGeneralModel || 'llama3.2';
}

// ── Hardware-elastic generation options ──────────────────────────────────────
// The runtime capacity plan (runtime-capacity-plan.ts) derives the llama thread
// count from the host's cores and pushes it here at startup (a push, not an import,
// so the provider stays a leaf of the plan module and there is no cycle). When set,
// it becomes num_thread on the local generation calls, so a bigger box uses more
// cores automatically; unset (the default) leaves Ollama's own thread heuristic.
let _localGenerationThreads: number | undefined;
export function setLocalGenerationThreads(threads: number | undefined): void {
  _localGenerationThreads = typeof threads === 'number' && Number.isInteger(threads) && threads >= 1 ? threads : undefined;
}
export function getLocalGenerationThreads(): number | undefined {
  return _localGenerationThreads;
}

/**
 * The reason behind a non-OK Ollama response, for the operator: `HTTP <status>` plus Ollama's own
 * `{"error": …}` text (single line, capped). A bare "HTTP 500" hid causes such as a model that cannot
 * load on this server ("K cache type q8_0 … does not divide n_embd_head_k=80"). Never throws.
 */
export async function ollamaHttpErrorDetail(res: Response): Promise<string> {
  let detail = '';
  try {
    const body = await res.text();
    try { detail = String((JSON.parse(body) as { error?: unknown }).error ?? ''); } catch { detail = body; }
  } catch { /* body unreadable: status alone */ }
  detail = detail.replace(/\s+/g, ' ').trim().slice(0, 240);
  return detail ? `HTTP ${res.status}: ${detail}` : `HTTP ${res.status}`;
}

/**
 * Host-memory-derived context window (num_ctx). Ollama's default is only ~2-4K and
 * never scales, so a big box's RAM is wasted and long prompts silently truncate. Small
 * RAM keeps a small window; a bigger box gets a proportionally larger one, capped so the
 * KV cache cannot itself blow the memory budget. SOLOMON_OLLAMA_NUM_CTX pins an override.
 */
// The KV cache lives where the model lives — VRAM on a discrete GPU — so the window scales with model memory.
// `honorPin: false` sizes the window for ANOTHER machine (a big LAN host): the pin is this Mac's override.
export function hostDerivedNumCtx(hostMemoryGb: number = detectModelHostMemoryGb(), opts: { honorPin?: boolean } = {}): number {
  const pin = Number(process.env.SOLOMON_OLLAMA_NUM_CTX);
  if (opts.honorPin !== false && Number.isFinite(pin) && pin >= 512) return Math.floor(pin);
  const physicalGiB=hostMemoryGb * 1e9 / 1024 ** 3;
  if (physicalGiB <= 6) return 2048;
  if (physicalGiB <= 8) return 4096;
  if (physicalGiB <= 16) return 8192;
  if (physicalGiB <= 32) return 16384;
  if (physicalGiB <= 64) return 32768;
  return 65536;                    // 64GB+ boxes
}

/**
 * Host-elastic generation options merged into every local Ollama call: num_thread from
 * the capacity plan (cores) and num_ctx from host memory. A bigger box automatically
 * gets more threads and a larger context window; a small box keeps modest values. The
 * caller's own options (temperature, etc.) are spread in and win on key collision.
 */
export function hostElasticGenerationOptions(base: Record<string, unknown> = {}): Record<string, unknown> {
  const options: Record<string, unknown> = { num_ctx: hostDerivedNumCtx() };
  if (typeof _localGenerationThreads === 'number') options.num_thread = _localGenerationThreads;
  return { ...options, ...base };
}

// Absolute ceiling for a single local-model HTTP request. The default per-call timeout stays 20s
// (below), but a caller that EXPLICITLY requests more — e.g. the decision reasoner on a bigger model
// via SOLOMON_OLLAMA_DECISION_TIMEOUT_MS — is honored up to this bound instead of being silently
// clamped to 20s and falling back. Callers that pass nothing are unaffected.
const MAX_REQUEST_TIMEOUT_MS = 120_000;

// Under REAL memory pressure (the guardrail is actively deferring heavy jobs because free RAM is
// low or the machine is swapping), Ollama swap-thrashes and a single inference that would normally
// take <1s can wedge the shared heavy slot for 30-60s. That is exactly what makes a voice/decision
// turn hang until the client aborts (governed_http:0) instead of returning. So while pressure is
// engaged we CLAMP every interactive model call DOWN to a fast bound: the call fails fast, the
// caller degrades (the decision reasoner / semantic planner already return null → a thinner answer),
// and the turn completes within the client deadline instead of hanging. Only clamps DOWN, and only
// this reasoning path — CodeGen uses its own fetch(), so long model builds are never truncated.
const PRESSURE_CLAMPED_TIMEOUT_MS = 9_000;

/** Effective socket timeout for one Ollama HTTP call: the caller's bound, clamped down under real
 *  memory pressure so no interactive inference can hold the heavy slot long enough to hang the turn. */
export function effectiveRequestTimeoutMs(requestedMs: number, underPressure: boolean = heavyJobsDeferred()): number {
  const bounded = Math.max(500, Math.min(requestedMs, MAX_REQUEST_TIMEOUT_MS));
  return underPressure ? Math.min(bounded, PRESSURE_CLAMPED_TIMEOUT_MS) : bounded;
}

function requestJson(path: string, body?: unknown, timeoutMs = 20000): Promise<any> {
  const endpoint = new URL(path, getOllamaEndpoint());
  const socketTimeoutMs = effectiveRequestTimeoutMs(timeoutMs);

  return new Promise((resolve, reject) => {
    const payload = body === undefined ? null : Buffer.from(JSON.stringify(body));

    const req = http.request(
      {
        hostname: endpoint.hostname,
        port: Number(endpoint.port || 80),
        path: endpoint.pathname + endpoint.search,
        method: payload ? 'POST' : 'GET',
        timeout: socketTimeoutMs,
        headers: payload
          ? {
              'Content-Type': 'application/json',
              'Content-Length': payload.length,
            }
          : {},
      },
      (res) => {
        const chunks: Buffer[] = [];

        res.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');

          if ((res.statusCode || 500) >= 400) {
            reject(new Error(`Ollama HTTP ${res.statusCode}: ${text.slice(0, 500)}`));
            return;
          }

          try {
            resolve(JSON.parse(text));
          } catch {
            reject(new Error(`Ollama returned non-JSON: ${text.slice(0, 500)}`));
          }
        });
      }
    );

    req.on('timeout', () => req.destroy(new Error('Ollama request timed out')));
    req.on('error', reject);

    if (payload) req.write(payload);
    req.end();
  });
}

function extractResidentModelNames(ps: unknown): string[] {
  const models = (ps as { models?: unknown })?.models;
  return Array.isArray(models)
    ? models.map((m: any) => (typeof m?.name === 'string' ? m.name : null)).filter((n: unknown): n is string => typeof n === 'string')
    : [];
}

/** The model names Ollama holds resident right now (/api/ps), or null when Ollama cannot be read. Never throws. */
export async function listResidentOllamaModels(timeoutMs = 800): Promise<string[] | null> {
  try {
    const ps = await requestJson('/api/ps', undefined, timeoutMs);
    recordMeasuredResidentSizes(ps);
    return extractResidentModelNames(ps);
  } catch { return null; }
}

// ── Measured resident sizes ───────────────────────────────────────────────────────
// What a model REALLY occupies once Ollama has it loaded: /api/ps `size` at its `context_length`. The
// estimate (modelFootprintGb: on-disk blob + a flat RUNTIME_OVERHEAD_GB) overstates a small model — on an
// M3 8 GB Mac qwen3:1.7b is a 1.36 GB blob, estimated at 2.36 GB, measured at 1.66 GB (4096 ctx) — so the
// 8 GB floor guard refused loads that fit. Every /api/ps read records the sizes it sees, persisted under
// the data root so a restart keeps them. Best effort: a failed read or write only means the estimate is used.
interface MeasuredResident { bytes: number; contextLength: number; measuredAt: string }
let measuredResident: Map<string, MeasuredResident> | null = null;
const measuredResidentFile = (): string => join(getDataRoot(), 'models', 'ollama-measured-resident.json');

function measuredResidentSizes(): Map<string, MeasuredResident> {
  if (measuredResident) return measuredResident;
  measuredResident = new Map();
  try {
    const saved = JSON.parse(readFileSync(measuredResidentFile(), 'utf8')) as Record<string, Partial<MeasuredResident>>;
    for (const [name, m] of Object.entries(saved ?? {})) {
      if (Number(m?.bytes) > 0 && Number(m?.contextLength) > 0) {
        measuredResident.set(name.toLowerCase(), { bytes: Number(m.bytes), contextLength: Number(m.contextLength), measuredAt: String(m.measuredAt ?? '') });
      }
    }
  } catch { /* none recorded yet */ }
  return measuredResident;
}

function recordMeasuredResidentSizes(ps: unknown): void {
  const models = (ps as { models?: unknown })?.models;
  if (!Array.isArray(models)) return;
  const sizes = measuredResidentSizes();
  let changed = false;
  for (const m of models as any[]) {
    const name = typeof m?.name === 'string' ? m.name.toLowerCase() : '';
    const bytes = Number(m?.size);
    const contextLength = Number(m?.context_length);
    if (!name || !(bytes > 0) || !(contextLength > 0)) continue;
    const prev = sizes.get(name);
    if (prev && prev.bytes === bytes && prev.contextLength === contextLength) continue;
    sizes.set(name, { bytes, contextLength, measuredAt: new Date().toISOString() });
    changed = true;
  }
  if (!changed) return;
  try {
    mkdirSync(dirname(measuredResidentFile()), { recursive: true });
    writeFileSync(measuredResidentFile(), `${JSON.stringify(Object.fromEntries(sizes), null, 2)}\n`);
  } catch { /* in-memory still holds it for this process */ }
}

/**
 * A model's measured resident bytes, when Solomon has seen it loaded at a context window at least as large
 * as `minContextLength` (the KV cache grows with the window, so a smaller-window measurement would undercount).
 */
export function measuredResidentModelBytes(model: string, minContextLength: number): number | undefined {
  const m = measuredResidentSizes().get(model.toLowerCase());
  return m && m.contextLength >= minContextLength ? m.bytes : undefined;
}

/** Tests only: forget recorded sizes (in memory; the file is left to the test's data root). */
export function __resetMeasuredResidentSizes(): void { measuredResident = null; }

// ── Pinned fast/reflex tier — exempt from reactive memory-pressure reclaim ─────────
//
// The launcher pins the fast small model (qwen3:0.6b, ~500MB) resident so the reflex
// lane — route classification and the live voice turn — stays warm (~300ms) instead
// of paying a ~2.6s cold reload on every turn (see docs; MEMORY: "pin qwen3:0.6b at
// LAUNCHER"). The reactive memory-pressure guardrail's reclaim path, however, called
// releaseOllamaResidency() with NO exemptions, so under real pressure it evicted the
// pinned reflex model too — reintroducing the exact voice-thrash it exists to prevent.
// These helpers name that pinned tier and let the pressure reclaim spare it, while a
// deliberate FULL reclaim (a render that genuinely needs every byte back) still passes
// no keep list and clears everything.
export const SOLOMON_PINNED_FAST_MODEL_ENV = 'SOLOMON_PINNED_FAST_MODEL';

/** The default always-warm fast/reflex tier tag on the 8GB floor. */
export const DEFAULT_PINNED_FAST_MODEL = 'qwen3:0.6b';

/**
 * The set of model names that must survive reactive memory-pressure reclaim — the
 * pinned fast/reflex tier. Operator override via SOLOMON_PINNED_FAST_MODEL (a single
 * tag, or a comma-separated list) REPLACES the default; otherwise the default fast
 * model plus, if the operator repinned the reflex classifier, that classifier tag
 * (SOLOMON_OLLAMA_CLASSIFIER_MODEL) are protected. De-duplicated, never throws.
 */
export function pinnedFastTierModels(env: NodeJS.ProcessEnv = process.env): string[] {
  const out = new Set<string>();
  const add = (v?: string | null): void => { const t = (v ?? '').trim(); if (t) out.add(t); };
  const override = (env[SOLOMON_PINNED_FAST_MODEL_ENV] ?? '').trim();
  if (override) {
    for (const part of override.split(',')) add(part);
    return [...out];
  }
  add(DEFAULT_PINNED_FAST_MODEL);
  add(env.SOLOMON_OLLAMA_CLASSIFIER_MODEL); // the reflex classifier, if operator repinned it
  return [...out];
}

/**
 * Pure split of resident model names into those to reclaim (`evict`) vs. those
 * pinned-exempt and kept warm (`kept`), matched by exact name. Total and order-
 * preserving; ignores empty/non-string entries. Exposed so the memory-pressure
 * guardrail's reclaim decision is deterministically testable without a live Ollama.
 */
export function partitionResidentsForReclaim(
  resident: string[],
  keepModels: string[] = [],
): { evict: string[]; kept: string[] } {
  const keep = new Set(keepModels.filter((m) => typeof m === 'string' && m.length > 0));
  const evict: string[] = [];
  const kept: string[] = [];
  for (const m of resident) {
    if (typeof m !== 'string' || m.length === 0) continue;
    if (keep.has(m)) kept.push(m);
    else evict.push(m);
  }
  return { evict, kept };
}

/**
 * PHASE-5 (8GB condensation plan): free the resident local model's memory before a heavy LOCAL
 * media/render job so the two do not compete for the 8GB ceiling. Lists the currently-loaded
 * models (/api/ps), unloads each (keep_alive: 0), then RE-PROBES /api/ps to confirm they are
 * actually gone — an unload call returning 200 is not itself proof the memory was released
 * (F8). `verified` is true ONLY when that post-eviction probe agrees; a caller that needs to
 * know whether it is safe to proceed must check it rather than assume success. Each unloaded
 * model reloads warm (~2.6s) on its next inference via keep_alive.
 *
 * Best-effort and FAIL-SOFT on transport: if Ollama is unreachable, this never throws — it
 * returns an honest `verified: false` outcome instead. A render deciding whether it may
 * proceed is the heavy-slot manager's job (it treats an unverified outcome as a capacity
 * hold), not this function's — this function only ever reports the truth it observed.
 *
 * `opts.keepModels` (default none) is the pinned-exempt set: any resident model whose name
 * is in it is NEVER unloaded and is excluded from `found`/`released`/`failed`, so `verified`
 * reflects only the models that were actually targeted. With no keep list this is a FULL
 * reclaim, byte-for-byte the historical behaviour (used by the heavy-slot render path).
 */
export async function releaseOllamaResidency(
  timeoutMs = 5000,
  opts: { keepModels?: string[] } = {},
): Promise<OllamaEvictionOutcome> {
  const keep = new Set((opts.keepModels ?? []).filter((m) => typeof m === 'string' && m.length > 0));
  let found: string[] = [];
  try {
    const ps = await requestJson('/api/ps', undefined, timeoutMs);
    // Target only the NON-pinned resident models — the pinned fast/reflex tier stays warm.
    found = extractResidentModelNames(ps).filter((m) => !keep.has(m));
  } catch (error) {
    return { verified: false, found: [], released: [], failed: [], error: error instanceof Error ? error.message : String(error) };
  }

  if (found.length === 0) return { verified: true, found: [], released: [], failed: [] };

  const unloadFailed: string[] = [];
  for (const model of found) {
    try {
      await requestJson('/api/generate', { model, prompt: '', stream: false, keep_alive: 0 }, timeoutMs);
    } catch {
      unloadFailed.push(model); // best-effort per model — one failure never blocks the others
    }
  }

  let stillResident: string[];
  try {
    const psAfter = await requestJson('/api/ps', undefined, timeoutMs);
    // A pinned model we deliberately kept resident must not count as an eviction failure.
    stillResident = extractResidentModelNames(psAfter).filter((m) => !keep.has(m));
  } catch (error) {
    // The unload calls may well have worked, but without a post-probe we have no evidence
    // either way — report honestly unverified rather than assume success.
    return { verified: false, found, released: [], failed: found, error: error instanceof Error ? error.message : String(error) };
  }

  const failed = Array.from(new Set([...unloadFailed, ...stillResident]));
  const released = found.filter((m) => !failed.includes(m));
  return { verified: failed.length === 0, found, released, failed };
}

/**
 * SERVER-side honor of OLLAMA_MAX_LOADED_MODELS. When the operator/launcher has set a
 * strict residency cap (desktop/main.mjs exports it), enforce it against an Ollama that
 * may already hold more models warm than the cap allows: list the resident models
 * (/api/ps), decide which surplus to unload via the pure planner (keeping `keepModels`
 * — the always-on warm tiers — and otherwise the most-recently-used up to the cap), and
 * unload the rest (keep_alive:0; each reloads warm on next use). Adds a BOUND, not egress.
 *
 * Best-effort and FAIL-SOFT, exactly like releaseOllamaResidency: if the cap is unset,
 * if Ollama is unavailable, or if nothing exceeds the cap, this is a silent no-op — a
 * turn must NEVER fail because a residency courtesy could not be delivered. Returns the
 * models actually released and the plan applied.
 */
export async function enforceOllamaResidencyCap(
  keepModels: string[] = [],
  timeoutMs = 5000,
): Promise<{ released: string[]; plan: ResidencyEvictionPlan | null }> {
  const cap = parseResidencyCap(process.env.OLLAMA_MAX_LOADED_MODELS);
  if (cap == null) return { released: [], plan: null }; // cap not requested — no-op.
  const released: string[] = [];
  try {
    const ps = await requestJson('/api/ps', undefined, timeoutMs);
    const loaded: ResidentModel[] = Array.isArray(ps?.models)
      ? ps.models
          .map((m: any) => {
            const name = typeof m?.name === 'string' ? m.name : null;
            if (!name) return null;
            // Later keep_alive expiry ⇒ more recently touched ⇒ evicted last.
            const expires = typeof m?.expires_at === 'string' ? Date.parse(m.expires_at) : NaN;
            return { name, recency: Number.isFinite(expires) ? expires : undefined } as ResidentModel;
          })
          .filter((m: ResidentModel | null): m is ResidentModel => m !== null)
      : [];
    // ENFORCE the progressive model-load plan: protect the device plan's always-warm RESIDENT set on
    // top of whatever the caller pinned, so residency eviction keeps exactly the models the plan says to
    // keep warm and evicts the heavy on-demand ones first. Empty (no extra protection) until startup has
    // computed the plan.
    const protect = [...keepModels, ...planResidentModels()];
    const plan = planResidencyEviction({ cap, loaded, keepModels: protect });
    for (const model of plan.evict) {
      try {
        await requestJson('/api/generate', { model, prompt: '', stream: false, keep_alive: 0 }, timeoutMs);
        released.push(model);
      } catch { /* best-effort per model — one failure never blocks the others or the turn */ }
    }
    return { released, plan };
  } catch { /* Ollama unavailable / no /api/ps — silent no-op */ }
  return { released, plan: null };
}

export async function getOllamaLocalProviderStatus(options: { timeoutMs?: number } = {}): Promise<OllamaLocalProviderStatus> {
  const endpoint = getOllamaEndpoint();

  try {
    const tags = await requestJson('/api/tags', undefined, options.timeoutMs);
    const models = Array.isArray(tags?.models)
      ? tags.models.map((m: any) => String(m?.name || '')).filter(Boolean)
      : [];
    // Keep the authoritative on-disk size /api/tags reports, so model-fit checks
    // can use the real footprint instead of only a parameter-count estimate.
    const modelSizes: Record<string, number> = {};
    if (Array.isArray(tags?.models)) {
      for (const m of tags.models) {
        const name = String(m?.name || '');
        const size = Number(m?.size);
        if (name && Number.isFinite(size) && size > 0) modelSizes[name] = size;
      }
    }

    // Cache the live install list so getOllamaModel() targets a model that actually
    // exists (and is fast) instead of the dead 'llama3.2' default.
    _installedModels = models;
    _installedModelSizes = modelSizes;
    // Host-elastic: on a big box this resolves to the largest general model that fits;
    // on an 8 GB box it stays qwen3:0.6b. modelSizes is Ollama's real on-disk footprint.
    _bestGeneralModel = pickBestGeneralModel(models, { sizes: modelSizes });

    const selected = getOllamaModel();

    return {
      ok: models.length > 0,
      endpoint,
      providerLane: models.length > 0 ? 'SELF_HOSTED_LOCAL' : 'LOCAL_PROVIDER_UNAVAILABLE',
      modelCount: models.length,
      models,
      modelSizes,
      selectedModel: models.includes(selected) ? selected : pickBestGeneralModel(models, { sizes: modelSizes }) || models[0] || selected,
      error: models.length > 0 ? undefined : 'Ollama is reachable, but no local models are installed.',
    };
  } catch (error) {
    return {
      ok: false,
      endpoint,
      providerLane: 'LOCAL_PROVIDER_UNAVAILABLE',
      modelCount: 0,
      models: [],
      selectedModel: getOllamaModel(),
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

export interface OllamaModelFingerprint {
  name: string;
  /** sha256 manifest digest Ollama reports for the tag — the authoritative identity of the blob
   *  set behind the tag. It changes if the underlying weights/manifest change, so it is what the
   *  model-integrity boundary pins and re-verifies. */
  digest: string | null;
  /** Authoritative on-disk size in bytes. */
  size: number | null;
  /** Last-modified timestamp Ollama reports for the tag. */
  modifiedAt: string | null;
}

/**
 * Probe /api/tags for a stable, pinnable fingerprint per installed model. Bounded timeout;
 * returns [] if Ollama is unreachable — the integrity boundary then reports UNVERIFIABLE rather
 * than a false pass. Read-only: this never pulls, loads, or mutates a model.
 */
export async function getOllamaModelFingerprints(options: { timeoutMs?: number } = {}): Promise<OllamaModelFingerprint[]> {
  try {
    const tags = await requestJson('/api/tags', undefined, options.timeoutMs ?? 4000);
    if (!Array.isArray(tags?.models)) return [];
    return tags.models
      .map((m: any): OllamaModelFingerprint => ({
        name: String(m?.name || ''),
        digest: typeof m?.digest === 'string' && m.digest.trim() ? String(m.digest).trim() : null,
        size: Number.isFinite(Number(m?.size)) && Number(m?.size) > 0 ? Number(m.size) : null,
        modifiedAt: typeof m?.modified_at === 'string' ? m.modified_at : null,
      }))
      .filter((fp: OllamaModelFingerprint) => fp.name.length > 0);
  } catch {
    return [];
  }
}

/**
 * Resolve the model for a generation call, warming the installed-model cache first if it is
 * still cold. Without this, the FIRST Ollama call after server boot (before any status probe
 * has run) reads a null `_bestGeneralModel` and getOllamaModel() returns the dead 'llama3.2'
 * default — 404-ing even when a usable model like qwen3:0.6b is installed.
 */
async function resolveGenerationModel(explicit?: string): Promise<string> {
  if (explicit && explicit.trim()) return explicit.trim();
  const pinned = process.env.SOLOMON_OLLAMA_MODEL;
  if (pinned && pinned.trim()) return pinned.trim();
  if (_bestGeneralModel === null) {
    // A cold provider probe must never hold an interactive voice turn for the
    // generic 20-second HTTP deadline. Local /api/tags is normally immediate;
    // if it is not, deterministic routing is the correct interactive fallback.
    try { await getOllamaLocalProviderStatus({ timeoutMs: 800 }); } catch { /* fall back to getOllamaModel()'s default */ }
  }
  return getOllamaModel();
}

/**
 * THE central admission for a local model LOAD — every local generate goes through it (this module's
 * reasoning/structured calls, and the codegen/build/vision lanes' own fetches via admitLocalModelLoad).
 * See ollama-model-load-guard.ts for the rules (denylist, >40% RAM, headroom, one heavy model at a time).
 *
 * `lane` (default 'live', the historical behaviour) is asked of the voice window load gate first
 * (voice-window-load-gate.ts): a 'background'/'batch' load of a non-pinned model is deferred while the
 * operator is talking on the 8 GB floor, or shed under memory pressure — so it never evicts the voice model.
 * A deferral comes back as a refusal ('voice-window-deferred' | 'pressure-shed') with no fallback and no probe.
 */
export async function admitLocalModelLoad(model: string, caller: string, opts: { lane?: VoiceWindowLoadLane } = {}): Promise<ModelLoadDecision> {
  const gate = gateVoiceWindowLoad(model, { lane: opts.lane ?? 'live', caller });
  if (gate.defer) {
    return {
      allow: false, model, reason: gate.reason === 'PRESSURE_SHED' ? 'pressure-shed' : 'voice-window-deferred',
      fallbackModel: null, detail: gate.detail, weightBytes: 0, heavy: false,
    };
  }
  return guardOllamaModelLoad(model, {
    endpoint: getOllamaEndpoint(),
    installedSizes: _installedModelSizes,
    pinnedModels: pinnedFastTierModels(),
    caller,
  });
}

/**
 * The model a local REASONING call actually runs on, and how long to keep it: the voice pin first
 * (voice-model-pin.ts: while the operator is talking, reasoning stays on the resident qwen3:0.6b with a
 * long keep_alive), then the 8 GB floor guard (floor-model-load-guard.ts: a qwen3:1.7b load is admitted
 * only with measured headroom, no pressure and a free budget, otherwise it falls back to qwen3:0.6b with a
 * one-line diagnostic), then the general load guard (ollama-model-load-guard.ts: a refused load falls back
 * to what is resident, or refuses).
 */
async function admitReasoningModel(explicit: string | undefined, caller: string, lane: InferenceLane = 'live'): Promise<{ model: string; keepAlive: string; refusal?: string; floorGuard: FloorModelGuardDecision; note: { modelNote?: string } }> {
  const requested = await resolveGenerationModel(explicit);
  const pinnedModel = pinnedFastTierModels()[0] ?? null;
  const pin = voicePinnedModel(requested, { voiceActive: voiceModeActive(), enabled: voicePinEnabled(), pinnedModel, installed: _installedModels });
  if (pin.rerouted) logger.info('voice-model-pin', `Voice mode: ${caller} runs on the resident ${pin.model} instead of loading ${requested}`, { requested, model: pin.model, caller });
  const floorGuard = await guardFloorModelLoad(pin.model);
  const note = floorGuard.diagnostic ? { modelNote: floorGuard.diagnostic } : {};
  const voicePinned = pin.pinned && voiceModeActive() && voicePinEnabled();
  // An admitted qwen3:1.7b on the 8 GB floor unloads soon after use (floorGuard.keepAlive); the voice pin
  // holds the resident small model for the whole conversation; everything else keeps the chat tier (30m, or 3m
  // under the lean runtime profile: runtime-profile.ts).
  const keepAlive = voicePinned ? voicePinKeepAlive() : floorGuard.keepAlive ?? chatKeepAlive();
  // VOICE WINDOW LOAD GATE on the model this call would actually load: a background call outside a voice turn
  // that still lands on a non-pinned model (the pin re-routes reasoning, not coder/vision tags) is deferred while
  // the operator is talking on the 8 GB floor, and shed under memory pressure — an honest ok:false with a
  // retryable reason, the refusal path every caller already handles. A live call is never deferred.
  const gate = gateVoiceWindowLoad(floorGuard.model, { lane, caller });
  if (gate.defer) return { model: floorGuard.model, keepAlive, refusal: `${gate.detail}; retry shortly`, floorGuard, note };
  // The 8 GB floor guard is the admission authority for the model it covers (qwen3:1.7b, on every host
  // tier): its decision (admitted, or the qwen3:0.6b fallback) stands. The general guard covers the rest.
  if (floorGuard.reason !== 'NOT_GUARDED') return { model: floorGuard.model, keepAlive, floorGuard, note };
  const decision = await admitLocalModelLoad(floorGuard.model, caller);
  if (decision.allow) return { model: floorGuard.model, keepAlive, floorGuard, note };
  if (decision.fallbackModel) return { model: decision.fallbackModel, keepAlive: voicePinned ? keepAlive : chatKeepAlive(), floorGuard, note };
  return { model: floorGuard.model, keepAlive, refusal: modelLoadRefusalMessage(decision), floorGuard, note };
}

/**
 * Schema-constrained generation via Ollama's `format` field (JSON Schema). This
 * is the real structured-output path — the model is constrained to emit JSON
 * that matches `schema`. The caller must still validate the parsed value
 * (I never trust model output), but this removes free-text parsing.
 * Verified live against the local Ollama structured-outputs capability.
 */
// Cap how long a LIVE/turn Ollama call waits for the shared heavy slot before it
// gives up and lets the caller fall back deterministically. Without a deadline the
// slot-acquire wait is UNBOUNDED: on an 8GB host a single in-flight inference (or a
// render/codegen) can wedge the shared slot for 30-60s (see heavy-slot-manager's own
// note), stalling even the tiny qwen3:0.6b classifier and blowing the voice turn's
// 20s budget → governed_http:0 → the command never routes. Bounding the wait turns
// that 30-60s wedge into a fast, honest fallback (the callers already return
// {ok:false} and degrade to the deterministic route/answer). Background loads
// (preloadReasoningModel) intentionally do NOT pass this — they may wait.
function heavySlotAcquireDeadlineMs(): number {
  const pin = Number(process.env.SOLOMON_HEAVY_SLOT_ACQUIRE_DEADLINE_MS);
  return Number.isFinite(pin) && pin >= 500 ? Math.floor(pin) : 8000;
}

interface HeavySlotClaim {
  /** The hold once the slot grants it; rejects exactly as acquireHeavySlot does (deadline, backpressure). */
  granted: Promise<HeavySlotRelease>;
  /** Give the position back without generating: cancels a still-queued wait, or releases an already
   *  granted hold without claiming residency (nothing was loaded). */
  withdraw: (reason: string) => void;
}

/**
 * Take this call's place in the shared heavy slot's queue NOW, in its own lane, before model-load
 * admission (admitReasoningModel) runs — the admission probes (/api/ps, vm_stat, the floor guard's
 * memory sample) then run while the call waits. Awaiting admission first let those probes' latency
 * decide the queue order: a live turn reached the slot after background renders that queued in the
 * meantime, and lost the live lane it was promised. The slot is model-agnostic, so nothing about the
 * position depends on which model admission settles on; both guards already treat an in-flight Ollama
 * inference holding the slot as serialized (the floor guard exempts an 'ollama-model' occupant and the
 * budget plan leaves the slot occupant out), so their decisions are unchanged if the slot is granted
 * while they probe. A refusal withdraws the claim, so it still returns without waiting for the slot.
 */
function claimHeavySlot(owner: string, deadlineMs: number, priority: InferenceLane): HeavySlotClaim {
  const abort = new AbortController();
  const granted = acquireHeavySlot('ollama-model', { owner, deadlineMs, lane: heavySlotLaneForInference(priority), signal: abort.signal });
  // The wait can reject (deadline, backpressure) while admission is still probing: observed here so it is
  // never an unhandled rejection; the caller still sees the rejection when it awaits `granted`.
  granted.catch(() => {});
  return {
    granted,
    withdraw: (reason) => {
      abort.abort(reason);
      void granted.then((release) => release({ residencyConfirmed: false }), () => {});
    },
  };
}

export async function runOllamaStructuredGeneration(params: {
  prompt: string;
  schema: Record<string, unknown>;
  model?: string;
  system?: string;
  timeoutMs?: number;
  /** Inference lane for the central admission queue. Defaults to 'live' (a foreground/interactive
   *  turn); planning/warm-up callers pass 'background' so a live voice turn is admitted ahead of them. */
  priority?: InferenceLane;
}): Promise<{
  ok: boolean;
  endpoint: string;
  model: string;
  value: unknown | null;
  raw: string;
  latencyMs: number;
  error?: string;
  /** Set when the 8 GB floor guard skipped the requested model: the one honest line saying what ran instead. */
  modelNote?: string;
}> {
  const endpoint = getOllamaEndpoint();
  const started = Date.now();
  // F2: real Ollama load/inference must arbitrate through the SAME shared heavy slot
  // as render/diffusion, or the two can co-reside and blow the 8GB ceiling. The hold
  // covers exactly the active load+generate call; residencyConfirmed is set only once
  // Ollama has actually answered (never on a hope), so the idle-resident flag a later
  // render evicts always reflects a model that really is sitting there. The queue
  // position is claimed before admission probes (claimHeavySlot).
  const claim = claimHeavySlot('runOllamaStructuredGeneration', heavySlotAcquireDeadlineMs(), params.priority ?? 'live');
  // Voice pin -> 8 GB floor guard -> general load guard (admitReasoningModel).
  const admitted = await admitReasoningModel(params.model, 'runOllamaStructuredGeneration', params.priority ?? 'live')
    .catch((error: unknown) => { claim.withdraw('model-load admission failed'); throw error; });
  const model = admitted.model;
  const floorGuard = admitted.floorGuard;
  if (admitted.refusal) {
    claim.withdraw('model-load admission refused');
    return { ok: false, endpoint, model, value: null, raw: '', latencyMs: Date.now() - started, error: admitted.refusal, ...admitted.note };
  }

  let release: HeavySlotRelease | null = null;
  let residencyConfirmed = false;
  try {
    release = await claim.granted;

    const body: Record<string, unknown> = {
      model,
      prompt: params.prompt,
      stream: false,
      think: false,
      format: params.schema,
      options: hostElasticGenerationOptions({ temperature: 0 }),
      // Keep the tiny conductor resident between turns. Reloading model weights
      // for every utterance costs more latency and CPU than the classification.
      // An admitted qwen3:1.7b on the 8 GB floor unloads soon after use instead (floorGuard.keepAlive);
      // a voice-pinned small model stays resident for the conversation (admitReasoningModel).
      keep_alive: admitted.keepAlive,
    };
    if (params.system) body.system = params.system;

    const result = await runScheduledInference(params.priority ?? 'live', () => requestJson('/api/generate', body, params.timeoutMs));
    residencyConfirmed = true;
    // An admitted floor-tier load is resident now: record its real size for the next guard decision.
    if (floorGuard.admitted && floorGuard.floorTier && model === floorGuard.model) void listResidentOllamaModels(800);
    const raw = String(result?.response ?? '');
    let value: unknown = null;
    try {
      value = JSON.parse(raw);
    } catch {
      value = null;
    }
    return {
      ok: value !== null,
      endpoint,
      model,
      value,
      raw,
      latencyMs: Date.now() - started,
      error: value === null ? 'Model did not return valid JSON despite the format constraint.' : undefined,
      ...(floorGuard.diagnostic ? { modelNote: floorGuard.diagnostic } : {}),
    };
  } catch (error) {
    return {
      ok: false,
      endpoint,
      model,
      value: null,
      raw: '',
      latencyMs: Date.now() - started,
      error: error instanceof Error ? error.message : String(error),
      ...(floorGuard.diagnostic ? { modelNote: floorGuard.diagnostic } : {}),
    };
  } finally {
    release?.({ residencyConfirmed });
  }
}

export async function runOllamaLocalReasoning(prompt: string, options: { model?: string; timeoutMs?: number; priority?: InferenceLane; maxTokens?: number } = {}): Promise<{
  ok: boolean;
  endpoint: string;
  model: string;
  response: string;
  error?: string;
  completion?: 'complete' | 'truncated' | 'unknown';
  timing?: { loadMs: number; promptMs: number; generationMs: number; tokens: number };
  /** Set when the 8 GB floor guard skipped the requested model: the one honest line saying what ran instead. */
  modelNote?: string;
}> {
  const endpoint = getOllamaEndpoint();
  // F2: same shared heavy-slot lifecycle as structured generation — see that function's
  // comment for why the hold and the residency-confirmation flag matter here, and why the
  // queue position is claimed before admission probes (claimHeavySlot).
  // The slot wait is part of the caller's budget: a call whose timeout is 3 s must not queue 8 s for the
  // slot and then load a model after its caller (the answer lane's shared budget) has already moved on.
  const claim = claimHeavySlot('runOllamaLocalReasoning', Math.min(heavySlotAcquireDeadlineMs(), Math.max(500, options.timeoutMs ?? Number.POSITIVE_INFINITY)), options.priority ?? 'live');
  // Voice pin -> 8 GB floor guard -> general load guard (admitReasoningModel).
  const admitted = await admitReasoningModel(options.model, 'runOllamaLocalReasoning', options.priority ?? 'live')
    .catch((error: unknown) => { claim.withdraw('model-load admission failed'); throw error; });
  const model = admitted.model;
  const floorGuard = admitted.floorGuard;
  const note = admitted.note;
  if (admitted.refusal) {
    claim.withdraw('model-load admission refused');
    return { ok: false, endpoint, model, response: '', error: admitted.refusal, ...note };
  }
  if (!modelFitsHost(model, detectModelHostMemoryGb(), _installedModelSizes[model])) {
    claim.withdraw('local model exceeds host capacity');
    return { ok: false, endpoint, model, response: '', error: 'local-model-exceeds-host-capacity', ...note };
  }

  let release: HeavySlotRelease | null = null;
  let residencyConfirmed = false;
  try {
    release = await claim.granted;

    const result = await runScheduledInference(options.priority ?? 'live', () => requestJson('/api/generate', {
      model,
      prompt,
      stream: false,
      think: false, // qwen3 & other reasoning models bury output in a `thinking` field otherwise
      // Keep the model resident so the next turn is warm, not a ~2.6s cold load — except an admitted
      // qwen3:1.7b on the 8 GB floor, which unloads soon after use (floorGuard.keepAlive via admitReasoningModel).
      keep_alive: admitted.keepAlive,
      options: hostElasticGenerationOptions({ temperature: 0.2, ...(options.maxTokens ? {num_predict:Math.max(1,Math.min(options.maxTokens,1024))}: {}) }),
    }, options.timeoutMs));
    residencyConfirmed = true;
    // An admitted floor-tier load is resident now: record its real size for the next guard decision.
    if (floorGuard.admitted && floorGuard.floorTier && model === floorGuard.model) void listResidentOllamaModels(800);
    // Measured tok/s per model: reasoner-tier.ts sizes the next call's token budget to the time it really has.
    recordGenerationThroughput(model, Number(result?.eval_count ?? 0), Number(result?.eval_duration ?? 0) / 1e6);

    return {
      ok: result?.done !== false && result?.done_reason !== 'length',
      endpoint,
      model,
      response: String(result?.response || ''),
      completion: result?.done_reason === 'length' ? 'truncated' : result?.done === true ? 'complete' : 'unknown',
      error: result?.done_reason === 'length' ? 'Local generation reached its token budget; draft is incomplete.' : result?.done === false ? 'Local generation did not finish.' : undefined,
      timing: {
        loadMs: Math.round(Number(result?.load_duration ?? 0) / 1e6),
        promptMs: Math.round(Number(result?.prompt_eval_duration ?? 0) / 1e6),
        generationMs: Math.round(Number(result?.eval_duration ?? 0) / 1e6),
        tokens: Number(result?.eval_count ?? 0),
      },
      ...note,
    };
  } catch (error) {
    return {
      ok: false,
      endpoint,
      model,
      response: '',
      error: error instanceof Error ? error.message : String(error),
      ...note,
    };
  } finally {
    release?.({ residencyConfirmed });
  }
}

export interface OllamaToolCallRecord {
  name: string;
  args: Record<string, unknown>;
  result: string;
  ok: boolean;
}

/**
 * TOOL-WIRED local reasoning (4.3 FIX2): the same admission + heavy-slot lifecycle as
 * runOllamaLocalReasoning, but the generation runs through /api/chat with the brain's tool
 * manifest (runtime/brain-tools.ts) presented to the model. When the model calls a tool, the
 * call is executed through the caller's executor, the result goes back as a tool message, and
 * the loop continues (bounded rounds, bounded by the caller's timeout) until the model answers
 * in plain text. This is the wiring the owner ordered: the brain does not just produce words
 * about actions — it can call the engine's tools and act on their results. If the chat endpoint
 * refuses the tool shape (a model without tool support), the turn falls back to the plain
 * completion path rather than failing: the wiring must never make a turn worse than unwired.
 */
export async function runOllamaLocalToolReasoning(prompt: string, options: {
  model?: string;
  timeoutMs?: number;
  priority?: InferenceLane;
  maxTokens?: number;
  tools: Array<Record<string, unknown>>;
  executeTool: (name: string, args: Record<string, unknown>) => Promise<string>;
  maxRounds?: number;
} = { tools: [], executeTool: async () => 'no tool executor' }): Promise<{
  ok: boolean;
  endpoint: string;
  model: string;
  response: string;
  error?: string;
  toolCalls: OllamaToolCallRecord[];
  modelNote?: string;
}> {
  const endpoint = getOllamaEndpoint();
  const started = Date.now();
  const claim = claimHeavySlot('runOllamaLocalToolReasoning', Math.min(heavySlotAcquireDeadlineMs(), Math.max(500, options.timeoutMs ?? Number.POSITIVE_INFINITY)), options.priority ?? 'live');
  const admitted = await admitReasoningModel(options.model, 'runOllamaLocalToolReasoning', options.priority ?? 'live')
    .catch((error: unknown) => { claim.withdraw('model-load admission failed'); throw error; });
  const model = admitted.model;
  const floorGuard = admitted.floorGuard;
  const note = admitted.note;
  if (admitted.refusal) {
    claim.withdraw('model-load admission refused');
    return { ok: false, endpoint, model, response: '', error: admitted.refusal, toolCalls: [], ...note };
  }
  if (!modelFitsHost(model, detectModelHostMemoryGb(), _installedModelSizes[model])) {
    claim.withdraw('local model exceeds host capacity');
    return { ok: false, endpoint, model, response: '', error: 'local-model-exceeds-host-capacity', toolCalls: [], ...note };
  }

  const toolCalls: OllamaToolCallRecord[] = [];
  let release: HeavySlotRelease | null = null;
  let residencyConfirmed = false;
  try {
    release = await claim.granted;
    const budgetMs = options.timeoutMs ?? 60_000;
    const messages: Array<Record<string, unknown>> = [
      { role: 'system', content: 'You are the local brain of this machine. You have tools (the function manifest with this call). When a step of the operator\'s request is something a tool does — arithmetic, saving or reading a file, checking the time, searching the web, reaching an engine — CALL the tool and use its real result. Do not describe a tool call instead of making it, and do not invent a result a tool would give. Your answer text is the deliverable: present the work itself (the poem, the list, the rewrite) IN your answer, and present the tool results you used — never merely report that you did the work or that you saved it somewhere. Save a file only when the operator asked for a file.' },
      { role: 'user', content: prompt },
    ];
    const maxRounds = Math.max(1, Math.min(options.maxRounds ?? 6, 10));
    for (let round = 0; round < maxRounds; round += 1) {
      const remaining = budgetMs - (Date.now() - started);
      if (remaining < 750) return { ok: false, endpoint, model, response: '', error: 'tool-turn-budget-exhausted', toolCalls, ...note };
      let result: { message?: { role?: string; content?: string; tool_calls?: Array<{ function?: { name?: string; arguments?: Record<string, unknown> | string } }> }; done?: boolean; eval_count?: number; eval_duration?: number };
      try {
        result = await runScheduledInference(options.priority ?? 'live', () => requestJson('/api/chat', {
          model,
          messages,
          tools: options.tools,
          stream: false,
          think: false,
          keep_alive: admitted.keepAlive,
          options: hostElasticGenerationOptions({ temperature: 0.2, ...(options.maxTokens ? { num_predict: Math.max(1, Math.min(options.maxTokens, 2048)) } : {}) }),
        }, remaining));
      } catch (chatError) {
        // A model/endpoint that refuses the chat+tools shape: fall back to the plain completion
        // path so the turn still answers (unwired is a worse outcome than a refused wire).
        if (round === 0 && toolCalls.length === 0) {
          const plain = await runScheduledInference(options.priority ?? 'live', () => requestJson('/api/generate', {
            model,
            prompt,
            stream: false,
            think: false,
            keep_alive: admitted.keepAlive,
            options: hostElasticGenerationOptions({ temperature: 0.2, ...(options.maxTokens ? { num_predict: Math.max(1, Math.min(options.maxTokens, 1024)) } : {}) }),
          }, Math.max(750, budgetMs - (Date.now() - started))));
          residencyConfirmed = true;
          return { ok: plain?.done !== false, endpoint, model, response: String(plain?.response ?? ''), toolCalls, ...note };
        }
        throw chatError;
      }
      residencyConfirmed = true;
      if (floorGuard.admitted && floorGuard.floorTier && model === floorGuard.model) void listResidentOllamaModels(800);
      recordGenerationThroughput(model, Number(result?.eval_count ?? 0), Number(result?.eval_duration ?? 0) / 1e6);
      const message = result?.message ?? {};
      const calls = Array.isArray(message.tool_calls) ? message.tool_calls : [];
      if (!calls.length) {
        return { ok: result?.done !== false, endpoint, model, response: String(message.content ?? ''), toolCalls, ...note };
      }
      messages.push({ role: 'assistant', content: String(message.content ?? ''), tool_calls: message.tool_calls });
      for (const call of calls) {
        const name = String(call?.function?.name ?? '');
        const rawArgs = call?.function?.arguments;
        const args: Record<string, unknown> = typeof rawArgs === 'string'
          ? (() => { try { return JSON.parse(rawArgs) as Record<string, unknown>; } catch { return {}; } })()
          : (rawArgs ?? {});
        let text: string;
        let ok = true;
        try {
          text = await options.executeTool(name, args);
        } catch (error) {
          ok = false;
          text = `Tool ${name} failed: ${error instanceof Error ? error.message : String(error)}`;
        }
        toolCalls.push({ name, args, result: text.slice(0, 2_000), ok });
        messages.push({ role: 'tool', content: text });
      }
    }
    return { ok: false, endpoint, model, response: '', error: 'tool-turn-round-limit', toolCalls, ...note };
  } catch (error) {
    return { ok: false, endpoint, model, response: '', error: error instanceof Error ? error.message : String(error), toolCalls, ...note };
  } finally {
    release?.({ residencyConfirmed });
  }
}

/**
 * Warm the reasoning model into memory on startup so the FIRST governed turn of a
 * session is not a ~2.6s cold load that blows the planner's timeout and fails the
 * turn. Fire-and-forget and fully bounded: it never throws and never blocks the
 * health endpoint. If Ollama is absent the runtime falls back deterministically.
 */
export async function preloadReasoningModel(): Promise<void> {
  // F2: preload is a real model LOAD, so it arbitrates through the same shared heavy
  // slot as generation and render/diffusion — a startup preload racing a render would
  // otherwise be exactly the co-residency this slot exists to prevent.
  // `floorDecided`: the 8 GB floor guard already admitted this load (it is the authority for qwen3:1.7b).
  const warm = async (model: string, keepAlive = chatKeepAlive(), floorDecided = false) => {
    let release: HeavySlotRelease | null = null;
    let residencyConfirmed = false;
    try {
      // A warm-up is BATCH work: while the operator is talking on the 8 GB floor (or under memory pressure) a
      // non-pinned warm is deferred instead of evicting the voice model (voice-window-load-gate.ts).
      if (gateVoiceWindowLoad(model, { lane: 'batch', caller: 'preloadReasoningModel' }).defer) return;
      // A warm-up is a LOAD like any other: the guard may refuse it (too big, no headroom, second heavy).
      if (!floorDecided && !(await admitLocalModelLoad(model, 'preloadReasoningModel')).allow) return;
      release = await acquireHeavySlot('ollama-model', { owner: `preloadReasoningModel:${model}`, lane: 'background' });
      // Warm-up is BACKGROUND: it must yield the single instance the instant a live voice turn
      // arrives, so a startup preload never stalls the operator's first utterance.
      // Same num_ctx as every real call: a warm-up loaded at a different context size is reloaded by the first turn.
      await runScheduledInference('background', () => requestJson('/api/generate', { model, prompt: 'ok', stream: false, think: false, keep_alive: keepAlive, options: { num_predict: 1, num_ctx: hostDerivedNumCtx() } }, 20000));
      residencyConfirmed = true;
    } catch { /* Ollama may be unavailable; deterministic fallbacks still work. */ }
    finally { release?.({ residencyConfirmed }); }
  };
  // Warm BOTH tiers the live voice path uses. The classifier (qwen3:0.6b, the route
  // planner's reflex model) runs on EVERY turn, and its 8s planner budget cannot absorb a
  // cold ~2.6s+ load under startup contention — worse, the timeout ABORTS the load before
  // it finishes, so it never warms and every turn re-times-out (governed_http:0). Preloading
  // it here, on the 20s startup budget, breaks that cycle so keep_alive holds it resident.
  // Serial (not parallel) so the two loads don't contend on the 8GB host; the classifier is
  // warmed LAST so it is the most-recently-used and survives any memory-pressure eviction.
  // An operator-pinned qwen3:1.7b general model is still a guarded load on the 8 GB floor: refused, the
  // warm falls to qwen3:0.6b (the classifier, warmed below anyway); admitted, it warms with the short keep_alive.
  const generalGuard = await guardFloorModelLoad(await resolveGenerationModel());
  const general = generalGuard.model;
  const classifier = await resolveFastClassifierModel();
  if (general && general !== classifier) await warm(general, generalGuard.keepAlive ?? chatKeepAlive(), generalGuard.reason !== 'NOT_GUARDED');
  await warm(classifier);
  // Honor OLLAMA_MAX_LOADED_MODELS on the server: after warming, if Ollama already
  // holds more models resident than the launcher-set cap allows, unload the surplus,
  // protecting the tiers we just warmed (the always-on classifier + general). No-op
  // and fail-soft when the cap is unset or Ollama is unavailable.
  await enforceOllamaResidencyCap([classifier, general].filter((m): m is string => typeof m === 'string' && m.length > 0));
}

/**
 * Warm ONLY the fast classifier (qwen3:0.6b, ~500MB) into memory. This is the cheap,
 * always-on companion to the opt-in heavy reasoning preload: the route planner runs on
 * every voice turn and its 8s budget cannot absorb a cold load, so without a resident
 * classifier every conversational turn timed out (governed_http:0). ~500MB and a ~2.6s
 * one-time load is affordable even on the 8GB profile — far cheaper than the 1.7B general
 * tier the heavy preload holds. Fire-and-forget and fully bounded; never throws.
 */
export async function preloadClassifierModel(): Promise<boolean> {
  const classifier = await resolveFastClassifierModel().catch(() => null);
  if (!classifier) return false;
  const endpoint = getOllamaEndpoint();
  // Confirm the model is ACTUALLY resident (/api/ps), not merely that a warm call was issued. The
  // previous fire-and-forget 'background' warm could be deferred/dropped by the scheduler and then
  // was reported "held resident" regardless, while /api/ps stayed empty — so every first turn still
  // cold-loaded (~2.6s) and blew the classifier's 8s planner budget. This verifies + retries instead.
  // This same /api/ps probe is also F2's residency CONFIRMATION for the heavy slot below: the flag
  // a later render evicts is only ever set from real evidence, never from an issued-but-unconfirmed call.
  const isResident = async (): Promise<boolean> => {
    try {
      const res = await fetch(`${endpoint}/api/ps`, { signal: AbortSignal.timeout(4000) });
      const j = (await res.json()) as { models?: Array<{ name?: string }> };
      return Array.isArray(j.models) && j.models.some((m) => m?.name === classifier);
    } catch { return false; }
  };
  // F2: the whole bounded load-and-verify attempt below holds the shared heavy slot — it is
  // real model loading, not a light Tier-1 probe, so it must arbitrate exactly like a render.
  const release = await acquireHeavySlot('ollama-model', { owner: 'preloadClassifierModel', lane: 'background' });
  let resident = false;
  try {
    // Boot-only: there is no live turn to yield to yet, so warm PROMPTLY (a direct keep_alive generate,
    // proven to hold on the box) and retry until residency is confirmed — Ollama itself may still be
    // starting. Bounded and fail-soft: on give-up the deterministic fallbacks still answer.
    for (let attempt = 0; attempt < 4; attempt += 1) {
      resident = await isResident();
      if (resident) return true;
      try {
        await fetch(`${endpoint}/api/generate`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ model: classifier, prompt: 'ok', stream: false, think: false, keep_alive: chatKeepAlive(), options: { num_predict: 1, num_ctx: hostDerivedNumCtx() } }),
          signal: AbortSignal.timeout(25000),
        });
      } catch { /* Ollama not ready yet; retried below */ }
      resident = await isResident();
      if (resident) return true;
      await new Promise((resolve) => setTimeout(resolve, 1500));
    }
    resident = await isResident();
    return resident;
  } finally {
    release({ residencyConfirmed: resident });
  }
}
