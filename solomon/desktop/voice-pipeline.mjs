import { readMemoryPressure, assessPressure, assessCriticalPressure } from './voice-make-room.mjs';

// THE VOICE PIPELINE — transcribe → release → think → release → speak → release (owner, 2026-10-06).
//
// "Pipeline, don't parallelize: transcribe → unload → think → unload → speak. Never hold STT + LLM + TTS in RAM at
// once." On the 8 GB M3 the three stages are the resident whisper-server (~210 MB, resident-stt.mjs), the Ollama
// model that answers (the pinned qwen3:0.6b, ~500 MB, server/src/runtime/voice-model-pin.ts) and the resident
// Kokoro Neural Engine server (~350 MB, kokoro-ane-tts.mjs). The orchestrator (packaged-speech-orchestrator.mjs)
// reports three stage boundaries; this module decides, per SOLOMON_VOICE_PIPELINE, which finished stage to let go:
//
//   boundary     the stage just done   what comes next
//   transcribed  STT (whisper)         think (the governed turn on the server)
//   answered     the LLM               speak (Kokoro)
//   spoken       TTS (Kokoro)          listen (the next utterance)
//
//   strict    — release the finished stage at EVERY boundary: exactly the owner's sentence. Every turn then pays
//               every reload: whisper ~1 s once its Metal cache is warm (52 s on a first compile), the voice model
//               ~2.6 s, Kokoro ~2 s — and up to 112 s under swap (measured 2026-09-27 18:18).
//   adaptive  — the DEFAULT. Stages stay warm; only while memory pressure is elevated is the finished stage (the
//               one NOT needed next) released before the next one loads: STT before think, the LLM before speak,
//               TTS before the next listen. Plus the idle releases (whisper and Kokoro after 10 idle minutes).
//   off       — today's behaviour: nothing is released between stages (the idle releases still apply).
//
// THE CONVERSATION HOLD (2026-10-06 evening, measured). Adaptive used to release the LLM at EVERY 'answered'
// boundary under pressure — and on this 8 GB host pressure is the steady state (17-34 % free on every voice turn
// logged), so it unloaded qwen3:0.6b after every answer (voice-debug.log: release_llm pipeline_adaptive:answered,
// then the operator spoke again 2 s later in the hot window and the next turn cold-loaded it: 1.6-1.9 s warm-host,
// 9.8 s under swap, measured with direct /api/generate calls). It also added ~1.1 s before the first spoken word,
// since the answered release is awaited before speak. That contradicts the decision on record (keep the small
// model pinned; the server's memory-pressure reclaim keeps it too). So while the conversation continues — the
// orchestrator reports 'answered' with conversationContinues when a hot window / open session follows — adaptive
// HOLDS the one resident chat model and releases it at the 'idle' boundary (the hot window closed, the operator
// stopped talking) under pressure. Only CRITICAL pressure (assessCriticalPressure: the kernel's own critical state
// or free memory under SOLOMON_MEMORY_CRITICAL_PCT) releases it mid-conversation. STT is still released before
// think and TTS before listen under pressure, so STT + LLM + TTS are still never resident at once. strict is the
// owner's literal sentence and is unchanged (it releases at every boundary).
//
// The pressure signal is the server's memory-pressure guardrail (GET /api/voice-tts/pipeline-state →
// heavyJobsDeferred(): an active pressure episode), not a new one. If the backend cannot be asked in time, the
// desktop's own kernel reading that already gates Kokoro's make-room (voice-make-room.mjs assessPressure) stands
// in; unknown means "not elevated" — adaptive never releases on a guess.
//
// A release NEVER cuts audio or a transcription in flight: each stage's release() refuses while busy (a reply still
// voicing or streaming, a transcription still running) and only ever stops an idle worker; the next use reloads it.
// Every attempted release is logged ('[voice-pipeline]' stage_release) with stage, mode, boundary and reason.
// Fail-soft and bounded: a stage that cannot be released costs at most capMs, never a turn.

export const VOICE_PIPELINE_MODES = Object.freeze(['strict', 'adaptive', 'off']);
export const DEFAULT_VOICE_PIPELINE_MODE = 'adaptive';

/** SOLOMON_VOICE_PIPELINE=strict|adaptive|off; anything else is the default (adaptive). */
export function voicePipelineMode(env = process.env) {
  const v = String(env.SOLOMON_VOICE_PIPELINE ?? '').trim().toLowerCase();
  return VOICE_PIPELINE_MODES.includes(v) ? v : DEFAULT_VOICE_PIPELINE_MODE;
}

/** Which stage each boundary has just finished. 'idle' = the conversation ended (hot window closed): the held LLM. */
export const STAGE_DONE_AT = Object.freeze({ transcribed: 'stt', answered: 'llm', spoken: 'tts', idle: 'llm' });

/**
 * Pure: whether to release the stage a boundary finished, and why.
 * `conversationContinues` (answered only): a hot window / open session follows this answer, so the next utterance
 * needs the same model — adaptive holds it unless pressure is critical.
 * `llmHeld` (idle only): whether an earlier 'answered' kept the model; nothing held → nothing to release.
 */
export function planStageRelease({ mode, boundary, pressure = null, conversationContinues = false, llmHeld = false }) {
  const stage = STAGE_DONE_AT[boundary] || null;
  if (!stage) return { release: null, reason: 'unknown_boundary' };
  if (mode === 'off') return { release: null, reason: 'pipeline_off' };
  if (boundary === 'idle' && !llmHeld) return { release: null, reason: 'nothing_held' };
  if (mode === 'strict') return { release: stage, reason: 'strict_pipeline' };
  if (boundary === 'answered' && conversationContinues) {
    if (pressure?.critical === true) return { release: stage, reason: `critical_pressure:${pressure.criticalWhy || pressure.signal || 'unknown'}` };
    return { release: null, reason: 'held_for_conversation' };
  }
  if (pressure?.elevated === true) return { release: stage, reason: `memory_pressure:${pressure.signal || 'unknown'}` };
  return { release: null, reason: pressure?.known ? 'no_memory_pressure' : 'pressure_unknown' };
}

/**
 * Adaptive mode's pressure reading: the server guardrail first, the desktop's make-room kernel reading second.
 * Never throws. `{ known, elevated, signal, critical, criticalWhy }`. `critical` always comes from the kernel
 * reading (one cheap sysctl): the guardrail only says "elevated", which is this host's steady state.
 */
export async function readPipelinePressure({ backendUrl, fetchImpl = globalThis.fetch, timeoutMs = 400, env = process.env, exec } = {}) {
  let guardrail = null;
  if (backendUrl && typeof fetchImpl === 'function') {
    try {
      const res = await fetchImpl(`${backendUrl}/api/voice-tts/pipeline-state`, { signal: AbortSignal.timeout(timeoutMs) });
      if (res?.ok) {
        const body = await res.json();
        if (typeof body?.data?.pressure === 'boolean') guardrail = body.data.pressure;
      }
    } catch { /* the backend is busy or down: the desktop's own reading stands in */ }
  }
  const reading = await readMemoryPressure({ exec, timeoutMs: Math.max(timeoutMs, 800), kernelLevel: true });
  const crit = assessCriticalPressure(reading, env);
  const critical = { critical: crit.critical, criticalWhy: crit.why };
  if (guardrail !== null) return { known: true, elevated: guardrail, signal: 'guardrail', ...critical };
  if (!reading.ok) return { known: false, elevated: false, signal: 'unknown', critical: false, criticalWhy: 'unknown' };
  const verdict = assessPressure(reading, env);
  return { known: true, elevated: verdict.high, signal: 'desktop_kernel', why: verdict.why, ...critical };
}

const bounded = (promise, ms, onTimeout) => new Promise((resolve) => {
  const t = setTimeout(() => resolve(onTimeout), ms);
  Promise.resolve(promise).then((v) => { clearTimeout(t); resolve(v); }, () => { clearTimeout(t); resolve(onTimeout); });
});

/**
 * @param {object} o
 * @param {'strict'|'adaptive'|'off'} [o.mode]   default: SOLOMON_VOICE_PIPELINE
 * @param {{stt?: {release:Function}, llm?: {release:Function}, tts?: {release:Function}}} o.stages
 *   each release({ reason }) stops its stage if idle and returns { released: boolean | string[], why? }
 * @param {() => Promise<{known:boolean, elevated:boolean, signal:string}>} [o.readPressure] adaptive mode only
 * @param {(tag:string, data:object) => void} [o.log] the voice diagnostic log (main.mjs vlog)
 * @param {number} [o.capMs] bound on one pressure read or one release
 * @param {number} [o.pressureTtlMs] how long one pressure reading stands in for "now"
 */
export function createVoicePipeline({ mode = voicePipelineMode(), stages = {}, readPressure, log, capMs = 3000, pressureTtlMs = 2000, now = Date.now } = {}) {
  const note = (data) => { try { log?.('[voice-pipeline]', data); } catch { /* diagnostics only */ } };
  const resolvedMode = VOICE_PIPELINE_MODES.includes(mode) ? mode : DEFAULT_VOICE_PIPELINE_MODE;
  let cached = null;
  const pressureNow = async () => {
    if (cached && now() - cached.at < pressureTtlMs) return cached.value;
    const unknown = { known: false, elevated: false, signal: 'unknown' };
    const value = typeof readPressure === 'function'
      ? await bounded(Promise.resolve().then(readPressure), capMs, unknown) || unknown
      : unknown;
    cached = { at: now(), value };
    return value;
  };
  note({ event: 'pipeline_mode', mode: resolvedMode });
  // True while an 'answered' boundary kept the LLM resident for the conversation; the 'idle' boundary consumes it.
  let llmHeld = false;
  return {
    get mode() { return resolvedMode; },
    get llmHeld() { return llmHeld; },
    /**
     * The orchestrator reports a boundary; the finished stage is released when the mode says so. Never throws.
     * Resolves { boundary, mode, release: stage|null, reason, released, outcome }.
     * detail.conversationContinues (answered): a hot window / open session follows, so the LLM is held.
     */
    async stageDone(boundary, detail = {}) {
      if (resolvedMode === 'off') return { boundary, mode: resolvedMode, release: null, reason: 'pipeline_off', released: false };
      if (boundary === 'idle' && !llmHeld) return { boundary, mode: resolvedMode, release: null, reason: 'nothing_held', released: false };
      const pressure = resolvedMode === 'adaptive' ? await pressureNow() : null;
      const plan = planStageRelease({ mode: resolvedMode, boundary, pressure, conversationContinues: detail.conversationContinues === true, llmHeld });
      if (boundary === 'answered') llmHeld = !plan.release;
      if (boundary === 'idle') llmHeld = false;
      if (plan.reason === 'held_for_conversation') {
        note({ event: 'stage_held', stage: 'llm', mode: resolvedMode, reason: plan.reason, boundary, ...(pressure ? { pressure: pressure.elevated, critical: pressure.critical === true, signal: pressure.signal } : {}), ...(typeof detail.generation === 'number' ? { generation: detail.generation } : {}) });
      }
      if (!plan.release) return { boundary, mode: resolvedMode, release: null, reason: plan.reason, released: false };
      const stage = stages[plan.release];
      const started = now();
      let outcome;
      if (!stage || typeof stage.release !== 'function') outcome = { released: false, why: 'no_release' };
      else {
        outcome = await bounded(
          Promise.resolve().then(() => stage.release({ reason: `pipeline_${resolvedMode}:${boundary}` })),
          capMs, { released: false, why: 'release_timeout' },
        ) || { released: false, why: 'no_outcome' };
      }
      const released = outcome.released === true || (Array.isArray(outcome.released) && outcome.released.length > 0);
      note({
        event: 'stage_release', stage: plan.release, mode: resolvedMode, reason: plan.reason, boundary, released,
        ...(outcome.why ? { why: outcome.why } : {}),
        ...(Array.isArray(outcome.released) ? { models: outcome.released } : {}),
        ...(pressure ? { pressure: pressure.elevated, signal: pressure.signal } : {}),
        ...(typeof detail.generation === 'number' ? { generation: detail.generation } : {}),
        ms: now() - started,
      });
      return { boundary, mode: resolvedMode, release: plan.release, reason: plan.reason, released, outcome };
    },
  };
}
