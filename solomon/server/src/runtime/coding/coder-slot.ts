/**
 * Solomon Local Coding — the CODER EVICTION / MUTEX CONTRACT as one call.
 *
 * On the 8GB floor the local coder (qwen2.5-coder:1.5b) is a
 * Tier-2 HEAVY job. Every agentic caller that drives it in a loop (the repo
 * repair loop, build-to-spec) goes through here so the contract cannot be
 * forgotten per call site:
 *   1. memory-pressure clearance (memory-pressure-guardrail) — never stack a
 *      model load onto a thrashing box; a deferral is a thrown, retryable hold;
 *   2. the whole-box RAM budget + the ONE shared heavy slot (withCoderModelResidency →
 *      admitHeavyJob, kind 'coder-model') — the warm chat model is unloaded and verified
 *      gone before the coder loads, and the coder never co-resides with a render /
 *      diffusion job; a coder that cannot fit is a CoderResidencyHoldError, not a guess;
 *   3. the inference scheduler's BACKGROUND lane — a live voice turn is admitted
 *      ahead of a queued build, so a build never starves the operator's voice;
 *   4. residency truth on release — the provider sends keep_alive '0' (unless the
 *      operator pinned SOLOMON_CODEGEN_KEEP_ALIVE), so the slot is released with
 *      residencyConfirmed:false: the model was freed, not left idle-resident;
 *   5. the voice window (voice-window-load-gate.ts) — a coder load is BATCH work: while
 *      the operator is talking on the 8 GB floor it waits (bounded by the caller's box)
 *      for the conversation to pause instead of evicting the voice model; a wait that
 *      does not clear is a thrown, retryable CoderResidencyHoldError('VOICE_WINDOW').
 */

import { admitHeavyJob, type HeavyAdmission, type HeavyJobRequest } from '../heavy-job-admission.js';
import { acquireHeavySlot } from '../heavy-slot-manager.js';
import { acquireInferenceSlot } from '../inference-scheduler.js';
import { requireHeavyJobClearance } from '../memory-pressure-guardrail.js';
import { withCoderModelResidency, DEFAULT_CODER_MODEL, type CoderResidencyDeps } from '../coder-model-residency.js';
import { adoptedRoleModel } from '../model-trials/role-adoption.js';
import { awaitVoiceWindowLoadClearance, DEFAULT_VOICE_WINDOW_WAIT_MS } from '../voice-window-load-gate.js';
import { getOllamaEndpoint } from '../ollama-local-provider.js';

/** Whether the operator pinned the coder warm (anything but an explicit '0'). */
export function coderKeptResident(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = env.SOLOMON_CODEGEN_KEEP_ALIVE;
  return raw !== undefined && String(raw).trim() !== '' && String(raw).trim() !== '0';
}

/** A coder run the 8GB budget refused (CONFIG_HOLD / REFUSED / CAPACITY_HOLD) — retryable, never a fake result. */
export class CoderResidencyHoldError extends Error {
  constructor(readonly state: string, reason: string) {
    super(`CODER_${state}: ${reason}`);
    this.name = 'CoderResidencyHoldError';
  }
}

/**
 * The background inference lane, with the caller's box and interrupt bounding the WAIT.
 *
 * The inference scheduler (MAX_CONCURRENT_INFERENCES = 1) has no cancellation of its own, so a
 * waiter whose box lapses is DISOWNED rather than dequeued: it keeps its place, and the moment
 * the lane is granted to it it is released again (the next waiter is granted in the same tick).
 * No model call is ever made on a disowned grant. Unbounded (no box, no signal) it is a plain
 * acquire.
 */
async function acquireLaneWithin(deadlineAt: number, signal: AbortSignal | undefined, lapsed: () => CoderResidencyHoldError | null): Promise<() => void> {
  const pending = acquireInferenceSlot('background');
  if (!Number.isFinite(deadlineAt) && !signal) return pending;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  const stop = new Promise<'lapsed'>((resolveStop) => {
    if (Number.isFinite(deadlineAt)) timer = setTimeout(() => resolveStop('lapsed'), Math.max(0, deadlineAt - Date.now()));
    if (signal) {
      onAbort = () => resolveStop('lapsed');
      if (signal.aborted) onAbort();
      else signal.addEventListener('abort', onAbort, { once: true });
    }
  });
  try {
    const winner = await Promise.race([pending.then((release) => ({ release })), stop]);
    if (winner !== 'lapsed') {
      // Granted — but a box/interrupt that lapsed in the same tick still wins: never start late.
      const late = lapsed();
      if (!late) return winner.release;
      winner.release();
      throw late;
    }
  } finally {
    if (timer) clearTimeout(timer);
    if (signal && onAbort) signal.removeEventListener('abort', onAbort);
  }
  void pending.then((release) => release());
  throw lapsed() ?? new CoderResidencyHoldError('CANCELLED', 'the caller\'s time box lapsed while it waited for the inference lane; the model was not called');
}

/**
 * Run one coder inference under clearance → heavy slot → background lane, always releasing.
 *
 * By default the run goes through withCoderModelResidency: the whole-box RAM budget admits it, the
 * warm chat model is unloaded AND verified gone before any coder weights load, and the chat model is
 * re-warmed afterwards. When the operator pinned the coder warm (SOLOMON_CODEGEN_KEEP_ALIVE) the
 * residency swap would undo that pin, so the plain slot path below is kept for that case.
 *
 * Lock order is the system's everywhere: heavy slot first, then the inference lane. On the residency
 * path the lane is taken INSIDE the budget admission — after the heavy slot is held and BEFORE the
 * chat model is evicted — so the swap only happens once the coder can actually run.
 *
 * The caller's time box (`deadlineMs`) and its interrupt (`signal`) bound EVERY wait on either path:
 * the pressure clearance, the heavy-slot / budget admission (which otherwise waits up to the
 * background default of 15 min), and the inference lane (acquireLaneWithin). A box or interrupt that
 * lapses before the coder is reached is a thrown CoderResidencyHoldError('CANCELLED') — `task` never
 * runs, so no model call is made, the heavy slot is given back, and (on the residency path) the chat
 * model is never evicted for a call that cannot happen.
 */
export async function withCoderSlot<T>(owner: string, task: () => Promise<T>, opts: { deadlineMs?: number; signal?: AbortSignal; clearanceWaitMs?: number; residency?: Partial<CoderResidencyDeps> | false; coderModel?: string } = {}): Promise<T> {
  const startedAt = Date.now();
  const deadlineAt = opts.deadlineMs ? startedAt + opts.deadlineMs : Number.POSITIVE_INFINITY;
  const remainingMs = (): number => Math.max(1, deadlineAt - Date.now());
  const lapsed = (stage: string): CoderResidencyHoldError | null => {
    if (opts.signal?.aborted) return new CoderResidencyHoldError('CANCELLED', `the caller interrupted the coder run ${stage}; the model was not called`);
    if (Date.now() >= deadlineAt) return new CoderResidencyHoldError('CANCELLED', `the caller's ${opts.deadlineMs}ms time box lapsed ${stage}; the model was not called`);
    return null;
  };
  const early = lapsed('before it was admitted');
  if (early) throw early;
  await requireHeavyJobClearance(Math.min(opts.clearanceWaitMs ?? 8_000, Number.isFinite(deadlineAt) ? remainingMs() : Number.POSITIVE_INFINITY));
  const afterClearance = lapsed('while it waited for memory-pressure clearance');
  if (afterClearance) throw afterClearance;
  // The voice window: the coder never evicts the voice model while the operator is talking (8 GB floor).
  const coderModel = opts.coderModel ?? process.env.SOLOMON_LOCAL_CODING_MODEL ?? adoptedRoleModel('coder') ?? DEFAULT_CODER_MODEL;
  const voiceWindow = await awaitVoiceWindowLoadClearance(coderModel, {
    lane: 'batch', caller: `coder:${owner}`, signal: opts.signal,
    maxWaitMs: Math.min(DEFAULT_VOICE_WINDOW_WAIT_MS, Number.isFinite(deadlineAt) ? remainingMs() : Number.POSITIVE_INFINITY),
  });
  if (!voiceWindow.cleared) throw new CoderResidencyHoldError('VOICE_WINDOW', `${voiceWindow.decision.detail}; waited ${voiceWindow.waitedMs}ms, the model was not called`);
  const afterVoiceWindow = lapsed('while it waited for the conversation to pause');
  if (afterVoiceWindow) throw afterVoiceWindow;
  const laneLapsed = () => lapsed('while it waited for the inference lane');
  // The last gate before the model: the heavy slot and the inference lane were both waited on, so
  // the box / interrupt is re-checked right before `task` is allowed to start.
  const guardedTask = async (): Promise<T> => {
    const late = lapsed('while it waited for the heavy slot / inference lane');
    if (late) throw late;
    return task();
  };
  if (opts.residency !== false && !coderKeptResident()) {
    // Thread the caller's deadline + interrupt into the budget admission, whichever admit is in use,
    // and take the inference lane inside it: after the heavy slot, before any eviction.
    const baseAdmit = opts.residency?.admit ?? admitHeavyJob;
    const admit = async (req: HeavyJobRequest): Promise<HeavyAdmission> => {
      const admission = await baseAdmit({
        ...req,
        ...(req.waitDeadlineMs === undefined && Number.isFinite(deadlineAt) ? { waitDeadlineMs: remainingMs() } : {}),
        ...(req.signal === undefined && opts.signal ? { signal: opts.signal } : {}),
      });
      if (!admission.admitted) return admission;
      let releaseLane: () => void;
      try {
        releaseLane = await acquireLaneWithin(deadlineAt, opts.signal, laneLapsed);
      } catch (error) {
        admission.release(); // nothing was evicted yet: give the slot straight back
        throw error;
      }
      let released = false;
      return {
        ...admission,
        release: () => {
          if (released) return;
          released = true;
          releaseLane();
          admission.release();
        },
      };
    };
    const outcome = await withCoderModelResidency(() => guardedTask(), {
      lane: 'background',
      owner: `coder:${owner}`,
      ...(opts.coderModel ? { coderModel: opts.coderModel } : {}),
      deps: { ...(opts.residency ? opts.residency : {}), admit },
    });
    if (outcome.state !== 'READY') throw new CoderResidencyHoldError(outcome.state, outcome.reason);
    return outcome.result;
  }
  const release = await acquireHeavySlot('ollama-model', {
    owner: `coder:${owner}`,
    ...(Number.isFinite(deadlineAt) ? { deadlineMs: remainingMs() } : {}),
    ...(opts.signal ? { signal: opts.signal } : {}),
  });
  let succeeded = false;
  try {
    const releaseLane = await acquireLaneWithin(deadlineAt, opts.signal, laneLapsed);
    try {
      const value = await guardedTask();
      succeeded = true;
      return value;
    } finally {
      releaseLane();
    }
  } finally {
    release({ residencyConfirmed: succeeded && coderKeptResident() });
  }
}

function loopbackNormalizedOrigin(raw: string): string | null {
  try {
    const url = new URL(raw);
    const host = ['localhost', '127.0.0.1', '[::1]', '::1'].includes(url.hostname) ? 'loopback' : url.hostname;
    const port = url.port || (url.protocol === 'https:' ? '443' : '80');
    return `${url.protocol}//${host}:${port}`;
  } catch {
    return null;
  }
}

/**
 * Which half of the residency contract applies to a coder call. The eviction swap runs against the
 * Ollama server that holds the warm chat model (SOLOMON_OLLAMA_ENDPOINT): a coder served by THAT
 * server gets the full swap (chat model out and verified gone, coder in, coder unloaded, chat model
 * restored). A coder served anywhere else — a llama.cpp-compatible server (SOLOMON_LOCAL_CODING_BACKEND
 * =llamacpp, which has no keep_alive / ps API) or a separate local server — has no chat model inside
 * its process to swap, so it runs under the heavy slot + background lane only: still serialized
 * against every other heavy job and still behind a live voice turn, but with no eviction, and the
 * caller reports that honestly instead of claiming the swap happened.
 */
export function coderResidencyRoute(env: NodeJS.ProcessEnv = process.env): { residency: boolean; reason: string } {
  const backend = String(env.SOLOMON_LOCAL_CODING_BACKEND ?? '').trim().toLowerCase().replace(/[^a-z]/g, '');
  if (backend === 'llamacpp') {
    return { residency: false, reason: 'coder served by a llama.cpp-compatible server: heavy slot + background lane held; the Ollama chat-model swap does not apply to that process' };
  }
  const coderUrl = String(env.SOLOMON_LOCAL_CODING_MODEL_URL ?? '').trim() || 'http://localhost:11434';
  const ollamaUrl = String(env.SOLOMON_OLLAMA_ENDPOINT ?? '').trim() || getOllamaEndpoint();
  const same = loopbackNormalizedOrigin(coderUrl) !== null && loopbackNormalizedOrigin(coderUrl) === loopbackNormalizedOrigin(ollamaUrl);
  return same
    ? { residency: true, reason: 'coder served by the chat model\'s Ollama: residency swap (chat model evicted and verified gone before the coder loaded) + heavy slot + background lane' }
    : { residency: false, reason: `coder served by a separate local server (${coderUrl}), not the chat model's Ollama (${ollamaUrl}): heavy slot + background lane held; no chat-model swap applies to that server` };
}
