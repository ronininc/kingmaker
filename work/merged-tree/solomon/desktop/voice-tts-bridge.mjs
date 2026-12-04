import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ttsReplyDir } from './tts-session-cache.mjs';

// OWNED-COMPUTE VOICE PIN (operator directive): the NVIDIA NIM (cloud) voice token was only ever
// used because higher-grade voice models are too heavy for this 8 GB machine. It is swapped out for
// compute the operator OWNS — voice now runs ONLY on local/owned engines (the Kokoro `base`, or a
// mesh `chatterbox` peer the operator runs), never the NIM cloud path. This is a hard default;
// SOLOMON_VOICE_ALLOW_NIM=1 re-enables the cloud voice if the operator ever re-adds a token.
const VOICE_ALLOW_NIM = process.env.SOLOMON_VOICE_ALLOW_NIM === '1';

// The backend owns provider configuration; the desktop never needs its key.
// A selected NIM voice either produces validated audio or returns a failure.
//
// LOCAL FALLBACK. When /api/voice-tts/configuration fails (backend slow, warming,
// unhealthy) or names an engine this dispatcher does not know, speech falls back to
// the base engine (local: macOS AVSpeech / say, or Kokoro when enabled). Before, it
// returned 'speech_configuration_unavailable', warmAll threw, voiceWarmReady stayed
// false and every wake was rejected — a sick backend silenced the whole voice loop.
// The base engine never leaves the machine, so this fallback cannot reach a cloud
// voice. The engine choice is resolved ONCE per dispatcher (one dispatcher per arm)
// instead of a /configuration + /engines round-trip on every cue — EXCEPT a choice
// forced by a transient failure (configuration or engine probe unreachable while the
// backend warms): that one is kept only TRANSIENT_ENGINE_RETRY_MS, so a later cue
// re-resolves and a now-healthy backend's local profile is used within the same arm.
export const TRANSIENT_ENGINE_RETRY_MS = 5000;
const TRANSIENT_ENGINE_REASONS = new Set(['configuration_unavailable', 'engines_unavailable']);
export function createVoiceEngineDispatcher({ base, backendUrl, log, now = () => Date.now() } = {}) {
  const url = String(backendUrl || `http://127.0.0.1:${process.env.SOLOMON_DESKTOP_PORT || 3001}`).replace(/\/+$/, '');
  const logSafe = (data) => { try { log?.('[voice-tts]', data); } catch { /* diagnostics only */ } };
  let lifetime = new AbortController();
  let disposed = false;
  let profile = null;
  let profileAt = 0;
  let profileJob = null;
  let ack = null;
  let warmJob = null;
  let engineChoice = null; // { engine: 'nim' | 'chatterbox' | 'base', reason } — cached per arm
  let engineChoiceExpiresAt = Infinity; // finite only for a transient-failure choice
  let engineJob = null;
  const failure = (reason) => ({ ok: false, reason });

  async function json(path, body, timeoutMs = 3000, ownerSignal = lifetime.signal) {
    const signal = AbortSignal.any([ownerSignal, AbortSignal.timeout(timeoutMs)]);
    const res = await fetch(`${url}${path}`, {
      method: body ? 'POST' : 'GET', signal,
      ...(body ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}),
    });
    const result = await res.json();
    if (signal.aborted) throw new Error('speech_cancelled');
    return { ok: res.ok, data: result?.data };
  }
  async function configuration() {
    if (disposed) throw new Error('speech_disposed');
    if (profile && Date.now() - profileAt < 15000) return profile;
    if (profileJob) return profileJob;
    const signal = lifetime.signal;
    const job = json('/api/voice-tts/configuration').then(({ ok, data }) => {
      if (!ok || !['nim', 'local'].includes(data?.preferredEngine) || signal.aborted) throw new Error('speech_configuration_unavailable');
      if (profile?.voice !== data.voice || profile?.preferredEngine !== data.preferredEngine) ack = null;
      profile = data; profileAt = Date.now(); return profile;
    });
    profileJob = job;
    try { return await job; } finally { if (profileJob === job) profileJob = null; }
  }
  async function nimAudio(request, ownerSignal = lifetime.signal) {
    if (disposed || ownerSignal.aborted) return failure('speech_cancelled');
    try {
      const { ok, data } = await json('/api/voice-tts/speak', {
        text: String(request.text || ''), engine: 'nim', language: request.lang,
        containsSensitiveData: request.containsSensitiveData === true,
      }, 35000, ownerSignal);
      if (!ok || !data?.ok) return failure(/^nim_[a-z0-9_]+$/.test(data?.reason || '') ? data.reason : 'nim_speech_failed');
      if (data.engine !== 'nim' || !data.audioBase64 || data.audioBase64.length > 17 * 1024 * 1024
        || !Number.isFinite(data.durationMs) || data.durationMs <= 0 || !Number.isFinite(data.sampleRate) || data.sampleRate <= 0) return failure('nim_speech_invalid_audio');
      return { ok: true, data };
    } catch { return failure('nim_speech_transport_failed'); }
  }
  function materialize(data, request) {
    const buf = Buffer.from(data.audioBase64, 'base64');
    if (buf.length < 44 || buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') return failure('speech_invalid_audio');
    // Session-scoped (tts-session-cache.mjs): kept until the app quits, never deleted per reply — the old
    // 120 s per-reply timer could delete a WAV a slow playback had not started yet.
    const dir = ttsReplyDir('voicetts-');
    const wavPath = join(dir, 'cue.wav');
    writeFileSync(wavPath, buf);
    const sampleRate = data.sampleRate || 24000;
    const durationMs = data.durationMs || Math.round((buf.length - 44) / (sampleRate * 2) * 1000);
    logSafe({ engine: data.engine, bytes: buf.length, latencyMs: data.latencyMs, voice: data.voice });
    return { ok: true, wavPath, result: {
      responseId: request.responseId, cueId: request.cueId, sequence: request.sequence,
      sampleRate, channels: 1, durationMs, samples: data.samples || Math.round(sampleRate * durationMs / 1000), rms: data.rms ?? 0.1,
      runtimeVersion: `voice-tts-${data.engine}`, modelDigest: 'voice-tts', wavPath,
      synthesisLatencyMs: data.latencyMs, voice: data.voice,
    } };
  }
  // Resolve which engine speaks for this arm. Never throws: anything short of a valid
  // configuration resolves to the local base engine.
  async function resolveEngine() {
    if (engineChoice && now() < engineChoiceExpiresAt) return engineChoice;
    if (engineJob) return engineJob;
    const signal = lifetime.signal;
    const job = (async () => {
      let selected;
      try { selected = await configuration(); } catch { return { engine: 'base', reason: 'configuration_unavailable' }; }
      if (VOICE_ALLOW_NIM && selected.preferredEngine === 'nim') return { engine: 'nim', reason: 'configured' };
      // The local Chatterbox profile, when this device has it. Device-keyed: no mesh peer ever speaks for it.
      try {
        const engines = await json('/api/voice-tts/engines');
        if (engines.data?.engines?.some(e => e.id === 'chatterbox' && e.available)) return { engine: 'chatterbox', reason: 'local_profile' };
      } catch {
        // The local profile permits its base engine — but an unreachable probe is not evidence
        // that chatterbox is absent, so this choice is retried shortly (transient).
        return { engine: 'base', reason: 'engines_unavailable' };
      }
      return { engine: 'base', reason: selected.preferredEngine === 'nim' ? 'cloud_voice_disabled' : 'local_profile' };
    })();
    engineJob = job;
    try {
      const choice = await job;
      // A cancel/dispose mid-resolution is not evidence about the backend: use base for
      // this call only and resolve again next time.
      if (!signal.aborted && !disposed) {
        engineChoice = choice;
        engineChoiceExpiresAt = TRANSIENT_ENGINE_REASONS.has(choice.reason) ? now() + TRANSIENT_ENGINE_RETRY_MS : Infinity;
        logSafe({ engineChoice: choice.engine, reason: choice.reason, transient: Number.isFinite(engineChoiceExpiresAt) });
      }
      return choice;
    } finally { if (engineJob === job) engineJob = null; }
  }
  async function synthesize(input = {}) {
    const ownerSignal = lifetime.signal;
    const request = input.request || {};
    if (disposed) return failure('speech_cancelled');
    const choice = await resolveEngine();
    if (ownerSignal.aborted || disposed) return failure('speech_cancelled');
    if (choice.engine === 'nim') {
      const audio = await nimAudio(request, ownerSignal);
      return audio.ok ? materialize(audio.data, request) : audio;
    }
    if (choice.engine === 'chatterbox') {
      try {
        const result = await json('/api/voice-tts/speak', { text: request.text, engine: 'chatterbox' }, 35000, ownerSignal);
        if (result.ok && result.data?.ok && result.data.engine === 'chatterbox') return materialize(result.data, request);
      } catch { /* the local profile permits its base engine */ }
    }
    return disposed || ownerSignal.aborted ? failure('speech_cancelled') : base.synthesize(input);
  }
  async function warm() {
    if (warmJob) return warmJob;
    const job = (async () => {
      const ownerSignal = lifetime.signal;
      if (disposed) return failure('speech_cancelled');
      const choice = await resolveEngine();
      if (ownerSignal.aborted || disposed) return failure('speech_cancelled');
      if (choice.engine !== 'nim') return base?.warm ? base.warm() : { ok: true };
      const selected = profile || {};
      if (!selected.configured) return failure('nim_speech_unconfigured');
      if (!ack) {
        const result = await nimAudio({ text: 'Let me check.', lang: 'en-US' }, ownerSignal);
        if (!result.ok) return result;
        ack = result.data;
      }
      return { ok: true, runtime: 'nim-magpie', voice: ack.voice };
    })();
    warmJob = job;
    try { return await job; } finally { if (warmJob === job) warmJob = null; }
  }
  function cancel(...args) {
    lifetime.abort(); lifetime = new AbortController(); profileJob = null; engineJob = null;
    base?.cancel?.(...args);
  }
  return {
    warm, synthesize,
    async acknowledge(input = {}) {
      const ready = await warm();
      if (!ready?.ok) return ready;
      if (VOICE_ALLOW_NIM && profile?.preferredEngine === 'nim' && ack && input.request?.lang !== 'es') return materialize(ack, input.request);
      return synthesize(input);
    },
    cancel,
    dispose() {
      disposed = true; cancel(); base?.dispose?.();
      // Reply WAVs are session-scoped (tts-session-cache.mjs) and removed when the app quits.
      ack = null; engineChoice = null; engineChoiceExpiresAt = Infinity;
    },
  };
}
