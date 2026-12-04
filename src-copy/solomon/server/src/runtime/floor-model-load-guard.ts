// ── 8 GB FLOOR-MODEL LOAD GUARD — qwen3:1.7b loads only when the box can take it ────────────────────
//
// On the 8 GB floor tier `qwen3:1.7b` is now installed (it is the Goose default and the decision-summary
// model), but PULLING it to disk never throttles a Mac — LOADING it next to macOS, Electron, the pinned
// reflex model and whatever else is running is what causes swap and memory pressure. So on a floor-tier
// host every load of it goes through this guard first. It is NOT a new memory manager: every signal is
// read from an existing seam.
//
//   (a) headroom  — memory-pressure-guardrail.ts readMemorySample(): page-cache-aware available memory
//                   (macOS: vm_stat free + inactive; Linux: MemAvailable; otherwise os.freemem) must cover
//                   the model's resident size PLUS a safety margin equal to the
//                   guardrail's own pressure floor (DEFAULT_THRESHOLDS.minFreeBytes, 640 MiB), so the load
//                   cannot by itself push the box into the guardrail's pressure band. A model Ollama
//                   already holds resident (/api/ps) needs no new memory and passes (a). The resident size
//                   is the MEASURED one (/api/ps size, recorded by ollama-local-provider.ts at a context
//                   window at least as large as the one the load will use) once Solomon has seen the model
//                   loaded; before that, host-capacity.ts modelFootprintGb (Ollama's reported blob +
//                   RUNTIME_OVERHEAD_GB, or the parameter estimate), which overstates a small model.
//   (b) pressure  — the same sample: macOS memory pressure warning/critical, measured paging (swap
//                   growing) above DEFAULT_THRESHOLDS.maxSwapActivityBytesPerSecond (read observe-only, over
//                   the running monitor's own window, never moving its baseline), or the guardrail's
//                   heavy-job deferral window being open (an active pressure episode) all refuse.
//   (c) budget    — heavy-job-admission.ts planHeavyJobAgainstCurrentBudget(): any slot-bound heavy job
//                   (render, diffusion, coder model, sd raster, another admitted model load) currently
//                   holding the budget refuses, as does a budget plan that is not ADMIT /
//                   ADMIT_AFTER_EVICTION (the same arithmetic admitHeavyJob uses). The heavy slot's
//                   occupant is checked too, except a plain Ollama inference, which the slot already
//                   serializes and whose model OLLAMA_MAX_LOADED_MODELS=1 displaces.
//
// A refused load falls back transparently to qwen3:0.6b (the pinned reflex model setup always installs)
// and records ONE honest diagnostic line — "qwen3:1.7b skipped: only X GB free, needs Y GB — used
// qwen3:0.6b" — never an error to the user. An admitted load on the floor gets a SHORT Ollama keep_alive
// (FLOOR_MODEL_KEEP_ALIVE) so it unloads soon after use instead of sitting resident for the 30 min the
// chat tier uses.
//
// Hosts above the floor tier are untouched: the guard passes the model through with no keep_alive
// override. SOLOMON_QWEN17_ALWAYS=1 skips the guard (always load it); SOLOMON_QWEN17_ALWAYS=0 never loads
// it on the floor tier. SOLOMON_NORTHSTAR_FORCE_MODELS stays an install-only switch.

import { totalmem } from 'node:os';
import {
  heavyJobsDeferred,
  readMemorySample,
  type MemorySample,
} from './memory-pressure-guardrail.js';
import { planHeavyJobAgainstCurrentBudget, SLOT_BOUND_KINDS, type BudgetJob, type BudgetPlan } from './heavy-job-admission.js';
import { heavySlotState, type HeavySlotOccupant } from './heavy-slot-manager.js';
import { getInstalledOllamaModelSize, hostDerivedNumCtx, listResidentOllamaModels, measuredResidentModelBytes } from './ollama-local-provider.js';
import { modelFootprintGb } from './host-capacity.js';
import { logger } from '../utils/logging.js';

const GiB = 1024 ** 3;
const MiB = 1024 ** 2;

/** The model this guard protects the 8 GB floor from. */
export const FLOOR_GUARDED_MODEL = 'qwen3:1.7b';
/** What a refused load uses instead — the pinned reflex model (DEFAULT_PINNED_FAST_MODEL). Literal here,
 *  not imported, because ollama-local-provider.ts imports this module (the test asserts they match). */
export const FLOOR_FALLBACK_MODEL = 'qwen3:0.6b';
/** Runtime override: '1' = always load it (skip the guard), '0' = never load it on the floor tier. */
export const QWEN17_ALWAYS_ENV = 'SOLOMON_QWEN17_ALWAYS';
/** keep_alive for an admitted floor-tier load: unload ~3 min after the last use (the chat tier keeps 30m). */
export const FLOOR_MODEL_KEEP_ALIVE = '3m';
// The two thresholds below ARE the guardrail's DEFAULT_THRESHOLDS values (the test asserts equality). They
// are literals, not reads of DEFAULT_THRESHOLDS at module evaluation, so no import order can ever see
// that binding uninitialised (the guardrail → provider → … graph has cycles).
/** Safety margin on top of the model's resident size: the guardrail's own low-memory floor (640 MiB). */
export const FLOOR_MODEL_MARGIN_BYTES = 640 * MiB;
/** Paging rate that counts as "swap is growing" — the guardrail's own threshold (8 MiB/s). */
export const FLOOR_MODEL_MAX_PAGING_BYTES_PER_SECOND = 8 * MiB;
/** Installed RAM (whole GB) below which a machine is on the floor tier — scripts/lib/solomon-ram-tiers.mjs
 *  modelsForRam: `ramGb >= 12` is the small tier, everything under it is the 8 GB floor. */
export const FLOOR_TIER_BELOW_RAM_GB = 12;

/** Same rounding as scripts/lib/solomon-ram-tiers.mjs detectRamGb, same threshold as modelsForRam. */
export function isFloorTierHost(totalBytes: number = totalmem()): boolean {
  return Math.round(totalBytes / GiB) < FLOOR_TIER_BELOW_RAM_GB;
}

/** qwen3:1.7b and its quant variants (qwen3:1.7b-q4_K_M …) — the same weights, the same footprint. */
export function isFloorGuardedModel(model: string | null | undefined): boolean {
  const m = String(model ?? '').trim().toLowerCase();
  return m === FLOOR_GUARDED_MODEL || m.startsWith(`${FLOOR_GUARDED_MODEL}-`);
}

export type FloorModelGuardReason =
  | 'NOT_GUARDED'      // a model this guard does not cover
  | 'ABOVE_FLOOR'      // host above the 8 GB floor tier — unchanged behaviour
  | 'OVERRIDE_ALWAYS'  // SOLOMON_QWEN17_ALWAYS=1
  | 'OVERRIDE_NEVER'   // SOLOMON_QWEN17_ALWAYS=0
  | 'PRESSURE'         // (b) macOS pressure warning/critical or the guardrail's deferral window
  | 'SWAP_GROWING'     // (b) measured paging above the guardrail threshold
  | 'HEAVY_JOB'        // (c) a heavy job holds the budget
  | 'BUDGET'           // (c) the budget plan says it does not fit beside what is running
  | 'LOW_HEADROOM'     // (a) available memory below resident size + margin
  | 'ALREADY_RESIDENT' // Ollama already holds it — no new memory
  | 'ADMITTED';        // all three checks passed

export interface FloorModelGuardDecision {
  /** The model the caller should actually load. */
  model: string;
  requested: string;
  admitted: boolean;
  floorTier: boolean;
  reason: FloorModelGuardReason;
  /** Ollama keep_alive to send, or null to keep the caller's own. Set only for a floor-tier admit. */
  keepAlive: string | null;
  /** One honest line for logs/diagnostics when the requested model was skipped; null otherwise. */
  diagnostic: string | null;
  /** Measured available memory and the need, when (a) was evaluated. */
  availableBytes: number | null;
  needBytes: number | null;
}

export interface FloorModelGuardInputs {
  requested: string;
  totalBytes: number;
  env: NodeJS.ProcessEnv;
  /** Lazily read: only a floor-tier load of the guarded model pays for any probe. */
  sample: () => Promise<MemorySample>;
  pressureDeferred: () => boolean;
  budget: (request: BudgetJob) => { plan: BudgetPlan; running: BudgetJob[] };
  slotOccupant: () => { occupant: HeavySlotOccupant | null; owner: string | null };
  /** Names Ollama holds resident right now (/api/ps), or null when unreadable. */
  residentModels: () => Promise<string[] | null>;
  /** Ollama's reported on-disk bytes for a model, when known. */
  modelSizeBytes: (model: string) => number | undefined;
  /** The model's measured resident bytes (/api/ps) at a large-enough context, once Solomon has seen it loaded. */
  measuredResidentBytes?: (model: string) => number | undefined;
}

// Decimal GB, the unit host-capacity.ts's footprints and the docs use.
const gb = (bytes: number): string => (bytes / 1e9).toFixed(1);

function refused(input: FloorModelGuardInputs, reason: FloorModelGuardReason, why: string, measured: { availableBytes?: number | null; needBytes?: number | null } = {}): FloorModelGuardDecision {
  return {
    model: FLOOR_FALLBACK_MODEL,
    requested: input.requested,
    admitted: false,
    floorTier: true,
    reason,
    keepAlive: null,
    diagnostic: `${input.requested} skipped: ${why} — used ${FLOOR_FALLBACK_MODEL}`,
    availableBytes: measured.availableBytes ?? null,
    needBytes: measured.needBytes ?? null,
  };
}

/** The decision itself. Deterministic given its inputs; every reader is injected. Never throws: an
 *  unreadable probe refuses the guarded load (fail toward the small model, never toward thrash). */
export async function decideFloorModelLoad(input: FloorModelGuardInputs): Promise<FloorModelGuardDecision> {
  const pass = (reason: FloorModelGuardReason, floorTier: boolean): FloorModelGuardDecision => ({
    model: input.requested, requested: input.requested, admitted: true, floorTier, reason,
    keepAlive: floorTier ? FLOOR_MODEL_KEEP_ALIVE : null, diagnostic: null, availableBytes: null, needBytes: null,
  });
  if (!isFloorGuardedModel(input.requested)) return pass('NOT_GUARDED', false);
  if (!isFloorTierHost(input.totalBytes)) return pass('ABOVE_FLOOR', false);

  const override = String(input.env[QWEN17_ALWAYS_ENV] ?? '').trim();
  if (override === '1') return pass('OVERRIDE_ALWAYS', true);
  if (override === '0') return refused(input, 'OVERRIDE_NEVER', `${QWEN17_ALWAYS_ENV}=0 keeps it off on this ${Math.round(input.totalBytes / GiB)} GB machine`);

  try {
    // Already resident ⇒ loading it costs nothing new; only pressure can still stop its use.
    const resident = await input.residentModels().catch(() => null);
    const alreadyResident = Array.isArray(resident) && resident.some((m) => m.toLowerCase() === input.requested.toLowerCase());

    // (b) pressure — the guardrail's own signals.
    const sample = await input.sample();
    if (sample.pressureLevel === 'warning' || sample.pressureLevel === 'critical') {
      return refused(input, 'PRESSURE', `macOS memory pressure is ${sample.pressureLevel}`);
    }
    if (input.pressureDeferred()) return refused(input, 'PRESSURE', 'the memory-pressure guardrail is deferring heavy work');
    const paging = sample.swapActivityBytesPerSecond;
    if (typeof paging === 'number' && Number.isFinite(paging) && paging > FLOOR_MODEL_MAX_PAGING_BYTES_PER_SECOND) {
      return refused(input, 'SWAP_GROWING', `swap is growing (${(paging / MiB).toFixed(1)} MB/s paging)`);
    }
    if (alreadyResident) return pass('ALREADY_RESIDENT', true);

    // (c) budget — nothing heavy may hold it, and the plan must fit.
    const measured = input.measuredResidentBytes?.(input.requested);
    const residentBytes = typeof measured === 'number' && measured > 0
      ? measured
      : modelFootprintGb(input.requested, input.modelSizeBytes(input.requested)) * 1e9;
    const request: BudgetJob = { kind: 'ollama-model', estimatedMb: Math.ceil(residentBytes / MiB), owner: `floor-guard:${input.requested}` };
    const { plan, running } = input.budget(request);
    const heavy = running.find((j) => SLOT_BOUND_KINDS.has(j.kind));
    if (heavy) return refused(input, 'HEAVY_JOB', `${heavy.kind}${heavy.owner ? ` (${heavy.owner})` : ''} holds the memory budget`);
    const slot = input.slotOccupant();
    if (slot.occupant && slot.occupant !== 'ollama-model') {
      return refused(input, 'HEAVY_JOB', `${slot.occupant}${slot.owner ? ` (${slot.owner})` : ''} holds the heavy slot`);
    }
    if (plan.decision !== 'ADMIT' && plan.decision !== 'ADMIT_AFTER_EVICTION') {
      return refused(input, 'BUDGET', `the 8 GB budget has no room beside running work (${plan.projectedPeakMb} MB of ${plan.ceilingMb} MB)`);
    }

    // (a) headroom — measured, page-cache aware.
    const availableBytes = sample.availableBytes ?? sample.freeBytes;
    const needBytes = residentBytes + FLOOR_MODEL_MARGIN_BYTES;
    if (!(Number.isFinite(availableBytes) && availableBytes >= needBytes)) {
      return refused(input, 'LOW_HEADROOM', `only ${gb(availableBytes)} GB free, needs ${gb(needBytes)} GB`, { availableBytes, needBytes });
    }
    return { ...pass('ADMITTED', true), availableBytes, needBytes };
  } catch (error) {
    return refused(input, 'LOW_HEADROOM', `memory could not be measured (${error instanceof Error ? error.message : String(error)})`);
  }
}

// ── Live wiring ────────────────────────────────────────────────────────────────────────────────────

export type FloorModelGuardDeps = Omit<FloorModelGuardInputs, 'requested'>;

const LIVE_DEPS: () => FloorModelGuardDeps = () => ({
  totalBytes: totalmem(),
  env: process.env,
  // observeOnly: measure paging against the monitor's baseline without moving it.
  sample: () => readMemorySample({ observeOnly: true }),
  pressureDeferred: () => heavyJobsDeferred(),
  budget: (request) => planHeavyJobAgainstCurrentBudget(request),
  slotOccupant: () => { const s = heavySlotState(); return { occupant: s.occupant, owner: s.occupantOwner }; },
  residentModels: () => listResidentOllamaModels(800),
  modelSizeBytes: (model) => getInstalledOllamaModelSize(model),
  measuredResidentBytes: (model) => measuredResidentModelBytes(model, hostDerivedNumCtx()),
});

let _testDeps: Partial<FloorModelGuardDeps> | null = null;
/** TEST ONLY: inject readers (total RAM, memory sample, pressure, budget, residency). Null restores live. */
export function __setFloorModelGuardDepsForTests(partial: Partial<FloorModelGuardDeps> | null): void { _testDeps = partial; }

const _recent: FloorModelGuardDecision[] = [];
/** The most recent guarded decisions (newest last, max 20) — for diagnostics and tests. */
export function recentFloorModelGuardDecisions(): FloorModelGuardDecision[] { return [..._recent]; }
/** TEST ONLY. */
export function __resetFloorModelGuard(): void { _recent.length = 0; _testDeps = null; }

/**
 * Resolve the model a caller should load. Pass-through (no probes at all) for any other model or a host
 * above the floor tier. On the floor tier, records the decision and logs the one-line diagnostic when
 * qwen3:1.7b was skipped. Never throws.
 */
export async function guardFloorModelLoad(requested: string): Promise<FloorModelGuardDecision> {
  const deps: FloorModelGuardDeps = { ...LIVE_DEPS(), ...(_testDeps ?? {}) };
  const decision = await decideFloorModelLoad({ ...deps, requested });
  if (decision.floorTier) {
    _recent.push(decision);
    if (_recent.length > 20) _recent.shift();
    if (decision.diagnostic) {
      try { logger.info('floor-model-guard', decision.diagnostic, { reason: decision.reason }); } catch { /* a log line never breaks a turn */ }
    }
  }
  return decision;
}
