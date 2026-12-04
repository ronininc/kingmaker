// /api/research-source — where web research looks first (research-source-mode.ts).
//
//   GET  /settings  the tenant's mode (browser-first | api-first | api-only), where it came from (env / stored /
//                   default), the Chrome lane's live state, and the search engine Chrome uses.
//   POST /settings  {mode} — operator_typed ONLY (requireOperatorTyped: the desktop nonce or a real bearer
//                   session; never voice, never a local script). Ledgered. Storage failure → 503, nothing changed.
// Tenant: requireBoundTenantIdFromRequest (the local owner is the 'primary' guest tenant).
import { Router, type Request, type Response } from 'express';
import { requireBoundTenantIdFromRequest, sendTenantAccessDenied } from '../runtime/tenant-context.js';
import { LOCAL_PRIMARY_TENANT } from '../runtime/tenant-constants.js';
import { requireOperatorTyped } from '../runtime/control-surface/contracts.js';
import { RESEARCH_SOURCE_MODES, getResearchSourceSettings, isResearchSourceMode, setResearchSourceMode } from '../runtime/research-source-mode.js';
import { browserWebStatus } from '../runtime/browser-web-bridge.js';
import { browserSearchEngine } from '../intelligence/browser-search.js';

export const researchSourceRouter = Router();

function tenantOf(req: Request, res: Response): string | null {
  try { return requireBoundTenantIdFromRequest(req, res, { includeBody: true, includeQuery: true, guestTenantId: LOCAL_PRIMARY_TENANT }); }
  catch (error) { if (!sendTenantAccessDenied(res, error)) res.status(403).json({ ok: false, error: 'TENANT_ACCESS_DENIED' }); return null; }
}
function userOf(res: Response): string {
  return String((res.locals as { authSession?: { account?: { id?: string } } }).authSession?.account?.id ?? 'local-owner');
}
const view = (tenantId: string) => ({
  ...getResearchSourceSettings(tenantId),
  modes: RESEARCH_SOURCE_MODES,
  chrome: browserWebStatus(tenantId),
  searchEngine: browserSearchEngine().id,
});

researchSourceRouter.get('/settings', (req, res) => {
  const tenantId = tenantOf(req, res);
  if (!tenantId) return;
  res.json({ ok: true, data: view(tenantId) });
});

researchSourceRouter.post('/settings', (req, res) => {
  const tenantId = tenantOf(req, res);
  if (!tenantId) return;
  const userId = userOf(res);
  const gate = requireOperatorTyped(req, { tenantId, userId });
  if (!gate.ok) return res.status(gate.status).json({ ok: false, error: gate.error });
  const mode = (req.body ?? {}).mode;
  if (!isResearchSourceMode(mode)) return res.status(400).json({ ok: false, error: 'invalid_mode', reason: `mode must be one of ${RESEARCH_SOURCE_MODES.join(', ')}.` });
  try { setResearchSourceMode(tenantId, mode, gate.principal.userId || userId); }
  catch { return res.status(503).json({ ok: false, error: 'settings_unavailable', reason: 'The setting could not be recorded, so nothing changed.' }); }
  return res.json({ ok: true, data: view(tenantId) });
});
