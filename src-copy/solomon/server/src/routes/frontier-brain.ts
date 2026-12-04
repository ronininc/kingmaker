import { Router } from 'express';
import {
  storeClaudeCodeOAuthToken,
  clearClaudeCodeOAuthToken,
  claudeCodeBrainStatus,
} from '../providers/claude-code-runtime.js';
import { frontierEgressConsentStatus } from '../runtime/frontier-egress-consent.js';
import { requireBoundTenantIdFromRequest, sendTenantAccessDenied } from '../runtime/tenant-context.js';
import { LOCAL_PRIMARY_TENANT } from '../runtime/tenant-constants.js';
import { logger } from '../utils/logging.js';
import type { Request, Response } from 'express';

// ── Attach-the-brain seal path (the missing caller for storeClaudeCodeOAuthToken) ─────────────────
// The subscription path the app advertises — "run `claude setup-token`, no paid key" — only becomes
// real when the token the operator gets from that browser login actually reaches Solomon's sealed
// store. That is this router: it seals the operator-provided token so resolveClaudeCodeAuth() then
// returns source:'oauth' and the frontier / immune live-run can reach the brain.
//
// Sensitive by nature (it stores a credential), so index.ts mounts it behind ROOT/OPERATOR auth —
// the sovereign loopback owner is admitted as ROOT, and no remote peer can reach a loopback bind.
// The token is NEVER echoed back in any response, and only its presence (not its value) is reported.
export const frontierBrainRouter = Router();

// The live-run asserts external_llm consent against the 'anthropic' connector (see
// frontier-research-runtime.ts), so the readiness readout reports that same gate.
const LIVE_RUN_CONNECTOR_ID = 'anthropic';

function readiness(tenantId: string) {
  const brain = claudeCodeBrainStatus();
  const consent = frontierEgressConsentStatus({ tenantId, connectorId: LIVE_RUN_CONNECTOR_ID });
  // The live-run needs BOTH a brain and (unless enforcement is off) an approved egress grant.
  const ready = brain.attached && (!consent.enforced || consent.granted);
  return { ok: true as const, ready, brain, consent };
}

// Bind the consent readout to the AUTHENTICATED session's tenant (governed) — matching the sibling
// frontier-research route — instead of a hardcoded tenant fallback reading a req field no middleware
// sets. Returns null (after sending the denial) when a cross-tenant request is refused.
function resolveBoundTenant(req: Request, res: Response): string | null {
  try {
    return requireBoundTenantIdFromRequest(req, res, { includeBody: true, includeQuery: true, guestTenantId: LOCAL_PRIMARY_TENANT });
  } catch (error) {
    if (sendTenantAccessDenied(res, error)) return null;
    throw error;
  }
}

// GET /api/frontier-brain — is a brain attached, by which path, and is egress consent granted?
frontierBrainRouter.get('/', (req, res) => {
  const tenantId = resolveBoundTenant(req, res);
  if (tenantId === null) return;
  return res.json(readiness(tenantId));
});

// POST /api/frontier-brain/attach  { token }
// Seals the operator's `claude setup-token` output into the sealed store. No paid key required.
frontierBrainRouter.post('/attach', (req, res) => {
  const tenantId = resolveBoundTenant(req, res);
  if (tenantId === null) return;
  const token = typeof req.body?.token === 'string' ? req.body.token.trim() : '';
  if (!token) {
    return res.status(400).json({ ok: false, error: 'TOKEN_REQUIRED', detail: 'Provide the token printed by `claude setup-token`.' });
  }
  // Light sanity: a real subscription/API credential is a single opaque token, no whitespace, of
  // meaningful length. We do NOT hard-pin a prefix (Anthropic may rotate the format) — just reject
  // obviously-wrong input (a pasted command, a URL, a truncated fragment) rather than sealing junk.
  if (/\s/.test(token) || token.length < 20) {
    return res.status(400).json({ ok: false, error: 'TOKEN_MALFORMED', detail: 'That does not look like a `claude setup-token` value (expected one opaque token, no spaces).' });
  }
  try {
    storeClaudeCodeOAuthToken(token);
    logger.audit('frontier-brain', 'Claude subscription token attached to Solomon (sealed)'); // NO token value
    return res.json(readiness(tenantId));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logger.warn('frontier-brain', 'attach failed', { message });
    // A sealing-key durability refusal (FAIL_CLOSED) is a governance stop, not a 500.
    const governanceRefusal = /FAIL_CLOSED/.test(message);
    return res.status(governanceRefusal ? 409 : 500).json({ ok: false, error: message });
  }
});

// POST /api/frontier-brain/detach — remove the sealed subscription token (rotation / revoke).
frontierBrainRouter.post('/detach', (req, res) => {
  const tenantId = resolveBoundTenant(req, res);
  if (tenantId === null) return;
  const removed = clearClaudeCodeOAuthToken();
  logger.audit('frontier-brain', removed ? 'Claude subscription token detached' : 'detach requested; no token was attached');
  return res.json({ ...readiness(tenantId), removed });
});
