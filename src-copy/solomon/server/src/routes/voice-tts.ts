import { createSystemSpeechRouter } from './system-speech-source.js';
import { Router, type Request, type Response } from 'express';
import { availableSynthEngines, synthesizeLocal, synthesizeSystemAsync, type SynthEngineId, type SynthRequest } from '../runtime/voice-synthesis.js';
import { normalizePersonalitySettings } from '../runtime/personality/solomon-personality.js';
import { personalityToSpeechShaping } from '../runtime/personality/personality-speech-shaping.js';
import { nimSpeechConfiguration, synthesizeNimSpeech } from '../runtime/inference/nim-speech-provider.js';
import { authSessionMiddleware, getAuthenticatedSession, getRequestAuthenticatedSession } from '../runtime/account-auth.js';
import { bindStreamAuthority } from '../runtime/authorized-snapshot-stream.js';
import { heavyJobsDeferred } from '../runtime/memory-pressure-guardrail.js';
import { voiceWindowOpen } from '../runtime/voice-model-pin.js';

// ── The TTS surface. Every node is a synthesis HOST (speaks for itself and, over
// the mesh, for weaker peers), and any node can TRANSPORT synthesis to a stronger
// peer and stream the audio back. Fails closed — never returns audio it didn't
// produce. This is the load-bearing wiring for the Chatterbox + mesh tiers.
export function createVoiceTtsRouter(deps: {
  worker?: Parameters<typeof createSystemSpeechRouter>[0];
  synthesizeSystem?: typeof synthesizeSystemAsync;
} = {}): Router {
  const voiceTtsRouter = Router();
  voiceTtsRouter.use(createSystemSpeechRouter(deps.worker));

  function engineOf(v: unknown): SynthEngineId | undefined {
    return v === 'system' || v === 'chatterbox' || v === 'kokoro' || v === 'nim' ? v : undefined;
  }
  function reqOf(body: Record<string, unknown> | undefined): SynthRequest {
    const req: SynthRequest = {
      text: String(body?.text ?? ''),
      voice: body?.voice ? String(body.voice) : undefined,
      speed: Number(body?.speed) || undefined,
      engine: engineOf(body?.engine),
      language: typeof body?.language === 'string' ? body.language : undefined,
      containsSensitiveData: body?.containsSensitiveData === true,
    };
    // PERSONALITY DRIVES SPOKEN VERBOSITY. When the caller passes its personality
    // settings, derive the spoken-conciseness controls from the slider: a terse
    // profile speaks in a couple of tight sentences, an expansive one is uncapped.
    // Invalid/absent personality normalizes to Professional (tersest) — but only
    // shapes when `personality` was actually provided, so existing callers that
    // omit it keep speaking the full text (behavior unchanged).
    if (body?.personality !== undefined) {
      const shaping = personalityToSpeechShaping(normalizePersonalitySettings(body.personality));
      req.tighten = shaping.tighten;
      req.maxSentences = shaping.maxSentences;
    }
    // Explicit controls (operator/test override, or a mesh peer forwarding an
    // already-shaped request) win over the derived defaults.
    if (typeof body?.tighten === 'boolean') req.tighten = body.tighten;
    if (Number.isFinite(Number(body?.maxSentences))) req.maxSentences = Number(body?.maxSentences);
    return req;
  }

  // Which engines can this node actually synthesize with, right now.

  voiceTtsRouter.get('/configuration', (_req: Request, res: Response) => {
    const nim = nimSpeechConfiguration();
    res.json({ ok: true, data: { preferredEngine: nim.requested ? 'nim' : 'local', configured: nim.available, voice: nim.voice, reason: nim.reason } });
  });
  voiceTtsRouter.get('/engines', (_req: Request, res: Response) => {
    const nim = nimSpeechConfiguration();
    // NIM configuration is not proof of synthesis. Warm-up must obtain real audio.
    res.json({ ok: true, data: { engines: nim.requested
      ? [{ id: 'nim', available: nim.available, readiness: 'CONFIGURED_UNVERIFIED', reason: nim.reason }]
      : availableSynthEngines() } });
  });

  // THE VOICE PIPELINE'S PRESSURE SIGNAL (desktop/voice-pipeline.mjs). In adaptive mode the desktop releases the
  // stage it does not need next only while memory pressure is elevated; it reads that from the memory-pressure
  // guardrail itself (heavyJobsDeferred(): an active pressure episode) rather than inventing a second signal.
  // Two booleans, nothing else: no figures, no models, no tenant data.
  voiceTtsRouter.get('/pipeline-state', (_req: Request, res: Response) => {
    res.json({ ok: true, data: { pressure: heavyJobsDeferred(), voiceWindowOpen: voiceWindowOpen(), signal: 'memory-pressure-guardrail' } });
  });

  // Synthesize on THIS device and return audio (base64 WAV).
  voiceTtsRouter.post('/synthesize', (req: Request, res: Response) => {
    const result = synthesizeLocal(reqOf(req.body));
    res.status(result.ok ? 200 : 422).json({ ok: result.ok, data: result });
  });

  // SPEAK on THIS device. Device-keyed: another device never speaks for this one (the mesh voice
  // offload was removed 2026-09-25 — it also let a caller make this server fetch any peerBaseUrl).
  voiceTtsRouter.post('/speak', authSessionMiddleware, async (req: Request, res: Response) => {
    const authority = bindStreamAuthority(res, getAuthenticatedSession(res).account.defaultTenantId);
    if (!authority) return;
    if (req.body?.engine === 'system') {
      const controller = new AbortController();
      const cancel = () => { if (!res.writableEnded) controller.abort(); };
      res.once('close', cancel);
      try {
        const result = await (deps.synthesizeSystem ?? synthesizeSystemAsync)(reqOf(req.body), controller.signal);
        if (!controller.signal.aborted && authority.authorized() && !res.writableEnded && !res.destroyed) res.status(result.ok ? 200 : 422).json({ ok: result.ok, data: { ...result, via: 'local' } });
      } finally { res.removeListener('close', cancel); }
      return;
    }
    if (req.body?.engine === 'nim' || (!req.body?.engine && nimSpeechConfiguration().requested)) {
      if (getRequestAuthenticatedSession(req)?.account.role !== 'ROOT') {
        res.status(403).json({ ok: false, data: { ok: false, engine: 'nim', reason: 'nim_speech_requires_owner' } });
        return;
      }
      const controller = new AbortController();
      const cancel = () => { if (!res.writableEnded) controller.abort(); };
      res.once('close', cancel);
      try {
        const result = await synthesizeNimSpeech(reqOf(req.body), { signal: controller.signal });
        if (!controller.signal.aborted && authority.authorized() && !res.writableEnded && !res.destroyed) res.status(result.ok ? 200 : 422).json({ ok: result.ok, data: { ...result, via: 'nim' } });
      } finally { res.removeListener('close', cancel); }
      return;
    }
    const result = synthesizeLocal(reqOf(req.body));
    res.status(result.ok ? 200 : 422).json({ ok: result.ok, data: { ...result, via: 'local' } });
  });

  return voiceTtsRouter;
}
export const voiceTtsRouter = createVoiceTtsRouter();
