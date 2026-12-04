// ── UNIFIED HEAVY-JOB ADMISSION — the one door every heavy spawn walks through on an 8GB box ─────────
//
// Before this module the box had FOUR independent gates that never talked to each other:
//   • memory-pressure-guardrail.ts  — a deferral window (only the browser mutex + Godot lane read it);
//   • heavy-slot-manager.ts          — one FIFO slot (Ollama loads, some renders) with RSS backpressure;
//   • browser-instance-mutex.ts      — a SEPARATE single-Chromium lock (so Chromium co-ran with a render);
//   • inference-scheduler.ts         — live/background lanes, but only in front of Ollama HTTP.
// ...and ~20 spawn sites (ffmpeg encodes, Godot exports, sd.cpp, the worker's Blender) that consulted none
// of them. Nothing added up "macOS + Electron + the resident model + everything already running + this
// job" against the 8192MB the M3 actually has.
//
// admitHeavyJob() is that sum, in one ordered pipeline:
//
//   1. RE-ENTRANCY  — a path that already holds the heavy slot (a conductor holding it while a leaf engine
//                     re-admits) passes straight through with a no-op release. Never a self-deadlock.
//   2. PRESSURE     — bounded wait on the guardrail's deferral window; still deferred ⇒ honest DEFERRED.
//                     Before it, a BACKGROUND slot-bound job on an 8 GB-class box whose system volume is under
//                     the disk floor (disk-floor-guard.ts: swap cannot grow) is DEFERRED at once with the plain
//                     reason. The live lane never reads the disk floor.
//   3. BROWSER LOCK — (browser kinds only, when asked) the single-Chromium lock is taken BEFORE the slot,
//                     the same order browser-instance-mutex.ts uses, so the two paths can never deadlock.
//   4. BUDGET PLAN  — planHeavyJobBudget(): pure arithmetic over injected readers. A job that could NEVER
//                     fit on this box, even alone, is an immediate CONFIG_HOLD (never queued, never run).
//   5. HEAVY SLOT   — slot-bound kinds (renders, diffusion, sd.cpp, model loads) ALWAYS serialize through
//                     the one slot, carrying their lane (live jumps background, aging prevents starvation).
//                     Small co-run kinds (an ffmpeg pass, one Chromium) run beside the occupant ONLY when
//                     the budget proves they fit; otherwise they serialize through the slot too — and the
//                     slot evicts the warm idle model for them only when the budget says they need its RAM.
//   6. BUDGET WAIT  — holding the slot, a job whose sum still does not fit (small co-run jobs still
//                     finishing) waits for the ledger to drain, bounded by its deadline ⇒ TIMEOUT.
//
// Every admitted job gets a lease in the ledger with an idempotent release() and a TTL watchdog that
// force-releases a leaked lease (leak-proof: a crashed caller can never wedge the box forever). Refusals
// are values, not vetoes: DEFERRED / CONFIG_HOLD / TIMEOUT / SHED / CANCELLED / CAPACITY_HOLD, each with
// a human-readable reason. This is resource truth — the ONE hard refusal in this codebase remains the
// Kingmaker command-gate veto, and this is not it.
//
// The planner and the ledger are pure/injectable: tests drive them with synthetic free-memory, pressure
// and residency readers, so nothing here needs a real Blender, Ollama, or an 8GB Mac to prove.

import { freemem, totalmem, platform } from 'node:os';
import { readFileSync } from 'node:fs';
import {
  acquireHeavySlot,
  heavySlotState,
  heavySlotFairnessStats,
  heavySlotHeldOnThisPath,
  runInsideHeldHeavySlot,
  markOllamaModelEvicted,
  resolveHeavySlotThresholds,
  HEAVY_OCCUPANT_DEFAULT_MB,
  HeavySlotBackpressureError,
  HeavySlotCancelledError,
  HeavySlotCapacityHoldError,
  HeavySlotDeadlineExceededError,
  HeavySlotPressureDeferredError,
  type HeavySlotLane,
  type HeavySlotOccupant,
  type HeavySlotRelease,
  type AcquireHeavySlotOptions,
} from './heavy-slot-manager.js';
import { heavyJobsDeferred, readDarwinAvailableBytes } from './memory-pressure-guardrail.js';
import { diskFloorDeferral, diskFloorWarningLine, type DiskFloorReading } from './disk-floor-guard.js';
import { DEFAULT_PINNED_FAST_MODEL, getOllamaModel, pinnedFastTierModels, releaseOllamaResidency } from './ollama-local-provider.js';
import { estimateModelFootprintGb } from './host-capacity.js';
// Import cycle by design (browser-instance-mutex.ts admits through this module): both sides only touch
// the other's bindings inside functions at call time, never during module evaluation, so ESM resolves it.
import { acquireBrowserSlot } from './browser-instance-mutex.js';

export type HeavyJobKind = HeavySlotOccupant;
export type HeavyJobLane = HeavySlotLane;

/** Kinds that ALWAYS hold the one heavy slot: each alone is a GB-class spike. */
export const SLOT_BOUND_KINDS: ReadonlySet<HeavyJobKind> = new Set<HeavyJobKind>(['ollama-model', 'render', 'diffusion-preview', 'coder-model', 'sd-raster']);
/** Kinds small enough to co-run beside a slot occupant — but only when the budget proves it fits. */
export const CO_RUN_KINDS: ReadonlySet<HeavyJobKind> = new Set<HeavyJobKind>(['ffmpeg-encode', 'browser']);

// ── The budget profile (documented floors, env-calibratable) ────────────────────────────────────────

/** macOS + WindowServer + system daemons on an 8GB Apple-silicon box, measured idle (Activity Monitor
 *  "Memory Used" minus apps) ≈ 2.3–2.6GB. 2560 is the documented floor; calibrate per host. */
export const DEFAULT_MACOS_FLOOR_MB = 2560;
/** A non-macOS host (Linux CI, a server) carries a much smaller OS floor. */
export const DEFAULT_OTHER_OS_FLOOR_MB = 1024;
/** Electron main + renderer + GPU process (~600MB) plus the Node server (~300MB). */
export const DEFAULT_ELECTRON_MB = 900;
/** Lease TTL: a lease still held after this long is force-released (and reported) — a leaked caller can
 *  never wedge the box. Generous: the longest real render lanes carry their own ≤15min kill timeouts. */
export const DEFAULT_MAX_HOLD_MS = 20 * 60_000;
/** Bounded wait for slot + budget. Live turns are short (they fall back deterministically); background
 *  work may queue behind a render. */
export const DEFAULT_LIVE_WAIT_MS = 8_000;
export const DEFAULT_BACKGROUND_WAIT_MS = 15 * 60_000;
/** Bounded wait for the pressure deferral window (same default as requireHeavyJobClearance). */
export const DEFAULT_PRESSURE_WAIT_MS = 8_000;

export interface BudgetProfile {
  /** Physical RAM the box has (8192 on the M3 floor). */
  totalMb: number;
  /** OS floor the rest of the box needs before Solomon runs anything. */
  osFloorMb: number;
  /** The Electron shell + Node server. */
  electronMb: number;
}

function envMb(env: NodeJS.ProcessEnv, key: string, fallback: number): number {
  const raw = env[key];
  if (raw == null || String(raw).trim() === '') return fallback;
  const n = Number(String(raw).trim());
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

/** Resolve the live budget profile: the box's own RAM, the platform's OS floor, Electron. Env overrides:
 *  SOLOMON_BUDGET_TOTAL_MB, SOLOMON_BUDGET_OS_FLOOR_MB, SOLOMON_BUDGET_ELECTRON_MB. */
export function resolveBudgetProfile(env: NodeJS.ProcessEnv = process.env, host: { totalMb?: number; platform?: string } = {}): BudgetProfile {
  const totalMb = envMb(env, 'SOLOMON_BUDGET_TOTAL_MB', host.totalMb ?? Math.round(totalmem() / (1024 * 1024)));
  const isMac = (host.platform ?? platform()) === 'darwin';
  return {
    totalMb,
    osFloorMb: envMb(env, 'SOLOMON_BUDGET_OS_FLOOR_MB', isMac ? DEFAULT_MACOS_FLOOR_MB : DEFAULT_OTHER_OS_FLOOR_MB),
    electronMb: envMb(env, 'SOLOMON_BUDGET_ELECTRON_MB', DEFAULT_ELECTRON_MB),
  };
}

/** The canonical 8GB M3 profile every budget proof runs against. */
export const EIGHT_GB_M3_PROFILE: BudgetProfile = { totalMb: 8192, osFloorMb: DEFAULT_MACOS_FLOOR_MB, electronMb: DEFAULT_ELECTRON_MB };

/** MB for a model tag at 4-bit (host-capacity.ts's estimate), rounded up. */
export function modelFootprintMb(modelTag: string): number {
  return Math.ceil(estimateModelFootprintGb(modelTag) * 1024);
}

// ── The pure planner ───────────────────────────────────────────────────────────────────────────────

export interface BudgetJob { kind: HeavyJobKind; estimatedMb: number; owner?: string }

export interface BudgetPlanInput {
  profile: BudgetProfile;
  /** Resident model RAM that is NEVER evicted (the pinned fast/reflex tier). */
  pinnedModelMb: number;
  /** Resident model RAM an eviction could free (the idle warm chat model). */
  evictableModelMb: number;
  /** Jobs currently admitted (running). */
  admitted: BudgetJob[];
  request: BudgetJob;
}

export type BudgetDecision =
  /** Fits right now alongside everything resident and running. */
  | 'ADMIT'
  /** Fits only once the idle chat model is evicted — must go through the heavy slot (which evicts). */
  | 'ADMIT_AFTER_EVICTION'
  /** Cannot fit beside what is running, but fits alone: wait for running jobs to finish. */
  | 'SERIALIZE'
  /** Cannot fit even alone on an otherwise idle box: never queue it, never run it. */
  | 'CONFIG_HOLD';

export interface BudgetPlan {
  decision: BudgetDecision;
  /** Peak RAM this plan would reach if followed (for SERIALIZE: the peak once the request runs alone). */
  projectedPeakMb: number;
  ceilingMb: number;
  /** OS floor + Electron + pinned model — what is committed before any job. */
  baselineMb: number;
  admittedMb: number;
  requestMb: number;
  reasons: string[];
}

/**
 * Pure 8GB arithmetic. Given the documented floors, the resident models and the running jobs, decide
 * whether `request` may run now, after an eviction, only after the running jobs finish, or never.
 * Invariant (proved in tests/eight-gb-budget): whenever the decision is ADMIT or ADMIT_AFTER_EVICTION,
 * projectedPeakMb ≤ ceilingMb. The planner never admits an overcommit.
 */
export function planHeavyJobBudget(input: BudgetPlanInput): BudgetPlan {
  const { profile } = input;
  const ceilingMb = profile.totalMb;
  const baselineMb = profile.osFloorMb + profile.electronMb + Math.max(0, input.pinnedModelMb);
  const admittedMb = input.admitted.reduce((sum, j) => sum + Math.max(0, j.estimatedMb), 0);
  const requestMb = Math.max(0, input.request.estimatedMb);
  const evictableMb = Math.max(0, input.evictableModelMb);
  const withModel = baselineMb + evictableMb + admittedMb + requestMb;
  const afterEviction = baselineMb + admittedMb + requestMb;
  const alone = baselineMb + requestMb;
  const running = input.admitted.map((j) => `${j.kind}${j.owner ? `(${j.owner})` : ''}=${j.estimatedMb}MB`).join(', ') || 'nothing';
  const ledger = `OS floor ${profile.osFloorMb}MB + Electron ${profile.electronMb}MB + pinned model ${input.pinnedModelMb}MB + idle model ${evictableMb}MB + running [${running}] + ${input.request.kind} ${requestMb}MB`;

  if (withModel <= ceilingMb) {
    return { decision: 'ADMIT', projectedPeakMb: withModel, ceilingMb, baselineMb, admittedMb, requestMb, reasons: [`fits: ${ledger} = ${withModel}MB ≤ ${ceilingMb}MB`] };
  }
  if (evictableMb > 0 && afterEviction <= ceilingMb) {
    return { decision: 'ADMIT_AFTER_EVICTION', projectedPeakMb: afterEviction, ceilingMb, baselineMb, admittedMb, requestMb, reasons: [`fits only after evicting the idle model (${evictableMb}MB): ${afterEviction}MB ≤ ${ceilingMb}MB`, `without eviction: ${ledger} = ${withModel}MB`] };
  }
  if (alone <= ceilingMb) {
    return { decision: 'SERIALIZE', projectedPeakMb: alone, ceilingMb, baselineMb, admittedMb, requestMb, reasons: [`does not fit beside running work (${afterEviction}MB > ${ceilingMb}MB even after eviction); fits alone at ${alone}MB — serialized behind [${running}]`] };
  }
  return {
    decision: 'CONFIG_HOLD',
    projectedPeakMb: alone,
    ceilingMb,
    baselineMb,
    admittedMb,
    requestMb,
    reasons: [`${input.request.kind} needs ~${requestMb}MB but this box can give at most ${Math.max(0, ceilingMb - baselineMb)}MB even with nothing else running (OS floor ${profile.osFloorMb}MB + Electron ${profile.electronMb}MB + pinned model ${input.pinnedModelMb}MB of ${ceilingMb}MB). Not attempted.`],
  };
}

// ── Injected readers (defaults are the live host) ──────────────────────────────────────────────────

export interface ResidentModelReading {
  /** Never-evicted resident model RAM (the pinned fast tier). */
  pinnedMb: number;
  /** Idle warm model RAM the heavy slot would evict for a non-Ollama job. */
  evictableMb: number;
}

export interface AdmissionDeps {
  /** True while the memory-pressure guardrail's deferral window is open. */
  pressureDeferred: () => boolean;
  /** The breached disk-floor reading while background heavy work must wait for disk space, else null.
   *  Consulted for background slot-bound jobs only. */
  diskFloorDeferral: () => DiskFloorReading | null;
  /** Live available RAM in MB (null when unreadable). Only ever used to make a co-run job SERIALIZE —
   *  never to refuse, and never to evict. */
  readAvailableMb: () => number | null | Promise<number | null>;
  /** The budget profile (total RAM, OS floor, Electron). */
  budget: () => BudgetProfile;
  /** Resident model RAM split into pinned vs evictable. */
  residentModels: () => ResidentModelReading;
  acquireSlot: (kind: HeavySlotOccupant, opts: AcquireHeavySlotOptions) => Promise<HeavySlotRelease>;
  /** The single-Chromium lock (browser-instance-mutex.ts). */
  acquireBrowserLock: () => Promise<() => void>;
  /** Evict the idle (non-pinned) resident model and report whether that was VERIFIED. Used when a job
   *  already holding the slot still reads ADMIT_AFTER_EVICTION (the model went warm after the slot's own
   *  grant-time eviction check). */
  evictIdleModel: () => Promise<boolean>;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
}

/**
 * Page-cache-aware available RAM in MB. Linux: MemAvailable. macOS: free + inactive pages from vm_stat
 * (readDarwinAvailableBytes — bounded, briefly cached). os.freemem() on macOS is only the free list, which
 * a healthy 8GB box keeps near 100MB, so it made every co-run job read "does not fit". os.freemem() stays
 * the fallback when neither source is readable.
 */
export async function readHostAvailableMb(hostPlatform: string = platform()): Promise<number | null> {
  try {
    if (hostPlatform === 'linux') {
      const m = /MemAvailable:\s+(\d+)\s*kB/.exec(readFileSync('/proc/meminfo', 'utf8'));
      if (m) return Math.round(Number(m[1]) / 1024);
    }
    if (hostPlatform === 'darwin') {
      const bytes = await readDarwinAvailableBytes();
      if (bytes !== null) return Math.round(bytes / (1024 * 1024));
    }
    return Math.round(freemem() / (1024 * 1024));
  } catch {
    return null;
  }
}

function defaultResidentModels(): ResidentModelReading {
  // The launcher pins the fast/reflex tier resident (qwen3:0.6b). The warm chat model is resident only
  // when the heavy slot has evidence it landed (idleOllamaResident, set from a real Ollama answer).
  let pinnedMb = 0;
  try {
    const pinned = pinnedFastTierModels();
    pinnedMb = (pinned.length ? pinned : [DEFAULT_PINNED_FAST_MODEL]).reduce((s, m) => s + modelFootprintMb(m), 0);
  } catch { pinnedMb = modelFootprintMb(DEFAULT_PINNED_FAST_MODEL); }
  let evictableMb = 0;
  if (heavySlotState().idleOllamaResident) {
    try { evictableMb = modelFootprintMb(getOllamaModel()); } catch { evictableMb = HEAVY_OCCUPANT_DEFAULT_MB['ollama-model']; }
  }
  return { pinnedMb, evictableMb };
}

const LIVE_DEPS: AdmissionDeps = {
  pressureDeferred: () => heavyJobsDeferred(),
  diskFloorDeferral: () => diskFloorDeferral(),
  readAvailableMb: () => readHostAvailableMb(),
  budget: () => resolveBudgetProfile(),
  residentModels: defaultResidentModels,
  acquireSlot: (kind, opts) => acquireHeavySlot(kind, opts),
  acquireBrowserLock: () => acquireBrowserSlot(),
  evictIdleModel: async () => {
    try {
      const outcome = await releaseOllamaResidency(5000, { keepModels: pinnedFastTierModels() });
      if (outcome.verified) markOllamaModelEvicted();
      return outcome.verified;
    } catch { return false; }
  },
  now: () => Date.now(),
  sleep: (ms) => new Promise<void>((r) => setTimeout(r, ms)),
};

let _deps: AdmissionDeps = LIVE_DEPS;

/** TEST ONLY: inject readers (free memory, pressure, residency, budget) so admission is hermetic. Null restores live. */
export function __setHeavyJobAdmissionDepsForTests(partial: Partial<AdmissionDeps> | null): void {
  _deps = partial ? { ...LIVE_DEPS, ...partial } : LIVE_DEPS;
}

// ── The ledger of admitted jobs ─────────────────────────────────────────────────────────────────────

interface Lease {
  id: number;
  kind: HeavyJobKind;
  estimatedMb: number;
  owner: string;
  lane: HeavyJobLane;
  viaSlot: boolean;
  since: number;
  /** Present only when the job opted in with `preemptible: true` (see the preemption hint below). */
  preempt?: AbortController;
}

const _ledger = new Map<number, Lease>();
let _leaseSeq = 0;
const _ledgerListeners = new Set<() => void>();
let _stats = { admitted: 0, reentrant: 0, refused: 0, ttlReleases: 0, coRun: 0, preempted: 0 };

export interface LeaseTtlEvent { type: 'lease-ttl-expired'; kind: HeavyJobKind; owner: string; heldMs: number }
let _ttlHandler: ((e: LeaseTtlEvent) => void) | null = null;
/** Diagnostics sink for leases force-released by the TTL watchdog. Null restores console.warn. */
export function setHeavyJobAdmissionDiagnosticsHandler(handler: ((e: LeaseTtlEvent) => void) | null): void { _ttlHandler = handler; }

// Persistent subscribers (unlike the one-shot _ledgerListeners the budget waiters use). The sovereign
// worker subscribes so it can report its admitted jobs to the coordinator's budget the moment they change.
const _ledgerSubscribers = new Set<() => void>();

function notifyLedger(): void {
  for (const fn of [..._ledgerListeners]) {
    try { fn(); } catch { /* a listener never breaks a release */ }
  }
  for (const fn of [..._ledgerSubscribers]) {
    try { fn(); } catch { /* a subscriber never breaks a release */ }
  }
  ensurePreemptWatch();
}

/** Subscribe to every admission-ledger change (admit, release, TTL release, external report). Returns
 *  an unsubscribe function. Subscribers must be cheap and must not throw (errors are swallowed). */
export function subscribeHeavyJobLedger(listener: () => void): () => void {
  _ledgerSubscribers.add(listener);
  return () => { _ledgerSubscribers.delete(listener); };
}

// ── External (out-of-process) jobs reported into this budget ─────────────────────────────────────────
// A separate process on this device (the sovereign worker) keeps its own admission ledger, so its jobs
// are invisible to this process's sum. Callers that dispatch work to such a process report the job here
// for exactly as long as it runs; it is counted in every plan like a co-run job (never holds the slot —
// the dispatching caller that needs serialization admits a real lease for that). Entries expire after
// their TTL so a crashed reporter can never inflate the budget forever.
interface ExternalJob { kind: HeavyJobKind; estimatedMb: number; owner: string; expiresAt: number }
const _external = new Map<string, ExternalJob[]>();

/** Replace the set of jobs `sourceId` is running in another process. An empty list clears the source. */
export function reportExternalHeavyJobs(sourceId: string, jobs: Array<{ kind: HeavyJobKind; estimatedMb?: number; owner?: string }>, ttlMs = DEFAULT_MAX_HOLD_MS): void {
  const id = String(sourceId || '').trim();
  if (!id) return;
  if (!jobs.length) { _external.delete(id); notifyLedger(); return; }
  const expiresAt = _deps.now() + Math.max(1, ttlMs);
  _external.set(id, jobs.map((j) => ({ kind: j.kind, estimatedMb: Math.max(0, j.estimatedMb ?? HEAVY_OCCUPANT_DEFAULT_MB[j.kind]), owner: `external:${id}:${j.owner ?? j.kind}`, expiresAt })));
  notifyLedger();
}

function liveExternalJobs(): BudgetJob[] {
  const now = _deps.now();
  const out: BudgetJob[] = [];
  for (const [id, jobs] of _external) {
    const live = jobs.filter((j) => j.expiresAt > now);
    if (!live.length) { _external.delete(id); continue; }
    for (const j of live) out.push({ kind: j.kind, estimatedMb: j.estimatedMb, owner: j.owner });
  }
  return out;
}

/** Snapshot of admitted jobs + the synthetic slot occupant (a job that took the slot outside admission,
 *  e.g. titan-media-production's runRenderJobUnderHeavySlot), charged at its kind's default estimate. */
function currentAdmitted(excludeSlotOccupant: boolean): BudgetJob[] {
  const jobs: BudgetJob[] = [..._ledger.values()].map((l) => ({ kind: l.kind, estimatedMb: l.estimatedMb, owner: l.owner }));
  jobs.push(...liveExternalJobs());
  if (!excludeSlotOccupant) {
    const slot = heavySlotState();
    const slotFromLedger = [..._ledger.values()].some((l) => l.viaSlot);
    if (slot.occupant && !slotFromLedger) {
      jobs.push({ kind: slot.occupant, estimatedMb: HEAVY_OCCUPANT_DEFAULT_MB[slot.occupant], owner: `slot:${slot.occupantOwner ?? slot.occupant}` });
    }
  }
  return jobs;
}

// ── Public API ─────────────────────────────────────────────────────────────────────────────────────

export interface HeavyJobRequest {
  kind: HeavyJobKind;
  /** RAM spike estimate; defaults to HEAVY_OCCUPANT_DEFAULT_MB[kind]. */
  estimatedMb?: number;
  /** 'live' for an operator-facing turn; 'background' (default) for everything else. */
  lane?: HeavyJobLane;
  owner: string;
  signal?: AbortSignal;
  /** Bound on the slot + budget wait. Default: live 8s, background 15min. */
  waitDeadlineMs?: number;
  /** Lease TTL — force-release after this long. Default 20min. */
  maxHoldMs?: number;
  /** Bounded wait on the pressure deferral window before refusing DEFERRED. Default 8s. */
  pressureWaitMs?: number;
  /** Take the single-Chromium lock (default: true for kind 'browser'). browser-instance-mutex.ts holds
   *  its own lock and passes false. */
  takeBrowserLock?: boolean;
  /** OPT-IN preemption hint (background jobs only). When true the granted lease carries a `preemptSignal`
   *  that is aborted if a LIVE job waits behind this job for longer than the live job's preemptAfterMs.
   *  It is a hint: the job must honour the signal itself (stop, clean up, release). Nothing is killed. */
  preemptible?: boolean;
  /** LIVE requests only: how long to wait for the slot before signalling preemptible background holders.
   *  Default SOLOMON_HEAVY_PREEMPT_AFTER_MS or 1500ms; a negative value disables the hint for this request. */
  preemptAfterMs?: number;
  /** The caller PACES this job itself (adaptive-pacer.ts: it duty-cycles the process down under pressure and
   *  back up with headroom, like a download on a metered link). It still serializes through the one heavy slot,
   *  but memory pressure admits it instead of refusing it: pacing, not a ceiling, keeps the Mac responsive.
   *  The disk floor still applies (swap with no room to grow is not something pacing can fix). */
  paced?: boolean;
}

export type HeavyAdmissionRefusalState = 'DEFERRED' | 'CONFIG_HOLD' | 'TIMEOUT' | 'SHED' | 'CANCELLED' | 'CAPACITY_HOLD';

export interface HeavyAdmissionGranted {
  admitted: true;
  state: 'ADMITTED';
  /** Idempotent. Frees the lease, the slot and the browser lock (whichever were taken). */
  release: () => void;
  /** Whether the job holds the one heavy slot (vs. co-running beside it). */
  viaSlot: boolean;
  /** True when this path already held the slot — the release is a no-op, the outer holder owns it. */
  reentrant: boolean;
  /** Give the heavy slot back but keep this job's RAM counted in the budget ledger until release().
   *  For a job whose SPIKE needed serializing but whose steady state is small and long-lived (a
   *  Chromium after launch). No-op when the job does not hold the slot. */
  demoteToCoRun: () => void;
  plan: BudgetPlan | null;
  kind: HeavyJobKind;
  estimatedMb: number;
  /** Aborted when a live job waited behind this (opted-in, preemptible) job too long. Null otherwise. */
  preemptSignal: AbortSignal | null;
}

export interface HeavyAdmissionRefused {
  admitted: false;
  state: HeavyAdmissionRefusalState;
  /** Stable machine code, e.g. MEMORY_PRESSURE_DEFERRED / DISK_FLOOR_DEFERRED / HEAVY_JOB_CONFIG_HOLD. */
  code: string;
  reason: string;
  plan: BudgetPlan | null;
  kind: HeavyJobKind;
  estimatedMb: number;
  retryable: boolean;
}

export type HeavyAdmission = HeavyAdmissionGranted | HeavyAdmissionRefused;

const NOOP = (): void => {};

function refuse(req: HeavyJobRequest, estimatedMb: number, state: HeavyAdmissionRefusalState, reason: string, plan: BudgetPlan | null, codeOverride?: string): HeavyAdmissionRefused {
  _stats.refused += 1;
  const code = codeOverride ?? (state === 'DEFERRED' ? 'MEMORY_PRESSURE_DEFERRED' : `HEAVY_JOB_${state}`);
  return { admitted: false, state, code, reason, plan, kind: req.kind, estimatedMb, retryable: state !== 'CONFIG_HOLD' };
}

function mapSlotError(err: unknown): { state: HeavyAdmissionRefusalState; reason: string } {
  if (err instanceof HeavySlotPressureDeferredError) return { state: 'DEFERRED', reason: err.message };
  if (err instanceof HeavySlotCancelledError) return { state: 'CANCELLED', reason: err.message };
  if (err instanceof HeavySlotDeadlineExceededError) return { state: 'TIMEOUT', reason: err.message };
  if (err instanceof HeavySlotBackpressureError) return { state: 'SHED', reason: err.message };
  if (err instanceof HeavySlotCapacityHoldError) return { state: 'CAPACITY_HOLD', reason: err.message };
  return { state: 'CAPACITY_HOLD', reason: err instanceof Error ? err.message : String(err) };
}

function planNow(req: BudgetJob, excludeSlotOccupant: boolean): BudgetPlan {
  const resident = _deps.residentModels();
  return planHeavyJobBudget({
    profile: _deps.budget(),
    pinnedModelMb: resident.pinnedMb,
    evictableModelMb: resident.evictableMb,
    admitted: currentAdmitted(excludeSlotOccupant),
    request: req,
  });
}

// ── Over-capacity observer ─────────────────────────────────────────────────────────────────────────
// A CONFIG_HOLD is the box saying "this job can never run here, even alone". compute-fallback.ts listens
// (events, not polling) and turns that into a plan: a smaller model, a split, or researched open-source
// tools. One observer; it must not throw or block — admission returns the refusal either way.

export interface OverCapacityEvent { kind: HeavyJobKind; estimatedMb: number; owner: string; lane: HeavyJobLane; plan: BudgetPlan }
let _overCapacityObserver: ((event: OverCapacityEvent) => void) | null = null;

export function setOverCapacityObserver(observer: ((event: OverCapacityEvent) => void) | null): void {
  _overCapacityObserver = observer;
}

/**
 * Read-only: plan `request` against the live budget RIGHT NOW (same readers, same arithmetic as
 * admitHeavyJob) without taking a lease, the slot or any lock. `running` is every admitted lease plus
 * every externally reported job — the jobs that hold the budget. The synthetic slot occupant (an
 * in-flight Ollama inference that took the slot directly) is reported separately by heavySlotState()
 * and left out here, exactly as the held-slot re-plan does. Used by the 8 GB floor-model guard
 * (floor-model-load-guard.ts) to ask "would this model load fit, and is a heavy job in the way?".
 */
export function planHeavyJobAgainstCurrentBudget(request: BudgetJob): { plan: BudgetPlan; running: BudgetJob[] } {
  return { plan: planNow(request, true), running: currentAdmitted(true) };
}

/** Wait until `ready()` is true, re-checking on every ledger release and on a short poll (the synthetic
 *  slot occupant releases outside the ledger). Bounded by `deadlineAt`; honors `signal`. */
async function waitForBudget(ready: () => boolean, deadlineAt: number, signal?: AbortSignal): Promise<'ok' | 'timeout' | 'cancelled'> {
  while (true) {
    if (signal?.aborted) return 'cancelled';
    if (ready()) return 'ok';
    const remaining = deadlineAt - _deps.now();
    if (remaining <= 0) return 'timeout';
    await new Promise<void>((resolve) => {
      let done = false;
      const finish = (): void => {
        if (done) return;
        done = true;
        _ledgerListeners.delete(finish);
        signal?.removeEventListener('abort', finish);
        resolve();
      };
      _ledgerListeners.add(finish);
      signal?.addEventListener('abort', finish);
      void _deps.sleep(Math.min(250, Math.max(1, remaining))).then(finish);
    });
  }
}

/**
 * THE admission door. Resolves (never rejects) to either a granted lease with an idempotent release(),
 * or an honest refusal with a reason. See the module header for the pipeline order.
 */
export async function admitHeavyJob(req: HeavyJobRequest): Promise<HeavyAdmission> {
  const kind = req.kind;
  const estimatedMb = Math.max(0, req.estimatedMb ?? HEAVY_OCCUPANT_DEFAULT_MB[kind]);
  const lane: HeavyJobLane = req.lane === 'live' ? 'live' : 'background';

  // 1. Re-entrancy: this async path already holds the heavy slot (its outer holder's budget covers us).
  const held = heavySlotHeldOnThisPath();
  if (held) {
    _stats.reentrant += 1;
    return { admitted: true, state: 'ADMITTED', release: NOOP, viaSlot: true, reentrant: true, plan: null, kind, estimatedMb, demoteToCoRun: NOOP, preemptSignal: null };
  }

  if (req.signal?.aborted) return refuse(req, estimatedMb, 'CANCELLED', 'Heavy job admission cancelled before it started.', null);

  // 2a. Disk floor — batch first: a background GB-class job is not started while swap has no room to grow.
  //     Retryable, never waited on (free space does not come back in seconds); live turns skip it.
  if (lane === 'background' && SLOT_BOUND_KINDS.has(kind)) {
    const disk = _deps.diskFloorDeferral();
    if (disk) return refuse(req, estimatedMb, 'DEFERRED', `${kind} (${req.owner}) was not started. ${diskFloorWarningLine(disk)}`, null, 'DISK_FLOOR_DEFERRED');
  }

  // 2. Pressure clearance — bounded; still deferred ⇒ honest DEFERRED, nothing launched. A paced job skips it:
  //    it starts slow and its pacer backs it off further while the pressure lasts.
  const pressureWaitMs = req.pressureWaitMs ?? DEFAULT_PRESSURE_WAIT_MS;
  const pressureStart = _deps.now();
  while (!req.paced && _deps.pressureDeferred()) {
    if (_deps.now() - pressureStart >= pressureWaitMs || req.signal?.aborted) {
      return refuse(req, estimatedMb, 'DEFERRED', `Memory pressure is active; ${kind} (${req.owner}) was not started after waiting ${_deps.now() - pressureStart}ms. Retry after pressure clears.`, null);
    }
    await _deps.sleep(Math.min(250, Math.max(1, pressureWaitMs)));
  }

  // 4 (early). Impossible jobs are refused before they take any lock or queue position.
  const request: BudgetJob = { kind, estimatedMb, owner: req.owner };
  const plan0 = planNow(request, false);
  if (plan0.decision === 'CONFIG_HOLD') {
    try { _overCapacityObserver?.({ kind, estimatedMb, owner: req.owner, lane, plan: plan0 }); } catch { /* observation never breaks admission */ }
    return refuse(req, estimatedMb, 'CONFIG_HOLD', plan0.reasons.join(' '), plan0);
  }

  const waitMs = req.waitDeadlineMs ?? (lane === 'live' ? DEFAULT_LIVE_WAIT_MS : DEFAULT_BACKGROUND_WAIT_MS);
  const deadlineAt = _deps.now() + waitMs;
  const releases: Array<() => void> = [];
  const unwind = (): void => { while (releases.length) { try { releases.pop()!(); } catch { /* best-effort */ } } };

  // 3. Browser lock first (same order as browser-instance-mutex.ts ⇒ no lock-order deadlock).
  const takeBrowserLock = req.takeBrowserLock ?? kind === 'browser';
  if (takeBrowserLock) {
    try { releases.push(await _deps.acquireBrowserLock()); }
    catch (err) { unwind(); return refuse(req, estimatedMb, 'CAPACITY_HOLD', `browser lock unavailable: ${err instanceof Error ? err.message : String(err)}`, plan0); }
  }

  // 5. Co-run fast path: a small job that fits beside everything (budget AND live available RAM). The live
  //    read comes first so nothing awaits between this plan and the co-run lease entering the ledger.
  const reserveMb = resolveHeavySlotThresholds().reserveMb;
  const available = SLOT_BOUND_KINDS.has(kind) ? null : await _deps.readAvailableMb();
  const coRunPlan = planNow(request, false);
  const observedFits = available == null || estimatedMb <= Math.max(0, available - reserveMb);
  const viaSlot = SLOT_BOUND_KINDS.has(kind) || coRunPlan.decision !== 'ADMIT' || !observedFits;
  let finalPlan = coRunPlan;
  let slotReleaseFn: (() => void) | null = null;

  if (viaSlot) {
    // Preemption hint: a LIVE job waiting for the slot longer than preemptAfterMs signals every opted-in
    // background holder. The timer is cleared the moment the slot is granted or the wait fails.
    let preemptTimer: ReturnType<typeof setTimeout> | null = null;
    if (lane === 'live') {
      const after = req.preemptAfterMs ?? resolvePreemptAfterMs();
      if (Number.isFinite(after) && after >= 0) {
        armPreemptTimer(after, _deps.now, (waited) => { signalPreemption(req.owner, waited); }, (fn, delay) => {
          preemptTimer = setTimeout(fn, delay);
          if (typeof preemptTimer.unref === 'function') preemptTimer.unref();
        });
      }
    }
    try {
      const slotRelease = await _deps.acquireSlot(kind, {
        owner: req.owner,
        lane,
        signal: req.signal,
        deadlineMs: Math.max(1, deadlineAt - _deps.now()),
        ...(req.paced ? {} : { pressureCheck: () => _deps.pressureDeferred() }),
        // A co-run kind is here to serialize (it did not fit beside running work, or the live reading was
        // low), not to claim the warm model's RAM: the slot evicts it only when the grant-time budget says
        // this job cannot fit beside it. Slot-bound kinds keep the default (always evict).
        ...(SLOT_BOUND_KINDS.has(kind) ? {} : { needsIdleModelEviction: () => planNow(request, true).decision === 'ADMIT_AFTER_EVICTION' }),
      });
      let slotReleased = false;
      slotReleaseFn = () => { if (!slotReleased) { slotReleased = true; slotRelease(); } };
      releases.push(slotReleaseFn);
    } catch (err) {
      if (preemptTimer) clearTimeout(preemptTimer);
      unwind();
      const m = mapSlotError(err);
      return refuse(req, estimatedMb, m.state, `${kind} (${req.owner}): ${m.reason}`, plan0);
    }
    if (preemptTimer) clearTimeout(preemptTimer);
    // 6. Holding the slot: wait until the sum fits beside the co-run jobs still finishing.
    let lastPlan = planNow(request, true);
    // The slot has ALREADY evicted an idle model for non-model kinds that needed it (drainQueue), so their
    // re-plan must read a plain ADMIT. Only a model load may proceed on ADMIT_AFTER_EVICTION: its own load
    // displaces the resident model (Ollama's OLLAMA_MAX_LOADED_MODELS=1 swap, or coder-model-residency.ts's explicit
    // evict-before-load contract). Anything else keeps waiting — never admitted on a hoped-for eviction.
    const displacesResidentModel = kind === 'ollama-model' || kind === 'coder-model';
    let evictionAttempts = 0;
    let evicting = false;
    const outcome = await waitForBudget(() => {
      lastPlan = planNow(request, true);
      if (lastPlan.decision === 'ADMIT' || (displacesResidentModel && lastPlan.decision === 'ADMIT_AFTER_EVICTION')) return true;
      if (lastPlan.decision === 'ADMIT_AFTER_EVICTION' && !evicting && evictionAttempts < 2) {
        // We hold the slot, so nothing else can load a model meanwhile: evict it ourselves (bounded,
        // verified — an unverified eviction just leaves us waiting, never admitted on a hope).
        evicting = true;
        evictionAttempts += 1;
        void _deps.evictIdleModel().catch(() => false).finally(() => { evicting = false; notifyLedger(); });
      }
      return false;
    }, deadlineAt, req.signal);
    finalPlan = lastPlan;
    if (outcome !== 'ok') {
      unwind();
      if (lastPlan.decision === 'CONFIG_HOLD') return refuse(req, estimatedMb, 'CONFIG_HOLD', lastPlan.reasons.join(' '), lastPlan);
      return refuse(req, estimatedMb, outcome === 'cancelled' ? 'CANCELLED' : 'TIMEOUT', `${kind} (${req.owner}) held the heavy slot but the budget never cleared within ${waitMs}ms: ${lastPlan.reasons.join(' ')}`, lastPlan);
    }
  } else {
    _stats.coRun += 1;
  }

  // Lease: the ledger entry + TTL watchdog + idempotent release.
  const id = ++_leaseSeq;
  const lease: Lease = { id, kind, estimatedMb, owner: req.owner, lane, viaSlot, since: _deps.now() };
  if (req.preemptible === true && lane === 'background') lease.preempt = new AbortController();
  _ledger.set(id, lease);
  _stats.admitted += 1;
  notifyLedger();
  let released = false;
  let ttl: ReturnType<typeof setTimeout> | null = null;
  const release = (): void => {
    if (released) return;
    released = true;
    if (ttl) clearTimeout(ttl);
    _ledger.delete(id);
    unwind();
    notifyLedger();
  };
  const maxHoldMs = req.maxHoldMs ?? DEFAULT_MAX_HOLD_MS;
  if (maxHoldMs > 0 && Number.isFinite(maxHoldMs)) {
    ttl = setTimeout(() => {
      if (released) return;
      _stats.ttlReleases += 1;
      const event: LeaseTtlEvent = { type: 'lease-ttl-expired', kind, owner: req.owner, heldMs: _deps.now() - lease.since };
      if (_ttlHandler) _ttlHandler(event);
      else console.warn(`[heavy-job-admission] lease ${kind} (owner=${req.owner}) exceeded ${maxHoldMs}ms — force-released (leaked lease)`);
      release();
    }, maxHoldMs);
    if (typeof ttl.unref === 'function') ttl.unref();
  }
  const demoteToCoRun = (): void => {
    if (released || !lease.viaSlot || !slotReleaseFn) return;
    lease.viaSlot = false;
    slotReleaseFn();
    notifyLedger();
  };
  return { admitted: true, state: 'ADMITTED', release, viaSlot, reentrant: false, plan: finalPlan, kind, estimatedMb, demoteToCoRun, preemptSignal: lease.preempt?.signal ?? null };
}

// ── Opt-in preemption hint ─────────────────────────────────────────────────────────────────────────
/** Default wait before a live job signals preemptible background holders. */
export const DEFAULT_PREEMPT_AFTER_MS = 1500;

export function resolvePreemptAfterMs(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.SOLOMON_HEAVY_PREEMPT_AFTER_MS;
  if (raw == null || String(raw).trim() === '') return DEFAULT_PREEMPT_AFTER_MS;
  const n = Number(String(raw).trim());
  return Number.isFinite(n) ? n : DEFAULT_PREEMPT_AFTER_MS;
}

export interface HeavyJobPreemptionEvent { preemptedOwner: string; preemptedKind: HeavyJobKind; liveOwner: string; liveWaitedMs: number; at: number }
const _preemptions: HeavyJobPreemptionEvent[] = [];

/** The abort reason carried by a preempted job's preemptSignal. */
export class HeavyJobPreemptedError extends Error {
  constructor(readonly liveOwner: string, readonly liveWaitedMs: number) {
    super(`Preempted: a live job (${liveOwner}) waited ${liveWaitedMs}ms behind this background job.`);
    this.name = 'HeavyJobPreemptedError';
  }
}

/**
 * Fire `onFire(waitedMs)` once `afterMs` have really elapsed on `now`. setTimeout can fire ~1 ms early against
 * the wall clock, so each firing re-measures and re-arms for the remainder: a background holder is never
 * preempted before the live job has waited its full threshold. Exported for the preemption proof.
 */
export function armPreemptTimer(
  afterMs: number,
  now: () => number,
  onFire: (waitedMs: number) => void,
  schedule: (fn: () => void, delayMs: number) => void,
): void {
  const start = now();
  const arm = (delay: number): void => {
    schedule(() => {
      const waited = now() - start;
      if (waited < afterMs) { arm(afterMs - waited); return; }
      onFire(waited);
    }, delay);
  };
  arm(afterMs);
}

/** Abort the preemptSignal of every opted-in background lease that holds the slot. Returns how many. */
function signalPreemption(liveOwner: string, waitedMs: number): number {
  let n = 0;
  for (const lease of _ledger.values()) {
    if (!lease.preempt || lease.preempt.signal.aborted || lease.lane !== 'background' || !lease.viaSlot) continue;
    lease.preempt.abort(new HeavyJobPreemptedError(liveOwner, waitedMs));
    _stats.preempted += 1;
    _preemptions.push({ preemptedOwner: lease.owner, preemptedKind: lease.kind, liveOwner, liveWaitedMs: waitedMs, at: _deps.now() });
    if (_preemptions.length > 20) _preemptions.shift();
    n += 1;
  }
  return n;
}

/** Recent preemption signals (newest last), for tests and dashboards. */
export function heavyJobPreemptions(): HeavyJobPreemptionEvent[] { return [..._preemptions]; }

// The live voice turn does NOT walk through admitHeavyJob: ollama-local-provider.ts takes the heavy slot
// directly with acquireHeavySlot(..., { lane: 'live' }). The per-request timer in admitHeavyJob therefore
// cannot see it. This watchdog closes that gap without touching the slot manager: it runs ONLY while an
// opted-in (preemptible) background lease holds the slot, polls the slot's read-only fairness telemetry
// for a queued LIVE waiter, and once a live waiter has been queued continuously for
// SOLOMON_HEAVY_PREEMPT_AFTER_MS (default 1500ms; negative disables) it raises the same hint.
export const PREEMPT_WATCH_POLL_MS = 50;
let _preemptWatch: ReturnType<typeof setInterval> | null = null;
let _liveWaitingSince: number | null = null;

function hasPreemptibleSlotHolder(): boolean {
  for (const lease of _ledger.values()) {
    if (lease.preempt && !lease.preempt.signal.aborted && lease.lane === 'background' && lease.viaSlot) return true;
  }
  return false;
}

function preemptWatchTick(): void {
  if (!hasPreemptibleSlotHolder()) { ensurePreemptWatch(); return; }
  const after = resolvePreemptAfterMs();
  if (!(Number.isFinite(after) && after >= 0)) { _liveWaitingSince = null; return; }
  let liveWaiting = 0;
  try { liveWaiting = heavySlotFairnessStats().waitingByLane.live; } catch { liveWaiting = 0; }
  if (liveWaiting <= 0) { _liveWaitingSince = null; return; }
  const now = _deps.now();
  if (_liveWaitingSince === null) _liveWaitingSince = now;
  const waited = now - _liveWaitingSince;
  if (waited >= after) signalPreemption('live-slot-waiter', waited);
}

/** Start the watchdog while a preemptible background lease holds the slot; stop it otherwise. */
function ensurePreemptWatch(): void {
  if (hasPreemptibleSlotHolder()) {
    if (_preemptWatch) return;
    _preemptWatch = setInterval(preemptWatchTick, PREEMPT_WATCH_POLL_MS);
    if (typeof _preemptWatch.unref === 'function') _preemptWatch.unref();
    return;
  }
  if (_preemptWatch) { clearInterval(_preemptWatch); _preemptWatch = null; }
  _liveWaitingSince = null;
}

/** Thrown by runAdmittedHeavyJob when admission is refused. Carries the refusal verbatim. */
export class HeavyJobAdmissionRefusedError extends Error {
  readonly code: string;
  readonly retryable: boolean;
  constructor(readonly refusal: HeavyAdmissionRefused) {
    super(`Heavy job not started (${refusal.state}): ${refusal.reason}`);
    this.name = 'HeavyJobAdmissionRefusedError';
    this.code = refusal.code;
    this.retryable = refusal.retryable;
  }
}

/**
 * Admit, run `job`, release — the wrapper every wired spawn site uses. When admitted, `job` runs exactly
 * as before (identical behavior); a job holding the slot runs INSIDE the held-slot context so any nested
 * admission / slot acquire on the same path passes through instead of deadlocking. On refusal, throws
 * HeavyJobAdmissionRefusedError and `job` is never called.
 */
export interface AdmittedJobContext {
  /** Aborted when this (opted-in, preemptible) job should yield to a waiting live job; null otherwise. */
  preemptSignal: AbortSignal | null;
}

export async function runAdmittedHeavyJob<T>(req: HeavyJobRequest, job: (ctx: AdmittedJobContext) => Promise<T>): Promise<T> {
  const admission = await admitHeavyJob(req);
  if (!admission.admitted) throw new HeavyJobAdmissionRefusedError(admission);
  const ctx: AdmittedJobContext = { preemptSignal: admission.preemptSignal };
  try {
    if (admission.viaSlot && !admission.reentrant) return await runInsideHeldHeavySlot(req.owner, req.kind, () => job(ctx));
    return await job(ctx);
  } finally {
    admission.release();
  }
}

export type AdmittedRun<T> = { ok: true; value: T } | { ok: false; refusal: HeavyAdmissionRefused };

/**
 * runAdmittedHeavyJob, but a refusal comes back as a value instead of a throw — for call sites whose
 * contract is "return an honest failure shape, never throw" (render lanes, encoders). Errors thrown BY
 * the job itself still propagate unchanged, so admitted behavior is byte-for-byte what it was.
 */
export async function tryRunAdmittedHeavyJob<T>(req: HeavyJobRequest, job: (ctx: AdmittedJobContext) => Promise<T>): Promise<AdmittedRun<T>> {
  try {
    return { ok: true, value: await runAdmittedHeavyJob(req, job) };
  } catch (err) {
    if (err instanceof HeavyJobAdmissionRefusedError) return { ok: false, refusal: err.refusal };
    throw err;
  }
}

/** One-line human summary of a refusal for a caller's existing error/detail field. */
export function describeHeavyRefusal(refusal: HeavyAdmissionRefused): string {
  return `${refusal.code}: ${refusal.reason}`;
}

export interface HeavyJobAdmissionState {
  admitted: Array<{ kind: HeavyJobKind; estimatedMb: number; owner: string; lane: HeavyJobLane; viaSlot: boolean; heldMs: number }>;
  admittedMb: number;
  stats: { admitted: number; reentrant: number; refused: number; ttlReleases: number; coRun: number; preempted: number };
  /** Jobs other processes on this device reported into this budget (reportExternalHeavyJobs). */
  external: BudgetJob[];
}

/** Introspection for tests/dashboards. */
export function heavyJobAdmissionState(): HeavyJobAdmissionState {
  const now = _deps.now();
  const admitted = [..._ledger.values()].map((l) => ({ kind: l.kind, estimatedMb: l.estimatedMb, owner: l.owner, lane: l.lane, viaSlot: l.viaSlot, heldMs: now - l.since }));
  return { admitted, admittedMb: admitted.reduce((s, a) => s + a.estimatedMb, 0), stats: { ..._stats }, external: liveExternalJobs() };
}

/** Test-only reset. Never called by runtime code. */
export function __resetHeavyJobAdmission(): void {
  _ledger.clear();
  _ledgerListeners.clear();
  _leaseSeq = 0;
  _stats = { admitted: 0, reentrant: 0, refused: 0, ttlReleases: 0, coRun: 0, preempted: 0 };
  _ttlHandler = null;
  _external.clear();
  _preemptions.length = 0;
  _ledgerSubscribers.clear();
  if (_preemptWatch) { clearInterval(_preemptWatch); _preemptWatch = null; }
  _liveWaitingSince = null;
  _deps = LIVE_DEPS;
}
