import { Router } from 'express';
import { captureLocalAsrTranscript, resolveVoiceAdapterStatus } from '../runtime/voice-adapter-runtime.js';

export const voiceRouter = Router();

voiceRouter.get('/status', (_req, res) => {
  res.json({
    ok: true,
    data: resolveVoiceAdapterStatus(),
  });
});

voiceRouter.post('/local-asr/transcribe', async (req, res) => {
  try {
    const result = await captureLocalAsrTranscript({
      wakePhrase: typeof req.body?.wakePhrase === 'string' ? req.body.wakePhrase : undefined,
      activation: req.body?.activation === 'wake' ? 'wake' : 'manual',
      tenantId: typeof req.body?.tenantId === 'string' ? req.body.tenantId : undefined,
      userId: typeof req.body?.userId === 'string' ? req.body.userId : undefined,
    });
    res.json({ ok: true, data: result });
  } catch (error) {
    res.status(503).json({
      ok: false,
      error: 'LOCAL_ASR_UNAVAILABLE',
      message: error instanceof Error ? error.message : 'Local ASR voice bridge unavailable.',
      data: resolveVoiceAdapterStatus(error instanceof Error ? error.message : String(error)),
    });
  }
});
