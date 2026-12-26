// Sync enabled MCP connectors from connectors.json into the engine hub
// (GET/POST /api/mcp/servers). A RED proposal that expires after 45 seconds
// must not strand a connector: the next sync clears the stale note and
// registers again. Approvals stay with the owner.

import { ownerCall } from './client.mjs';
import { listConnectors, savedConnectors } from './connectors.mjs';
import { crmMcpConnectorSpec, resolveCrmConnector } from './crm-connector.mjs';

export const MCP_PROPOSAL_TTL_MS = 45_000;
export const LOCAL_DELEGATE_NAMES = Object.freeze(['hermes-delegate', 'openbot-delegate']);

const clip = (v, n) => String(v ?? '').trim().slice(0, n);

function serverKey(server) {
  const url = server?.config?.url || server?.url || '';
  const label = server?.label || server?.config?.label || '';
  const command = server?.config?.command || server?.command || '';
  return { url: String(url), label: String(label).toLowerCase(), command: String(command) };
}

function connectorListed(connector, servers) {
  const name = String(connector.name || '').toLowerCase();
  return servers.some((server) => {
    const key = serverKey(server);
    if (connector.url && key.url && key.url === connector.url) return true;
    if (name && key.label === name) return true;
    if (connector.target && key.command && key.command === connector.target) return true;
    return false;
  });
}

/** Pure: a stored proposal as the bar may show it, including the 45-second expiry. */
export function proposalNote(proposal, { now = Date.now() } = {}) {
  if (!proposal || typeof proposal !== 'object') return null;
  const id = proposal.proposalId || proposal.id || null;
  const created = Date.parse(proposal.createdAt || proposal.at || '') || Number(proposal.createdAtMs) || 0;
  const expires = Date.parse(proposal.expiresAt || '') || (created ? created + MCP_PROPOSAL_TTL_MS : 0);
  const expired = Boolean(expires && expires <= now);
  const words = typeof proposal.challenge === 'string' && proposal.challenge
    ? proposal.challenge
    : (typeof proposal.words === 'string' ? proposal.words : null);
  return {
    id,
    words,
    expired,
    expiresAt: expires || null,
    note: expired
      ? 'The MCP registration proposal expired; Kingmaker will register it again.'
      : (words ? `Waiting for approval (${words}).` : 'Waiting for approval.'),
  };
}

export function proposalExpired(proposal, opts) {
  const note = proposalNote(proposal, opts);
  return Boolean(note?.expired);
}

function registerBody(connector, tenantId) {
  if (connector.url) {
    return {
      tenantId,
      transport: 'http',
      label: clip(connector.name, 80),
      url: connector.url,
    };
  }
  return {
    tenantId,
    transport: 'stdio',
    label: clip(connector.name, 80),
    command: connector.target,
    args: connector.args || [],
    env: connector.env || {},
  };
}

function enabledMcpConnectors(state, { includeCrm = true, env = process.env } = {}) {
  const saved = listConnectors(state).filter((c) => c.kind === 'mcp' && c.enabled);
  if (!includeCrm) return saved;
  try {
    const crm = resolveCrmConnector({ env, state });
    if (crm.source === 'default') return saved;
    if (saved.some((c) => c.url === crm.mcpUrl || c.name === 'client-crm')) return saved;
    return [...saved, { ...crmMcpConnectorSpec(crm), enabled: true, kind: 'mcp' }];
  } catch {
    return saved;
  }
}

/**
 * Re-register enabled MCP connectors that the hub is not listing. Expired
 * proposals are treated as missing, never as a permanent failure.
 */
export async function syncMcpConnectors({
  state,
  port,
  nonce,
  fetchImpl,
  env = process.env,
  now = Date.now,
  log = () => {},
  tenantId = 'primary',
  call = null,
} = {}) {
  const owner = call || ((path, opts = {}) => ownerCall(port, path, {
    nonce,
    timeoutMs: 30_000,
    ...(fetchImpl ? { fetchImpl } : {}),
    ...opts,
  }).catch((e) => ({ ok: false, status: 0, json: { error: String(e?.message || e) } })));

  const listed = await owner(`/api/mcp/servers?tenantId=${encodeURIComponent(tenantId)}`);
  if (!listed?.ok) {
    log('mcp_sync', { ok: false, step: 'list', error: listed?.json?.error ?? listed?.status });
    return { ok: false, listed: [], registered: [], recovered: [], skipped: [], why: listed?.json?.error ?? `HTTP ${listed?.status}` };
  }
  const servers = Array.isArray(listed.json?.servers) ? listed.json.servers : [];
  const connectors = enabledMcpConnectors(state, { env });
  const registered = [];
  const recovered = [];
  const skipped = [];
  const present = [];

  for (const connector of connectors) {
    if (connectorListed(connector, servers)) {
      present.push(connector.name);
      continue;
    }
    const note = proposalNote(connector.proposal, { now: now() });
    const expired = Boolean(note?.expired || (connector.proposal && !note?.id));
    if (!connector.url && !connector.target) {
      skipped.push({ name: connector.name, why: 'no url or command' });
      continue;
    }
    const body = registerBody(connector, connector.crm?.tenantId || tenantId);
    const posted = await owner('/api/mcp/servers', { method: 'POST', body });
    const proposal = posted?.json?.decision?.proposal ?? posted?.json?.proposal ?? null;
    const server = posted?.json?.server ?? null;
    if (posted?.ok || posted?.status === 202 || server) {
      const row = {
        name: connector.name,
        proposal: proposalNote(proposal, { now: now() }),
        serverId: server?.serverId ?? server?.id ?? null,
        recovered: expired,
      };
      registered.push(row);
      if (expired) recovered.push(connector.name);
      log('mcp_sync', { ok: true, name: connector.name, recovered: expired, proposal: Boolean(proposal) });
    } else {
      skipped.push({ name: connector.name, why: posted?.json?.error ?? posted?.json?.message ?? `HTTP ${posted?.status}` });
      log('mcp_sync', { ok: false, name: connector.name, error: skipped.at(-1).why });
    }
  }

  return {
    ok: skipped.length === 0,
    listed: servers.map((s) => s.serverId || s.id).filter(Boolean),
    present,
    registered,
    recovered,
    skipped,
    delegates: LOCAL_DELEGATE_NAMES.filter((name) => connectors.some((c) => c.name === name)),
  };
}

/** Saved connectors that still carry an expired proposal note. */
export function strandedMcpProposals(state, { now = Date.now() } = {}) {
  return savedConnectors(state)
    .filter((c) => c.kind === 'mcp' && c.proposal)
    .map((c) => ({ name: c.name, note: proposalNote(c.proposal, { now }) }))
    .filter((row) => row.note?.expired);
}
