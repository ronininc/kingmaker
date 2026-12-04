import { Router, type Request, type Response } from 'express';
import { resolveVoiceEngineTierFromHost, type VoiceEngineId } from '../runtime/voice-engine-tier.js';
import { chatterboxEngineAvailable } from '../runtime/voice-synthesis.js';

// GET /api/voice-tier — the capability-gated voice-engine decision for THIS host.
// Optional signals let a caller declare which human engines are installed and
// whether a mesh node can offload, so the answer reflects the real environment.
export const voiceTierRouter = Router();

voiceTierRouter.get('/', (req: Request, res: Response) => {
  try {
    const installedRaw = String(req.query.installed ?? '').trim();
    const installed: Partial<Record<VoiceEngineId, boolean>> = {};
    for (const id of installedRaw.split(',').map((s) => s.trim()).filter(Boolean)) {
      if (id === 'styletts2' || id === 'chatterbox' || id === 'kokoro' || id === 'speechsynthesis') installed[id] = true;
    }
    // Real detection: if this host actually has Chatterbox, it counts as installed
    // (a query hint can force it on, but never fakes it off when truly present).
    if (chatterboxEngineAvailable().ok) installed.chatterbox = true;
    res.json({ ok: true, data: resolveVoiceEngineTierFromHost({ installed }) });
  } catch (error) {
    res.status(400).json({ ok: false, error: error instanceof Error ? error.message : 'VOICE_TIER_FAILED' });
  }
});
