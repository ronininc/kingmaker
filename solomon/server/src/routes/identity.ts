// /api/identity — what he answers to (README Amendment IV: the wake word is identity, not function).
// Loopback-only (a direct local peer: loopback socket, no relay header) behind ROOT; mounted in index.ts.
//
//   GET    /wake-word           {wake_word, own, adopted: {name, source, expires_at} | null, spotter, ...}
//   GET    /wake-word/events    the same, as server-sent events on connect and on every change (event:
//                               identity-wake-word). Desktop main rewrites the spotter's keyword file from it; the
//                               Machine's name tag reads it. Nothing polls.
//   POST   /wake-word           {wake_word, source, user, lease_s} → {ok, wake_word, previous}. Adopts the name as a
//                               lease (renewed by re-POSTing it). previous = the operator's OWN wake word, never an
//                               earlier lease. 422 when the wake model cannot hear the name: he keeps his own.
//   DELETE /wake-word           {source, user} → {ok, wake_word: <own>}. Ends the adoption now.
//   POST   /wake-word/spotter   {name, state: compiled | loaded | failed, reason?, controls?, omitted?} — desktop main's
//                               report of what the wake spotter did with the active name. A failure ends the lease.
//
// The CRM's dock client (e.g. orosolu-crm scripts/mia-dock.mjs) calls POST on its socket's welcome, re-POSTs
// every 5 minutes while docked, and DELETEs when it leaves. A lease that runs out with no renewal reverts on its
// own. None of this changes a permission: the lease is a name, who lent it and when it ends.
import { Router, type Request, type Response } from 'express';
import { isDirectLocalPeer } from '../runtime/local-peer.js';
import { streamSnapshots } from '../runtime/snapshot-event-stream.js';
import { resolveAssistantIdentity, resolveOwnIdentity } from '../runtime/assistant-identity.js';
import {
  IdentityLeaseError, adoptWakeWord, currentAdoption, lastLeaseEnd, onIdentityLeaseChanged, releaseWakeWord,
  reportSpotter, spotterReport, validateLeaseSeconds,
} from '../runtime/identity-lease.js';
import { logger } from '../utils/logging.js';

export const identityRouter = Router();

const iso = (ms: number) => new Date(ms).toISOString();
const text = (value: unknown, max: number) => (typeof value === 'string' ? value.trim().replace(/\s+/g, ' ').slice(0, max) : '');

/** Everything the dock, the desktop and the Machine read: the contract fields plus what the spotter did. */
export function wakeWordView(env: NodeJS.ProcessEnv = process.env) {
  const own = resolveOwnIdentity(env);
  const active = resolveAssistantIdentity(env);
  const adoption = currentAdoption();
  const spotter = spotterReport();
  const end = lastLeaseEnd();
  return {
    ok: true,
    wake_word: active.name,
    wake_phrase: active.wakePhrase,
    own: own.name,
    own_phrase: own.wakePhrase,
    adopted: adoption
      ? { name: adoption.name, source: adoption.source, user: adoption.user, lease_s: adoption.leaseS, adopted_at: iso(adoption.adoptedAt), renewed_at: iso(adoption.renewedAt), expires_at: iso(adoption.expiresAt) }
      : null,
    spotter: spotter ? { name: spotter.name, state: spotter.state, reason: spotter.reason, controls: spotter.controls, omitted: spotter.omitted, at: iso(spotter.at) } : null,
    last_end: end ? { name: end.name, source: end.source, reason: end.reason, at: iso(end.at) } : null,
  };
}

function refuse(res: Response, error: unknown, fallback: string): void {
  if (error instanceof IdentityLeaseError) { res.status(error.status).json({ ok: false, error: error.code, detail: error.message }); return; }
  logger.warn('identity', fallback, { error: error instanceof Error ? error.message : String(error) });
  res.status(500).json({ ok: false, error: fallback });
}

// Loopback-only: the operator's local runtime, called by processes on this Mac. A request that reached the
// loopback port through a tunnel (cloudflared, tailscale serve) carries a relay header and is refused.
identityRouter.use((req: Request, res: Response, next) => {
  if (isDirectLocalPeer(req)) { next(); return; }
  res.status(403).json({ ok: false, error: 'loopback_only', detail: 'the wake word is set only from this machine' });
});

identityRouter.get('/wake-word', (_req: Request, res: Response) => {
  res.json(wakeWordView());
});

identityRouter.get('/wake-word/events', (_req: Request, res: Response) => {
  try {
    streamSnapshots(res, { event: 'identity-wake-word', snapshot: () => wakeWordView(), subscribe: (changed) => onIdentityLeaseChanged(changed) });
  } catch (error) {
    if (!res.headersSent) refuse(res, error, 'IDENTITY_STREAM_FAILED');
  }
});

identityRouter.post('/wake-word', (req: Request, res: Response) => {
  try {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const leaseS = validateLeaseSeconds(body.lease_s);
    const source = text(body.source, 200) || 'unnamed source';
    const user = text(body.user, 80) || 'owner';
    const result = adoptWakeWord({ wakeWord: body.wake_word, source, user, leaseS });
    const own = resolveOwnIdentity();
    logger.info('identity', result.renewed ? 'Wake word lease renewed' : 'Wake word adopted on a lease', {
      name: result.adoption.name, source: result.adoption.source, leaseS, keywordCheck: result.precheck.source,
    });
    res.json({
      ok: true,
      wake_word: result.adoption.name,
      previous: own.name,
      renewed: result.renewed,
      source: result.adoption.source,
      lease_s: result.adoption.leaseS,
      expires_at: iso(result.adoption.expiresAt),
      keyword: {
        checked: result.precheck.checked, vocabulary: result.precheck.source, tokens: result.precheck.tokens,
        controls: result.precheck.controls, omitted: result.precheck.omitted, short: result.precheck.short,
        ...(result.precheck.short ? { warning: `"${result.adoption.name}" is a short keyword: it wakes him reliably inside a sentence ("Hey ${result.adoption.name}, …") and less reliably said alone` } : {}),
      },
    });
  } catch (error) {
    refuse(res, error, 'IDENTITY_ADOPT_FAILED');
  }
});

identityRouter.delete('/wake-word', (req: Request, res: Response) => {
  try {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const ended = releaseWakeWord();
    const own = resolveOwnIdentity();
    if (ended) logger.info('identity', 'Wake word lease ended', { name: ended.name, by: text(body.source, 200) || 'unnamed source' });
    res.json({ ok: true, wake_word: own.name, ended: ended ? ended.name : null });
  } catch (error) {
    refuse(res, error, 'IDENTITY_RELEASE_FAILED');
  }
});

identityRouter.post('/wake-word/spotter', (req: Request, res: Response) => {
  try {
    const report = reportSpotter((req.body ?? {}) as Record<string, unknown>);
    if (report.state === 'failed') logger.warn('identity', 'Wake spotter could not load the name', { name: report.name, reason: report.reason });
    res.json(wakeWordView());
  } catch (error) {
    refuse(res, error, 'IDENTITY_SPOTTER_REPORT_FAILED');
  }
});
