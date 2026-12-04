import assert from 'node:assert/strict';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Proves the generic-MCP CRM binding (the REMOTE adapter): a CRM reached over MCP tool calls plugs
// into the SAME fulfilment spine as the local one. Confirms every OperableCrmConnector method maps to
// the right tool + parses the result (structuredContent AND text-JSON), the capture adapter, the
// fail-closed write-back over the wire, MCP failures throwing, and that registerMcpCrmBinding points a
// tenant's WHOLE spine (routes/loop connector + planCrm capture adapter) at the remote server.
// Hermetic: an injected fake MCP client, zero network.
async function main() {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
  const S = (p: string) => join(root, 'server/src', p);
  const mcpm: any = await import(S('runtime/crm-connector-mcp.ts'));
  const local: any = await import(S('runtime/crm-connector-local.ts'));
  const cap: any = await import(S('runtime/crm-capture-adapter.ts'));
  const spine: any = await import(S('runtime/crm-connector.ts'));
  const { McpCrmConnector, createMcpCrmCaptureAdapter, registerMcpCrmBinding, DEFAULT_MCP_CRM_TOOLS } = mcpm;
  const { resolveTenantCrmConnector, __resetTenantCrmConnectors, __resetLocalConnectorCache } = local;
  const { resolveCrmCaptureAdapter, __resetCrmCaptureAdapters } = cap;
  const { __resetCrmRegistry } = spine;

  __resetCrmRegistry(); __resetTenantCrmConnectors(); __resetCrmCaptureAdapters(); __resetLocalConnectorCache();

  const ownerBinding = {
    crmId: 'ronin-remote', label: 'Ronin CRM (remote)', party: 'Ronin', intake: 'either', ownedByOperator: true,
    billing: 'free', entitlement: { stacks: ['lead-finder', 'website-build'], brain: 'solomon' },
    resultSurface: { target: 'mission-sidebar', attachDevLinks: true, attachMarketPrice: true },
  };
  const clientBinding = {
    crmId: 'client-remote', label: 'Client CRM (remote)', party: 'Hector', intake: 'pull', ownedByOperator: false,
    billing: 'custom-one-off', entitlement: { stacks: ['lead-finder'], brain: 'byo' },
    resultSurface: { target: 'lead-record', attachDevLinks: false, attachMarketPrice: false },
  };

  // A fake MCP client: records calls, returns a canned result per tool via `responder`.
  const struct = (data: any) => ({ ok: true, isError: false, result: { structuredContent: data }, error: null });
  const textJson = (data: any) => ({ ok: true, isError: false, result: { content: [{ type: 'text', text: JSON.stringify(data) }] }, error: null });
  const boom = { ok: false, isError: true, result: null, error: 'MCP_HTTP_500' };
  function makeMcp(responder: (tool: string, args: any) => any) {
    const calls: Array<{ tool: string; args: any }> = [];
    return { calls, callTool: async (tool: string, args: any) => { calls.push({ tool, args }); return responder(tool, args); } };
  }

  // ── 1) upsertLead → crm.upsertLead, id parsed from structuredContent ──
  let mcp = makeMcp((tool) => tool === 'crm.upsertLead' ? struct({ id: 'L9' }) : boom);
  let conn = new McpCrmConnector(ownerBinding, mcp, DEFAULT_MCP_CRM_TOOLS);
  const up = await conn.upsertLead({ name: 'Taco Spot', source: 'map' });
  assert.equal(up.id, 'L9', 'upsertLead returns the remote id');
  assert.equal(mcp.calls[0].tool, 'crm.upsertLead');
  assert.deepEqual(mcp.calls[0].args.lead.name, 'Taco Spot', 'the lead is passed to the tool');

  // ── 2) pullLeadsWithNewNotes → parses structuredContent array ──
  mcp = makeMcp((tool) => tool === 'crm.pullLeadsWithNewNotes'
    ? struct([{ lead: { id: 'L1', name: 'A' }, note: { id: 'N1', leadId: 'L1', text: 'build a site' } },
              { lead: { id: 'L2' }, note: { id: 'N2', leadId: 'L2', text: 'x' } }]) // second lead invalid (no name) → dropped
    : boom);
  conn = new McpCrmConnector(ownerBinding, mcp, DEFAULT_MCP_CRM_TOOLS);
  const pending = await conn.pullLeadsWithNewNotes();
  assert.equal(pending.length, 1, 'invalid rows (missing name) are dropped');
  assert.equal(pending[0].lead.crmId, 'ronin-remote', 'the lead is tagged with THIS binding crmId');
  assert.equal(pending[0].note.text, 'build a site');

  // ── 3) result also parses from a text-content JSON payload (not just structuredContent) ──
  mcp = makeMcp((tool) => tool === 'crm.pullLeadsWithNewNotes'
    ? textJson([{ lead: { id: 'L3', name: 'B' }, note: { id: 'N3', leadId: 'L3', text: 'call them' } }]) : boom);
  conn = new McpCrmConnector(ownerBinding, mcp, DEFAULT_MCP_CRM_TOOLS);
  assert.equal((await conn.pullLeadsWithNewNotes())[0].note.text, 'call them', 'text-JSON content parses too');

  // ── 4) fileNote + markNoteProcessed ──
  mcp = makeMcp((tool) => tool === 'crm.fileNote' ? struct({ id: 'N7' }) : tool === 'crm.markNoteProcessed' ? struct({ ok: true }) : boom);
  conn = new McpCrmConnector(ownerBinding, mcp, DEFAULT_MCP_CRM_TOOLS);
  const filed = await conn.fileNote({ leadId: 'L1', text: 'ship it', createdAt: '2026-09-19T00:00:00.000Z' });
  assert.equal(filed.id, 'N7'); assert.equal(filed.leadId, 'L1'); assert.equal(filed.text, 'ship it');
  await conn.markNoteProcessed('N7');
  assert.equal(mcp.calls[1].tool, 'crm.markNoteProcessed');
  assert.equal(mcp.calls[1].args.noteId, 'N7');

  // ── 5) write-back is fail-closed OVER THE WIRE: a client CRM never gets dev links / price ──
  mcp = makeMcp(() => struct({ ok: true }));
  const clientConn = new McpCrmConnector(clientBinding, mcp, DEFAULT_MCP_CRM_TOOLS);
  await clientConn.writeBack({ leadId: 'c1', crmId: 'client-remote', status: 'ready-for-review', summary: 'Done.', devLinks: [{ label: 'x', url: 'https://secret' }], estimatedMarketPriceUsd: 4200 });
  const sent = mcp.calls[0].args.result;
  assert.equal(sent.devLinks, undefined, 'dev links stripped before leaving the process');
  assert.equal(sent.estimatedMarketPriceUsd, undefined, 'internal price stripped before leaving the process');
  assert.equal(sent.summary, 'Done.', 'the client still gets their deliverable summary');

  // ── 6) capture adapter → crm.captureContact ──
  mcp = makeMcp((tool) => tool === 'crm.captureContact' ? struct({ contactId: 'C1', auditHash: 'h1' }) : boom);
  const adapter = createMcpCrmCaptureAdapter(mcp, DEFAULT_MCP_CRM_TOOLS, ownerBinding);
  const captured = await adapter.capture({ tenantId: 'primary', name: 'Ada', phone: '5551234567' });
  assert.equal(captured.contactId, 'C1');
  assert.equal(captured.adapterId, 'mcp:ronin-remote', 'the ledger will name the remote CRM');
  assert.equal(mcp.calls[0].args.name, 'Ada');

  // ── 7) an MCP failure THROWS (so the loop leaves the note pending / planCrm records FAILED) ──
  const failMcp = makeMcp(() => boom);
  const failConn = new McpCrmConnector(ownerBinding, failMcp, DEFAULT_MCP_CRM_TOOLS);
  await assert.rejects(() => failConn.upsertLead({ name: 'z' }), /MCP CRM upsertLead failed/, 'a failed tool call throws');

  // ── 8) registerMcpCrmBinding points the tenant's WHOLE spine at the remote CRM ──
  const wired = makeMcp((tool) => tool === 'crm.captureContact' ? struct({ contactId: 'C9' }) : struct({ ok: true }));
  registerMcpCrmBinding({ tenantId: 'client-tenant', binding: clientBinding, mcp: wired });
  assert.ok(resolveTenantCrmConnector('client-tenant') instanceof McpCrmConnector, 'routes+loop now resolve the MCP connector for this tenant');
  assert.equal(resolveCrmCaptureAdapter('client-tenant').id, 'mcp:client-remote', 'planCrm capture now routes to the remote CRM for this tenant');
  assert.equal(resolveCrmCaptureAdapter('other-tenant').id, 'local-crm-core', 'other tenants are unaffected (still local)');

  __resetCrmRegistry(); __resetTenantCrmConnectors(); __resetCrmCaptureAdapters(); __resetLocalConnectorCache();
  console.log('PASS crm-connector-mcp — remote CRM over MCP tool calls: every OperableCrmConnector method maps+parses (structuredContent + text-JSON), fail-closed write-back over the wire, capture adapter, MCP failures throw, and registerMcpCrmBinding points a tenant\'s whole spine (connector + planCrm capture) at the remote server');
  console.log('\nALL PASS — the fulfilment spine is genuinely CRM-agnostic: local SQLite or any remote MCP CRM, same governed path');
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
