// /api/feature-watch — the operator's side of the feature watch (ROOT only; mounted behind authSessionMiddleware).
//
//   GET  /                         the snapshot: open asks (≤ 3), queued count, saved-for-later, recent decisions,
//                                  source status, last run
//   GET  /events                   the same snapshot as server-sent events, on connect and on every change
//                                  (event: feature-watch). The card reads this; nothing polls. Each raised ask is
//                                  also sent once as `event: feature-watch-ask` (FeatureWatchAskEvent) with a line
//                                  ready to speak; on connect, raised asks nobody announced yet are replayed.
//   POST /asks/:askId/decision     {decision: approve | decline | later | reopen}. Approve builds the governed
//                                  proposal and enters it into the Kingmaker lifecycle — it never builds,
//                                  installs or activates anything.
//   POST /announced                {askIds} → claims the spoken line for asks not yet announced; returns the
//                                  one line to say (or null), so exactly one window speaks it, once.
//   POST /run                      the owner's explicit "check now" (202; the result arrives as an event).
import { Router, type Request, type Response } from 'express';
import { getAuthenticatedSession } from '../runtime/account-auth.js';
import { requireBoundTenantIdFromRequest, sendTenantAccessDenied } from '../runtime/tenant-context.js';
import { streamSnapshots } from '../runtime/snapshot-event-stream.js';
import {
  FeatureWatchDecisionError,
  announcementLine,
  claimFeatureWatchAnnouncements,
  decideFeatureWatchAsk,
  featureWatchDisabledReason,
  getFeatureWatchSnapshot,
  onFeatureWatchAskRaised,
  onFeatureWatchChanged,
  runFeatureWatch,
  unannouncedAskEvents,
  type FeatureWatchDecision,
} from '../runtime/feature-watch.js';
import { noteAskOffered } from '../runtime/feature-watch-voice.js';
import { logger } from '../utils/logging.js';

export const featureWatchRouter = Router();

/** The SSE event name for one raised ask, ready to speak (FeatureWatchAskEvent, schema 'feature-watch-ask-v1'). */
export const FEATURE_WATCH_ASK_EVENT = 'feature-watch-ask';

const DECISIONS = new Set<FeatureWatchDecision>(['approve', 'decline', 'later', 'reopen']);
const ASK_ID = /^sol_fwa_[a-z0-9]{1,16}_[0-9a-f]{8,32}$/;

function actorId(res: Response): string {
  try { return getAuthenticatedSession(res).account.id; } catch { return 'local-owner'; }
}

featureWatchRouter.get('/', (req: Request, res: Response) => {
  try {
    requireBoundTenantIdFromRequest(req, res, { includeQuery: true });
    res.json({ ok: true, data: getFeatureWatchSnapshot() });
  } catch (error) {
    if (sendTenantAccessDenied(res, error)) return;
    res.status(500).json({ ok: false, error: 'FEATURE_WATCH_UNAVAILABLE' });
  }
});

featureWatchRouter.get('/events', (req: Request, res: Response) => {
  try {
    requireBoundTenantIdFromRequest(req, res, { includeQuery: true });
    streamSnapshots(res, {
      event: 'feature-watch',
      snapshot: () => getFeatureWatchSnapshot(),
      subscribe: (changed) => onFeatureWatchChanged(changed),
      // One `feature-watch-ask` per raised ask, with the line ready to speak (a launcher with no window speaks it).
      // A late connection hears the asks no one has announced yet; POST /announced after speaking stops the replay.
      discrete: {
        initial: () => unannouncedAskEvents().map((data) => {
          noteAskOffered(data.askId);
          return { event: FEATURE_WATCH_ASK_EVENT, data };
        }),
        subscribe: (emit) => onFeatureWatchAskRaised((data) => emit({ event: FEATURE_WATCH_ASK_EVENT, data })),
      },
    });
  } catch (error) {
    if (sendTenantAccessDenied(res, error)) return;
    if (!res.headersSent) res.status(500).json({ ok: false, error: 'FEATURE_WATCH_STREAM_FAILED' });
  }
});

featureWatchRouter.post('/asks/:askId/decision', (req: Request, res: Response) => {
  try {
    const tenantId = requireBoundTenantIdFromRequest(req, res, { includeBody: true, includeQuery: true });
    const askId = String(req.params.askId ?? '');
    const decision = String(req.body?.decision ?? '') as FeatureWatchDecision;
    if (!ASK_ID.test(askId)) return res.status(400).json({ ok: false, error: 'INVALID_ASK' });
    if (!DECISIONS.has(decision)) return res.status(400).json({ ok: false, error: 'INVALID_DECISION', message: 'decision must be approve | decline | later | reopen' });
    const result = decideFeatureWatchAsk({ askId, decision, actorId: actorId(res), tenantId });
    return res.json({ ok: true, data: result });
  } catch (error) {
    if (sendTenantAccessDenied(res, error)) return;
    if (error instanceof FeatureWatchDecisionError) {
      const status = error.code === 'NOT_FOUND' ? 404 : error.code === 'STATE_CONFLICT' ? 409 : error.code === 'INVALID_DECISION' ? 400 : 422;
      return res.status(status).json({ ok: false, error: error.code, message: error.message });
    }
    logger.error('route:feature-watch', 'Decision failed', { error: error instanceof Error ? error.message : String(error) });
    return res.status(500).json({ ok: false, error: 'FEATURE_WATCH_DECISION_FAILED' });
  }
});

featureWatchRouter.post('/announced', (req: Request, res: Response) => {
  try {
    requireBoundTenantIdFromRequest(req, res, { includeBody: true, includeQuery: true });
    const askIds = Array.isArray(req.body?.askIds) ? (req.body.askIds as unknown[]).map(String).filter((id) => ASK_ID.test(id)) : [];
    const claimed = claimFeatureWatchAnnouncements(askIds);
    res.json({ ok: true, data: { claimed: claimed.map((a) => a.askId), line: getFeatureWatchSnapshot().voiceLine ? announcementLine(claimed) : null } });
  } catch (error) {
    if (sendTenantAccessDenied(res, error)) return;
    res.status(500).json({ ok: false, error: 'FEATURE_WATCH_ANNOUNCE_FAILED' });
  }
});

featureWatchRouter.post('/run', (req: Request, res: Response) => {
  try {
    requireBoundTenantIdFromRequest(req, res, { includeBody: true, includeQuery: true });
    const disabled = featureWatchDisabledReason();
    if (disabled) return res.status(409).json({ ok: false, error: 'FEATURE_WATCH_OFF', message: `The feature watch is off (${disabled}).` });
    void runFeatureWatch({ trigger: 'operator' }).catch((error) => {
      logger.warn('route:feature-watch', 'Operator run failed', { error: error instanceof Error ? error.message : String(error) });
    });
    return res.status(202).json({ ok: true, data: { accepted: true } });
  } catch (error) {
    if (sendTenantAccessDenied(res, error)) return;
    return res.status(500).json({ ok: false, error: 'FEATURE_WATCH_RUN_FAILED' });
  }
});
