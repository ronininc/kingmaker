import { Router, type Request, type Response } from 'express';
import { planCommsTurn, defaultCommsProviders } from '../runtime/comms-turn.js';
import { setCommsAutopilot, autopilotStatus, composeCommsReport, releaseQueuedAcks, proposeAckRelease } from '../runtime/comms-autopilot.js';
import { deviceCommsSendEnabled } from '../runtime/device-comms-send.js';
import { CS_KEYS, getControlService, type ActionBroker, type PrincipalVerifier } from '../runtime/control-surface/contracts.js';
import { principalEnforced } from '../runtime/control-surface/authority/principal-verifier.js';
import { buildStyleProfiles, listStyleProfiles } from '../runtime/style-profile-builder.js';
import { readModifierGroupConfig, proposeReplication, executeReplicationProposal } from '../runtime/clover-replication.js';
import { normalizeDeterministicError } from '../utils/deterministic-errors.js';
import { requireBoundTenantIdFromRequest, sendTenantAccessDenied } from '../runtime/tenant-context.js';

// ── COMMS BRIEFING ROUTE ──────────────────────────────────────────────────────────
// The last-mile mount that makes the morning comms lane reachable. It drives
// planCommsTurn with the REAL providers (defaultCommsProviders): the operator's own
// Gmail INBOUND adapter + CRM contacts. INBOUND-ONLY end to end — this route reads and
// triages; it never sends. A confirmed reply mid-loop surfaces a single-use
// SendAuthorization that a transport would still have to pass back through the send-gate;
// no transport is wired here, so mounting this does not enable sending. With no operator
// Gmail OAuth the inbox provider fails closed and the turn speaks "inbox not connected"
// rather than erroring or fabricating a mailbox.

export const commsRouter = Router();

// ── COMMS AUTOPILOT ([[tss-comms-autopilot-vision]]) ────────────────────────────────
// POST /autopilot {armed} — arm/disarm the inbound watchers (iMessage first). Honest access
// states (AUTH_DENIED names the Full Disk Access fix). GET /autopilot — status.
// GET /report — the "solomon report" check-in: unreported ledger tail per thread + CRM todos +
// channel states, marked delivered on read. Interim acks are drafted, NEVER auto-sent.
commsRouter.post('/autopilot', async (req: Request, res: Response) => {
  try {
    const tenantId = requireBoundTenantIdFromRequest(req, res, { includeBody: true, includeQuery: true, guestTenantId: 'primary' });
    const armed = (req.body ?? {}).armed === true;
    return res.json({ ok: true, data: await setCommsAutopilot(tenantId, armed) });
  } catch (error) {
    if (sendTenantAccessDenied(res, error)) return undefined;
    const normalized = normalizeDeterministicError(error);
    return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
  }
});

commsRouter.get('/autopilot', async (req: Request, res: Response) => {
  try {
    const tenantId = requireBoundTenantIdFromRequest(req, res, { includeQuery: true, guestTenantId: 'primary' });
    return res.json({ ok: true, data: await autopilotStatus(tenantId) });
  } catch (error) {
    if (sendTenantAccessDenied(res, error)) return undefined;
    const normalized = normalizeDeterministicError(error);
    return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
  }
});

function sessionUserId(res: Response): string {
  return String(res.locals?.authSession?.account?.id ?? '').trim();
}

// POST /acks/release — LEGACY one-shot release ({operatorConfirmed:true}). In the enforced (desktop) runtime a
// client-asserted boolean can no longer release real messages: it answers 409 use_release_proposal and the
// caller must use /acks/release-proposal (a broker proposal bound to the exact queue). A headless, unenforced
// server keeps the legacy behaviour, recording the SESSION account as the approver.
commsRouter.post('/acks/release', async (req: Request, res: Response) => {
  try {
    const tenantId = requireBoundTenantIdFromRequest(req, res, { includeBody: true, includeQuery: true, guestTenantId: 'primary' });
    if ((req.body ?? {}).operatorConfirmed !== true) {
      return res.status(409).json({ ok: false, error: 'OPERATOR_CONFIRMATION_REQUIRED', message: 'Releasing acks sends real messages — pass operatorConfirmed:true (the "send the acks" command does).' });
    }
    if (principalEnforced()) {
      // The body tells a client exactly how to fall back to the proposal flow (the app's release button moves to
      // it with the WP8 operator console; until then this 409 is the honest answer, never a silent send).
      return res.status(409).json({
        ok: false, error: 'use_release_proposal',
        message: 'Releasing acks now goes through a proposal bound to the exact queue: POST /api/comms/acks/release-proposal, then confirm it.',
        data: {
          fallback: {
            propose: { method: 'POST', path: '/api/comms/acks/release-proposal', body: { tenantId } },
            confirm: { method: 'POST', path: '/api/control/proposals/:proposalId/confirm', needs: 'operator_typed (the desktop window) or the owner\'s verified spoken yes' },
          },
        },
      });
    }
    return res.json({ ok: true, data: await releaseQueuedAcks(tenantId, { approverUserId: sessionUserId(res) || 'local-session' }) });
  } catch (error) {
    if (sendTenantAccessDenied(res, error)) return undefined;
    const normalized = normalizeDeterministicError(error);
    return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
  }
});

// POST /acks/release-proposal {conversationId?} — read back the queued batch as a MANIFEST ({count, masked
// recipients, manifestHash}) and propose releasing exactly it through the broker (origin 'comms-release';
// YELLOW, RED for 5+ recipients or any group thread). The requester is the REAL principal of this request.
// Nothing is sent here: the confirmed continuation recomputes the manifest and sends only on an exact match.
commsRouter.post('/acks/release-proposal', async (req: Request, res: Response) => {
  try {
    const tenantId = requireBoundTenantIdFromRequest(req, res, { includeBody: true, includeQuery: true, guestTenantId: 'primary' });
    const broker = getControlService<ActionBroker>(CS_KEYS.broker);
    const verifier = getControlService<PrincipalVerifier>(CS_KEYS.principal);
    if (!broker || !verifier) return res.status(503).json({ ok: false, error: 'authority_unavailable', message: 'The control authority is not running, so nothing can be released.' });
    if (!deviceCommsSendEnabled()) {
      return res.status(409).json({ ok: false, error: 'device_send_disabled', message: 'Live sending is switched off (SOLOMON_DEVICE_SEND_ENABLED), so there is nothing to propose.' });
    }
    const userId = sessionUserId(res) || 'local-session';
    const rawConversationId = typeof req.body?.conversationId === 'string' ? req.body.conversationId.trim() : '';
    if (rawConversationId.length > 200) return res.status(400).json({ ok: false, error: 'invalid_conversation_id' });
    const principal = verifier.fromHttpRequest(req, { tenantId, userId });
    const { decision, manifest, reason } = await proposeAckRelease({ tenantId, userId, conversationId: rawConversationId || null, principal, broker });
    const publicManifest = { count: manifest.count, recipients: manifest.recipients, distinctRecipients: manifest.distinctRecipients, groupThreads: manifest.groupThreads, manifestHash: manifest.manifestHash, tier: manifest.tier };
    if (!decision) return res.json({ ok: true, data: { manifest: publicManifest, proposal: null, spoken: reason === 'nothing_queued' ? 'No acks are queued.' : 'The control authority is not running.' } });
    if (decision.kind === 'PROPOSED') return res.status(202).json({ ok: true, data: { manifest: publicManifest, proposal: decision.proposal, spoken: decision.spoken } });
    if (decision.kind === 'NEEDS_OWNER') return res.status(403).json({ ok: false, error: 'needs_owner', data: { manifest: publicManifest, spoken: decision.spoken } });
    return res.status(409).json({ ok: false, error: decision.kind === 'REFUSED' ? decision.reason : 'unexpected_decision', data: { manifest: publicManifest, spoken: 'spoken' in decision ? decision.spoken : '' } });
  } catch (error) {
    if (sendTenantAccessDenied(res, error)) return undefined;
    const normalized = normalizeDeterministicError(error);
    return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
  }
});

// POST /style/rebuild — rebuild the per-contact style profiles from the operator's OWN outbound
// Messages history (deterministic statistics + short fragments; bodies are never stored). Honest
// access states: AUTH_DENIED names the Full Disk Access fix in detail. READ-ONLY against chat.db.
commsRouter.post('/style/rebuild', async (req: Request, res: Response) => {
  try {
    const tenantId = requireBoundTenantIdFromRequest(req, res, { includeBody: true, includeQuery: true, guestTenantId: 'primary' });
    const result = await buildStyleProfiles(tenantId);
    return res.json({ ok: true, data: { ...result, profiles: listStyleProfiles(tenantId, 50) } });
  } catch (error) {
    if (sendTenantAccessDenied(res, error)) return undefined;
    const normalized = normalizeDeterministicError(error);
    return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
  }
});

commsRouter.get('/report', async (req: Request, res: Response) => {
  try {
    const tenantId = requireBoundTenantIdFromRequest(req, res, { includeQuery: true, guestTenantId: 'primary' });
    return res.json({ ok: true, data: await composeCommsReport(tenantId) });
  } catch (error) {
    if (sendTenantAccessDenied(res, error)) return undefined;
    const normalized = normalizeDeterministicError(error);
    return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
  }
});

// ── CLOVER FIX-BY-REPLICATION ────────────────────────────────────────────────────────
// GET /clover/config?account=... — governed READ of one account's modifier-group config
// (session-required; selector drift fails closed with a named detail).
commsRouter.get('/clover/config', async (req: Request, res: Response) => {
  try {
    const tenantId = requireBoundTenantIdFromRequest(req, res, { includeQuery: true, guestTenantId: 'primary' });
    const account = String(req.query.account ?? '').trim();
    if (!account) return res.status(400).json({ ok: false, error: 'ACCOUNT_REQUIRED', message: 'Pass ?account=<portal-session account key> (the store the operator signed in as).' });
    return res.json({ ok: true, data: await readModifierGroupConfig({ tenantId, account, userId: String(req.query.userId ?? 'operator') }) });
  } catch (error) {
    if (sendTenantAccessDenied(res, error)) return undefined;
    const normalized = normalizeDeterministicError(error);
    return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
  }
});

// POST /clover/replicate {flagshipAccount, targetAccount} — read both accounts, diff the
// target against the flagship, and create a proposal through the EXISTING connector-
// orchestration lane. Returns the DIFF + proposal id. NEVER executes: approval goes through
// POST /api/connector-orchestration/proposals/:id/approve, execution through the route below.
commsRouter.post('/clover/replicate', async (req: Request, res: Response) => {
  try {
    const tenantId = requireBoundTenantIdFromRequest(req, res, { includeBody: true, includeQuery: true, guestTenantId: 'primary' });
    const body = (req.body ?? {}) as { flagshipAccount?: unknown; targetAccount?: unknown; userId?: unknown };
    return res.json({ ok: true, data: await proposeReplication({
      tenantId,
      userId: String(body.userId ?? 'operator'),
      flagshipAccount: String(body.flagshipAccount ?? ''),
      targetAccount: String(body.targetAccount ?? ''),
    }) });
  } catch (error) {
    if (sendTenantAccessDenied(res, error)) return undefined;
    const normalized = normalizeDeterministicError(error);
    return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
  }
});

// POST /clover/replicate/:proposalId/execute {operatorConfirmed:true} — drive an APPROVED
// replication proposal through the governed portal (one self-verifying write per change,
// per-change receipts on the comms ledger). Refuses without approval + explicit confirmation.
commsRouter.post('/clover/replicate/:proposalId/execute', async (req: Request, res: Response) => {
  try {
    const tenantId = requireBoundTenantIdFromRequest(req, res, { includeBody: true, includeQuery: true, guestTenantId: 'primary' });
    const result = await executeReplicationProposal({
      tenantId,
      userId: String((req.body ?? {}).userId ?? 'operator'),
      proposalId: String(req.params.proposalId ?? ''),
      operatorConfirmed: (req.body ?? {}).operatorConfirmed === true,
    });
    return res.status(result.status === 'REFUSED' ? 409 : 200).json({ ok: result.status !== 'REFUSED', data: result });
  } catch (error) {
    if (sendTenantAccessDenied(res, error)) return undefined;
    const normalized = normalizeDeterministicError(error);
    return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
  }
});

/**
 * POST /api/comms/briefing
 * Body: { conversationId?: string; transcript?: string }
 *   - transcript defaults to "good morning" (the briefing trigger); pass "next", a
 *     dictated reply, or "yes"/"no" to continue an in-progress loop for this conversation.
 *   - conversationId defaults to a per-tenant id so a single caller keeps loop state.
 */
commsRouter.post('/briefing', async (req: Request, res: Response) => {
  try {
    // Bind to SERVER authority: the briefing reads the OPERATOR'S OWN Gmail inbox + CRM, so the tenant must
    // be the authenticated session's — never a client-supplied id. requireTenantIdFromRequest returned
    // whatever tenant the caller named in the body/query/x-tenant-id header, which let one authenticated
    // operator read ANOTHER tenant's inbox sender/subject summary (and, via "next", message snippets).
    const tenantId = requireBoundTenantIdFromRequest(req, res, { includeBody: true, includeQuery: true, guestTenantId: 'primary' });
    const body = (req.body ?? {}) as { conversationId?: unknown; transcript?: unknown };

    // Bound the caller-supplied id: it becomes a key in the process-wide loop-state map, so an unbounded
    // length lets one caller retain arbitrarily large keys (and one entry per distinct id). A real client
    // uses a short, stable id; anything longer is rejected rather than truncated (truncation could collide).
    const rawConversationId = typeof body.conversationId === 'string' ? body.conversationId.trim() : '';
    const MAX_CONVERSATION_ID = 200;
    if (rawConversationId.length > MAX_CONVERSATION_ID) {
      return res.status(400).json({ ok: false, error: 'invalid_conversation_id', message: `conversationId must be at most ${MAX_CONVERSATION_ID} characters` });
    }
    const conversationId = rawConversationId || `comms-${tenantId}`;
    const transcript = typeof body.transcript === 'string' && body.transcript.trim()
      ? body.transcript.trim()
      : 'good morning';

    const { inboxProvider, contactProvider } = defaultCommsProviders();
    const plan = await planCommsTurn({ conversationId, transcript, tenantId, inboxProvider, contactProvider });

    return res.json({ ok: true, data: plan });
  } catch (error) {
    if (sendTenantAccessDenied(res, error)) return undefined; // cross-tenant read attempt → 403, never served
    const normalized = normalizeDeterministicError(error);
    return res.status(normalized.httpStatus).json({
      ok: false,
      error: normalized.code,
      message: normalized.message,
    });
  }
});
