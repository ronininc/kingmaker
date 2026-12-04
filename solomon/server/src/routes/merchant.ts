import { Router, json, type Request, type Response } from 'express';
import { buildMerchantDashboard } from '../runtime/merchant-dashboard.js';
import { saveMerchantProfile } from '../storage/merchant-profile.js';
import {
  addCustomerToQueue,
  captureCrmCustomer,
  getCrmCoreSnapshot,
  sendCrmMessage,
  updateCrmCustomer,
  updateQueueStatus,
} from '../runtime/crm-core.js';
import { INDUSTRY_PROFILES, getIndustryLabels, normalizeIndustryProfile } from '../runtime/industry-labels.js';
import {
  approveMerchantSetupMaterials,
  buildMerchantSetupAccelerationBootstrap,
  discoverMerchantSetupMaterials,
  skipMerchantSetupAcceleration,
} from '../runtime/merchant-setup-acceleration.js';
import { buildFirstRunStatusForMerchant } from './onboarding.js';
import { supportsCrmCore } from '../runtime/edition-profile.js';
import { normalizeDeterministicError } from '../utils/deterministic-errors.js';
import { requireBoundTenantIdFromRequest, requireTenantIdFromRequest } from '../runtime/tenant-context.js';
import { LOCAL_PRIMARY_TENANT } from '../runtime/tenant-constants.js';
import { buildMerchantTwin, saveMerchantTwin } from '../runtime/merchant-twin.js';
import { acquireCrmWall } from '../runtime/crm-wall-source.js';
import { streamSnapshots } from '../runtime/snapshot-event-stream.js';
import { resolveAuthenticatedSession } from '../storage/auth-accounts.js';
import { onRuntimeStatusChanged } from '../runtime/status-changes.js';
import { sendTenantAccessDenied } from '../runtime/tenant-context.js';
import { composeCrmWall } from '../runtime/crm-wall.js';
import { readCrmWallBasemap, refreshCrmWallBasemap } from '../runtime/crm-wall-basemap.js';
import { buildMapLocationContext } from '../runtime/map-location-service.js';
import { type JourneyState } from '../runtime/geo-location-context.js';
import { setActiveLocationContext, rememberHomeRegion } from '../runtime/active-location-context.js';
import { rememberOsLocation } from '../runtime/device-location.js';
import { resolveTenantCrmConnector, resolveLocalCrmConnector } from '../runtime/crm-connector-local.js';
import { runFulfillmentLoop } from '../runtime/crm-fulfillment-loop.js';
import type { CrmLead, LeadUpsertInput } from '../runtime/crm-connector.js';
import { recordActivity, getWorkforceProductivity, type ActivityKind } from '../runtime/crm-workforce-productivity.js';
import { listAccounts } from '../storage/auth-accounts.js';
import { authSessionMiddleware, requireRoles } from '../runtime/account-auth.js';
import { getAuthenticatedSession } from '../runtime/account-auth.js';
import { invokeServiceAction } from '../runtime/service-action-executor.js';
import { proposeCrmImport, commitCrmImport, rowsFromCsv } from '../runtime/crm-import-lane.js';
import { resolveRoninCrm } from '../runtime/ronin-crm-mcp.js';
import { buildRevenueOperatorPlan, revenueOperatorNotConnected, runtimeEnvPathHint } from '../runtime/revenue-operator.js';

export const merchantRouter = Router();

merchantRouter.use((_req: Request, res: Response, next) => {
  if (!supportsCrmCore()) {
    return res.status(404).json({
      ok: false,
      error: 'FABRICATION_EDITION_CRM_UNAVAILABLE',
      message: 'CRM and merchant surfaces are not available in Fabrication Edition.',
    });
  }
  return next();
});

// THE CRM COMMAND WALL — the idle surface's merchant map + live rail. Read-only, cheap (no
// governed browser reads while composing snapshots), deterministic Cooper states with named reasons.
merchantRouter.get('/crm/wall', authSessionMiddleware, requireRoles(['ROOT', 'OPERATOR', 'CUSTOMER']), (req, res) => {
  try { return res.json({ ok: true, data: composeCrmWall(requireBoundTenantIdFromRequest(req, res, { includeQuery: true })) }); }
  catch (error) { const normalized = normalizeDeterministicError(error); return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message }); }
});

// Full current snapshot on attach/reconnect, then committed changes and recorded expiry boundaries.
merchantRouter.get('/crm/wall/events', authSessionMiddleware, requireRoles(['ROOT', 'OPERATOR', 'CUSTOMER']), async (req, res) => {
  let release = () => {}, stopAuthority = () => {};
  let expiry: ReturnType<typeof setTimeout> | undefined;
  const cleanup = () => { release(); stopAuthority(); if (expiry) clearTimeout(expiry); };
  res.on('close', cleanup); res.on('finish', cleanup); res.on('error', cleanup);
  try {
    const tenantId = requireBoundTenantIdFromRequest(req, res, { includeQuery: true });
    const session = getAuthenticatedSession(res);
    const acquired = acquireCrmWall(tenantId); release = acquired.release;
    const validSession = () => {
      const current = resolveAuthenticatedSession(session.sessionToken);
      return current?.account.defaultTenantId === tenantId && current.account.accountStatus === 'ACTIVE'
        && ['ROOT', 'OPERATOR', 'CUSTOMER'].includes(current.account.role);
    };
    await acquired.source.ready;
    if (res.destroyed || res.writableEnded) { cleanup(); return; }
    if (!validSession()) { cleanup(); return res.status(401).json({ ok: false, error: 'auth_required' }); }
    stopAuthority = onRuntimeStatusChanged(() => { if (!validSession()) res.end(); });
    const scheduleExpiry = () => {
      const remaining = Date.parse(session.expiresAt) - Date.now();
      if (remaining <= 0) { res.end(); return; }
      expiry = setTimeout(scheduleExpiry, Math.min(2_147_483_647, remaining)); expiry.unref?.();
    };
    scheduleExpiry();
    if (res.writableEnded) { cleanup(); return; }
    streamSnapshots(res, { event: 'crm.wall.snapshot',
      snapshot: () => { if (!validSession()) throw new Error('Wall session is no longer authorized.'); return acquired.source.snapshot(); },
      subscribe: (changed) => acquired.source.subscribe(changed, () => res.end()),
    });
  } catch (error) {
    cleanup();
    if (res.headersSent) { res.end(); return; }
    if (sendTenantAccessDenied(res, error)) return;
    return res.status(503).json({ ok: false, error: 'CRM_WALL_UNAVAILABLE' });
  }
});

// REVENUE ENGINE STATUS — the CRM's revenue readiness for the wall rail and the evidence dashboard: engines
// running/stopped, blockers with their fix, approvals waiting per queue, held count, and the steps Solomon
// would propose. Read-only. Owner surfaces only (ROOT/OPERATOR), tenant-bound like /crm/wall. Not connected
// is an explicit state naming the token and the runtime .env it belongs in — never an empty card.
merchantRouter.get('/crm/revenue-readiness', authSessionMiddleware, requireRoles(['ROOT', 'OPERATOR']), async (req, res) => {
  try {
    const tenantId = requireBoundTenantIdFromRequest(req, res, { includeQuery: true });
    const crm = resolveRoninCrm(tenantId);
    if (!crm) {
      return res.json({ ok: true, data: { connected: false, tokenEnv: 'RONIN_CRM_MCP_TOKEN', envPath: runtimeEnvPathHint(), message: revenueOperatorNotConnected() } });
    }
    try {
      const readiness = await crm.revenueReadiness();
      const plan = buildRevenueOperatorPlan(readiness);
      return res.json({ ok: true, data: { connected: true, label: crm.label, readiness, plan: { spoken: plan.spoken, steps: plan.hops.map((h) => h.segment), sendsHold: plan.sendsHold } } });
    } catch (error) {
      return res.status(502).json({ ok: false, error: 'CRM_UNREACHABLE', message: `I couldn't read ${crm.label}: ${error instanceof Error ? error.message : String(error)}` });
    }
  } catch (error) { const normalized = normalizeDeterministicError(error); return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message }); }
});

// THE WALL'S BASEMAP — the committed offline metro OSM asset (baked around the operator's own merchants) (ODbL, attribution in
// metadata). Served from disk, never fetched live on this path; the client caches per mount.
merchantRouter.get('/crm/wall/basemap', authSessionMiddleware, requireRoles(['ROOT', 'OPERATOR', 'CUSTOMER']), (_req, res) => {
  const result = readCrmWallBasemap();
  if (!result.ok) return res.status(result.error === 'BASEMAP_ASSET_MISSING' ? 404 : 500).json({ ok: false, error: result.error, message: result.detail });
  return res.json({ ok: true, data: result.basemap });
});

// REFRESH SEAM — operator-invoked ONLY (no cron, no background downloads): re-fetches the
// three OSM layers through the governed egress lane, rewrites the asset, records refreshedAt.
merchantRouter.post('/crm/wall/basemap/refresh', authSessionMiddleware, requireRoles(['ROOT']), async (_req, res) => {
  try { return res.json({ ok: true, data: await refreshCrmWallBasemap() }); }
  catch (error) { const normalized = normalizeDeterministicError(error); return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message }); }
});

// LOCATION CONTEXT — the map opens around WHERE THE OPERATOR IS, region-agnostic: device
// geolocation (from the body) first, else a coarse IP fix, then the region + its opportunity
// emphasis, real nearby opportunities/POIs (governed OSM), a scout side-quest, and the
// journey×reality level. A live governed read (Overpass/IP), so it is POSTed on demand — never
// on the cheap poll path with the wall itself.
merchantRouter.post('/crm/wall/location-context', authSessionMiddleware, requireRoles(['ROOT', 'OPERATOR', 'CUSTOMER']), json({ limit: '32kb' }), async (req, res) => {
  try {
    const body = (req.body ?? {}) as { geolocation?: { lat: number; lng: number }; journey?: JourneyState; radiusM?: number };
    const geolocation = body.geolocation && Number.isFinite(body.geolocation.lat) && Number.isFinite(body.geolocation.lng)
      ? { lat: Number(body.geolocation.lat), lng: Number(body.geolocation.lng) }
      : null;
    const clientIp = req.ip || req.socket?.remoteAddress || null;
    const result = await buildMapLocationContext({ geolocation, clientIp, journey: body.journey, radiusM: body.radiusM });
    // Persist a COMPACT snapshot so a woken Solomon can ground EVERY task on this place — the map's
    // data must outlive the map UI ([[active-location-context]]). Best-effort: a persist hiccup must
    // never fail the map render.
    try {
      // MUST match the tenant the turn reads under: the turn uses requireBoundTenantIdFromRequest
      // (session defaultTenantId ?? 'primary'). requireTenantIdFromRequest defaulted to 'primary'
      // (no sessionTenantId passed), so a non-'primary' owner tenant never saw its own persisted map.
      const tenantId = requireBoundTenantIdFromRequest(req, res, { includeQuery: true, guestTenantId: 'primary' });
      const ops = result.opportunities ?? [];
      const money = ops.filter((o) => o.kind === 'money');
      const c = result.context;
      setActiveLocationContext({
        tenantId,
        source: c.source,
        lat: c.lat, lng: c.lng,
        region: c.region ? { key: c.region.key, label: c.region.label } : null,
        opportunitySummary: { total: ops.length, money: money.length, recharge: ops.length - money.length, primeNoSite: money.filter((o) => !o.hasWebsite).length },
        topTargets: ops.slice(0, 12).map((o) => ({ name: o.name, category: o.category, vertical: o.vertical, lat: o.lat, lng: o.lng, hasWebsite: o.hasWebsite })),
        // A real geolocated place is what OSIRIS / God's Eye enrich for a grounded render.
        world: { osiris: c.lat != null, godsEye: c.lat != null },
        // The full result — replayed as the map-engine answer in the orb centre, no re-fetch.
        render: result,
      });
      // Remember the region durably: the in-memory snapshot above is TTL-bounded on purpose
      // (a stale FIX must never be served), but a home region is not a fix, and without it a
      // voice turn or the first turn after a restart grounds on nothing.
      if (c.region?.label) rememberHomeRegion({ key: c.region.key, label: c.region.label, lat: c.lat, lng: c.lng });
      // A device geolocation fix the operator ALREADY granted (browser/OS) is the device-home tier 2
      // (device-location.ts) — no new permission prompt, coarsened to ~1 km before it is stored.
      if (c.source === 'geolocation' && c.lat != null && c.lng != null) rememberOsLocation({ label: c.region?.label ?? null, lat: c.lat, lng: c.lng });
    } catch { /* best-effort grounding; the map still renders */ }
    return res.json({ ok: true, data: result });
  } catch (error) { const normalized = normalizeDeterministicError(error); return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message }); }
});

// ── CRM FULFILMENT SPINE (Stage 2) ────────────────────────────────────────────
// The operator's own leads live in the durable local CRM. The map's "Accept target" upserts a lead
// here; the operator files note-reports (the commands); "fulfill" drains the pending notes through
// the governed pipeline. All bound to the caller's own tenant — no header/body can switch tenant.

// The signed-in employee this action is attributed to, for the workforce productivity ledger.
function actorOf(res: Response): { id: string; name: string } | null {
  const acct = (res.locals as { authSession?: { account?: { id?: string; username?: string; email?: string } } })?.authSession?.account;
  if (!acct?.id) return null;
  return { id: acct.id, name: acct.username || acct.email || acct.id };
}
// Record a real unit of CRM work; best-effort — a ledger hiccup must never fail the action itself.
function logWork(res: Response, tenantId: string, kind: ActivityKind, meta?: Record<string, unknown>): void {
  const actor = actorOf(res);
  if (!actor) return;
  try { recordActivity({ tenantId, employeeId: actor.id, employeeName: actor.name, kind, meta }); } catch { /* best-effort */ }
}

// Map "Accept target" → a real lead in the operator's CRM.
merchantRouter.post('/crm/lead', authSessionMiddleware, requireRoles(['ROOT', 'OPERATOR']), json({ limit: '32kb' }), (req, res) => {
  try {
    const tenantId = requireBoundTenantIdFromRequest(req, res, { guestTenantId: LOCAL_PRIMARY_TENANT });
    const b = (req.body ?? {}) as Partial<CrmLead> & { location?: { lat?: number; lng?: number; label?: string } };
    const name = typeof b.name === 'string' ? b.name.trim() : '';
    if (!name) return res.status(400).json({ ok: false, error: 'LEAD_NAME_REQUIRED', message: 'A lead needs a name.' });
    const lead: LeadUpsertInput = {
      ...(typeof b.id === 'string' && b.id.trim() ? { id: b.id.trim() } : {}),
      name,
      business: typeof b.business === 'string' ? b.business.trim() || undefined : undefined,
      phone: typeof b.phone === 'string' ? b.phone.trim() || undefined : undefined,
      email: typeof b.email === 'string' ? b.email.trim() || undefined : undefined,
      domain: typeof b.domain === 'string' ? b.domain.trim() || undefined : undefined,
      location: b.location && (Number.isFinite(b.location.lat) || Number.isFinite(b.location.lng) || b.location.label)
        ? { lat: Number.isFinite(b.location.lat) ? Number(b.location.lat) : undefined, lng: Number.isFinite(b.location.lng) ? Number(b.location.lng) : undefined, label: typeof b.location.label === 'string' ? b.location.label : undefined }
        : undefined,
      accountRef: typeof b.accountRef === 'string' ? b.accountRef.trim() || undefined : undefined,
      source: typeof b.source === 'string' ? b.source.trim() || undefined : 'map',
    };
    const connector = resolveTenantCrmConnector(tenantId);
    return connector.upsertLead(lead).then(({ id }) => {
      logWork(res, tenantId, 'lead_added', { leadId: id });
      return res.json({ ok: true, data: { id, crmId: connector.binding.crmId } });
    });
  } catch (error) { const normalized = normalizeDeterministicError(error); return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message }); }
});

// File a note-report (the command) against a lead.
merchantRouter.post('/crm/lead/:leadId/note', authSessionMiddleware, requireRoles(['ROOT', 'OPERATOR']), json({ limit: '32kb' }), async (req, res) => {
  try {
    const tenantId = requireBoundTenantIdFromRequest(req, res, { guestTenantId: LOCAL_PRIMARY_TENANT });
    const leadId = String(req.params.leadId ?? '').trim();
    const text = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
    if (!leadId) return res.status(400).json({ ok: false, error: 'LEAD_ID_REQUIRED', message: 'A lead id is required.' });
    if (!text) return res.status(400).json({ ok: false, error: 'NOTE_TEXT_REQUIRED', message: 'A note-report needs text — it becomes the command.' });
    const authorLabel = typeof req.body?.authorLabel === 'string' ? req.body.authorLabel.trim() || undefined : undefined;
    const connector = resolveTenantCrmConnector(tenantId);
    const note = await connector.fileNote({ leadId, text, authorLabel, createdAt: new Date().toISOString() });
    logWork(res, tenantId, 'note_filed', { leadId, noteId: note.id });
    return res.json({ ok: true, data: { noteId: note.id, leadId } });
  } catch (error) { const normalized = normalizeDeterministicError(error); return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message }); }
});

// Drain pending note-reports → run each as a governed command.
merchantRouter.post('/crm/fulfill', authSessionMiddleware, requireRoles(['ROOT', 'OPERATOR']), json({ limit: '8kb' }), async (req, res) => {
  try {
    const tenantId = requireBoundTenantIdFromRequest(req, res, { guestTenantId: LOCAL_PRIMARY_TENANT });
    const rawLimit = Number(req.body?.limit);
    const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.floor(rawLimit) : undefined;
    const userId = typeof (res.locals as { authSession?: { account?: { id?: string } } })?.authSession?.account?.id === 'string'
      ? (res.locals as { authSession: { account: { id: string } } }).authSession.account.id
      : 'operator';
    const connector = resolveTenantCrmConnector(tenantId);
    const result = await runFulfillmentLoop({ connector, tenantId, userId, limit });
    for (const p of result.processed) if (p.ok) logWork(res, tenantId, 'note_dispatched', { leadId: p.leadId, noteId: p.noteId });
    return res.json({ ok: true, data: result });
  } catch (error) { const normalized = normalizeDeterministicError(error); return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message }); }
});

// THE MISSION-BREAKDOWN REVIEW SIDEBAR — every accepted lead + its pending-command count + the latest
// outcome Solomon wrote back (dev links/price only on operator-owned CRMs). The operator's own local
// leads; a client's remote CRM surfaces its own review through that CRM.
merchantRouter.get('/crm/leads', authSessionMiddleware, requireRoles(['ROOT', 'OPERATOR']), async (req, res) => {
  try {
    const tenantId = requireBoundTenantIdFromRequest(req, res, { includeQuery: true, guestTenantId: LOCAL_PRIMARY_TENANT });
    const connector = resolveLocalCrmConnector(tenantId);
    const leads = await connector.listLeadsForReview();
    return res.json({ ok: true, data: { crmId: connector.binding.crmId, leads } });
  } catch (error) { const normalized = normalizeDeterministicError(error); return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message }); }
});

// CRM IMPORT — the operator plan's MAP step. Rows (JSON or CSV) → mapped → the attached CRM's own dry
// run = the diff. Writes NOTHING. The returned proposalId is the only way to commit, and only after the
// operator has seen this preview.
merchantRouter.post('/crm/import/propose', authSessionMiddleware, requireRoles(['ROOT', 'OPERATOR']), json({ limit: '4mb' }), async (req, res) => {
  try {
    const tenantId = requireBoundTenantIdFromRequest(req, res, { guestTenantId: LOCAL_PRIMARY_TENANT });
    const session = getAuthenticatedSession(res);
    const fromCsv = typeof req.body?.csv === 'string' ? rowsFromCsv(req.body.csv) : null;
    const rows = fromCsv ? fromCsv.rows : Array.isArray(req.body?.rows) ? req.body.rows : [];
    const headers = fromCsv ? fromCsv.headers : Array.isArray(req.body?.headers) ? req.body.headers.map(String) : undefined;
    const sourceLabel = typeof req.body?.sourceLabel === 'string' && req.body.sourceLabel.trim() ? req.body.sourceLabel.trim().slice(0, 120) : 'the uploaded rows';
    const result = await proposeCrmImport({ tenantId, requestedBy: session.account.id, rows, headers, sourceLabel });
    if (!result.ok) return res.status(result.code === 'NOT_CONNECTED' ? 409 : result.code === 'CRM_ERROR' ? 502 : 400).json({ ok: false, error: result.code, message: result.reason });
    return res.json({ ok: true, data: result.preview });
  } catch (error) { const normalized = normalizeDeterministicError(error); return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message }); }
});

// The operator confirmed the preview: commit exactly those records. Single-use, tenant-bound, ledgered.
merchantRouter.post('/crm/import/commit', authSessionMiddleware, requireRoles(['ROOT', 'OPERATOR']), json({ limit: '8kb' }), async (req, res) => {
  try {
    const tenantId = requireBoundTenantIdFromRequest(req, res, { guestTenantId: LOCAL_PRIMARY_TENANT });
    const session = getAuthenticatedSession(res);
    const proposalId = typeof req.body?.proposalId === 'string' ? req.body.proposalId.trim() : '';
    if (!proposalId) return res.status(400).json({ ok: false, error: 'PROPOSAL_ID_REQUIRED', message: 'Commit needs the proposalId from the preview you confirmed.' });
    const result = await commitCrmImport({ tenantId, approvedBy: session.account.id, proposalId });
    if (!result.ok) return res.status(result.code === 'CRM_ERROR' ? 502 : result.code === 'WRONG_TENANT' ? 403 : 409).json({ ok: false, error: result.code, message: result.reason, ledgerReceipt: result.ledgerReceipt });
    logWork(res, tenantId, 'lead_added', { created: result.created, receipt: result.ledgerReceipt });
    return res.json({ ok: true, data: result });
  } catch (error) { const normalized = normalizeDeterministicError(error); return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message }); }
});

// WORKFORCE PRODUCTIVITY — the admin's real-time "who's working, who's not" dataset for THIS CRM.
// Grounded in real CRM work events (activity-derived, not surveillance). Roster = the tenant's own
// accounts, so an employee who did nothing still surfaces (offline, 0) — the "not working" signal.
merchantRouter.get('/crm/workforce', authSessionMiddleware, requireRoles(['ROOT', 'OPERATOR']), (req, res) => {
  try {
    const tenantId = requireBoundTenantIdFromRequest(req, res, { includeQuery: true, guestTenantId: LOCAL_PRIMARY_TENANT });
    const rawWindow = Number(req.query.windowDays);
    const windowDays = Number.isFinite(rawWindow) && rawWindow > 0 ? Math.min(90, Math.floor(rawWindow)) : 7;
    const roster = listAccounts()
      .filter((a) => a.defaultTenantId === tenantId && a.accountStatus !== 'BANNED')
      .map((a) => ({ employeeId: a.id, employeeName: a.username || a.email || a.id }));
    const data = getWorkforceProductivity(tenantId, { windowDays, roster });
    return res.json({ ok: true, data });
  } catch (error) { const normalized = normalizeDeterministicError(error); return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message }); }
});

merchantRouter.get('/twin', authSessionMiddleware, requireRoles(['ROOT', 'OPERATOR', 'CUSTOMER']), (req, res) => {
  try { return res.json({ ok: true, data: buildMerchantTwin(requireTenantIdFromRequest(req, { includeQuery: true })) }); }
  catch (error) { const normalized = normalizeDeterministicError(error); return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message }); }
});

merchantRouter.put('/twin', authSessionMiddleware, requireRoles(['ROOT', 'OPERATOR']), (req, res) => {
  try { return res.json({ ok: true, data: saveMerchantTwin(requireTenantIdFromRequest(req, { includeBody: true }), req.body ?? {}) }); }
  catch (error) { const normalized = normalizeDeterministicError(error); return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message }); }
});

merchantRouter.get('/bootstrap', async (req: Request, res: Response) => {
  try {
    // The unauthenticated local product surface belongs to the device's primary
    // tenant. Signed-in accounts are instead pinned to their own default tenant;
    // neither caller can select a different partition with headers or query data.
    const tenantId = requireBoundTenantIdFromRequest(req, res, {
      includeQuery: true,
      guestTenantId: LOCAL_PRIMARY_TENANT,
    });
    return res.json({
      ok: true,
      data: await buildMerchantDashboard(tenantId),
    });
  } catch (error) {
    const normalized = normalizeDeterministicError(error);
    return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
  }
});

merchantRouter.post('/profile', async (req: Request, res: Response) => {
  try {
    const tenantId = requireTenantIdFromRequest(req, { includeBody: true });
    saveMerchantProfile(req.body ?? {});
    return res.json({
      ok: true,
      data: await buildMerchantDashboard(tenantId),
      message: 'Merchant business info saved.',
    });
  } catch (error) {
    const normalized = normalizeDeterministicError(error);
    return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
  }
});

merchantRouter.get('/crm', (req: Request, res: Response) => {
  try {
    const tenantId = requireTenantIdFromRequest(req, { includeQuery: true });
    return res.json({
      ok: true,
      data: getCrmCoreSnapshot(tenantId),
    });
  } catch (error) {
    const normalized = normalizeDeterministicError(error);
    return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
  }
});

merchantRouter.get('/crm/google-workspace-preview', authSessionMiddleware, requireRoles(['ROOT', 'OPERATOR']), async (req: Request, res: Response) => {
  try {
    const tenantId = requireBoundTenantIdFromRequest(req, res, { includeQuery: true });
    const userId = getAuthenticatedSession(res).account.id;
    const limit = Math.max(1, Math.min(25, Math.floor(Number(req.query.limit ?? 10) || 10)));
    const query = String(req.query.query ?? '').trim().slice(0, 300);
    const driveQuery = query ? `fullText contains '${query.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'` : undefined;
    const requests = [
      { serviceId: 'gmail', actionId: 'searchMessages', input: { query: query || undefined, limit } },
      { serviceId: 'google_calendar', actionId: 'listEvents', input: { timeMin: new Date().toISOString(), limit } },
      { serviceId: 'google_contacts', actionId: query ? 'searchContacts' : 'listContacts', input: { query: query || undefined, limit } },
      { serviceId: 'google_drive', actionId: 'searchFiles', input: { query: driveQuery, limit } },
      { serviceId: 'google_chat', actionId: 'listSpaces', input: { limit } },
    ] as const;
    const results = await Promise.all(requests.map((request) => invokeServiceAction({
      ...request,
      tenantId,
      userId,
    })));
    const gmail = results[0];
    const messageIds = gmail.status === 'COMPLETED' && gmail.output && typeof gmail.output === 'object'
      ? ((gmail.output as { messages?: Array<{ id?: string }> }).messages ?? []).map((message) => String(message.id ?? '')).filter(Boolean).slice(0, limit)
      : [];
    const messages = await Promise.all(messageIds.map((messageId) => invokeServiceAction({
      serviceId: 'gmail',
      actionId: 'readMessage',
      tenantId,
      userId,
      input: { messageId, format: 'full' },
    })));
    return res.json({
      ok: true,
      data: {
        tenantId,
        mode: 'READ_ONLY_PREVIEW',
        externalMutation: false,
        importedIntoCrm: false,
        query: query || null,
        services: results,
        messages,
        availableContentReads: ['google_drive.downloadFile', 'google_docs.readDocument', 'google_sheets.readSpreadsheet', 'google_sheets.readValues', 'google_chat.listMessages'],
        summary: `Google Workspace preview completed ${results.filter((result) => result.status === 'COMPLETED').length}/${results.length} discovery reads and ${messages.filter((message) => message.status === 'COMPLETED').length}/${messageIds.length} Gmail content reads. Nothing was written or imported.`,
      },
    });
  } catch (error) {
    const normalized = normalizeDeterministicError(error);
    return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
  }
});

merchantRouter.post('/crm/customers', (_req: Request, res: Response) => {
  try {
    const tenantId = requireTenantIdFromRequest(_req, { includeBody: true });
    return res.json({
      ok: true,
      data: captureCrmCustomer({ ...(_req.body ?? {}), tenantId }),
    });
  } catch (error) {
    const normalized = normalizeDeterministicError(error);
    return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
  }
});

merchantRouter.post('/crm/customers/:customerId', (_req: Request, res: Response) => {
  try {
    const tenantId = requireTenantIdFromRequest(_req, { includeBody: true });
    return res.json({
      ok: true,
      data: updateCrmCustomer(_req.params.customerId, { ...(_req.body ?? {}), tenantId }),
    });
  } catch (error) {
    const normalized = normalizeDeterministicError(error);
    return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
  }
});

// `/queue` is the canonical route. `/waitlist` is kept as a deprecated alias
// so legacy clients keep working during the CRM generalization rollout.
function handleQueueAdd(req: Request, res: Response): Response {
  try {
    const tenantId = requireTenantIdFromRequest(req, { includeBody: true });
    const body = (req.body ?? {}) as { customerId?: string; locationId?: string; groupSize?: number; partySize?: number };
    const groupSize = typeof body.groupSize === 'number' ? body.groupSize : body.partySize;
    return res.json({
      ok: true,
      data: addCustomerToQueue({
        customerId: String(body.customerId ?? ''),
        locationId: body.locationId,
        groupSize: Number(groupSize),
        tenantId,
      }),
    });
  } catch (error) {
    const normalized = normalizeDeterministicError(error);
    return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
  }
}

merchantRouter.post('/crm/queue', handleQueueAdd);
merchantRouter.post('/crm/waitlist', handleQueueAdd);

merchantRouter.post('/crm/messages', (_req: Request, res: Response) => {
  try {
    const tenantId = requireTenantIdFromRequest(_req, { includeBody: true });
    return res.json({
      ok: true,
      data: sendCrmMessage({ ...(_req.body ?? {}), tenantId }),
    });
  } catch (error) {
    const normalized = normalizeDeterministicError(error);
    return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
  }
});

function handleQueueStatus(req: Request, res: Response): Response {
  try {
    const tenantId = requireTenantIdFromRequest(req, { includeBody: true });
    const body = (req.body ?? {}) as { status?: string };
    const raw = (body.status ?? 'WAITING').toUpperCase();
    const mapped = raw === 'SEATED' ? 'COMPLETED' : raw;
    if (!['WAITING', 'READY', 'COMPLETED', 'CANCELLED'].includes(mapped)) {
      throw new Error(`FAIL_CLOSED: Unsupported queue status "${raw}".`);
    }
    return res.json({
      ok: true,
      data: updateQueueStatus(req.params.entryId, mapped as 'WAITING' | 'READY' | 'COMPLETED' | 'CANCELLED', tenantId),
    });
  } catch (error) {
    const normalized = normalizeDeterministicError(error);
    return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
  }
}

merchantRouter.post('/crm/queue/:entryId/status', handleQueueStatus);
merchantRouter.post('/crm/waitlist/:entryId/status', handleQueueStatus);

merchantRouter.get('/crm/labels', (req: Request, res: Response) => {
  try {
    const requested = typeof req.query.profile === 'string' ? req.query.profile : undefined;
    const profiles = INDUSTRY_PROFILES.reduce<Record<string, ReturnType<typeof getIndustryLabels>>>((acc, key) => {
      acc[key] = getIndustryLabels(key);
      return acc;
    }, {});
    const active = requested ? normalizeIndustryProfile(requested) : undefined;
    return res.json({
      ok: true,
      data: {
        availableProfiles: INDUSTRY_PROFILES,
        profiles,
        active: active ?? null,
        activeLabels: active ? getIndustryLabels(active) : null,
      },
    });
  } catch (error) {
    const normalized = normalizeDeterministicError(error);
    return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
  }
});

merchantRouter.get('/setup-acceleration/bootstrap', (req: Request, res: Response) => {
  try {
    const tenantId = requireTenantIdFromRequest(req, { includeQuery: true });
    return res.json({
      ok: true,
      data: buildMerchantSetupAccelerationBootstrap(tenantId),
    });
  } catch (error) {
    const normalized = normalizeDeterministicError(error);
    return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
  }
});

merchantRouter.post('/setup-acceleration/discover', (req: Request, res: Response) => {
  try {
    const tenantId = requireTenantIdFromRequest(req, { includeBody: true });
    const body = (req.body ?? {}) as {
      mode?: 'documents' | 'images' | 'both';
      folders?: Array<{ path: string; label?: string; description?: string; isDefault?: boolean }>;
    };
    return res.json({
      ok: true,
      data: discoverMerchantSetupMaterials({
        tenantId,
        mode: body.mode ?? 'documents',
        folders: Array.isArray(body.folders) ? body.folders : [],
      }),
    });
  } catch (error) {
    const normalized = normalizeDeterministicError(error);
    return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
  }
});

merchantRouter.post('/setup-acceleration/approve', async (req: Request, res: Response) => {
  try {
    const tenantId = requireTenantIdFromRequest(req, { includeBody: true });
    const body = (req.body ?? {}) as {
      sessionId?: string;
      approvedFileIds?: string[];
    };
    const importResult = approveMerchantSetupMaterials({
      tenantId,
      sessionId: typeof body.sessionId === 'string' ? body.sessionId.trim() : '',
      approvedFileIds: Array.isArray(body.approvedFileIds) ? body.approvedFileIds : [],
    });
    return res.json({
      ok: true,
      data: {
        importResult,
        firstRunStatus: await buildFirstRunStatusForMerchant(),
        dashboard: await buildMerchantDashboard(tenantId),
      },
    });
  } catch (error) {
    const normalized = normalizeDeterministicError(error);
    return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
  }
});

merchantRouter.post('/setup-acceleration/skip', async (req: Request, res: Response) => {
  try {
    const tenantId = requireTenantIdFromRequest(req, { includeBody: true });
    const body = (req.body ?? {}) as { reason?: 'basic' | 'no-files' };
    const result = skipMerchantSetupAcceleration(tenantId, body.reason === 'no-files' ? 'no-files' : 'basic');
    return res.json({
      ok: true,
      data: {
        ...result,
        firstRunStatus: await buildFirstRunStatusForMerchant(),
        dashboard: await buildMerchantDashboard(tenantId),
      },
    });
  } catch (error) {
    const normalized = normalizeDeterministicError(error);
    return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
  }
});
