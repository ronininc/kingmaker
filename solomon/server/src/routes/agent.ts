// /api/agent (WP2) — the agent loop's operator surface.
//   GET  /status                    planner model + honest label, provider states, tool count
//   GET  /tools                     the catalog (disabled + PROHIBITED included, flagged)
//   GET  /runs/:runId               a tenant-scoped run view (hash + masked preview, never the raw utterance)
//   POST /tools/:toolId/enable      operator_typed only (requireOperatorTyped); never changes a tier
//   POST /tools/:toolId/disable     operator_typed only
//   POST /planner-model/pull {model} operator_typed only; allow-listed small planner models; progress relayed as
//                                   Server-Sent Events. Nothing is ever pulled automatically.
// Tenant from requireBoundTenantIdFromRequest (no guest tenant: an unauthenticated caller is refused).
import { Router, type Request, type Response } from 'express';
import {
  CS_KEYS, getControlService, listToolProviders, requireOperatorTyped,
  type PlannerModel, type ToolCatalog, type ToolDescriptor,
} from '../runtime/control-surface/contracts.js';
import type { ControlSourceEventBus } from '../runtime/control-surface/authority/event-bus.js';
import { AGENT_RUN_STORE_KEY } from '../runtime/control-surface/agent/register.js';
import { ControlToolCatalog } from '../runtime/control-surface/agent/catalog.js';
import { OllamaPlannerModel, plannerLabel, pullableModels, pullPlannerModel, PLANNER_MODEL_PREFERENCE } from '../runtime/control-surface/agent/planner-model.js';
import type { AgentRunStore } from '../runtime/control-surface/agent/run-store.js';
import { requireBoundTenantIdFromRequest, sendTenantAccessDenied } from '../runtime/tenant-context.js';
import { appendAuditEvent } from '../storage/db.js';
import { logger } from '../utils/logging.js';

export const agentRouter = Router();

function ids(req: Request, res: Response): { tenantId: string; userId: string } | null {
  try {
    const tenantId = requireBoundTenantIdFromRequest(req, res, { includeQuery: true });
    const account = (res.locals as { authSession?: { account?: { id?: unknown } } }).authSession?.account;
    const userId = typeof account?.id === 'string' && account.id ? account.id : 'local-operator';
    return { tenantId, userId };
  } catch (error) {
    if (!sendTenantAccessDenied(res, error)) res.status(403).json({ ok: false, error: 'tenant_required' });
    return null;
  }
}

function catalogOr503(res: Response): ToolCatalog | null {
  const catalog = getControlService<ToolCatalog>(CS_KEYS.catalog);
  if (!catalog) { res.status(503).json({ ok: false, error: 'agent_unavailable', message: "Device control isn't available in this build." }); return null; }
  return catalog;
}

function toolView(d: ToolDescriptor) {
  return {
    toolId: d.toolId, providerId: d.providerId, source: d.source, title: d.title, description: d.description,
    descriptionUntrusted: d.untrustedDescription, riskTier: d.riskTier, enabled: d.enabled, hiddenFromPlanner: !d.enabled || d.riskTier === 'PROHIBITED',
    touchesPrivateData: d.touchesPrivateData, externalWrite: d.externalWrite, movesMoney: d.movesMoney, inputSchema: d.inputSchema, verbs: d.verbs, keywords: d.keywords,
  };
}

agentRouter.get('/status', async (req, res) => {
  const who = ids(req, res); if (!who) return;
  const catalog = catalogOr503(res); if (!catalog) return;
  try {
    const planner = getControlService<PlannerModel>(CS_KEYS.plannerModel);
    const avail = planner ? await planner.available().catch(() => null) : null;
    const tools = await catalog.list(who.tenantId, { includeDisabled: true });
    const providers = await Promise.all(listToolProviders().map(async (p) => {
      let st: { available: boolean; state: string; detail: string } | null = null;
      try {
        st = p.status ? await Promise.race([p.status(), new Promise<null>((r) => { const t = setTimeout(() => r(null), 2_000); t.unref?.(); })]) : null;
      } catch (error) { st = { available: false, state: 'UNAVAILABLE', detail: error instanceof Error ? error.message : String(error) }; }
      return {
        providerId: p.providerId, source: p.source,
        available: st?.available ?? false, state: st?.state ?? 'UNAVAILABLE', detail: st?.detail ?? 'no status reported',
        toolCount: tools.filter((t) => t.providerId === p.providerId).length,
      };
    }));
    res.json({
      ok: true,
      plannerModel: avail?.ok ? avail.model : null,
      degraded: !!avail?.degraded,
      plannerLabel: plannerLabel(avail),
      plannerDetail: avail?.detail ?? 'no planner model service registered',
      pullable: [...PLANNER_MODEL_PREFERENCE],
      providers,
      toolCount: tools.filter((t) => t.enabled && t.riskTier !== 'PROHIBITED').length,
      toolCountAll: tools.length,
    });
  } catch (error) {
    res.status(500).json({ ok: false, error: 'status_failed', message: error instanceof Error ? error.message : String(error) });
  }
});

agentRouter.get('/tools', async (req, res) => {
  const who = ids(req, res); if (!who) return;
  const catalog = catalogOr503(res); if (!catalog) return;
  const tools = await catalog.list(who.tenantId, { includeDisabled: true });
  res.json({ ok: true, tools: tools.map(toolView) });
});

agentRouter.get('/runs/:runId', (req, res) => {
  const who = ids(req, res); if (!who) return;
  const store = getControlService<AgentRunStore>(AGENT_RUN_STORE_KEY);
  const run = store?.get(who.tenantId, String(req.params.runId ?? ''));
  if (!store || !run) { res.status(404).json({ ok: false, error: 'run_not_found' }); return; }
  res.json({ ok: true, run: store.view(run) });
});

async function setEnabled(req: Request, res: Response, enabled: boolean): Promise<void> {
  const who = ids(req, res); if (!who) return;
  const auth = requireOperatorTyped(req, who);
  if (!auth.ok) { res.status(auth.status).json({ ok: false, error: auth.error }); return; }
  const catalog = catalogOr503(res); if (!catalog) return;
  if (!(catalog instanceof ControlToolCatalog)) { res.status(503).json({ ok: false, error: 'overrides_unavailable' }); return; }
  const toolId = String(req.params.toolId ?? '');
  const d = await catalog.get(who.tenantId, toolId);
  if (!d) { res.status(404).json({ ok: false, error: 'tool_not_found' }); return; }
  if (enabled && (await catalog.providerEnabled(who.tenantId, toolId)) !== true) {
    // An override only narrows. A tool its provider reports disabled is switched on where that provider's gate lives.
    const where = d.source === 'mcp' ? 'review it in the MCP tool review first' : d.source === 'mac' || d.source === 'browser' ? `enable ${d.source} control in settings first` : 'enable it in its provider first';
    res.status(409).json({ ok: false, error: 'provider_disabled', toolId, detail: `The ${d.providerId} provider reports this tool disabled; ${where}.` });
    return;
  }
  catalog.setOverride({ tenantId: who.tenantId, toolId, enabled, actor: who.userId, principalKind: auth.principal.kind });
  const after = await catalog.get(who.tenantId, toolId);
  res.json({ ok: true, toolId, enabled: after?.enabled ?? enabled, riskTier: after?.riskTier ?? d.riskTier, hiddenFromPlanner: !after?.enabled || after?.riskTier === 'PROHIBITED' });
}
agentRouter.post('/tools/:toolId/enable', (req, res) => { void setEnabled(req, res, true); });
agentRouter.post('/tools/:toolId/disable', (req, res) => { void setEnabled(req, res, false); });

agentRouter.post('/planner-model/pull', async (req, res) => {
  const who = ids(req, res); if (!who) return;
  const auth = requireOperatorTyped(req, who);
  if (!auth.ok) { res.status(auth.status).json({ ok: false, error: auth.error }); return; }
  const model = String((req.body as { model?: unknown } | undefined)?.model ?? PLANNER_MODEL_PREFERENCE[0]).trim();
  const allowed = pullableModels();
  if (!allowed.includes(model)) { res.status(400).json({ ok: false, error: 'model_not_allowed', allowed }); return; }
  appendAuditEvent({ tenantId: who.tenantId, userId: who.userId, mutationType: 'control_surface.planner_pull', entityType: 'planner_model', entityId: model, payload: { model, phase: 'start', principalKind: auth.principal.kind } });
  res.status(200);
  res.setHeader('content-type', 'text/event-stream');
  res.setHeader('cache-control', 'no-cache');
  res.setHeader('connection', 'keep-alive');
  res.flushHeaders?.();
  const controller = new AbortController();
  res.on('close', () => { if (!res.writableEnded) controller.abort(); });
  const send = (event: string, data: unknown) => { if (!res.writableEnded) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); };
  const result = await pullPlannerModel(model, (p) => send('progress', p), { signal: controller.signal });
  try {
    appendAuditEvent({ tenantId: who.tenantId, userId: who.userId, mutationType: 'control_surface.planner_pull', entityType: 'planner_model', entityId: model, payload: { model, phase: 'end', ok: result.ok, error: result.error ?? null } });
  } catch (error) { logger.warn('control-surface.agent', 'planner pull end audit failed', { error: error instanceof Error ? error.message : String(error) }); }
  const planner = getControlService<PlannerModel>(CS_KEYS.plannerModel);
  if (planner instanceof OllamaPlannerModel) planner.invalidate();
  // Other open settings panels re-read availability after the cache is invalidated. The event is
  // only an invalidation; neither a progress line nor this event declares a model available.
  try {
    getControlService<ControlSourceEventBus>(CS_KEYS.events)?.publish({
      type: 'planner.changed', tenantId: who.tenantId, at: new Date().toISOString(),
      data: { model, ok: result.ok },
    });
  } catch { /* snapshot recovery on reconnect */ }
  if (result.ok) send('done', { status: 'success', model });
  else send('error', { status: 'error', model, error: result.error ?? 'pull failed' });
  res.end();
});
