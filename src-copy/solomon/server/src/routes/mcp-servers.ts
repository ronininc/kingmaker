// /api/mcp — operator surface for the MCP hub (WP4, wire contract E3).
//
//   GET    /servers                     list this tenant's servers (non-secret config, status, tool counts)
//   POST   /servers                     http: operator_typed, persisted + test-connected
//                                       stdio: a RED broker proposal (origin 'mcp-add-stdio'); the owner confirms
//                                       on the card with the typed challenge, then the continuation persists
//                                       the server and runs test-connect
//   POST   /servers/:id/test            initialize + tools/list (operator_typed)
//   POST   /servers/:id/refresh         re-list + reconcile the catalog (operator_typed)
//   DELETE /servers/:id                 remove + vault cleanup (operator_typed)
//   GET    /servers/:id/tools           the tool table (tier, review state, enabled)
//   POST   /tools/review                {toolIds, enable, tierOverride?} (operator_typed)
//   POST   /servers/:id/enable-read-only  approve + enable every READ-tier tool (operator_typed)
//
// The tenant is ALWAYS server-bound (requireBoundTenantIdFromRequest); a body/header tenant can never
// switch it. Without the authority services (verifier, broker) every mutation FAILS CLOSED (503).
import express from 'express';
import { requireBoundTenantIdFromRequest, sendTenantAccessDenied } from '../runtime/tenant-context.js';
import {
  CS_KEYS, getControlService, requireOperatorTyped,
  type Principal, type PrincipalVerifier, type ProposeDecision, type RiskTier,
} from '../runtime/control-surface/contracts.js';
import { isMcpError } from '../runtime/mcp/jsonrpc.js';
import { getMcpHub, registerMcpHub, type McpHub } from '../runtime/mcp/register.js';
import { isRiskTier, isToolRunnable, mcpToolId, parseMcpToolId } from '../runtime/mcp/registry.js';
import type { McpServerRecord, McpToolRecord } from '../runtime/mcp/types.js';

export const mcpServersRouter = express.Router();
mcpServersRouter.use(express.json({ limit: '256kb' }));

/** operator_typed or a 403/503 answer (no verifier registered = authority_unavailable, fail closed). */
function requireOperatorTypedOrRespond(req: express.Request, res: express.Response, who: { tenantId: string; userId: string }): Principal | null {
  const verdict = requireOperatorTyped(req, who);
  if (!verdict.ok) { res.status(verdict.status).json({ ok: false, error: verdict.error }); return null; }
  return verdict.principal;
}

function hub(): McpHub { return getMcpHub() ?? registerMcpHub(); }

function ids(req: express.Request, res: express.Response): { tenantId: string; userId: string } {
  const tenantId = requireBoundTenantIdFromRequest(req, res);
  const account = (res.locals as { authSession?: { account?: { id?: unknown } } })?.authSession?.account;
  return { tenantId, userId: typeof account?.id === 'string' ? account.id : 'operator' };
}

function fail(res: express.Response, error: unknown): void {
  if (sendTenantAccessDenied(res, error)) return;
  if (isMcpError(error)) {
    const status = error.code === 'MCP_POLICY_BLOCKED' || error.code === 'MCP_SPAWN_REFUSED' ? 400 : 502;
    res.status(status).json({ ok: false, error: error.code, message: error.message });
    return;
  }
  res.status(500).json({ ok: false, error: 'MCP_HUB_ERROR', message: error instanceof Error ? error.message.slice(0, 300) : 'unexpected error' });
}

function toolView(tool: McpToolRecord) {
  const required = Array.isArray(tool.snapshot.inputSchema?.required) ? (tool.snapshot.inputSchema.required as unknown[]).map(String) : [];
  return {
    toolId: mcpToolId(tool.serverId, tool.name),
    serverId: tool.serverId,
    name: tool.name,
    title: tool.snapshot.title,
    description: tool.snapshot.description,
    descriptionUntrusted: true,
    inputSchema: tool.snapshot.inputSchema,
    requiredArgs: required,
    annotations: tool.snapshot.annotations,
    tier: tool.tier,
    baseTier: tool.baseTier,
    tierOverride: tool.tierOverride,
    reasons: tool.reasons,
    reviewState: tool.reviewState,
    enabled: tool.enabled,
    runnable: isToolRunnable(tool),
    toolHash: tool.toolHash,
    reviewedAt: tool.reviewedAt,
  };
}

async function serverView(h: McpHub, server: McpServerRecord) {
  const tools = h.registry.listTools(server.tenantId, server.serverId);
  const provider = h.provider(server.serverId);
  const providerStatus = provider ? await provider.status() : { available: false, state: 'DISABLED' as const, detail: 'provider not registered' };
  return {
    serverId: server.serverId,
    label: server.label,
    transport: server.transport,
    config: server.config,
    hasSecrets: !!server.secretRef,
    status: server.status,
    serverInfo: server.serverInfo,
    lastError: server.lastError,
    createdAt: server.createdAt,
    updatedAt: server.updatedAt,
    tools: {
      total: tools.length,
      new: tools.filter((t) => t.reviewState === 'new').length,
      changed: tools.filter((t) => t.reviewState === 'changed').length,
      approved: tools.filter((t) => t.reviewState === 'approved').length,
      enabled: tools.filter(isToolRunnable).length,
      readOnlyPending: tools.filter((t) => t.tier === 'READ' && !isToolRunnable(t) && t.reviewState !== 'changed').length,
    },
    breaker: h.pool.breakerState({ tenantId: server.tenantId, serverId: server.serverId }),
    live: h.pool.isLive({ tenantId: server.tenantId, serverId: server.serverId }),
    providerStatus,
  };
}

function decisionView(decision: ProposeDecision) {
  if (decision.kind === 'PROPOSED') {
    const p = decision.proposal;
    return { kind: decision.kind, spoken: decision.spoken, proposal: { proposalId: p.proposalId, origin: p.origin, riskTier: p.riskTier, summary: p.summary, challenge: p.challenge, expiresAt: p.expiresAt, status: p.status } };
  }
  if (decision.kind === 'AUTO_APPROVED') return { kind: decision.kind, reason: decision.reason };
  return { kind: decision.kind, spoken: decision.spoken, ...(decision.kind === 'REFUSED' ? { reason: decision.reason } : {}) };
}

mcpServersRouter.get('/servers', async (req, res) => {
  try {
    const { tenantId } = ids(req, res);
    const h = hub();
    const servers = await Promise.all(h.registry.listServers(tenantId).map((s) => serverView(h, s)));
    res.json({ ok: true, servers });
  } catch (error) { fail(res, error); }
});

mcpServersRouter.post('/servers', async (req, res) => {
  try {
    const who = ids(req, res);
    const h = hub();
    const body = (req.body ?? {}) as Record<string, unknown>;
    const transport = body.transport === 'stdio' ? 'stdio' : body.transport === 'http' ? 'http' : null;
    if (!transport) { res.status(400).json({ ok: false, error: 'MCP_TRANSPORT_REQUIRED', message: 'transport must be "http" or "stdio".' }); return; }
    const label = String(body.label ?? '').trim().slice(0, 80);
    if (transport === 'http') {
      const principal = requireOperatorTypedOrRespond(req, res, who);
      if (!principal) return;
      const headers = body.headers && typeof body.headers === 'object' && !Array.isArray(body.headers)
        ? Object.fromEntries(Object.entries(body.headers as Record<string, unknown>).map(([k, v]) => [k, String(v ?? '')]))
        : {};
      const server = h.addHttpServer({ ...who, principal, label: label || 'MCP server', url: String(body.url ?? ''), headers });
      const test = body.test === false ? null : await h.testConnect(who.tenantId, server.serverId);
      res.status(201).json({ ok: true, server: await serverView(h, h.registry.getServer(who.tenantId, server.serverId) ?? server), test });
      return;
    }
    // stdio: it executes code on this machine -> a RED proposal the OWNER confirms (typed challenge on the card).
    const verifier = getControlService<PrincipalVerifier>(CS_KEYS.principal);
    if (!verifier) { res.status(503).json({ ok: false, error: 'authority_unavailable', message: 'The principal verifier is not available; nothing was proposed.' }); return; }
    const principal = verifier.fromHttpRequest(req, who);
    const args = Array.isArray(body.args) ? (body.args as unknown[]).map(String) : [];
    const env = body.env && typeof body.env === 'object' && !Array.isArray(body.env)
      ? Object.fromEntries(Object.entries(body.env as Record<string, unknown>).map(([k, v]) => [k, String(v ?? '')]))
      : {};
    let decision: ProposeDecision;
    try {
      decision = await h.proposeStdioServer({
        ...who, principal, conversationId: typeof body.conversationId === 'string' ? body.conversationId : null,
        label, command: String(body.command ?? ''), args, env, cwd: typeof body.cwd === 'string' && body.cwd.trim() ? body.cwd.trim() : null,
      });
    } catch (error) {
      if (isMcpError(error, 'MCP_POLICY_BLOCKED') && /broker/i.test(error.message)) { res.status(503).json({ ok: false, error: 'authority_unavailable', message: error.message }); return; }
      throw error;
    }
    const status = decision.kind === 'PROPOSED' ? 202 : decision.kind === 'NEEDS_OWNER' ? 403 : decision.kind === 'REFUSED' ? 409 : 200;
    res.status(status).json({ ok: decision.kind === 'PROPOSED', decision: decisionView(decision) });
  } catch (error) { fail(res, error); }
});

function ownedServer(h: McpHub, tenantId: string, serverId: string, res: express.Response): McpServerRecord | null {
  const server = h.registry.getServer(tenantId, serverId);
  if (!server) { res.status(404).json({ ok: false, error: 'MCP_SERVER_NOT_FOUND' }); return null; }
  return server;
}

mcpServersRouter.post('/servers/:id/test', async (req, res) => {
  try {
    const who = ids(req, res);
    if (!requireOperatorTypedOrRespond(req, res, who)) return;
    const h = hub();
    if (!ownedServer(h, who.tenantId, req.params.id, res)) return;
    res.json({ ok: true, test: await h.testConnect(who.tenantId, req.params.id) });
  } catch (error) { fail(res, error); }
});

mcpServersRouter.post('/servers/:id/refresh', async (req, res) => {
  try {
    const who = ids(req, res);
    if (!requireOperatorTypedOrRespond(req, res, who)) return;
    const h = hub();
    if (!ownedServer(h, who.tenantId, req.params.id, res)) return;
    res.json({ ok: true, refresh: await h.refresh(who.tenantId, req.params.id, who.userId) });
  } catch (error) { fail(res, error); }
});

mcpServersRouter.delete('/servers/:id', async (req, res) => {
  try {
    const who = ids(req, res);
    const principal = requireOperatorTypedOrRespond(req, res, who);
    if (!principal) return;
    const h = hub();
    if (!ownedServer(h, who.tenantId, req.params.id, res)) return;
    const removed = await h.removeServer({ ...who, serverId: req.params.id, principal });
    res.json({ ok: removed, removed });
  } catch (error) { fail(res, error); }
});

mcpServersRouter.get('/servers/:id/tools', (req, res) => {
  try {
    const who = ids(req, res);
    const h = hub();
    if (!ownedServer(h, who.tenantId, req.params.id, res)) return;
    res.json({ ok: true, tools: h.registry.listTools(who.tenantId, req.params.id).map(toolView) });
  } catch (error) { fail(res, error); }
});

mcpServersRouter.post('/tools/review', (req, res) => {
  try {
    const who = ids(req, res);
    const principal = requireOperatorTypedOrRespond(req, res, who);
    if (!principal) return;
    const h = hub();
    const body = (req.body ?? {}) as Record<string, unknown>;
    // tools: [{ toolId, toolHash }] — the hash of the definition the operator was SHOWN. Enabling requires it
    // (the registry refuses a definition that changed since). The legacy toolIds[] form carries no hash, so it
    // can only DISABLE (turning something off never needs proof of what was seen).
    const entries: Array<{ toolId: string; toolHash: string | null }> = Array.isArray(body.tools)
      ? (body.tools as unknown[]).slice(0, 500).map((t) => {
        const o = (t && typeof t === 'object' ? t : {}) as Record<string, unknown>;
        return { toolId: String(o.toolId ?? ''), toolHash: typeof o.toolHash === 'string' ? o.toolHash : null };
      })
      : Array.isArray(body.toolIds) ? (body.toolIds as unknown[]).map(String).slice(0, 500).map((toolId) => ({ toolId, toolHash: null })) : [];
    if (!entries.length || typeof body.enable !== 'boolean') { res.status(400).json({ ok: false, error: 'MCP_REVIEW_INVALID', message: 'tools[] ({toolId, toolHash}) and enable (boolean) are required.' }); return; }
    if (body.tierOverride !== undefined && body.tierOverride !== null && !isRiskTier(body.tierOverride)) { res.status(400).json({ ok: false, error: 'MCP_REVIEW_INVALID', message: 'tierOverride must be READ, GREEN, YELLOW, RED or PROHIBITED.' }); return; }
    const refs: Array<{ serverId: string; name: string; toolHash: string | null }> = [];
    const invalid: Array<{ toolId: string; reason: string }> = [];
    for (const { toolId, toolHash } of entries) {
      const parsed = parseMcpToolId(toolId);
      if (parsed && h.registry.getServer(who.tenantId, parsed.serverId)) refs.push({ ...parsed, toolHash });
      else invalid.push({ toolId, reason: 'not an MCP tool of this tenant' });
    }
    const result = refs.length
      ? h.registry.reviewTools({ tenantId: who.tenantId, userId: who.userId, principalKind: principal.kind, tools: refs, enable: body.enable, tierOverride: (body.tierOverride as RiskTier | undefined) ?? null })
      : { reviewed: [], refused: [] };
    for (const serverId of new Set(result.reviewed.map((t) => t.serverId))) h.publishCatalogChanged(who.tenantId, serverId, 'tools_reviewed');
    res.json({ ok: result.reviewed.length > 0, reviewed: result.reviewed.map(toolView), refused: [...invalid, ...result.refused] });
  } catch (error) { fail(res, error); }
});

mcpServersRouter.post('/servers/:id/enable-read-only', (req, res) => {
  try {
    const who = ids(req, res);
    const principal = requireOperatorTypedOrRespond(req, res, who);
    if (!principal) return;
    const h = hub();
    if (!ownedServer(h, who.tenantId, req.params.id, res)) return;
    const result = h.registry.enableAllReadOnly({ tenantId: who.tenantId, userId: who.userId, principalKind: principal.kind, serverId: req.params.id });
    if (result.reviewed.length) h.publishCatalogChanged(who.tenantId, req.params.id, 'tools_reviewed');
    res.json({ ok: true, reviewed: result.reviewed.map(toolView), refused: result.refused });
  } catch (error) { fail(res, error); }
});
