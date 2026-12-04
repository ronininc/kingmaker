import { Router, type Request, type Response } from 'express';
import { authSessionMiddleware, getAuthenticatedSession } from '../runtime/account-auth.js';
import { bindStreamAuthority, streamAuthorizedSnapshots } from '../runtime/authorized-snapshot-stream.js';
import { systemSpeechWorker, type ResidentSystemSpeech, type SystemSpeechState } from '../runtime/resident-system-tts.js';
import { kokoroEngineAvailable, systemEngineAvailable } from '../runtime/voice-synthesis.js';

/** Device-level readiness only: opening a view does not start or retain a speech process. */
export function createSystemSpeechRouter(worker: () => ResidentSystemSpeech | null = systemSpeechWorker): Router {
  const router = Router();
  router.get('/events', authSessionMiddleware, (_req: Request, res: Response) => {
    const tenantId = getAuthenticatedSession(res).account.defaultTenantId, speech = worker();
    const unavailable: SystemSpeechState = { revision: 0, state: 'unavailable', resident: false, queued: 0, idleAt: null, reason: 'speech_not_installed' };
    streamAuthorizedSnapshots(res, tenantId, { event: 'voice.readiness',
      snapshot: () => ({ tenantId, speech: speech?.snapshot() ?? unavailable }),
      subscribe: changed => speech?.subscribe(changed) ?? (() => {}),
    });
  });
  router.post('/warm', authSessionMiddleware, async (_req: Request, res: Response) => {
    const authority = bindStreamAuthority(res, getAuthenticatedSession(res).account.defaultTenantId);
    if (!authority) return;
    const controller = new AbortController(), cancel = () => { controller.abort(); };
    res.once('close', cancel);
    try {
      const speech = worker();
      // No resident worker: say ready only when this host has a local engine to speak with (macOS `say` per call,
      // or Kokoro). A Linux home base without either used to answer ok:true here and then fail at the first reply.
      const engine = speech ? null : systemEngineAvailable() ? 'system' : kokoroEngineAvailable().ok ? 'kokoro' : null;
      const result = speech ? await speech.warm(controller.signal) : { ok: engine !== null };
      if (!authority.authorized() || res.destroyed || res.writableEnded) return res.end();
      res.setHeader('Cache-Control', 'no-store');
      res.status(result.ok ? 200 : 503).json({
        ok: result.ok, resident: Boolean(speech && result.ok),
        ...(speech ? {} : engine ? { engine } : { reason: 'No local speech engine on this host (no macOS say, no Kokoro venv).' }),
      });
    } finally { res.removeListener('close', cancel); authority.stop(); }
  });
  return router;
}
