// VOICE TURN RESPONSE DEADLINE — the server answers a spoken turn BEFORE the desktop gives up on it.
//
// Observed 2026-09-27 (voice-debug.log × runtime/data/logs/solomon.log): 21 of 23 `governed_http:0`
// failures were the desktop's own fetch timeout firing — 12 at exactly ~20.0 s (the old cap), 9 at
// ~45.0-45.5 s (SOLOMON_VOICE_TURN_BUDGET_MS default). The server never failed: it kept working and
// finished long after the client had hung up (17:59:45Z turn → answered 18:02:50Z, 183.7 s;
// knowledge-retrieval 98 s, memory-palace-recall 64 s, later route-dispatch 51-57 s). The operator
// heard NOTHING — the orb silently re-armed — for an answer that was on its way.
//
// The desktop tells us how long it will wait (`responseDeadlineMs`, derived from its own budget).
// If the governed turn has not responded by then, this sends a claim-free DEFERRED result the
// desktop speaks ("that is taking longer than I can wait…"), instead of letting the fetch abort.
// Governance is untouched: the real turn keeps running through every rail in the background; only
// its late HTTP response is dropped (and logged with its real duration, as tuning data). Nothing
// the rails did not clear is ever spoken — the deferral line asserts no fact.
//
// Opt-in per request: a caller that does not send `responseDeadlineMs` (the renderer, typed turns,
// tests) is unaffected.
import type { NextFunction, Request, Response } from 'express';
import { logger } from '../utils/logging.js';

export const VOICE_TURN_DEFERRED_LINE =
  'That is taking longer than I can wait on this machine, so I stopped waiting. It is still running in the background — ask me again in a moment.';

const MIN_DEADLINE_MS = 5_000;
const MAX_DEADLINE_MS = 600_000;

/** Resolve the effective deadline: the caller's hint, capped by an operator env override. 0 = disabled. */
export function resolveVoiceTurnResponseDeadlineMs(hint: unknown, envValue = process.env.SOLOMON_VOICE_TURN_RESPONSE_DEADLINE_MS, floorMs = MIN_DEADLINE_MS): number {
  const requested = typeof hint === 'number' && Number.isFinite(hint) ? Math.floor(hint) : 0;
  if (requested <= 0) return 0;
  const env = Number(envValue);
  // An explicit env of 0 is the kill switch.
  if (envValue !== undefined && envValue !== '' && Number.isFinite(env) && env <= 0) return 0;
  const capped = Number.isFinite(env) && env > 0 ? Math.min(requested, env) : requested;
  return Math.max(floorMs, Math.min(MAX_DEADLINE_MS, capped));
}

export function deferredVoiceTurnData(conversationId: string, deadlineMs: number) {
  return {
    conversationId: conversationId || null,
    groundedResponsePacket: null,
    solomonResponse: VOICE_TURN_DEFERRED_LINE,
    spokenResponse: VOICE_TURN_DEFERRED_LINE,
    deferred: true,
    conversationResult: {
      disposition: 'DEFERRED',
      reasonCodes: ['VOICE_TURN_RESPONSE_DEADLINE'],
      deadlineMs,
    },
  };
}

export function voiceTurnResponseDeadline(options: { floorMs?: number } = {}) {
  return (req: Request, res: Response, next: NextFunction) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const deadlineMs = body.mode === 'voice'
      ? resolveVoiceTurnResponseDeadlineMs(body.responseDeadlineMs, process.env.SOLOMON_VOICE_TURN_RESPONSE_DEADLINE_MS, options.floorMs ?? MIN_DEADLINE_MS)
      : 0;
    if (!deadlineMs) return next();
    const startedAt = Date.now();
    const conversationId = typeof body.conversationId === 'string' ? body.conversationId : '';
    let settled = false;
    const originalJson = res.json.bind(res) as Response['json'];
    const timer = setTimeout(() => {
      if (settled || res.headersSent) return;
      settled = true;
      logger.warn('voice-turn-deadline', 'voice turn exceeded the client response deadline — deferred', { deadlineMs, conversationId });
      originalJson({ ok: true, data: deferredVoiceTurnData(conversationId, deadlineMs) });
    }, deadlineMs);
    res.on('close', () => clearTimeout(timer));
    res.json = ((payload: unknown) => {
      if (settled) {
        // The deferral already answered. The governed turn finished anyway — record how long it
        // really took, and drop the second response (headers are already sent).
        logger.warn('voice-turn-deadline', 'deferred voice turn finished after the deadline', {
          ms: Date.now() - startedAt, deadlineMs, conversationId,
          ok: (payload as { ok?: unknown } | null)?.ok === true,
        });
        return res;
      }
      settled = true;
      clearTimeout(timer);
      return originalJson(payload);
    }) as Response['json'];
    return next();
  };
}
