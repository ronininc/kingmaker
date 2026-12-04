// ── VOICE WINDOW LOAD GATE — while the operator talks, only the small voice model loads ────────────────
//
// Owner, 2026-10-06: "Pipeline, don't parallelize", "Kill everything else while it runs", and "Mac under memory
// pressure → shed batch work first, voice loop last. Voice is the last thing that degrades."
//
// Ollama holds ONE model at a time on the 8 GB floor (OLLAMA_MAX_LOADED_MODELS=1), so loading ANY other model
// mid-conversation evicts the pinned voice model (qwen3:0.6b) and the next voice turn pays its cold reload on
// the critical path. The voice pin (voice-model-pin.ts) already keeps REASONING calls on the small model during
// the voice window; it deliberately leaves coder, embedding and vision models alone, and the batch warms (the
// 1.7b general-tier preload, the coder-residency chat re-warm) never asked it at all. This gate is the one rule
// they all ask before a load that is not the voice turn's own:
//
//   · lane 'live'       — an operator-facing request (the voice turn, a requested vision frame). Never deferred
//                         here; the existing load guards still bound it.
//   · lane 'background' — work done on a turn's behalf off its critical path (planning, a recall embedding).
//                         Never deferred inside a voice turn (voice-model-pin's AsyncLocalStorage scope): voice
//                         is never blocked by this gate.
//   · lane 'batch'      — warm-ups, coder builds, embedding ingests. Deferred even when a voice turn started it:
//                         such a job inherits the turn's scope for its whole life, so the scope does not make it
//                         voice. It reads the voice window by the CLOCK only (voiceWindowOpen), so it sees the
//                         window close once the operator stops talking.
//
// Rules for a non-live load of a model that is NOT the pinned fast tier (pinnedFastTierModels — the voice model
// itself is never deferred):
//   (1) PRESSURE_SHED — the memory-pressure guardrail is deferring heavy work (heavyJobsDeferred(): an active
//       pressure episode). Shed on every host tier: batch degrades first, voice last.
//   (2) VOICE_WINDOW  — on the 8 GB floor tier (floor-model-load-guard isFloorTierHost) while the voice window is
//       open (a voice turn within SOLOMON_VOICE_ACTIVE_WINDOW_MS, default 90 s). Not loaded now; retryable once
//       the window closes. Hosts above the floor are untouched.
//
// A deferral is not an error the operator hears: a caller that can wait does so, bounded
// (awaitVoiceWindowLoadClearance); one that cannot reports a retryable hold. Every deferral is logged
// ('voice-window-load-gate') with the model, lane, caller and reason. SOLOMON_VOICE_WINDOW_LOAD_GATE=off disables it.

import { heavyJobsDeferred } from './memory-pressure-guardrail.js';
import { pinnedFastTierModels } from './ollama-local-provider.js';
import { isFloorTierHost } from './floor-model-load-guard.js';
import { normalizeModelTag } from './ollama-model-load-guard.js';
import { inVoiceTurnScope, voiceWindowClosesAt, voiceWindowOpen } from './voice-model-pin.js';
import { logger } from '../utils/logging.js';

export type VoiceWindowLoadLane = 'live' | 'background' | 'batch';

export type VoiceWindowLoadReason =
  | 'DISABLED'        // SOLOMON_VOICE_WINDOW_LOAD_GATE=off
  | 'LIVE_LANE'       // an operator-facing load — never deferred here
  | 'PINNED'          // the pinned fast tier: it IS the voice model
  | 'VOICE_TURN'      // background work inside a voice turn — voice is never blocked
  | 'ABOVE_FLOOR'     // host above the 8 GB floor tier and no pressure — unchanged behaviour
  | 'NO_VOICE_WINDOW' // nobody is talking and no pressure — load as before
  | 'PRESSURE_SHED'   // (1) deferred: memory pressure, batch/background sheds first
  | 'VOICE_WINDOW';   // (2) deferred: the voice window is open on the 8 GB floor

export interface VoiceWindowLoadInputs {
  model: string;
  lane: VoiceWindowLoadLane;
  enabled: boolean;
  /** Inside a voice turn's AsyncLocalStorage scope (voice-model-pin inVoiceTurnScope). */
  inVoiceTurn: boolean;
  /** The voice window by the clock (voice-model-pin voiceWindowOpen). */
  voiceWindowOpen: boolean;
  floorTier: boolean;
  /** The guardrail's pressure signal (heavyJobsDeferred). */
  pressure: boolean;
  pinnedModels: string[];
}

export interface VoiceWindowLoadDecision {
  defer: boolean;
  model: string;
  lane: VoiceWindowLoadLane;
  reason: VoiceWindowLoadReason;
  /** One honest line for logs and for a caller's retryable hold. */
  detail: string;
}

const isPinned = (model: string, pinned: string[]): boolean =>
  pinned.some((p) => normalizeModelTag(p) === normalizeModelTag(model));

/** Pure decision. Deterministic given its inputs; never throws. */
export function decideVoiceWindowLoad(input: VoiceWindowLoadInputs): VoiceWindowLoadDecision {
  const base = { model: input.model, lane: input.lane };
  const admit = (reason: VoiceWindowLoadReason, detail: string): VoiceWindowLoadDecision => ({ ...base, defer: false, reason, detail });
  const defer = (reason: VoiceWindowLoadReason, detail: string): VoiceWindowLoadDecision => ({ ...base, defer: true, reason, detail });
  if (!input.enabled) return admit('DISABLED', 'voice window load gate disabled (SOLOMON_VOICE_WINDOW_LOAD_GATE=off)');
  if (input.lane === 'live') return admit('LIVE_LANE', `${input.model} is an operator-facing load`);
  if (isPinned(input.model, input.pinnedModels)) return admit('PINNED', `${input.model} is the pinned voice model`);
  if (input.lane === 'background' && input.inVoiceTurn) return admit('VOICE_TURN', `${input.model} runs inside a voice turn`);
  if (input.pressure) {
    return defer('PRESSURE_SHED', `${input.model} ${input.lane} load deferred: memory pressure is active, batch work sheds before voice`);
  }
  if (!input.floorTier) return admit('ABOVE_FLOOR', `${input.model}: host above the 8 GB floor`);
  if (!input.voiceWindowOpen) return admit('NO_VOICE_WINDOW', `${input.model}: no voice conversation in progress`);
  return defer('VOICE_WINDOW', `${input.model} ${input.lane} load deferred: the operator is talking, only the voice model loads on this 8 GB machine`);
}

// ── Live wiring ────────────────────────────────────────────────────────────────────────────────────────

export interface VoiceWindowLoadDeps {
  enabled: () => boolean;
  inVoiceTurn: () => boolean;
  voiceWindowOpen: () => boolean;
  /** When the voice window closes (ms epoch), 0 when unknown — only paces a bounded wait. */
  voiceWindowClosesAt: () => number;
  floorTier: () => boolean;
  pressure: () => boolean;
  pinnedModels: () => string[];
}

const LIVE_DEPS: () => VoiceWindowLoadDeps = () => ({
  enabled: () => !/^(?:0|false|off|no)$/i.test(String(process.env.SOLOMON_VOICE_WINDOW_LOAD_GATE ?? '').trim()),
  inVoiceTurn: () => inVoiceTurnScope(),
  voiceWindowOpen: () => voiceWindowOpen(),
  voiceWindowClosesAt: () => voiceWindowClosesAt(),
  floorTier: () => isFloorTierHost(),
  pressure: () => heavyJobsDeferred(),
  pinnedModels: () => pinnedFastTierModels(),
});

let _testDeps: Partial<VoiceWindowLoadDeps> | null = null;
/** TEST ONLY: inject readers (floor tier, pressure, voice window). Null restores live. */
export function __setVoiceWindowLoadGateDepsForTests(partial: Partial<VoiceWindowLoadDeps> | null): void { _testDeps = partial; }

const _recent: Array<VoiceWindowLoadDecision & { caller: string; at: number }> = [];
/** The most recent DEFERRALS (newest last, max 20) — for diagnostics and tests. */
export function recentVoiceWindowLoadDeferrals(): Array<VoiceWindowLoadDecision & { caller: string; at: number }> { return [..._recent]; }

// ── Deferral LOG dedupe ─────────────────────────────────────────────────────────────────────────────
// Every deferral is still RECORDED above (diagnostics keep the full truth), but the LOG LINE is
// deduped per (model, lane, caller, reason) over a window. 2026-10-28, second occurrence: one
// palace fold fanned out into 13 knowledge-embedding calls in a single millisecond and the gate
// printed the identical PRESSURE_SHED line 13 times — and again on every later retry — until the
// log was noise around the one fact that mattered. Identical deferrals inside the window are
// counted, not printed; the next printed line for the key carries the suppressed count, so the
// log keeps the fact AND its scale without the flood. No polling loop is created or fed by this:
// the wait itself lives in awaitVoiceWindowLoadClearance, which only ever asks the gate once.
const DEFER_LOG_WINDOW_MS = 30_000;
const _deferLog = new Map<string, { lastLoggedAt: number; suppressed: number }>();
const _deferLogTotals = { logged: 0, suppressed: 0 };

function logDeferral(decision: VoiceWindowLoadDecision, caller: string): void {
  const key = `${decision.model}|${decision.lane}|${caller}|${decision.reason}`;
  const now = Date.now();
  const prior = _deferLog.get(key);
  if (prior && now - prior.lastLoggedAt < DEFER_LOG_WINDOW_MS) {
    prior.suppressed += 1;
    _deferLogTotals.suppressed += 1;
    return;
  }
  const suppressed = prior?.suppressed ?? 0;
  _deferLog.set(key, { lastLoggedAt: now, suppressed: 0 });
  _deferLogTotals.logged += 1;
  try {
    logger.info('voice-window-load-gate', decision.detail, {
      model: decision.model, lane: decision.lane, caller, reason: decision.reason,
      ...(suppressed > 0 ? { suppressedSinceLastLog: suppressed } : {}),
    });
  } catch { /* a log line never breaks a load decision */ }
}

/** TEST ONLY: deferral log-line accounting (records in _recent are never deduped). */
export function __deferralLogStatsForTests(): { logged: number; suppressed: number } { return { ..._deferLogTotals }; }

/** TEST ONLY. */
export function __resetVoiceWindowLoadGate(): void {
  _recent.length = 0; _testDeps = null;
  _deferLog.clear(); _deferLogTotals.logged = 0; _deferLogTotals.suppressed = 0;
}

const deps = (): VoiceWindowLoadDeps => ({ ...LIVE_DEPS(), ...(_testDeps ?? {}) });

/** The live decision for one load. An unreadable signal reads as "no reason to defer" — never toward a hold. */
function decideLive(model: string, lane: VoiceWindowLoadLane): VoiceWindowLoadDecision {
  const d = deps();
  const read = <T>(fn: () => T, fallback: T): T => { try { return fn(); } catch { return fallback; } };
  return decideVoiceWindowLoad({
    model, lane,
    enabled: read(d.enabled, true),
    inVoiceTurn: read(d.inVoiceTurn, false),
    voiceWindowOpen: read(d.voiceWindowOpen, false),
    floorTier: read(d.floorTier, false),
    pressure: read(d.pressure, false),
    pinnedModels: read(d.pinnedModels, [] as string[]),
  });
}

/** Ask the gate for one load. Logs and records a deferral. Never throws. */
export function gateVoiceWindowLoad(model: string, opts: { lane: VoiceWindowLoadLane; caller: string }): VoiceWindowLoadDecision {
  const decision = decideLive(model, opts.lane);
  if (decision.defer) {
    _recent.push({ ...decision, caller: opts.caller, at: Date.now() });
    if (_recent.length > 20) _recent.shift();
    logDeferral(decision, opts.caller);
  }
  return decision;
}

export class VoiceWindowLoadDeferredError extends Error {
  readonly code = 'VOICE_WINDOW_LOAD_DEFERRED';
  readonly retryable = true;
  constructor(readonly decision: VoiceWindowLoadDecision, readonly waitedMs: number) {
    super(`${decision.detail}. Retry once the conversation pauses${decision.reason === 'PRESSURE_SHED' ? ' and memory pressure clears' : ''}.`);
    this.name = 'VoiceWindowLoadDeferredError';
  }
}

/** Default bound on a batch caller's wait: one voice window (90 s) plus a margin. */
export const DEFAULT_VOICE_WINDOW_WAIT_MS = 120_000;

/**
 * Bounded wait until the gate admits this load. Returns at once when it already does (the normal case — no
 * voice, no pressure — so a caller is unaffected). Polls every pollMs, never longer than maxWaitMs; an abort
 * signal ends the wait early. The deferral is logged once at the start of the wait, not on every poll.
 */
export async function awaitVoiceWindowLoadClearance(
  model: string,
  opts: { lane: VoiceWindowLoadLane; caller: string; maxWaitMs?: number; pollMs?: number; signal?: AbortSignal },
): Promise<{ cleared: boolean; waitedMs: number; decision: VoiceWindowLoadDecision }> {
  const started = Date.now();
  let decision = gateVoiceWindowLoad(model, opts);
  const maxWaitMs = Math.max(0, opts.maxWaitMs ?? DEFAULT_VOICE_WINDOW_WAIT_MS);
  const pollMs = Math.max(10, opts.pollMs ?? 1_000);
  while (decision.defer && Date.now() - started < maxWaitMs && !opts.signal?.aborted) {
    // Sleep to the window's close when that comes first, so a closing window is seen promptly.
    let closesIn = pollMs;
    if (decision.reason === 'VOICE_WINDOW') { try { closesIn = deps().voiceWindowClosesAt() - Date.now(); } catch { closesIn = pollMs; } }
    const step = Math.max(10, Math.min(pollMs, closesIn > 0 ? closesIn + 5 : pollMs, maxWaitMs - (Date.now() - started)));
    await new Promise<void>((resolve) => setTimeout(resolve, step));
    decision = decideLive(model, opts.lane);
  }
  return { cleared: !decision.defer, waitedMs: Date.now() - started, decision };
}

/** awaitVoiceWindowLoadClearance that throws a retryable VoiceWindowLoadDeferredError when it does not clear. */
export async function requireVoiceWindowLoadClearance(
  model: string,
  opts: { lane: VoiceWindowLoadLane; caller: string; maxWaitMs?: number; pollMs?: number; signal?: AbortSignal },
): Promise<void> {
  const result = await awaitVoiceWindowLoadClearance(model, opts);
  if (!result.cleared) throw new VoiceWindowLoadDeferredError(result.decision, result.waitedMs);
}
