// CRM SPINE ROUTES — mounted at /api/crm.
//
//   POST /assist               CRM function → the existing Solomon engines that power it (default-deny
//                              entitlement via resolveAssist). OPERATOR DECISION 2026-09-28: assist is
//                              LOCAL and FREE — brain 'solomon-local', no billing/metering/charge fields.
//                              A note rides back as a PROPOSED turn seed; nothing is written to the CRM.
//   GET  /assist/activity      Informational per-CRM activity roll-up (summarizeCrmUsage). No pricing.
//   POST /bindings/mcp         ROOT: point this tenant's CRM spine at a remote MCP CRM
//                              (registerMcpCrmBinding). The server config (URL + bearer) comes from the
//                              SOLOMON_CRM_MCP_CONFIG env blob — a secret never rides in a request body.
//   GET  /live-feeds           Operator toggles + (only when the master switch is ON) the CRM catalog.
//   POST /live-feeds/toggles   Operator on/off for the lane (no feedId) or one feed.
//   GET  /live-feeds/:feed     One sanitized FeatureCollection — only when the lane AND the feed are ON.
//                              Inbound-only, catalog-allowlisted, stale-copy fallback (crm-live-feeds.ts).
//                              Read ON VIEW by the map; nothing here polls.
import { Router, json, type Request, type RequestHandler, type Response } from 'express';
import { authSessionMiddleware, requireRoles } from '../runtime/account-auth.js';
import { requireBoundTenantIdFromRequest } from '../runtime/tenant-context.js';
import { LOCAL_PRIMARY_TENANT } from '../runtime/tenant-constants.js';
import { normalizeDeterministicError } from '../utils/deterministic-errors.js';
import {
  resolveAssist, summarizeCrmUsage, CRM_FUNCTION_ENGINES,
  type CrmFunction, type EngineUsageEvent,
} from '../runtime/crm-engine-assist.js';
import { registerMcpCrmBinding, type McpCallable } from '../runtime/crm-connector-mcp.js';
import { parseMcpServerConfig } from '../runtime/generic-mcp-connector.js';
import { bindCrmConfigToLock, crmTransportLock } from '../runtime/crm-transport-lock.js';
import { resolveTenantCrmConnector } from '../runtime/crm-connector-local.js';
import { getCrmConnector, registerCrmConnector, leadNoteToWorkOrder, workOrderToTurnSeed, type CrmBinding } from '../runtime/crm-connector.js';
import { getCrmFeedCatalog, getCrmFeed, type CrmFeedFetcher } from '../runtime/crm-live-feeds.js';
import { getCrmFeedToggles, isCrmFeedOn, setCrmFeedToggle } from '../runtime/crm-live-feed-toggles.js';
import { readCrmAssistantContext, requestCrmAssistantContribution, writeCrmAssistantMemory } from '../runtime/crm-assistant-bridge.js';

export const CRM_MCP_CONFIG_ENV = 'SOLOMON_CRM_MCP_CONFIG';
const ACTIVITY_CAP = 2_000;

export interface CrmSpineRouterOptions {
  /** Auth chains (tests pass []). */
  readAuth?: RequestHandler[];
  operatorAuth?: RequestHandler[];
  rootAuth?: RequestHandler[];
  /** Injected CRM feed fetcher (tests); default is the governed fetchPublicPage path. */
  feedFetcher?: CrmFeedFetcher;
  /** Injected MCP client for /bindings/mcp (tests); default builds from SOLOMON_CRM_MCP_CONFIG. */
  mcp?: McpCallable;
  env?: NodeJS.ProcessEnv;
  /** Injected clock (tests: exercise the stale-copy fallback). */
  now?: () => number;
}

function fail(res: Response, error: unknown) {
  const n = normalizeDeterministicError(error);
  return res.status(n.httpStatus).json({ ok: false, error: n.code, message: n.message });
}

const isCrmFunction = (fn: unknown): fn is CrmFunction => typeof fn === 'string' && Object.prototype.hasOwnProperty.call(CRM_FUNCTION_ENGINES, fn);

export function createCrmSpineRouter(options: CrmSpineRouterOptions = {}): Router {
  const router = Router();
  const readAuth = options.readAuth ?? [authSessionMiddleware, requireRoles(['ROOT', 'OPERATOR', 'CUSTOMER'])];
  const operatorAuth = options.operatorAuth ?? [authSessionMiddleware, requireRoles(['ROOT', 'OPERATOR'])];
  const rootAuth = options.rootAuth ?? [authSessionMiddleware, requireRoles(['ROOT'])];
  const env = () => options.env ?? process.env;
  const tenantOf = (req: Request, res: Response) => requireBoundTenantIdFromRequest(req, res, { guestTenantId: LOCAL_PRIMARY_TENANT });
  // Informational activity (never billed). Process-local ring; per-tenant.
  const activity = new Map<string, EngineUsageEvent[]>();

  // The tenant's own attached CRM, or a named one that is actually attached. An unknown crmId is
  // refused (null) — never silently swapped for another CRM's binding.
  const bindingFor = (tenantId: string, crmId: unknown): CrmBinding | null => {
    const tenantBinding = resolveTenantCrmConnector(tenantId).binding;
    if (typeof crmId !== 'string' || !crmId.trim()) return tenantBinding;
    const id = crmId.trim();
    if (tenantBinding.crmId === id) return tenantBinding;
    return getCrmConnector(id)?.binding ?? null;
  };
  const notAttached = (res: Response) => res.status(404).json({ ok: false, error: 'CRM_NOT_ATTACHED', message: 'That CRM is not attached to this tenant.' });

  router.post('/assist', ...operatorAuth, json({ limit: '32kb' }), (req, res) => {
    try {
      const tenantId = tenantOf(req, res);
      const fn = req.body?.fn;
      if (!isCrmFunction(fn)) {
        return res.status(400).json({ ok: false, error: 'UNKNOWN_CRM_FUNCTION', message: `fn must be one of: ${Object.keys(CRM_FUNCTION_ENGINES).join(', ')}.` });
      }
      const binding = bindingFor(tenantId, req.body?.crmId);
      if (!binding) return notAttached(res);
      const decision = resolveAssist(binding, fn);
      let proposal: null | { turnSeed: ReturnType<typeof workOrderToTurnSeed>; committed: false; commit: 'operator-confirm-required' } = null;
      if (decision.enabled) {
        const log = activity.get(tenantId) ?? [];
        const at = new Date().toISOString();
        for (const engineId of decision.engines) log.push({ crmId: binding.crmId, fn, engineId, units: 1, at });
        activity.set(tenantId, log.slice(-ACTIVITY_CAP));
        const noteText = typeof req.body?.note === 'string' ? req.body.note.trim().slice(0, 4_000) : '';
        const leadId = typeof req.body?.leadId === 'string' ? req.body.leadId.trim().slice(0, 120) : '';
        if (noteText && leadId) {
          // PROPOSED ONLY: the note becomes the governed turn seed the operator confirms. No connector
          // write (upsertLead / fileNote / writeBack / markNoteProcessed) happens on this path.
          const leadName = typeof req.body?.leadName === 'string' && req.body.leadName.trim() ? req.body.leadName.trim().slice(0, 160) : leadId;
          const order = leadNoteToWorkOrder({ id: leadId, crmId: binding.crmId, name: leadName }, { id: `assist-${Date.now()}`, leadId, text: noteText, createdAt: at });
          proposal = { turnSeed: workOrderToTurnSeed(order), committed: false, commit: 'operator-confirm-required' };
        }
      }
      return res.json({ ok: true, data: {
        crmId: binding.crmId, fn, enabled: decision.enabled, engines: [...decision.engines], reason: decision.reason,
        brain: decision.brain, proposal,
      } });
    } catch (error) { return fail(res, error); }
  });

  router.get('/assist/activity', ...operatorAuth, (req, res) => {
    try {
      const tenantId = tenantOf(req, res);
      const binding = bindingFor(tenantId, req.query?.crmId);
      if (!binding) return notAttached(res);
      return res.json({ ok: true, data: summarizeCrmUsage(binding, activity.get(tenantId) ?? []) });
    } catch (error) { return fail(res, error); }
  });

  // Vendor-neutral assistant plane. Returned receipts are evidence-board-ready: the renderer can
  // present the CRM context/contribution as a source and the hashes prove exactly which revision
  // was read or changed. No CRM-specific endpoint or payload reaches the operator workflow.
  router.get('/assistant/context/:subjectId', ...operatorAuth, async (req, res) => {
    try { return res.json({ ok: true, data: await readCrmAssistantContext({ tenantId: tenantOf(req, res), subjectId: req.params.subjectId }) }); }
    catch (error) { return fail(res, error); }
  });

  router.post('/assistant/contribute', ...operatorAuth, json({ limit: '32kb' }), async (req, res) => {
    try {
      return res.json({ ok: true, data: await requestCrmAssistantContribution({ tenantId: tenantOf(req, res), subjectId: String(req.body?.subjectId ?? ''), prompt: String(req.body?.prompt ?? ''), ...(typeof req.body?.solomonContext === 'string' ? { solomonContext: req.body.solomonContext.slice(0, 16_000) } : {}) }) });
    } catch (error) { return fail(res, error); }
  });

  router.post('/assistant/memory', ...operatorAuth, json({ limit: '32kb' }), async (req, res) => {
    try {
      return res.json({ ok: true, data: await writeCrmAssistantMemory({ tenantId: tenantOf(req, res), operatorConfirmed: req.body?.operatorConfirmed === true, write: { subjectId: String(req.body?.subjectId ?? ''), text: String(req.body?.text ?? '').slice(0, 8_000), source: String(req.body?.source ?? 'solomon'), idempotencyKey: String(req.body?.idempotencyKey ?? '') } }) });
    } catch (error) { return fail(res, error); }
  });

  router.post('/bindings/mcp', ...rootAuth, json({ limit: '32kb' }), (req, res) => {
    try {
      const tenantId = tenantOf(req, res);
      const binding = req.body?.binding as CrmBinding | undefined;
      if (!binding || typeof binding !== 'object') return res.status(400).json({ ok: false, error: 'BINDING_REQUIRED', message: 'A CrmBinding is required.' });
      let serverUrl: string | undefined;
      let headers: Record<string, string> | undefined;
      if (options.mcp && crmTransportLock(env()) !== undefined) {
        return res.status(409).json({ ok: false, error: 'MCP_CRM_NOT_CONFIGURED', message: 'An injected generic CRM client cannot prove the active tenant lock.' });
      } else if (!options.mcp) {
        const parsed = parseMcpServerConfig(String(env()[CRM_MCP_CONFIG_ENV] ?? ''));
        const config = parsed ? bindCrmConfigToLock(parsed, '/mcp/solomon', env()) : null;
        if (!config) return res.status(409).json({ ok: false, error: 'MCP_CRM_NOT_CONFIGURED', message: `${CRM_MCP_CONFIG_ENV} is not set to a valid {serverUrl, headers} config.` });
        serverUrl = config.serverUrl; headers = config.headers;
      }
      const tools = req.body?.tools && typeof req.body.tools === 'object' ? req.body.tools as Record<string, string> : undefined;
      const botTools = req.body?.botTools && typeof req.body.botTools === 'object' ? req.body.botTools as Record<string, string> : undefined;
      const connector = registerMcpCrmBinding({ tenantId, binding, serverUrl, headers, tools, botTools, mcp: options.mcp, assistant: req.body?.assistant === true });
      registerCrmConnector(connector);
      return res.json({ ok: true, data: { tenantId, crmId: connector.binding.crmId, party: connector.binding.party, transport: 'mcp', assistant: req.body?.assistant === true } });
    } catch (error) {
      if (error instanceof Error && !(error as { httpStatus?: number }).httpStatus) return res.status(400).json({ ok: false, error: 'BINDING_REJECTED', message: error.message });
      return fail(res, error);
    }
  });

  router.get('/live-feeds', ...readAuth, async (req, res) => {
    try {
      const tenantId = tenantOf(req, res);
      const toggles = getCrmFeedToggles(tenantId);
      if (!toggles.master) return res.json({ ok: true, data: { toggles, feeds: [], off: true, reason: 'CRM live feeds are off — the operator turns them on.' } });
      const catalog = await getCrmFeedCatalog({ env: env(), fetcher: options.feedFetcher, now: options.now });
      const feeds = catalog.feeds.map((feed) => ({ ...feed, on: toggles.feeds[feed.id] === true }));
      return res.json({ ok: true, data: { toggles, feeds, off: false, origin: catalog.origin, ...(catalog.reason ? { reason: catalog.reason } : {}) } });
    } catch (error) { return fail(res, error); }
  });

  router.post('/live-feeds/toggles', ...operatorAuth, json({ limit: '4kb' }), (req, res) => {
    try {
      const tenantId = tenantOf(req, res);
      const feedId = typeof req.body?.feedId === 'string' && req.body.feedId.trim() ? req.body.feedId.trim() : undefined;
      if (typeof req.body?.on !== 'boolean') return res.status(400).json({ ok: false, error: 'ON_REQUIRED', message: '"on" must be true or false.' });
      return res.json({ ok: true, data: setCrmFeedToggle(tenantId, { feedId, on: req.body.on }) });
    } catch (error) {
      if (error instanceof Error && /not a valid feed id/.test(error.message)) return res.status(400).json({ ok: false, error: 'FEED_ID_INVALID', message: error.message });
      return fail(res, error);
    }
  });

  router.get('/live-feeds/:feed', ...readAuth, async (req, res) => {
    try {
      const tenantId = tenantOf(req, res);
      const feedId = String(req.params.feed ?? '');
      if (!isCrmFeedOn(tenantId, feedId)) {
        return res.json({ ok: true, data: { ok: false, id: feedId.slice(0, 40), off: true, features: [], featureCount: 0, stale: false, fetchedAt: null, reason: 'This feed is off — the operator turns it on.' } });
      }
      const ctrl = new AbortController();
      req.on('close', () => { if (!res.writableEnded) ctrl.abort(); });
      const feed = await getCrmFeed(feedId, { env: env(), fetcher: options.feedFetcher, now: options.now, signal: ctrl.signal });
      return res.json({ ok: true, data: { ...feed, off: false } });
    } catch (error) { return fail(res, error); }
  });

  return router;
}

export const crmSpineRouter = createCrmSpineRouter();
