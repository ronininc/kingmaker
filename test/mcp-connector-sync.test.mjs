import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { proposalNote, proposalExpired, syncMcpConnectors, MCP_PROPOSAL_TTL_MS } from '../lib/mcp-connector-sync.mjs';

function place(connectors) {
  const state = mkdtempSync(join(tmpdir(), 'km-mcp-sync-'));
  mkdirSync(state, { recursive: true });
  writeFileSync(join(state, 'connectors.json'), JSON.stringify({ connectors }));
  return { state, done: () => rmSync(state, { recursive: true, force: true }) };
}

test('proposalNote marks a 45-second RED proposal expired and keeps live ones waiting', () => {
  const created = '2026-12-26T00:00:00.000Z';
  const live = proposalNote({ proposalId: 'p1', challenge: 'amber falcon', createdAt: created }, { now: Date.parse(created) + 10_000 });
  assert.equal(live.expired, false);
  assert.match(live.note, /amber falcon/);
  const expired = proposalNote({ proposalId: 'p1', challenge: 'amber falcon', createdAt: created }, { now: Date.parse(created) + MCP_PROPOSAL_TTL_MS + 1 });
  assert.equal(expired.expired, true);
  assert.equal(proposalExpired({ proposalId: 'p1', createdAt: created }, { now: Date.parse(created) + MCP_PROPOSAL_TTL_MS + 1 }), true);
});

test('syncMcpConnectors registers enabled Hermes and OpenBot delegates the hub is missing', async () => {
  const p = place([
    { id: 'cn_h', kind: 'mcp', name: 'hermes-delegate', url: 'http://127.0.0.1:8765/mcp', enabled: true },
    { id: 'cn_o', kind: 'mcp', name: 'openbot-delegate', url: 'http://127.0.0.1:8766/mcp', enabled: true },
    { id: 'cn_x', kind: 'mcp', name: 'disabled-one', url: 'http://127.0.0.1:9/mcp', enabled: false },
  ]);
  const calls = [];
  const servers = [{ serverId: 'mcp_be38fee35cb1', label: 'Hugging Bay (models)', config: { url: 'https://huggingbay.xyz/api/mcp' } }];
  try {
    const result = await syncMcpConnectors({
      state: p.state,
      port: 3413,
      nonce: 'n'.repeat(64),
      env: {},
      call: async (path, opts = {}) => {
        calls.push({ path, method: opts.method || 'GET', body: opts.body || null });
        if (path.startsWith('/api/mcp/servers') && (opts.method || 'GET') === 'GET') return { ok: true, status: 200, json: { servers } };
        const server = { serverId: `mcp_${opts.body.label}`, label: opts.body.label, config: { url: opts.body.url } };
        servers.push(server);
        return { ok: true, status: 201, json: { server } };
      },
    });
    assert.equal(result.ok, true);
    assert.deepEqual(result.registered.map((r) => r.name).sort(), ['hermes-delegate', 'openbot-delegate']);
    assert.equal(calls.filter((c) => c.method === 'POST').length, 2);
    assert.equal(calls.some((c) => c.body?.label === 'disabled-one'), false);
  } finally { p.done(); }
});

test('an expired proposal is recovered by registering again, never approved', async () => {
  const created = new Date(Date.now() - MCP_PROPOSAL_TTL_MS - 5_000).toISOString();
  const p = place([
    { id: 'cn_h', kind: 'mcp', name: 'hermes-delegate', url: 'http://127.0.0.1:8765/mcp', enabled: true, proposal: { id: 'old', words: 'red kite', createdAt: created } },
  ]);
  const posts = [];
  try {
    const result = await syncMcpConnectors({
      state: p.state,
      port: 3413,
      nonce: 'n'.repeat(64),
      env: {},
      call: async (path, opts = {}) => {
        if ((opts.method || 'GET') === 'GET') return { ok: true, status: 200, json: { servers: [] } };
        posts.push(opts.body);
        return { ok: false, status: 202, json: { decision: { proposal: { proposalId: 'new', challenge: 'goldfinch thyme', createdAt: new Date().toISOString() } } } };
      },
    });
    assert.deepEqual(result.recovered, ['hermes-delegate']);
    assert.equal(posts.length, 1);
    assert.equal(result.registered[0].proposal.expired, false);
    assert.equal(JSON.stringify(posts).includes('approve'), false);
  } finally { p.done(); }
});

test('a configured client CRM MCP connector is synced when it is not already saved', async () => {
  const p = place([]);
  const posts = [];
  try {
    const result = await syncMcpConnectors({
      state: p.state,
      port: 3413,
      nonce: 'n'.repeat(64),
      env: {
        KINGMAKER_CRM_BASE_URL: 'https://crm.client.example',
        KINGMAKER_CRM_ORIGIN: 'https://crm.client.example',
        KINGMAKER_CRM_TENANT_ID: 'client-tenant',
      },
      call: async (path, opts = {}) => {
        if ((opts.method || 'GET') === 'GET') return { ok: true, status: 200, json: { servers: [] } };
        posts.push(opts.body);
        return { ok: true, status: 201, json: { server: { serverId: 'mcp_crm', label: opts.body.label, config: { url: opts.body.url } } } };
      },
    });
    assert.equal(result.registered[0].name, 'client-crm');
    assert.equal(posts[0].url, 'https://crm.client.example/mcp/solomon');
    assert.equal(posts[0].tenantId, 'client-tenant');
  } finally { p.done(); }
});
