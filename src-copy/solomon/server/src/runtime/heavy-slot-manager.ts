// ── SHARED HEAVY SLOT — one occupant across Ollama residency AND render/diffusion ──
//
// ollama-residency-cap.ts caps Ollama itself to one resident big model
// (OLLAMA_MAX_LOADED_MODELS=1). That closes the "several Ollama models warm at
// once" gap, but it never knew about the OTHER heavy RAM spikes on this box: a
// Blender spawn, a Godot Movie Maker render, or a neural "finish" pass (LTX-2B).
// Nothing arbitrated between "a big LLM is resident" and "a render job that needs
// a big RAM spike is about to run" — so a warm model plus a render could still
// stack and blow the 8GB ceiling, exactly the failure mode the Ollama cap exists
// to prevent on the LLM side alone.
//
// This module is the ONE shared slot both sides arbitrate through:
//   • Tier-1 (light) work never touches the slot — a small model call, an evidence
//     PNG screenshot, etc. run freely, exactly as today.
//   • Tier-2 (heavy) work — a second big Ollama model load, OR a render/diffusion
//     spawn whose estimated RAM spike exceeds the currently available headroom —
//     must hold the ONE heavy slot before it runs.
//   • If the slot is free but a big Ollama model is sitting IDLE-RESIDENT (warm via
//     keep_alive, not currently doing anything) when a Tier-2 render/diffusion job
//     asks for the slot, the idle model is evicted first (keep_alive:'0', the same
//     mechanism ollama-residency-cap.ts's caller already uses) so the render gets
//     the RAM back. The model is never told not to exist — it just reloads warm on
//     its next inference call, exactly like the existing eviction plan. A small job
//     that only serializes here (needsIdleModelEviction → false) leaves it warm.
//   • Two heavy occupants never run concurrently, and nothing "offloads" heavy work
//     to dodge the cap — a job that cannot get the slot immediately WAITS in a FIFO
//     queue (mirrors browser-instance-mutex.ts's single-slot pattern) until the
//     slot frees. Queued, never dropped, never thrash-retried.
//   • A PREVIEW-tier neural finish pass whose estimated RAM spike would still not
//     fit even after evicting every idle occupant returns an honest CONFIG_HOLD —
//     no silent downgrade to a smaller/faster model, no fabricated success.
//   • ALL real Ollama load/inference work (not just render/diffusion) arbitrates
//     through this SAME slot — see the ollama-model occupant kind below. Residency
//     is marked idle only once the caller has actual evidence the model landed
//     (a successful generate response, or an /api/ps probe); an eviction only
//     clears that flag once /api/ps has confirmed the model is actually gone. A
//     capacity HOLD returned when eviction cannot be verified is resource truth,
//     not a conscience veto — the ONE hard refusal in this codebase is the
//     Kingmaker command-gate veto, and this is not it.
//
// Pure decision functions are separated from the live FIFO slot so both are
// deterministically testable without a real Ollama, a real Blender, or a real host.

import { freemem, totalmem } from 'node:os';
import { AsyncLocalStorage } from 'node:async_hooks';
import { releaseOllamaResidency } from './ollama-local-provider.js';

// ── Config: the RAM threshold, calibratable per host ─────────────────────────────
//
// "Exceeds free headroom" is decided against a RESERVE subtracted from live free
// RAM — the operator's calibrated floor for what the REST of the box needs (OS,
// the voice pipeline, the always-on classifier) on top of raw os.freemem(). This is
// a CONFIG value, not a hardcoded truth: this repo targets an 8GB box as its floor
// (see docs/solomon-kingmaker-8gb-condensation.md), so the default is conservative
// for that floor, but an operator who has actually MEASURED a different floor on
// their own hardware should set SOLOMON_HEAVY_SLOT_RESERVE_MB rather than trust
// this default forever.
export const SOLOMON_HEAVY_SLOT_RESERVE_MB_ENV = 'SOLOMON_HEAVY_SLOT_RESERVE_MB';

/** 1.5 GiB conservative reserve — deliberately generous on an 8GB box so this never
 *  under-counts what the OS/voice/classifier actually need. Calibrate down only
 *  once you have MEASURED a smaller real floor on the target host. */
export const DEFAULT_HEAVY_SLOT_RESERVE_MB = 1536;

export interface HeavySlotThresholds {
  /** MB reserved for the rest of the box before any heavy job may claim headroom. */
  reserveMb: number;
}

/** Parse the reserve env var into a finite non-negative MB figure, or the safe default. Never throws. */
export function parseHeavySlotReserveMb(raw: string | undefined | null): number {
  if (raw == null) return DEFAULT_HEAVY_SLOT_RESERVE_MB;
  const trimmed = String(raw).trim();
  if (trimmed === '') return DEFAULT_HEAVY_SLOT_RESERVE_MB;
  const n = Number(trimmed);
  return Number.isFinite(n) && n >= 0 ? n : DEFAULT_HEAVY_SLOT_RESERVE_MB;
}

/** Resolve the live-configured thresholds from the environment (or an injected env for tests). */
export function resolveHeavySlotThresholds(env: NodeJS.ProcessEnv = process.env): HeavySlotThresholds {
  return { reserveMb: parseHeavySlotReserveMb(env[SOLOMON_HEAVY_SLOT_RESERVE_MB_ENV]) };
}

/** Headroom actually available to a NEW heavy job, given live free RAM and the reserve. Never negative. */
export function availableHeavyHeadroomMb(freeMb: number, thresholds: HeavySlotThresholds = resolveHeavySlotThresholds()): number {
  return Math.max(0, freeMb - thresholds.reserveMb);
}

// ── Live RSS-ceiling wiring (makes heavySlotBackpressureDecision actually gate admission) ──────────
// The RAM ceiling a NEW heavy job must not push past. Adaptive by default: the box's OWN total RAM, so
// a roomy machine never sheds while an 8GB box sheds as live RSS climbs into the reserve. Override with
// SOLOMON_HEAVY_SLOT_RSS_CEILING_MB; 0 disables the RSS backpressure entirely (queue-depth shedding stays).
const SOLOMON_HEAVY_SLOT_RSS_CEILING_ENV = 'SOLOMON_HEAVY_SLOT_RSS_CEILING_MB';
export function resolveHeavySlotRssCeilingMb(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env[SOLOMON_HEAVY_SLOT_RSS_CEILING_ENV];
  if (raw != null && String(raw).trim() !== '') {
    const n = Number(String(raw).trim());
    if (Number.isFinite(n) && n >= 0) return n; // 0 = disabled
  }
  return Math.round(totalmem() / (1024 * 1024)); // the machine's own RAM
}

// Live process RSS in MB. Injectable so a soak/test can feed a synthetic curve without a real box.
let _rssReaderMb: () => number = () => process.memoryUsage().rss / (1024 * 1024);
/** TEST ONLY: override the live-RSS reader so the RSS-ceiling shed can be proven deterministically. */
export function __setHeavySlotRssReaderForTests(reader: (() => number) | null): void {
  _rssReaderMb = reader ?? (() => process.memoryUsage().rss / (1024 * 1024));
}

/**
 * Whether a render/diffusion job's estimated RAM spike makes it TIER-2 heavy work
 * that must arbitrate through the shared slot, vs. tier-1 light work (a small
 * screenshot capture, a status probe) that runs freely without ever touching it.
 */
export function isTier2HeavyJob(estimatedRamMb: number, freeMb: number, thresholds: HeavySlotThresholds = resolveHeavySlotThresholds()): boolean {
  return estimatedRamMb > availableHeavyHeadroomMb(freeMb, thresholds);
}

/**
 * Engineering estimates (MB) of the transient RAM spike each known heavy job kind
 * causes — NOT the configurable threshold (that is SOLOMON_HEAVY_SLOT_RESERVE_MB
 * above). These are ordinary sizing numbers a caller may override per-call with a
 * more precise estimate; they exist so every call site does not invent its own guess.
 */
export const HEAVY_JOB_RAM_ESTIMATES_MB = {
  /** A single-frame Blender Cycles still render. */
  blenderStill: 900,
  /** A Blender video/GLB-bake/rebake render — the multi-frame or texture-bake path. */
  blenderVideoOrGlb: 2200,
  /** A Godot Movie Maker GPU render. */
  godotRender: 1800,
  /** LTX-2B quantized preview-tier neural finish. */
  ltxPreviewFinish: 1800,
  /** An ffmpeg encode/transcode/effects/upscale pass (libx264 veryfast at <=1080p; decoder + encoder
   *  frame queues). Analysis-only passes (ffprobe, scene/signalstats to a null muxer) are lighter but
   *  are budgeted at the same figure so the ledger never under-counts. */
  ffmpegEncode: 450,
  /** One headless automation Chromium (browser + renderer + GPU process), the audit's ~250MB figure. */
  browser: 250,
  /** The default local coder model (qwen2.5-coder:3b at 4-bit = 3*0.6+0.5 GB, host-capacity.ts), rounded up. */
  coderModel: 2400,
  /** stable-diffusion.cpp SD1.5 raster at <=512px (weights + UNet/VAE activations) plus the lanczos upscale. */
  sdRaster: 1700,
} as const;

// ── The shared slot ────────────────────────────────────────────────────────────

export type HeavySlotOccupant =
  | 'ollama-model'
  | 'render'
  | 'diffusion-preview'
  /** An ffmpeg encode/effects/upscale/analysis pass. */
  | 'ffmpeg-encode'
  /** One automation Chromium launch (browser-instance-mutex.ts registers it). */
  | 'browser'
  /** A coder-model load for CodeGen (coder-model-residency.ts evicts the chat model first). */
  | 'coder-model'
  /** A stable-diffusion.cpp raster pass. */
  | 'sd-raster';

/** Every occupant kind — the single list telemetry records are built from, so a new kind can never be
 *  silently missing from grantsByKind/waitingByKind. */
export const HEAVY_SLOT_OCCUPANTS: readonly HeavySlotOccupant[] = ['ollama-model', 'render', 'diffusion-preview', 'ffmpeg-encode', 'browser', 'coder-model', 'sd-raster'];

/** Default RAM spike (MB) for each occupant kind — what the admission budget charges when a caller
 *  gives no more precise estimate. 'ollama-model' is a mid chat-model load; callers that know the
 *  model pass estimateModelFootprintGb(model)*1024. */
export const HEAVY_OCCUPANT_DEFAULT_MB: Readonly<Record<HeavySlotOccupant, number>> = {
  'ollama-model': 1600,
  render: HEAVY_JOB_RAM_ESTIMATES_MB.blenderVideoOrGlb,
  'diffusion-preview': HEAVY_JOB_RAM_ESTIMATES_MB.ltxPreviewFinish,
  'ffmpeg-encode': HEAVY_JOB_RAM_ESTIMATES_MB.ffmpegEncode,
  browser: HEAVY_JOB_RAM_ESTIMATES_MB.browser,
  'coder-model': HEAVY_JOB_RAM_ESTIMATES_MB.coderModel,
  'sd-raster': HEAVY_JOB_RAM_ESTIMATES_MB.sdRaster,
};

/** Admission lane. 'live' = an operator-facing turn (a voice inference); 'background' = everything
 *  else (renders, warm-ups, batch encodes). Mirrors inference-scheduler.ts's InferenceLane. */
export type HeavySlotLane = 'live' | 'background';

/** A background waiter that has been jumped by this many live grants is promoted (never starved). */
export const DEFAULT_BACKGROUND_MAX_BYPASS = 3;
/** A background waiter that has waited this long is promoted regardless of bypass count. */
export const DEFAULT_BACKGROUND_AGING_MS = 30_000;

let _backgroundMaxBypass = DEFAULT_BACKGROUND_MAX_BYPASS;
let _backgroundAgingMs = DEFAULT_BACKGROUND_AGING_MS;

/** Tune the live-lane aging bound (tests; an operator who measured a different tolerance). Null restores defaults. */
export function setHeavySlotAging(opts: { maxBypass?: number; agingMs?: number } | null): void {
  _backgroundMaxBypass = Math.max(0, Math.floor(opts?.maxBypass ?? DEFAULT_BACKGROUND_MAX_BYPASS));
  _backgroundAgingMs = Math.max(0, opts?.agingMs ?? DEFAULT_BACKGROUND_AGING_MS);
}

/** Thrown when an injected pressure check reports the heavy-job deferral window is active, either at
 *  enqueue or at the moment the slot would be granted. Same code as memory-pressure-guardrail's
 *  HeavyJobDeferredError (declared here to avoid an import cycle): deferred, never run; retryable. */
export class HeavySlotPressureDeferredError extends Error {
  readonly code = 'MEMORY_PRESSURE_DEFERRED';
  readonly retryable = true;
  constructor(readonly at: 'enqueue' | 'grant') {
    super(`Heavy slot ${at === 'enqueue' ? 'request' : 'grant'} deferred: memory pressure is active. Retry after pressure clears.`);
    this.name = 'HeavySlotPressureDeferredError';
  }
}

/**
 * The result an eviction attempt (of an idle-resident Ollama model) reports back to
 * the slot manager. `verified` is the ONLY thing that may clear the idle-resident
 * flag or admit the waiter that triggered the eviction — a 200 from Ollama's unload
 * call is not proof the memory is actually gone, only a post-eviction /api/ps
 * re-probe is. This is the contract any injected `evictIdleOllamaModel` must honor.
 */
export interface OllamaEvictionOutcome {
  /** True only when a post-eviction /api/ps probe confirms none of `found` remain resident. */
  verified: boolean;
  /** Models /api/ps reported resident before eviction was attempted. */
  found: string[];
  /** Models confirmed gone after eviction (unload succeeded AND post-probe agrees). */
  released: string[];
  /** Models still resident (or whose unload call failed) after the attempt. */
  failed: string[];
  /** Set when the list/unload/verify probe itself could not reach Ollama; verified is always false then. */
  error?: string;
}

/** Release a held slot. `residencyConfirmed` matters only for the 'ollama-model' kind:
 *  pass `false` (or omit success) when the caller does NOT have evidence the model
 *  actually landed resident, so the idle-resident flag is never set on a hope. */
export type HeavySlotRelease = (info?: { residencyConfirmed?: boolean }) => void;

export interface AcquireHeavySlotOptions {
  /** Evicts the idle Ollama model when a non-Ollama Tier-2 job needs the slot and an
   *  idle model currently holds it. Defaults to a verified releaseOllamaResidency()
   *  call — best-effort on transport, but its `verified` field is never faked.
   *  Injectable so tests can prove eviction (and eviction FAILURE) without a live Ollama. */
  evictIdleOllamaModel?: () => Promise<OllamaEvictionOutcome>;
  /** Cancel the WAIT if aborted before the slot is granted. Once granted, the hold is
   *  never revoked by a signal — only release() ends it. */
  signal?: AbortSignal;
  /** Reject the wait with HeavySlotDeadlineExceededError if not granted within this many ms. */
  deadlineMs?: number;
  /** Free-form label for lease diagnostics (e.g. 'runOllamaLocalReasoning'). Defaults to `kind`. */
  owner?: string;
  /** Override DEFAULT_OCCUPANT_WATCHDOG_MS for this hold. Mainly for tests — production
   *  callers should rely on the default tripwire. */
  watchdogMs?: number;
  /** Override the RAM ceiling for the live RSS-backpressure shed (default: the box's own total RAM
   *  via resolveHeavySlotRssCeilingMb). Pass 0 to disable the RSS check for this acquire. */
  rssCeilingMb?: number;
  /** Deterministic backpressure bound. When the pending FIFO already holds this many
   *  waiters, a NEW acquire is SHED immediately with HeavySlotBackpressureError instead
   *  of growing the queue without bound — the sustained-tandem failure mode where heavy
   *  jobs arrive faster than the one slot drains and the backlog (each waiter a live
   *  Promise + timers) itself climbs toward the ceiling. A shed job is deferred, never
   *  run; the caller backs off and retries. Omit (default) to keep the unbounded queue. */
  maxQueueDepth?: number;
  /** Priority lane. A 'live' waiter is granted ahead of queued 'background' waiters (FIFO within a
   *  lane); a background waiter is promoted once it has been jumped DEFAULT_BACKGROUND_MAX_BYPASS
   *  times or has waited DEFAULT_BACKGROUND_AGING_MS, so background work is never starved. A running
   *  occupant is never preempted. Default 'background' (= the historical strict-FIFO behavior). */
  lane?: HeavySlotLane;
  /** Optional injected memory-pressure check (e.g. memory-pressure-guardrail's heavyJobsDeferred).
   *  Consulted before enqueuing AND immediately before the grant; true rejects the wait with
   *  HeavySlotPressureDeferredError instead of launching heavy work onto a thrashing box. */
  pressureCheck?: () => boolean;
  /** Asked at grant time, only while an idle model is resident: does THIS job need that model's RAM?
   *  false ⇒ granted with the model left warm (a small job serializing here that the budget says fits
   *  beside it — evicting would only make the next voice turn cold-load). Omitted, or a check that
   *  throws ⇒ evict, as GB-class renders/diffusion always have. */
  needsIdleModelEviction?: () => boolean;
}

/** Thrown when a queued acquireHeavySlot() wait is cancelled via its AbortSignal before being granted. */
export class HeavySlotCancelledError extends Error {
  constructor(reason?: string) {
    super(reason ? `Heavy slot wait cancelled: ${reason}` : 'Heavy slot wait cancelled');
    this.name = 'HeavySlotCancelledError';
  }
}

/** Thrown when a queued acquireHeavySlot() wait exceeds its deadlineMs before being granted. */
export class HeavySlotDeadlineExceededError extends Error {
  constructor(deadlineMs: number) {
    super(`Heavy slot wait exceeded its ${deadlineMs}ms deadline`);
    this.name = 'HeavySlotDeadlineExceededError';
  }
}

/** Thrown when a new acquire is SHED because the pending FIFO is already at its
 *  configured `maxQueueDepth`. Deterministic backpressure, not a governance veto: the
 *  job is deferred (never run), and the caller is expected to back off and retry once
 *  the backlog drains — exactly like a heavy-job deferral, applied at the queue instead
 *  of at the RAM sample. */
export class HeavySlotBackpressureError extends Error {
  queueDepth: number;
  maxQueueDepth: number;
  reason: 'queue-saturated' | 'rss-near-ceiling';
  headroomMb: number | null;
  constructor(queueDepth: number, maxQueueDepth: number, reason: 'queue-saturated' | 'rss-near-ceiling' = 'queue-saturated', headroomMb: number | null = null) {
    super(reason === 'rss-near-ceiling'
      ? `Heavy slot backpressure: live RSS is within the reserve of the RAM ceiling (headroom ${headroomMb ?? '?'}MB); new heavy job shed (deferred, not run)`
      : `Heavy slot backpressure: pending queue depth ${queueDepth} is at capacity ${maxQueueDepth}; new heavy job shed (deferred, not run)`);
    this.name = 'HeavySlotBackpressureError';
    this.queueDepth = queueDepth;
    this.maxQueueDepth = maxQueueDepth;
    this.reason = reason;
    this.headroomMb = headroomMb;
  }
}

/** Thrown to the waiter that required an idle-model eviction which could not be verified.
 *  This is resource truth (a capacity HOLD), never the Kingmaker command-gate veto — the
 *  caller is expected to retry/back off, not treat this as a governance refusal. */
export class HeavySlotCapacityHoldError extends Error {
  outcome: OllamaEvictionOutcome;
  constructor(outcome: OllamaEvictionOutcome) {
    const detail = outcome.error ?? (outcome.failed.length > 0 ? outcome.failed.join(', ') : 'eviction unverified');
    super(`Heavy slot capacity hold: idle Ollama model eviction could not be verified (${detail})`);
    this.name = 'HeavySlotCapacityHoldError';
    this.outcome = outcome;
  }
}

interface Waiter {
  kind: HeavySlotOccupant;
  lane: HeavySlotLane;
  /** How many live grants have jumped ahead of this (background) waiter. */
  bypassed: number;
  pressureCheck?: () => boolean;
  needsIdleModelEviction?: () => boolean;
  evict: () => Promise<OllamaEvictionOutcome>;
  owner: string;
  enqueuedAt: number;
  settled: boolean;
  watchdogMs: number;
  resolve: (release: HeavySlotRelease) => void;
  reject: (err: Error) => void;
  cleanupCancellation: () => void;
}

let _active: HeavySlotOccupant | null = null;
let _activeOwner: string | null = null;
let _activeSince: number | null = null;
let _activeWatchdogTimer: ReturnType<typeof setTimeout> | null = null;
let _activeLane: HeavySlotLane | null = null;
/** True when a big Ollama model is warm-resident (keep_alive) but not the active
 *  occupant right now — the state a Tier-2 render/diffusion request evicts on sight. */
let _idleOllamaResident = false;
const _waiters: Waiter[] = [];
let _draining = false;

// ── Re-entrancy: an async-context marker for "this path ALREADY holds the heavy slot" ───────────────
// The slot is a SINGLE non-reentrant lease. A render lane that holds it and then reaches into a leaf
// engine that ALSO arbitrates through this SAME slot (the canonical media round-trip: the conductor holds
// the slot, then Blender + Godot each re-acquire it) would queue its OWN nested acquire behind its OWN
// outer holder — a self-deadlock. Worse, the waiter is a bare Promise with no libuv handle, so once the
// loop empties Node exits 0 silently instead of hanging visibly. This ALS marks the held region so a
// nested acquire ON THE SAME async path passes through (no-op release) instead of queuing. Genuinely
// CONCURRENT jobs run on separate async paths, never see this store, and still serialize through the one
// slot exactly as before.
const _heldCtx = new AsyncLocalStorage<{ owner: string; kind: HeavySlotOccupant }>();

/** Run `fn` inside the "this async path already holds the heavy slot" context, so any nested acquire on
 *  the same path passes through re-entrantly. ONLY for a caller that genuinely holds the slot (or an
 *  admission lease that stands in for it — heavy-job-admission.ts). */
export function runInsideHeldHeavySlot<T>(owner: string, kind: HeavySlotOccupant, fn: () => T): T {
  return _heldCtx.run({ owner, kind }, fn);
}

/** Whether the current async path already holds the heavy slot (a nested acquire would pass through). */
export function heavySlotHeldOnThisPath(): { owner: string; kind: HeavySlotOccupant } | null {
  return _heldCtx.getStore() ?? null;
}
/** Telemetry: nested acquires that passed through a slot this async path already held. */
let _reentrantPassThroughs = 0;
/** The release handed to a re-entrant pass-through — the outer holder owns the real lease, so this is a no-op. */
const NOOP_REENTRANT_RELEASE: HeavySlotRelease = () => {};

/** Cumulative grant tally per engine class — fairness/starvation telemetry only, never
 *  used to gate admission (the slot stays STRICT FIFO). A sustained tandem soak reads
 *  this to PROVE every engine class kept getting served and none was starved. */
function zeroByKind(): Record<HeavySlotOccupant, number> {
  return Object.fromEntries(HEAVY_SLOT_OCCUPANTS.map((k) => [k, 0])) as Record<HeavySlotOccupant, number>;
}
const _grantsByKind: Record<HeavySlotOccupant, number> = zeroByKind();
/** Grants per lane, plus how often a live waiter jumped queued background waiters (and vice versa via aging). */
const _grantsByLane: Record<HeavySlotLane, number> = { live: 0, background: 0 };
let _liveJumps = 0;
let _agingPromotions = 0;

/** Bounded retry for a single eviction attempt — never an unbounded thrash loop. */
const EVICTION_MAX_ATTEMPTS = 2;

/** Generous — this is a diagnostic tripwire, not enforcement (governance here is
 *  advisory, not a conscience veto): an occupant that outlives it just gets logged. */
export const DEFAULT_OCCUPANT_WATCHDOG_MS = 5 * 60_000;

export interface HeavySlotOverdueOccupantEvent {
  type: 'overdue-occupant';
  kind: HeavySlotOccupant;
  owner: string;
  heldMs: number;
}

let _diagnosticsHandler: ((event: HeavySlotOverdueOccupantEvent) => void) | null = null;

/** Inject a diagnostics sink (tests, a dashboard). Pass null to restore the console.warn default. */
export function setHeavySlotDiagnosticsHandler(handler: ((event: HeavySlotOverdueOccupantEvent) => void) | null): void {
  _diagnosticsHandler = handler;
}

function emitDiagnostic(event: HeavySlotOverdueOccupantEvent): void {
  if (_diagnosticsHandler) {
    _diagnosticsHandler(event);
    return;
  }
  console.warn(`[heavy-slot-manager] occupant "${event.kind}" (owner=${event.owner}) has held the slot for ${event.heldMs}ms — possible abandoned lease`);
}

function reasonFromSignal(signal?: AbortSignal): string | undefined {
  const reason = signal?.reason;
  if (reason == null) return undefined;
  return reason instanceof Error ? reason.message : String(reason);
}

function waiterNeedsIdleModelRam(waiter: Waiter): boolean {
  if (!waiter.needsIdleModelEviction) return true;
  try { return waiter.needsIdleModelEviction(); } catch { return true; }
}

function settleWaiter(waiter: Waiter, outcome: { ok: true; release: HeavySlotRelease } | { ok: false; error: Error }): void {
  if (waiter.settled) return;
  waiter.settled = true;
  waiter.cleanupCancellation();
  if (outcome.ok) waiter.resolve(outcome.release);
  else waiter.reject(outcome.error);
}

function defaultEvict(): Promise<OllamaEvictionOutcome> {
  // releaseOllamaResidency() is itself fail-soft and never throws by contract, but a
  // defensive catch here means a detached drainQueue() invocation NEVER produces an
  // unhandled rejection even if that contract is ever violated (F9).
  return releaseOllamaResidency().catch(
    (error): OllamaEvictionOutcome => ({
      verified: false,
      found: [],
      released: [],
      failed: [],
      error: error instanceof Error ? error.message : String(error),
    }),
  );
}

/** Attempt eviction up to EVICTION_MAX_ATTEMPTS times; never throws — always settles to an outcome. */
async function attemptVerifiedEviction(evict: () => Promise<OllamaEvictionOutcome>): Promise<OllamaEvictionOutcome> {
  let last: OllamaEvictionOutcome = { verified: false, found: [], released: [], failed: [], error: 'eviction not attempted' };
  for (let attempt = 0; attempt < EVICTION_MAX_ATTEMPTS; attempt += 1) {
    try {
      last = await evict();
    } catch (error) {
      last = { verified: false, found: [], released: [], failed: [], error: error instanceof Error ? error.message : String(error) };
    }
    if (last.verified) return last;
  }
  return last;
}

function armWatchdog(kind: HeavySlotOccupant, owner: string, since: number, watchdogMs: number): void {
  const timer = setTimeout(() => {
    emitDiagnostic({ type: 'overdue-occupant', kind, owner, heldMs: Date.now() - since });
  }, watchdogMs);
  if (typeof timer.unref === 'function') timer.unref();
  _activeWatchdogTimer = timer;
}

function clearWatchdog(): void {
  if (_activeWatchdogTimer) {
    clearTimeout(_activeWatchdogTimer);
    _activeWatchdogTimer = null;
  }
}

function makeRelease(kind: HeavySlotOccupant): HeavySlotRelease {
  let released = false;
  return (info) => {
    if (released) return;
    released = true;
    clearWatchdog();
    // An Ollama model stays warm (keep_alive) after its call finishes — but ONLY when the
    // caller actually has evidence it landed there (F2: mark residency only after Ollama
    // confirms the model is resident). A caller whose load/generation call errored or timed
    // out must not claim the model is warm: there is nothing there for a later render to
    // evict, and claiming otherwise would make a render believe it freed RAM it never got.
    if (kind === 'ollama-model' && info?.residencyConfirmed !== false) _idleOllamaResident = true;
    _active = null;
    _activeOwner = null;
    _activeSince = null;
    _activeLane = null;
    void drainQueue();
  };
}

/**
 * Pick the next waiter to grant: strict FIFO within a lane, the oldest LIVE waiter ahead of queued
 * BACKGROUND waiters — unless the oldest background waiter has aged out (jumped too many times or
 * waited too long), in which case it goes next. Reads the queue snapshot; never mutates it.
 */
function pickNextWaiter(now: number): Waiter | undefined {
  const head = _waiters[0];
  if (!head || head.lane === 'live') return head;
  const firstLive = _waiters.find((w) => w.lane === 'live');
  if (!firstLive) return head;
  const aged = head.bypassed >= _backgroundMaxBypass || now - head.enqueuedAt >= _backgroundAgingMs;
  return aged ? head : firstLive;
}

/**
 * Admit as many queued waiters as the (size-1) slot allows. Guarded by `_draining`
 * so overlapping calls (a release firing while another drain's eviction await is
 * in flight) collapse into the SAME loop instead of racing — the slot never grants
 * two occupants and never double-evicts the idle model.
 */
async function drainQueue(): Promise<void> {
  if (_draining) return;
  _draining = true;
  try {
    while (_active === null && _waiters.length > 0) {
      const next = pickNextWaiter(Date.now());
      if (!next) break;

      // Pressure may have started while this job was queued: re-check right before the grant so
      // heavy work never launches onto a box the guardrail has just marked as thrashing.
      if (next.pressureCheck) {
        let deferred = false;
        try { deferred = next.pressureCheck(); } catch { deferred = false; }
        if (deferred) {
          _waiters.splice(_waiters.indexOf(next), 1);
          settleWaiter(next, { ok: false, error: new HeavySlotPressureDeferredError('grant') });
          continue;
        }
      }

      if (_idleOllamaResident && next.kind !== 'ollama-model' && waiterNeedsIdleModelRam(next)) {
        const outcome = await attemptVerifiedEviction(next.evict);

        // `next` may have been cancelled (abort/deadline) WHILE its eviction was in
        // flight — its own cancellation handler already spliced it out of _waiters
        // and settled it directly. Never re-settle it, never shift a DIFFERENT
        // waiter in its place; just re-examine the (possibly now-different) head.
        if (!_waiters.includes(next)) continue;

        if (!outcome.verified) {
          // F8: resource truth, not a conscience veto. We do NOT know the model is
          // actually gone, so the resident flag is retained and this waiter gets an
          // honest capacity hold instead of a render silently proceeding into
          // possible co-residency. It is settled (removed from the queue) so the
          // FIFO keeps moving for whoever is behind it; the caller may retry.
          _waiters.splice(_waiters.indexOf(next), 1);
          settleWaiter(next, { ok: false, error: new HeavySlotCapacityHoldError(outcome) });
          continue;
        }
        _idleOllamaResident = false; // cleared ONLY after a VERIFIED eviction
      }

      const idx = _waiters.indexOf(next);
      if (idx === -1) continue; // cancelled while we were deciding — re-pick
      if (next.lane === 'live') {
        // Every background waiter ahead of this live grant was jumped once — that count is what
        // guarantees aging: after DEFAULT_BACKGROUND_MAX_BYPASS jumps the oldest background goes next.
        let jumped = false;
        for (let i = 0; i < idx; i += 1) {
          if (_waiters[i].lane === 'background') { _waiters[i].bypassed += 1; jumped = true; }
        }
        if (jumped) _liveJumps += 1;
      } else if (_waiters.some((w, i) => i > idx && w.lane === 'live')) {
        _agingPromotions += 1; // an aged background waiter went ahead of a queued live waiter
      }
      _waiters.splice(idx, 1);
      _active = next.kind;
      _activeOwner = next.owner;
      _activeSince = Date.now();
      _activeLane = next.lane;
      _grantsByKind[next.kind] += 1;
      _grantsByLane[next.lane] += 1;
      armWatchdog(next.kind, next.owner, _activeSince, next.watchdogMs);
      settleWaiter(next, { ok: true, release: makeRelease(next.kind) });
    }
  } finally {
    _draining = false;
  }
}

/**
 * Acquire the ONE shared heavy slot (FIFO — never dropped, never thrash-retried).
 * Resolves to a release() that is safe to call once (idempotent).
 *
 *   - If the slot is free and no idle Ollama model needs evicting, grants immediately.
 *   - If the slot is free but an idle big model is warm-resident and this request is
 *     NOT itself an Ollama-model request, the model is evicted first, THEN granted —
 *     never running the render alongside the model. If that eviction cannot be
 *     verified, the wait rejects with HeavySlotCapacityHoldError (a hold, not a veto).
 *   - If the slot is held by another occupant, this request WAITS in FIFO order,
 *     optionally bounded by `opts.signal` / `opts.deadlineMs`.
 */
export function acquireHeavySlot(kind: HeavySlotOccupant, opts: AcquireHeavySlotOptions = {}): Promise<HeavySlotRelease> {
  // Re-entrant pass-through: this async path already holds the slot (a leaf engine re-acquiring within a
  // render that holds it). Never queue behind our own outer holder — that is the self-deadlock that would
  // otherwise silently drain the event loop and exit 0. The outer holder owns the real lease and releases
  // it; this nested acquire returns a no-op release immediately.
  if (_heldCtx.getStore()) {
    _reentrantPassThroughs += 1;
    return Promise.resolve(NOOP_REENTRANT_RELEASE);
  }
  const evict = opts.evictIdleOllamaModel ?? defaultEvict;
  const owner = opts.owner ?? kind;
  const lane: HeavySlotLane = opts.lane === 'live' ? 'live' : 'background';

  return new Promise<HeavySlotRelease>((resolve, reject) => {
    if (opts.signal?.aborted) {
      reject(new HeavySlotCancelledError(reasonFromSignal(opts.signal)));
      return;
    }

    if (opts.pressureCheck) {
      let deferred = false;
      try { deferred = opts.pressureCheck(); } catch { deferred = false; }
      if (deferred) {
        reject(new HeavySlotPressureDeferredError('enqueue'));
        return;
      }
    }

    // Deterministic backpressure: shed BEFORE enqueuing when the pending backlog is
    // already at its cap, so a sustained tandem burst cannot grow the FIFO without
    // bound. Evaluated against the CURRENT queue depth (waiters not yet granted); when
    // the slot is free drainQueue admits immediately, so this only bites a real backlog.
    if (typeof opts.maxQueueDepth === 'number' && opts.maxQueueDepth >= 0 && _waiters.length >= opts.maxQueueDepth) {
      reject(new HeavySlotBackpressureError(_waiters.length, opts.maxQueueDepth));
      return;
    }

    // Live RSS-ceiling backpressure — the wiring of heavySlotBackpressureDecision into the real entry
    // point every heavy lane goes through. Shed a NEW heavy job BEFORE enqueuing when live RSS has
    // climbed to within the reserve of the RAM ceiling, so a sustained tandem burst can't push the box
    // into swap. Adaptive: the ceiling is the machine's own RAM, so a roomy box never sheds; the 8GB
    // floor sheds as it fills. Queue-depth shedding stays the caller's explicit opt-in above.
    const rssCeilingMb = opts.rssCeilingMb ?? resolveHeavySlotRssCeilingMb();
    if (rssCeilingMb > 0) {
      const bp = heavySlotBackpressureDecision({
        rssMb: _rssReaderMb(),
        ceilingMb: rssCeilingMb,
        queueDepth: _waiters.length,
        maxQueueDepth: Number.POSITIVE_INFINITY,
      });
      if (bp.shed) {
        reject(new HeavySlotBackpressureError(_waiters.length, opts.maxQueueDepth ?? DEFAULT_HEAVY_SLOT_MAX_QUEUE_DEPTH, 'rss-near-ceiling', bp.headroomMb));
        return;
      }
    }

    const waiter: Waiter = {
      kind,
      lane,
      bypassed: 0,
      pressureCheck: opts.pressureCheck,
      needsIdleModelEviction: opts.needsIdleModelEviction,
      evict,
      owner,
      enqueuedAt: Date.now(),
      settled: false,
      watchdogMs: opts.watchdogMs ?? DEFAULT_OCCUPANT_WATCHDOG_MS,
      resolve,
      reject,
      cleanupCancellation: () => {},
    };

    const cleanups: Array<() => void> = [];

    if (opts.signal) {
      const signal = opts.signal;
      const onAbort = (): void => {
        const idx = _waiters.indexOf(waiter);
        if (idx === -1) return; // already granted or already settled — nothing to cancel
        _waiters.splice(idx, 1); // remove atomically — a cancelled waiter never blocks FIFO behind it
        settleWaiter(waiter, { ok: false, error: new HeavySlotCancelledError(reasonFromSignal(signal)) });
      };
      signal.addEventListener('abort', onAbort);
      cleanups.push(() => signal.removeEventListener('abort', onAbort));
    }

    if (typeof opts.deadlineMs === 'number' && opts.deadlineMs > 0) {
      const deadlineMs = opts.deadlineMs;
      const timer = setTimeout(() => {
        const idx = _waiters.indexOf(waiter);
        if (idx === -1) return;
        _waiters.splice(idx, 1);
        settleWaiter(waiter, { ok: false, error: new HeavySlotDeadlineExceededError(deadlineMs) });
      }, deadlineMs);
      if (typeof timer.unref === 'function') timer.unref();
      cleanups.push(() => clearTimeout(timer));
    }

    waiter.cleanupCancellation = (): void => { for (const fn of cleanups) fn(); };

    _waiters.push(waiter);
    void drainQueue();
  });
}

/** Mark that a big Ollama model is now warm-resident and idle (e.g. after a keep_alive
 *  warm-up that did not itself go through acquireHeavySlot). A no-op while the slot is
 *  held by something else, since the occupant record already reflects reality. */
export function markOllamaModelIdleResident(): void {
  if (_active === null) _idleOllamaResident = true;
}

/** Mark that the idle Ollama model was evicted out-of-band (e.g. by the residency cap
 *  running on its own schedule) so the slot manager's view of reality stays accurate. */
export function markOllamaModelEvicted(): void {
  _idleOllamaResident = false;
}

export interface HeavySlotState {
  occupant: HeavySlotOccupant | null;
  /** Lane of the current occupant (null when free). */
  occupantLane: HeavySlotLane | null;
  idleOllamaResident: boolean;
  queueLength: number;
  /** Diagnostics only — never used to gate behavior. */
  occupantOwner: string | null;
  occupantHeldMs: number | null;
  /** Cumulative nested acquires that passed through re-entrantly (already held on the same async path). */
  reentrantPassThroughs: number;
  /** FIFO fairness / starvation telemetry surfaced on the state so a live status consumer can SEE that
   *  every engine class keeps getting served and no waiter's wait is climbing without bound. Read-only. */
  fairness: HeavySlotFairnessStats;
}

/** Introspection for tests/dashboards — never used to gate behavior itself. */
export function heavySlotState(): HeavySlotState {
  return {
    occupant: _active,
    occupantLane: _activeLane,
    idleOllamaResident: _idleOllamaResident,
    queueLength: _waiters.length,
    occupantOwner: _activeOwner,
    occupantHeldMs: _activeSince === null ? null : Date.now() - _activeSince,
    reentrantPassThroughs: _reentrantPassThroughs,
    fairness: heavySlotFairnessStats(),
  };
}

/** Test-only reset. Never called by runtime code. */
export function __resetHeavySlotManager(): void {
  clearWatchdog();
  for (const waiter of _waiters) waiter.cleanupCancellation();
  _active = null;
  _activeOwner = null;
  _activeSince = null;
  _activeLane = null;
  _idleOllamaResident = false;
  _waiters.length = 0;
  _draining = false;
  _reentrantPassThroughs = 0;
  for (const k of HEAVY_SLOT_OCCUPANTS) _grantsByKind[k] = 0;
  _grantsByLane.live = 0;
  _grantsByLane.background = 0;
  _liveJumps = 0;
  _agingPromotions = 0;
  _backgroundMaxBypass = DEFAULT_BACKGROUND_MAX_BYPASS;
  _backgroundAgingMs = DEFAULT_BACKGROUND_AGING_MS;
}

// ── Fairness / starvation telemetry ──────────────────────────────────────────────
//
// The slot is FIFO within a lane; a LIVE waiter may jump queued BACKGROUND waiters, bounded by aging
// (DEFAULT_BACKGROUND_MAX_BYPASS / DEFAULT_BACKGROUND_AGING_MS) so a background class is never starved.
// What a sustained tandem soak still needs is OBSERVABILITY to prove that held: the
// per-class grant tally (every class kept getting served) and the age of the oldest
// waiter (no waiter's wait is climbing without bound). These are read-only — they never
// gate admission — so the FIFO discipline and this telemetry can never disagree.

export interface HeavySlotFairnessStats {
  /** Cumulative grants per engine class since the last reset. */
  grantsByKind: Record<HeavySlotOccupant, number>;
  /** Waiters currently queued per engine class. */
  waitingByKind: Record<HeavySlotOccupant, number>;
  /** Total pending waiters. */
  queueDepth: number;
  /** Age (ms) of the longest-waiting queued job — the FIFO head — or null if idle. */
  oldestWaitMs: number | null;
  /** Engine class of that longest-waiting job, or null if the queue is empty. */
  oldestWaitKind: HeavySlotOccupant | null;
  /** Grants per lane since the last reset. */
  grantsByLane: Record<HeavySlotLane, number>;
  /** Waiters currently queued per lane. */
  waitingByLane: Record<HeavySlotLane, number>;
  /** Grants where a live waiter jumped at least one queued background waiter. */
  liveJumps: number;
  /** Grants where an aged background waiter went ahead of a queued live waiter (anti-starvation). */
  agingPromotions: number;
}

/** Snapshot of fairness telemetry. Read-only — never used to gate admission. */
export function heavySlotFairnessStats(now: number = Date.now()): HeavySlotFairnessStats {
  const waitingByKind: Record<HeavySlotOccupant, number> = zeroByKind();
  const waitingByLane: Record<HeavySlotLane, number> = { live: 0, background: 0 };
  for (const w of _waiters) { waitingByKind[w.kind] += 1; waitingByLane[w.lane] += 1; }
  const head = _waiters[0];
  return {
    grantsByKind: { ...(_grantsByKind) },
    waitingByKind,
    queueDepth: _waiters.length,
    oldestWaitMs: head ? Math.max(0, now - head.enqueuedAt) : null,
    oldestWaitKind: head ? head.kind : null,
    grantsByLane: { ...(_grantsByLane) },
    waitingByLane,
    liveJumps: _liveJumps,
    agingPromotions: _agingPromotions,
  };
}

// ── Deterministic RSS-ceiling backpressure decision ──────────────────────────────

/** Default pending-queue depth cap for the shed decision when a caller does not pass one. */
export const DEFAULT_HEAVY_SLOT_MAX_QUEUE_DEPTH = 8;

export interface HeavySlotBackpressureInput {
  /** Live process RSS in MB. */
  rssMb: number;
  /** The RAM ceiling this box must stay under (e.g. ~8192 on the 8GB floor). */
  ceilingMb: number;
  /** Current pending FIFO depth (heavySlotFairnessStats().queueDepth). */
  queueDepth: number;
  /** Headroom (MB) that must remain below the ceiling; defaults to the heavy-slot reserve. */
  reserveMb?: number;
  /** Pending-queue depth cap; defaults to DEFAULT_HEAVY_SLOT_MAX_QUEUE_DEPTH. */
  maxQueueDepth?: number;
}

export interface HeavySlotBackpressureDecision {
  /** True when a NEW heavy job should be shed (deferred), not enqueued. */
  shed: boolean;
  reason: 'ok' | 'rss-near-ceiling' | 'queue-saturated';
  /** MB remaining between live RSS and the ceiling (never negative). */
  headroomMb: number;
}

/**
 * Pure, deterministic backpressure decision for whether to admit ANOTHER heavy job.
 * Sheds when live RSS has climbed so close to the ceiling that the remaining headroom
 * is at or below the reserve (queuing more heavy work now would push into swap), OR when
 * the pending FIFO is already saturated. RSS pressure is checked FIRST — a box already
 * near the ceiling sheds even with a short queue. No host access, no timers: a soak can
 * feed synthetic RSS/queue curves and get a decision, and the live lanes feed real
 * os RSS + heavySlotFairnessStats().queueDepth.
 */
export function heavySlotBackpressureDecision(input: HeavySlotBackpressureInput): HeavySlotBackpressureDecision {
  const reserveMb = input.reserveMb ?? resolveHeavySlotThresholds().reserveMb;
  const maxQueueDepth = input.maxQueueDepth ?? DEFAULT_HEAVY_SLOT_MAX_QUEUE_DEPTH;
  const headroomMb = Math.max(0, input.ceilingMb - input.rssMb);
  if (headroomMb <= reserveMb) return { shed: true, reason: 'rss-near-ceiling', headroomMb };
  if (input.queueDepth >= maxQueueDepth) return { shed: true, reason: 'queue-saturated', headroomMb };
  return { shed: false, reason: 'ok', headroomMb };
}

// ── Render/diffusion job wrapper ─────────────────────────────────────────────────

export interface HeavyJobEnvelope<T> {
  /** True when the job actually arbitrated through the shared slot (Tier-2); false
   *  when it was light enough to run without ever touching it (Tier-1). */
  ranTier2: boolean;
  result: T;
}

/**
 * Run a render/diffusion job, arbitrating through the shared heavy slot ONLY when
 * its estimated RAM spike exceeds currently available headroom (Tier-2). A job that
 * comfortably fits (Tier-1) runs immediately with no queueing at all — exactly
 * today's behavior for light work.
 */
export async function runRenderJobUnderHeavySlot<T>(opts: {
  kind: Exclude<HeavySlotOccupant, 'ollama-model'>;
  estimatedRamMb: number;
  /** Live free RAM (MB) to size against; defaults to os.freemem() now. Injectable for tests. */
  freeMb?: number;
  thresholds?: HeavySlotThresholds;
  evictIdleOllamaModel?: () => Promise<OllamaEvictionOutcome>;
  signal?: AbortSignal;
  deadlineMs?: number;
  owner?: string;
  watchdogMs?: number;
  maxQueueDepth?: number;
  job: () => Promise<T>;
}): Promise<HeavyJobEnvelope<T>> {
  const freeMb = opts.freeMb ?? Math.round(freemem() / (1024 * 1024));
  const tier2 = isTier2HeavyJob(opts.estimatedRamMb, freeMb, opts.thresholds);
  if (!tier2) return { ranTier2: false, result: await opts.job() };
  const release = await acquireHeavySlot(opts.kind, {
    evictIdleOllamaModel: opts.evictIdleOllamaModel,
    signal: opts.signal,
    deadlineMs: opts.deadlineMs,
    owner: opts.owner,
    watchdogMs: opts.watchdogMs,
    maxQueueDepth: opts.maxQueueDepth,
  });
  try {
    // Run the job INSIDE the held-slot async context so any nested acquire on this path (a leaf engine
    // re-acquiring the same slot) passes through re-entrantly instead of deadlocking behind this holder.
    return { ranTier2: true, result: await _heldCtx.run({ owner: opts.owner ?? opts.kind, kind: opts.kind }, () => opts.job()) };
  } finally {
    release();
  }
}

// ── PREVIEW-tier neural finish — honest CONFIG_HOLD when it truly will not fit ────

export interface PreviewFinishCapacityCheck {
  ok: boolean;
  estimatedRamMb: number;
  /** The most headroom this box could EVER produce for this job — current free RAM
   *  PLUS whatever an idle-resident model would free up if evicted, minus the reserve.
   *  If even this ceiling cannot hold the job, no amount of waiting or evicting helps. */
  maxPossibleHeadroomMb: number;
  reserveMb: number;
}

/**
 * Pure capacity check for a PREVIEW-tier neural finish (e.g. LTX-2B quantized).
 * Distinct from isTier2HeavyJob: this asks whether the job could EVER fit on this
 * box right now, even in the best case of a full eviction — not just whether it
 * needs to wait. When it cannot, waiting for the slot would never help, so the
 * caller should hold honestly instead of queuing.
 */
export function planPreviewNeuralFinishCapacity(args: {
  estimatedRamMb: number;
  freeMb: number;
  /** RAM (MB) an idle-resident model would release if evicted; 0 when none is resident. */
  idleModelFootprintMb?: number;
  thresholds?: HeavySlotThresholds;
}): PreviewFinishCapacityCheck {
  const thresholds = args.thresholds ?? resolveHeavySlotThresholds();
  const maxPossibleHeadroomMb = Math.max(0, args.freeMb + (args.idleModelFootprintMb ?? 0) - thresholds.reserveMb);
  return {
    ok: args.estimatedRamMb <= maxPossibleHeadroomMb,
    estimatedRamMb: args.estimatedRamMb,
    maxPossibleHeadroomMb,
    reserveMb: thresholds.reserveMb,
  };
}

export interface PreviewFinishConfigHold {
  state: 'CONFIG_HOLD';
  reason: string;
  estimatedRamMb: number;
  maxPossibleHeadroomMb: number;
}

export type PreviewFinishOutcome<T> = { state: 'READY'; result: T } | PreviewFinishConfigHold;

/**
 * Run a PREVIEW-tier neural finish job under the shared heavy slot, but ONLY after
 * confirming it could genuinely fit even after a full eviction. When it cannot,
 * this returns a truthful CONFIG_HOLD and NEVER calls `job` — no silent downgrade
 * to a smaller/faster model, no fabricated success, no wasted queue wait for a job
 * that could never have fit.
 */
export async function runPreviewNeuralFinish<T>(args: {
  estimatedRamMb: number;
  freeMb?: number;
  idleModelFootprintMb?: number;
  thresholds?: HeavySlotThresholds;
  evictIdleOllamaModel?: () => Promise<OllamaEvictionOutcome>;
  signal?: AbortSignal;
  deadlineMs?: number;
  owner?: string;
  watchdogMs?: number;
  maxQueueDepth?: number;
  job: () => Promise<T>;
}): Promise<PreviewFinishOutcome<T>> {
  const freeMb = args.freeMb ?? Math.round(freemem() / (1024 * 1024));
  const capacity = planPreviewNeuralFinishCapacity({
    estimatedRamMb: args.estimatedRamMb,
    freeMb,
    idleModelFootprintMb: args.idleModelFootprintMb,
    thresholds: args.thresholds,
  });
  if (!capacity.ok) {
    return {
      state: 'CONFIG_HOLD',
      reason: `Neural finish (preview tier) needs ~${capacity.estimatedRamMb}MB but at most ~${capacity.maxPossibleHeadroomMb}MB could ever be freed on this box right now (reserve ${capacity.reserveMb}MB). No preview was attempted.`,
      estimatedRamMb: capacity.estimatedRamMb,
      maxPossibleHeadroomMb: capacity.maxPossibleHeadroomMb,
    };
  }
  const release = await acquireHeavySlot('diffusion-preview', {
    evictIdleOllamaModel: args.evictIdleOllamaModel,
    signal: args.signal,
    deadlineMs: args.deadlineMs,
    owner: args.owner,
    watchdogMs: args.watchdogMs,
    maxQueueDepth: args.maxQueueDepth,
  });
  try {
    return { state: 'READY', result: await args.job() };
  } finally {
    release();
  }
}
