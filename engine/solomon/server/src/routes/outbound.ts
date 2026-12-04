// /api/outbound — the owner's side of "autonomous except the send" (slice 2; ROOT only, mounted behind
// authSessionMiddleware + requireRoles(['ROOT']) and, in the desktop runtime, the local-process mutation guard).
//
//   GET   /snapshot           the OutboundSnapshotWire (contracts/outbound-wire.ts). A pure read: it never trips.
//   GET   /events[?view=board] the same snapshot as server-sent events (event: outbound), on connect and on every
//                             change. view=board marks the outreach board open while the stream lives (the voice
//                             grammar's bare "send all" / "drop number 3" need it).
//   POST  /batch/approve      {batchId, manifestHash} → the exact batch on screen is approved. Approval is NOT a
//                             send: the approval says transmitted:false, and nothing here can transmit.
//   POST  /batch/drop         {batchId, itemId, manifestHash} → re-frozen batch (new id, new hash).
//   POST  /events/skip        {eventId} → the CRM event the ingester holds on (the snapshot's dispatch.heldEvent) is
//                             skipped: exactly that id, and only while it is the one held (else 409 EVENT_NOT_HELD).
//                             A ledger DECISION names the event and who skipped it; the cursor moves past that one
//                             event. Guarded like every mutation here (not exempt).
//   POST  /stop               {reason?} → STOPPED. Idempotent, always allowed, exempt from the guard (stopping is
//                             the safe direction).
//   POST  /arm                {readback} → ARMED. Needs a complete config; after a trip, the trip reason read back.
//   GET   /config, PATCH /config   the owner's settings (append-only versions, runtime/outbound/config.ts).
//   POST  /tests              {segmentId, campaignId, hypothesis, testVolume, rules} → a pre-declared segment test.
//
// The tenant is the session's bound tenant (requireBoundTenantIdFromRequest); a body or query tenantId never
// switches it. The actor is the session's account id. Bodies never carry a confirm flag: the hash on screen is
// the confirmation. Errors are {ok:false, error:CODE, message} with the status from mapOutboundError.
import { Router, type Request, type Response } from 'express';
import { getAuthenticatedSession } from '../runtime/account-auth.js';
import { requireBoundTenantIdFromRequest, sendTenantAccessDenied } from '../runtime/tenant-context.js';
import { streamSnapshots } from '../runtime/snapshot-event-stream.js';
import { openBoardPresence } from '../runtime/outbound/board-presence.js';
import { OutboundConfigError, getOutboundConfig, setOutboundConfig } from '../runtime/outbound/config.js';
import { armOutbound, stopOutbound } from '../runtime/outbound/control.js';
import { onOutboundChanged } from '../runtime/outbound/events.js';
import { declareSegmentTest, type KillRule } from '../runtime/outbound/kill-rules.js';
import { skipHeldCrmEvent } from '../runtime/outbound/dispatch-store.js';
import { approveOutreachBatch, dropBatchItem } from '../runtime/outbound/outreach-batch.js';
import { buildOutboundSnapshot, readBatchHeader } from '../runtime/outbound/snapshot.js';
import { headerSafe } from '../runtime/outbound/store.js';
import { logger } from '../utils/logging.js';

export const outboundRouter = Router();

// ── error codes → HTTP status (plan §3.3). Matched as whole words inside the message, because the outbound
//    transaction wraps a throw as "FAIL_CLOSED: …CODE…". First match wins.
const STATUS_BY_CODE: ReadonlyArray<readonly [RegExp, number]> = [
  [/\bTENANT_ACCESS_DENIED\b/, 403],
  [/\bINVALID_BODY\b/, 400],
  [/\bCONFIG_INVALID\b/, 400],
  [/\bDECLARATION_NEEDS_SEGMENT_AND_CAMPAIGN\b/, 400],
  [/\bHYPOTHESIS_REQUIRED\b/, 400],
  [/\bTEST_VOLUME_OUT_OF_RANGE\b/, 400],
  [/\bNO_KILL_RULES\b/, 400],
  [/\bINVALID_KILL_RULE\b/, 400],
  [/\bTEST_VOLUME_BELOW_MIN_SAMPLE\b/, 400],
  [/\b[A-Z][A-Z_]*_REQUIRES_A_NAMED_HUMAN\b/, 400],
  [/\bBATCH_NOT_FOUND\b/, 404],
  [/\bITEM_NOT_FOUND\b/, 404],
  [/\bOUTBOUND_STOPPED\b/, 409],
  [/\bSTOP_CONDITION_TRIPPED\b/, 409],
  [/\bBATCH_NOT_STAGED\b/, 409],
  [/\bBATCH_EXPIRED\b/, 409],
  [/\bBATCH_MANIFEST_MISMATCH\b/, 409],
  [/\bBATCH_EMPTY\b/, 409],
  [/\bDRAFT_ALREADY_BATCHED\b/, 409],
  [/\bARM_READBACK_MISMATCH\b/, 409],
  [/\bOUTBOUND_NOT_CONFIGURED\b/, 409],
  [/\bSEGMENT_NOT_CONFIGURED\b/, 409],
  [/\bDECLARATION_IMMUTABLE\b/, 409],
  [/\bDECLARATION_AFTER_RESULTS\b/, 409],
  [/\bCONFIG_CONFLICT\b/, 409],
  [/\bNOTHING_HELD\b/, 409],
  [/\bEVENT_NOT_HELD\b/, 409],
  [/\bEVENT_HAS_NO_SEQ\b/, 409],
  [/\bCOMPLIANCE_INCOMPLETE\b/, 422],
  [/\bBATCH_CONTAINS_INELIGIBLE\b/, 422],
];

/** The HTTP answer for an outbound error. Anything unrecognised is 500 OUTBOUND_UNAVAILABLE (and logged). */
export function mapOutboundError(error: unknown): { status: number; code: string; message: string; field?: string } {
  const message = error instanceof Error ? error.message : String(error);
  for (const [rx, status] of STATUS_BY_CODE) {
    const hit = rx.exec(message);
    if (!hit) continue;
    const out: { status: number; code: string; message: string; field?: string } = { status, code: hit[0], message };
    if (error instanceof OutboundConfigError) out.field = error.field;
    return out;
  }
  return { status: 500, code: 'OUTBOUND_UNAVAILABLE', message: 'Outbound is unavailable right now.' };
}

function fail(res: Response, error: unknown, where: string): Response | void {
  if (sendTenantAccessDenied(res, error)) return;
  const mapped = mapOutboundError(error);
  if (mapped.status === 500) logger.error('route:outbound', `${where} failed`, { error: error instanceof Error ? error.message : String(error) });
  if (res.headersSent) return;
  return res.status(mapped.status).json({ ok: false, error: mapped.code, message: mapped.message, ...(mapped.field ? { field: mapped.field } : {}) });
}

function actorId(res: Response): string {
  try { return getAuthenticatedSession(res).account.id; } catch { return 'local-owner'; }
}

type Body = Record<string, unknown>;
function bodyOf(req: Request): Body {
  const b = req.body;
  if (b == null) return {};
  if (typeof b !== 'object' || Array.isArray(b)) throw new Error('INVALID_BODY: the body must be a JSON object');
  return b as Body;
}

function requiredId(b: Body, key: string): string {
  const v = b[key];
  if (typeof v !== 'string' || !v.trim() || v.length > 200) throw new Error(`INVALID_BODY: ${key} is required`);
  return v.trim();
}

outboundRouter.get('/snapshot', (req: Request, res: Response) => {
  try {
    const tenantId = requireBoundTenantIdFromRequest(req, res, { includeQuery: true });
    res.json({ ok: true, data: buildOutboundSnapshot(tenantId) });
  } catch (error) { fail(res, error, 'snapshot'); }
});

outboundRouter.get('/events', (req: Request, res: Response) => {
  try {
    const tenantId = requireBoundTenantIdFromRequest(req, res, { includeQuery: true });
    streamSnapshots(res, {
      event: 'outbound',
      snapshot: () => buildOutboundSnapshot(tenantId),
      subscribe: (changed) => onOutboundChanged(tenantId, changed),
    });
    // The board is open exactly as long as its stream is.
    if (req.query.view === 'board') {
      const release = openBoardPresence(tenantId);
      res.on('close', release);
      res.on('finish', release);
      res.on('error', release);
    }
  } catch (error) {
    if (sendTenantAccessDenied(res, error)) return;
    if (!res.headersSent) res.status(500).json({ ok: false, error: 'OUTBOUND_STREAM_FAILED' });
  }
});

outboundRouter.post('/batch/approve', (req: Request, res: Response) => {
  try {
    const tenantId = requireBoundTenantIdFromRequest(req, res, { includeBody: true, includeQuery: true });
    const b = bodyOf(req);
    const approval = approveOutreachBatch({ tenantId, batchId: requiredId(b, 'batchId'), expectedManifestHash: requiredId(b, 'manifestHash'), approvedBy: actorId(res) });
    res.json({ ok: true, data: { approval, snapshot: buildOutboundSnapshot(tenantId) } });
  } catch (error) { fail(res, error, 'approve'); }
});

outboundRouter.post('/batch/drop', (req: Request, res: Response) => {
  try {
    const tenantId = requireBoundTenantIdFromRequest(req, res, { includeBody: true, includeQuery: true });
    const b = bodyOf(req);
    const batchId = requiredId(b, 'batchId');
    const itemId = requiredId(b, 'itemId');
    const manifestHash = requiredId(b, 'manifestHash');
    // The drop acts on the batch the owner is looking at: a hash that is no longer that batch's is refused.
    const header = readBatchHeader(tenantId, batchId);
    if (header && header.manifestHash !== manifestHash) throw new Error('BATCH_MANIFEST_MISMATCH');
    const next = dropBatchItem(tenantId, batchId, itemId, actorId(res));
    res.json({ ok: true, data: { batchId: next.batchId, manifestHash: next.manifestHash, itemCount: next.items.length, snapshot: buildOutboundSnapshot(tenantId) } });
  } catch (error) { fail(res, error, 'drop'); }
});

outboundRouter.post('/events/skip', (req: Request, res: Response) => {
  try {
    const tenantId = requireBoundTenantIdFromRequest(req, res, { includeBody: true, includeQuery: true });
    const eventId = requiredId(bodyOf(req), 'eventId');
    const skipped = skipHeldCrmEvent(tenantId, eventId, actorId(res));
    if (!skipped.ok) {
      throw new Error(skipped.code === 'EVENT_NOT_HELD' ? `EVENT_NOT_HELD: the event held now is ${skipped.heldEventId}, not ${eventId.slice(0, 120)}`
        : skipped.code === 'NOTHING_HELD' ? 'NOTHING_HELD: no CRM event is held' : 'EVENT_HAS_NO_SEQ: the held event carries no seq, so it cannot be skipped exactly');
    }
    res.json({ ok: true, data: { skipped, snapshot: buildOutboundSnapshot(tenantId) } });
  } catch (error) { fail(res, error, 'event skip'); }
});

outboundRouter.post('/stop', (req: Request, res: Response) => {
  try {
    const tenantId = requireBoundTenantIdFromRequest(req, res, { includeBody: true, includeQuery: true });
    const b = bodyOf(req);
    const said = typeof b.reason === 'string' ? headerSafe(b.reason).slice(0, 200) : '';
    const control = stopOutbound(tenantId, actorId(res), said ? `route: ${said}` : 'route: stop');
    res.json({ ok: true, data: { control, snapshot: buildOutboundSnapshot(tenantId) } });
  } catch (error) { fail(res, error, 'stop'); }
});

outboundRouter.post('/arm', (req: Request, res: Response) => {
  try {
    const tenantId = requireBoundTenantIdFromRequest(req, res, { includeBody: true, includeQuery: true });
    const b = bodyOf(req);
    if (b.readback != null && typeof b.readback !== 'string') throw new Error('INVALID_BODY: readback must be text');
    const missing = getOutboundConfig(tenantId).missing;
    if (missing.length) throw new Error(`OUTBOUND_NOT_CONFIGURED: set ${missing.join(', ')} first`);
    const control = armOutbound(tenantId, actorId(res), typeof b.readback === 'string' ? b.readback : '');
    res.json({ ok: true, data: { control, snapshot: buildOutboundSnapshot(tenantId) } });
  } catch (error) { fail(res, error, 'arm'); }
});

outboundRouter.get('/config', (req: Request, res: Response) => {
  try {
    const tenantId = requireBoundTenantIdFromRequest(req, res, { includeQuery: true });
    const { config, version, missing } = getOutboundConfig(tenantId);
    res.json({ ok: true, data: { config, version, missing } });
  } catch (error) { fail(res, error, 'config'); }
});

outboundRouter.patch('/config', (req: Request, res: Response) => {
  try {
    const tenantId = requireBoundTenantIdFromRequest(req, res, { includeBody: true, includeQuery: true });
    const { tenantId: _ignored, expectedVersion, ...patch } = bodyOf(req);
    if (expectedVersion !== undefined && !Number.isInteger(expectedVersion)) throw new Error('INVALID_BODY: expectedVersion must be a whole number');
    const { config, version, missing } = setOutboundConfig(tenantId, actorId(res), patch, expectedVersion === undefined ? {} : { expectedVersion: expectedVersion as number });
    res.json({ ok: true, data: { config, version, missing } });
  } catch (error) { fail(res, error, 'config change'); }
});

outboundRouter.post('/tests', (req: Request, res: Response) => {
  try {
    const tenantId = requireBoundTenantIdFromRequest(req, res, { includeBody: true, includeQuery: true });
    const b = bodyOf(req);
    const segmentId = typeof b.segmentId === 'string' ? b.segmentId.trim() : '';
    const campaignId = typeof b.campaignId === 'string' ? b.campaignId.trim() : '';
    if (!segmentId || !campaignId) throw new Error('DECLARATION_NEEDS_SEGMENT_AND_CAMPAIGN');
    // A test only counts for a segment the daily job will run: it must be in the config.
    const config = getOutboundConfig(tenantId).config;
    if (!config?.segments.some((s) => s.segmentId === segmentId && s.campaignId === campaignId)) throw new Error('SEGMENT_NOT_CONFIGURED');
    const declaration = declareSegmentTest({
      tenantId, segmentId, campaignId, declaredBy: actorId(res),
      hypothesis: typeof b.hypothesis === 'string' ? b.hypothesis : '',
      testVolume: typeof b.testVolume === 'number' ? b.testVolume : NaN,
      rules: Array.isArray(b.rules) ? (b.rules as KillRule[]) : [],
    });
    res.status(201).json({ ok: true, data: { declaration } });
  } catch (error) { fail(res, error, 'test declaration'); }
});
