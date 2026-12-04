import { Router, type Request, type Response } from 'express';
import { getAuthenticatedSession } from '../runtime/account-auth.js';
import { analyzeLocalOsirisMedia, readOsirisReport } from '../runtime/osiris-behavioral-service.js';

export const osirisBehavioralRouter = Router();

osirisBehavioralRouter.post('/analyze', async (req: Request, res: Response) => {
  const session = getAuthenticatedSession(res);
  const body = (req.body ?? {}) as Record<string, any>;
  try {
    const report = await analyzeLocalOsirisMedia({
      tenantId: session.account.defaultTenantId, actorId: session.account.id,
      viewerRole: session.account.role === 'ROOT' ? 'OWNER' : 'REP',
      assignedSubjectIds: Array.isArray(body.assignedSubjectIds) ? body.assignedSubjectIds.map(String) : undefined,
      media: { localPath: String(body.media?.localPath ?? ''), kind: body.media?.kind === 'live-feed' ? 'live-feed' : 'recording', hasAudio: body.media?.hasAudio === true },
      consent: { recordingLawful: body.consent?.recordingLawful === true, noticeGiven: body.consent?.noticeGiven === true,
        participantConsent: body.consent?.participantConsent === true, jurisdiction: String(body.consent?.jurisdiction ?? ''), recordedAt: String(body.consent?.recordedAt ?? '') },
      baselineDepth: typeof body.baselineDepth === 'object' && body.baselineDepth ? body.baselineDepth : {},
    });
    res.setHeader('Cache-Control', 'no-store');
    return res.json({ ok: true, report });
  } catch (error) {
    const code = error instanceof Error ? error.message.split(':', 1)[0] : 'OSIRIS_ANALYSIS_FAILED';
    const status = /CONSENT|LOCAL_MEDIA|REP_SCOPE/.test(code) ? 400 : /INTEGRITY|SCHEMA/.test(code) ? 422 : /UNAVAILABLE/.test(code) ? 503 : 500;
    return res.status(status).json({ ok: false, error: code });
  }
});

osirisBehavioralRouter.get('/sessions/:sessionId', (req: Request, res: Response) => {
  const session = getAuthenticatedSession(res);
  if (session.account.role !== 'ROOT') return res.status(403).json({ ok: false, error: 'OSIRIS_OWNER_ONLY' });
  try {
    const report = readOsirisReport(session.account.defaultTenantId, String(req.params.sessionId));
    if (!report) return res.status(404).json({ ok: false, error: 'OSIRIS_SESSION_NOT_FOUND' });
    res.setHeader('Cache-Control', 'no-store');
    return res.json({ ok: true, report });
  } catch (error) {
    return res.status(422).json({ ok: false, error: error instanceof Error ? error.message : 'OSIRIS_REPORT_INVALID' });
  }
});
