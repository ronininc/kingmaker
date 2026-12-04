// /api/staff-comms — the CRM's Mia dock asks Solomon to reach a staff member (or the owner) through this Mac.
// Loopback-only (a direct local peer, no relay header) behind ROOT, the same wall as /api/identity; mounted in index.ts.
// The dock posts with no credentials (sovereign local mode), so the control-surface verifier sees it as a
// `local_process` principal: it can PROPOSE, never approve. Approval is the owner's word: a voice/typed owner turn on
// /api/conversation/turn, or POST /decide from the owner console (x-solomon-desktop-nonce → operator_typed).
//
//   POST /request  {kind:'staff_send', recipient:{name, phone?, email?}, task, channels?:('text'|'imessage'|'sms'|'whatsapp'|'email'|'call')[], source?}
//                    → 200 {ok, status:'proposed', id, spoken, proposal}       (nothing sent; Solomon reads `spoken` back to the owner)
//                  {kind:'notify_owner', message, channels?:('text'|'call')[], source?}
//                    → 200 {ok, status:'executed'|'partial'|'failed', spoken, receipts}   (owner's saved number only; any `to` ≠ it → 403)
//   GET  /pending  → {ok, proposals:[{id, recipient, message, textApp, email, call, spoken, origin}]}
//   POST /decide   {id?, answer:'yes'|'no'|'use WhatsApp'|'just email'|'also call her'…} → {ok, status, spoken, proposal, receipts}
//                    403 owner_required unless the caller is the owner (console nonce / authenticated operator).
//   GET  /owner-contact → {ok, owner:{phone,name}|null};  PUT /owner-contact {phone, name?} (owner only)
//   GET  /receipts → {ok, receipts}
import { Router, type Request, type Response } from 'express';
import { isDirectLocalPeer } from '../runtime/local-peer.js';
import { requireBoundTenantIdFromRequest } from '../runtime/tenant-context.js';
import { resolveTurnIdentity } from '../runtime/turn-identity.js';
import { resolveTurnPrincipal } from '../runtime/control-surface/integration/principal.js';
import { canAuthorize } from '../runtime/control-surface/contracts.js';
import {
  StaffCommsError, answerStaffSend, listStaffProposals, notifyOwner, proposeStaffSend, readOwnerContact, recentStaffReceipts, saveOwnerContact,
  type StaffSendProposal,
} from '../runtime/staff-comms.js';
import { logger } from '../utils/logging.js';

export const staffCommsRouter = Router();

staffCommsRouter.use((req: Request, res: Response, next) => {
  if (isDirectLocalPeer(req)) { next(); return; }
  res.status(403).json({ ok: false, error: 'loopback_only', detail: 'staff comms are requested only from this machine' });
});

function who(req: Request, res: Response, text = '') {
  const tenantId = requireBoundTenantIdFromRequest(req, res, { includeQuery: true, guestTenantId: 'primary' });
  const userId = resolveTurnIdentity(req).accountId ?? 'owner';
  return { tenantId, principal: resolveTurnPrincipal({ req, tenantId, userId, mode: 'text', rawUserText: text }) };
}
const view = (p: StaffSendProposal) => ({ id: p.id, recipient: p.recipient, message: p.message, textApp: p.textApp, email: p.email, call: p.call, available_text_apps: p.availableTextApps, spoken: p.spoken, origin: p.origin });
function refuse(res: Response, e: unknown, fallback: string) {
  if (e instanceof StaffCommsError) { res.status(e.status).json({ ok: false, error: e.code, detail: e.message }); return; }
  logger.warn('staff-comms', fallback, { error: e instanceof Error ? e.message : String(e) });
  res.status(500).json({ ok: false, error: fallback });
}

staffCommsRouter.post('/request', async (req: Request, res: Response) => {
  try {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const { tenantId, principal } = who(req, res);
    if (body.kind === 'staff_send') {
      const p = proposeStaffSend({ tenantId, recipient: body.recipient, task: body.task, channels: body.channels, source: body.source, principal });
      logger.info('staff-comms', 'Staff send proposed (awaiting the owner\'s yes)', { id: p.id, source: p.origin.source, textApp: p.textApp, email: p.email, call: p.call });
      res.json({ ok: true, status: 'proposed', id: p.id, spoken: p.spoken, proposal: view(p) });
      return;
    }
    if (body.kind === 'notify_owner') {
      const r = await notifyOwner({ tenantId, message: body.message, channels: body.channels, to: body.to });
      logger.info('staff-comms', 'Owner notify', { status: r.kind, source: typeof body.source === 'string' ? body.source.slice(0, 80) : null, receipts: r.receipts.map((x) => `${x.channel}:${x.ok}`) });
      res.json({ ok: true, status: r.kind, spoken: r.spoken, receipts: r.receipts });
      return;
    }
    res.status(422).json({ ok: false, error: 'unknown_kind', detail: "kind must be 'staff_send' or 'notify_owner'" });
  } catch (e) { refuse(res, e, 'STAFF_COMMS_REQUEST_FAILED'); }
});

staffCommsRouter.get('/pending', (req: Request, res: Response) => {
  try { const { tenantId } = who(req, res); res.json({ ok: true, proposals: listStaffProposals(tenantId).map(view) }); }
  catch (e) { refuse(res, e, 'STAFF_COMMS_PENDING_FAILED'); }
});

staffCommsRouter.post('/decide', async (req: Request, res: Response) => {
  try {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const answer = typeof body.answer === 'string' ? body.answer : '';
    const { tenantId, principal } = who(req, res, answer);
    const r = await answerStaffSend({ tenantId, text: answer, principal, id: typeof body.id === 'string' ? body.id : undefined });
    if (r.kind === 'owner_required') { res.status(403).json({ ok: false, error: 'owner_required', spoken: r.spoken }); return; }
    if (r.kind === 'not_an_answer') { res.status(r.proposal ? 422 : 404).json({ ok: false, error: r.proposal ? 'not_an_answer' : 'no_pending_proposal' }); return; }
    res.json({ ok: true, status: r.kind, spoken: r.spoken, proposal: r.proposal ? view(r.proposal) : null, receipts: r.receipts });
  } catch (e) { refuse(res, e, 'STAFF_COMMS_DECIDE_FAILED'); }
});

staffCommsRouter.get('/owner-contact', (_req: Request, res: Response) => { res.json({ ok: true, owner: readOwnerContact() }); });
staffCommsRouter.put('/owner-contact', (req: Request, res: Response) => {
  try {
    const { principal } = who(req, res);
    if (!canAuthorize(principal)) { res.status(403).json({ ok: false, error: 'owner_required', detail: 'only the owner console can set the owner number' }); return; }
    const body = (req.body ?? {}) as Record<string, unknown>;
    res.json({ ok: true, owner: saveOwnerContact(body.phone, body.name) });
  } catch (e) { refuse(res, e, 'STAFF_COMMS_OWNER_CONTACT_FAILED'); }
});

staffCommsRouter.get('/receipts', (req: Request, res: Response) => {
  try { const { tenantId } = who(req, res); res.json({ ok: true, receipts: recentStaffReceipts(tenantId) }); }
  catch (e) { refuse(res, e, 'STAFF_COMMS_RECEIPTS_FAILED'); }
});
