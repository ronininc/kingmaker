#!/usr/bin/env tsx
// Proof of SYSTEM_MAP GAP #9: a GENERIC MCP connector that registers any
// MCP server (http transport) as a first-class governed connector, enumerates
// its advertised tools, and invokes a tool through the governed
// propose -> approve -> execute path, with credential vaulting.
//
// A real minimal MCP server is spun up over HTTP (node:http) — no fetch mock —
// so the assertion that "the governed path really called the MCP server" is
// backed by the mock server's own received-request log, not by a stub.
//
// The mock now speaks the MCP lifecycle (initialize -> notifications/initialized) because the connector is
// protocol-complete. `received` logs TOOL traffic (tools/*) exactly as before; `handshake` logs lifecycle
// traffic, and every zero-traffic assertion checks BOTH logs (stricter than before).
// MCP-10..13 extend the proof: the official SDK's STATEFUL server (base code: MCP_HTTP_400), the 'mcp'
// network policy (OFFLINE blocks a remote server with zero fetch attempts), the transport timeout, and
// transport failures counting toward the connector breaker.
import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { initMetaGovernanceTestRuntime, bootstrapMetaGovernanceStorage } from '../meta-governance/setup.js';

interface JsonRpcRequestLog { method: string; params: Record<string, unknown>; authorization: string | null; protocolHeader: string | null; sessionId: string | null; }

async function main(): Promise<void> {
  initMetaGovernanceTestRuntime('solomon-generic-mcp-connector-');
  await bootstrapMetaGovernanceStorage();

  // Hermetic egress spy: every fetch is recorded; a non-loopback destination is refused HERE (the test never
  // touches the network), so "zero remote attempts" is observed, not assumed.
  const realFetch = globalThis.fetch;
  const remoteAttempts: string[] = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url);
    if (!['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) {
      remoteAttempts.push(url.toString());
      throw new TypeError(`TEST: remote egress refused by the spy (${url.hostname})`);
    }
    return realFetch(input as string, init);
  }) as typeof fetch;

  const secrets = await import('../../server/src/runtime/control-plane/secrets-layer.js');
  const { ConnectorOrchestrationRuntime } = await import('../../server/src/runtime/connector-orchestration-runtime.js');
  const { isSecretReferenceResolvable, __setConnectorTransportTimeoutForTests, __resetConnectorTransportBreakers } = await import('../../server/src/runtime/connector-transports.js');

  // ── a minimal, real MCP server over HTTP (streamable JSON-RPC transport) ──
  const received: JsonRpcRequestLog[] = [];
  const handshake: JsonRpcRequestLog[] = [];
  const EXPECTED_TOKEN = 'mcp-vaulted-bearer-token-9f8e7d6c';
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      if (req.method === 'DELETE') { handshake.push({ method: 'DELETE', params: {}, authorization: req.headers.authorization ?? null, protocolHeader: null, sessionId: String(req.headers['mcp-session-id'] ?? '') || null }); res.statusCode = 200; res.end(); return; }
      if (req.method !== 'POST') { res.statusCode = 405; res.end(); return; }
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { method: string; params?: Record<string, unknown>; id?: number };
      const entry: JsonRpcRequestLog = { method: body.method, params: body.params ?? {}, authorization: req.headers.authorization ?? null, protocolHeader: String(req.headers['mcp-protocol-version'] ?? '') || null, sessionId: String(req.headers['mcp-session-id'] ?? '') || null };
      if (String(body.method).startsWith('tools/')) received.push(entry); else handshake.push(entry);
      if (body.id === undefined) { res.statusCode = 202; res.end(); return; } // a notification
      res.setHeader('content-type', 'application/json');
      if (body.method === 'initialize') {
        res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { protocolVersion: String(body.params?.protocolVersion ?? '2025-03-26'), capabilities: { tools: {} }, serverInfo: { name: 'mock-mcp', version: '1.0.0' } } }));
        return;
      }
      if (body.method === 'tools/list') {
        res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { tools: [
          { name: 'echo', description: 'Echoes the provided message back.', inputSchema: { type: 'object', properties: { message: { type: 'string' } } } },
          { name: 'add', description: 'Adds two numbers.', inputSchema: { type: 'object', properties: { a: { type: 'number' }, b: { type: 'number' } } } },
        ] } }));
        return;
      }
      if (body.method === 'tools/call') {
        const args = (body.params?.arguments ?? {}) as Record<string, unknown>;
        const name = String(body.params?.name ?? '');
        if (name === 'echo') { res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { content: [{ type: 'text', text: String(args.message ?? '') }], isError: false } })); return; }
        res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { content: [{ type: 'text', text: 'unknown tool' }], isError: true } }));
        return;
      }
      res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, error: { code: -32601, message: 'Method not found' } }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;
  const serverUrl = `http://127.0.0.1:${port}/mcp`;

  const tenantId = 'primary';
  const runtime = new ConnectorOrchestrationRuntime(`${process.env.SOLOMON_DATA_DIR}/generic-mcp-connector-store.json`);
  const scope = `connector/${tenantId}/mcp_generic`;
  const reference = `sealed:${scope}:credential`;

  try {
    // ── MCP-01: the adapter is a first-class registered connector ─────────
    const adapters = runtime.listAdapters(tenantId);
    const mcpAdapter = adapters.find((a) => a.adapterId === 'mcp_generic');
    assert.ok(mcpAdapter, 'mcp_generic must be a registered connector adapter');
    assert.equal(mcpAdapter!.configured, false, 'an unregistered MCP server must not read as configured');
    console.log('PASS MCP-01 mcp_generic is a first-class registered connector adapter');

    // ── MCP-02: without a registered credential, a listTools proposal is CONFIG_REQUIRED and NOTHING is called ──
    const preCredProposal = runtime.createProposal({ tenantId, adapterId: 'mcp_generic', actionKind: 'read', naturalLanguageRequest: 'list tools on the unregistered MCP server', owner: 'operator', resources: ['mcp server target'], payload: { providerServiceId: 'mcp', providerActionId: 'listTools' } });
    runtime.approveProposal({ tenantId, proposalId: preCredProposal.proposalId, operatorConfirmed: true, approvedBy: 'operator', approvalAuthMethod: 'SESSION' });
    const preCredExec = await runtime.executeApproved({ tenantId, proposalId: preCredProposal.proposalId, operatorConfirmed: true });
    assert.equal(preCredExec.state, 'CONFIG_REQUIRED');
    assert.equal(preCredExec.providerTransportExecuted, false);
    assert.equal(received.length, 0, 'no request may reach the MCP server before a credential is vaulted');
    assert.equal(handshake.length, 0, 'not even an initialize may reach the MCP server before a credential is vaulted');
    console.log('PASS MCP-02 governed path blocks execution (CONFIG_REQUIRED) with zero MCP traffic until a credential is registered');

    // ── credential vaulting: register the MCP server (url + bearer token) as a sealed secret ──
    secrets.storeManagedSecret({
      scope,
      secretType: 'credential',
      clearText: JSON.stringify({ serverUrl, headers: { authorization: `Bearer ${EXPECTED_TOKEN}` } }),
      actorId: 'test-operator',
      metadata: { tenantId, adapterId: 'mcp_generic' },
    });
    const credential = runtime.registerCredential({ tenantId, adapterId: 'mcp_generic', scopes: ['mcp.tools.read'], secretReference: reference, tokenRefreshReady: true });
    assert.equal(credential.secretStored, true);
    assert.equal(isSecretReferenceResolvable(reference), true);
    assert.ok(!JSON.stringify(credential).includes(EXPECTED_TOKEN), 'the vaulted bearer token must never appear in the credential status object');
    assert.equal(runtime.listAdapters(tenantId).find((a) => a.adapterId === 'mcp_generic')?.configured, true);
    console.log('PASS MCP-03 the MCP server is registered as a governed connector via a sealed vaulted credential (no plaintext leak)');

    // ── MCP-04: registered but only read-scoped — a write-shaped callTool proposal is BLOCKED for missing scope ──
    const scopeShortProposal = runtime.createProposal({ tenantId, adapterId: 'mcp_generic', actionKind: 'apply', naturalLanguageRequest: 'invoke echo before the execute scope is granted', owner: 'operator', resources: ['tool target', 'tool arguments'], payload: { providerServiceId: 'mcp', providerActionId: 'callTool', toolName: 'echo', toolArguments: { message: 'should not run' } } });
    runtime.approveProposal({ tenantId, proposalId: scopeShortProposal.proposalId, operatorConfirmed: true, approvedBy: 'operator', approvalAuthMethod: 'SESSION' });
    const scopeShortExec = await runtime.executeApproved({ tenantId, proposalId: scopeShortProposal.proposalId, operatorConfirmed: true });
    assert.equal(scopeShortExec.state, 'BLOCKED');
    assert.match(scopeShortExec.summary, /required capability scope/);
    assert.equal(received.length, 0, 'a scope-blocked proposal must reach the MCP server zero times');
    assert.equal(handshake.length, 0, 'a scope-blocked proposal must not even initialize a session');
    console.log('PASS MCP-04 governed scope check applies to the generic MCP adapter exactly like every other connector (BLOCKED, no traffic)');

    // Grant the execute scope too, for the rest of the proof.
    runtime.registerCredential({ tenantId, adapterId: 'mcp_generic', scopes: ['mcp.tools.read', 'mcp.tools.execute'], secretReference: reference, tokenRefreshReady: true });

    // ── MCP-05: without operator approval, execution is refused (governance gate) ──
    const unapprovedProposal = runtime.createProposal({ tenantId, adapterId: 'mcp_generic', actionKind: 'read', naturalLanguageRequest: 'list tools without approval', owner: 'operator', resources: ['mcp server target'], payload: { providerServiceId: 'mcp', providerActionId: 'listTools' } });
    const unapprovedExec = await runtime.executeApproved({ tenantId, proposalId: unapprovedProposal.proposalId, operatorConfirmed: true });
    assert.equal(unapprovedExec.state, 'AWAITING_APPROVAL');
    assert.equal(unapprovedExec.providerTransportExecuted, false);
    assert.equal(received.length, 0, 'an unapproved proposal must not reach the MCP server');
    assert.equal(handshake.length, 0, 'an unapproved proposal must not even initialize a session');
    console.log('PASS MCP-05 execution without an approved proposal is refused before any MCP traffic (operator-confirmation gate)');

    // ── MCP-06: approved + credentialed listTools proposal actually calls the real MCP server and enumerates its tools ──
    const listProposal = runtime.createProposal({ tenantId, adapterId: 'mcp_generic', actionKind: 'read', naturalLanguageRequest: 'enumerate the tools advertised by the registered MCP server', owner: 'operator', resources: ['mcp server target'], payload: { providerServiceId: 'mcp', providerActionId: 'listTools' } });
    runtime.approveProposal({ tenantId, proposalId: listProposal.proposalId, operatorConfirmed: true, approvedBy: 'operator', approvalAuthMethod: 'SESSION' });
    const listExec = await runtime.executeApproved({ tenantId, proposalId: listProposal.proposalId, operatorConfirmed: true });
    assert.equal(listExec.state, 'EXECUTED');
    assert.equal(listExec.providerTransportExecuted, true);
    const listedTools = (listExec.output as { tools: Array<{ name: string }> }).tools;
    assert.deepEqual(listedTools.map((t) => t.name).sort(), ['add', 'echo']);
    assert.equal(received.length, 1);
    assert.equal(received[0].method, 'tools/list');
    assert.equal(received[0].authorization, `Bearer ${EXPECTED_TOKEN}`, 'the vaulted credential must be forwarded as the real Authorization header');
    // Protocol-complete: initialize + notifications/initialized precede the tool request, which then carries
    // the negotiated MCP-Protocol-Version header (the base connector sent a bare tools/list with id:1).
    assert.deepEqual(handshake.slice(0, 2).map((h) => h.method), ['initialize', 'notifications/initialized'], 'initialize + notifications/initialized must precede tools/list');
    assert.equal(handshake[0].params.protocolVersion, '2025-06-18');
    assert.equal(received[0].protocolHeader, '2025-06-18', 'tools/list must carry MCP-Protocol-Version after initialize');
    assert.equal(handshake[0].authorization, `Bearer ${EXPECTED_TOKEN}`, 'the vaulted header rides on the handshake too');
    console.log(`PASS MCP-06 governed execution lists the real MCP server's advertised tools: [${listedTools.map((t) => t.name).join(', ')}] (1 live HTTP request observed)`);

    // ── MCP-07: approved + credentialed callTool proposal invokes a real tool end-to-end ──
    const callProposal = runtime.createProposal({ tenantId, adapterId: 'mcp_generic', actionKind: 'apply', naturalLanguageRequest: 'invoke the echo tool through the governed MCP connector', owner: 'operator', resources: ['tool target', 'tool arguments'], payload: { providerServiceId: 'mcp', providerActionId: 'callTool', toolName: 'echo', toolArguments: { message: 'hello-governed-mcp' } } });
    runtime.approveProposal({ tenantId, proposalId: callProposal.proposalId, operatorConfirmed: true, approvedBy: 'operator', approvalAuthMethod: 'SESSION' });
    const callExec = await runtime.executeApproved({ tenantId, proposalId: callProposal.proposalId, operatorConfirmed: true });
    assert.equal(callExec.state, 'EXECUTED');
    assert.equal(callExec.providerTransportExecuted, true);
    const callOutput = callExec.output as { toolName: string; result: { content: Array<{ type: string; text: string }> } };
    assert.equal(callOutput.toolName, 'echo');
    assert.equal(callOutput.result.content[0].text, 'hello-governed-mcp');
    assert.equal(received.length, 2);
    assert.equal(received[1].method, 'tools/call');
    assert.deepEqual(received[1].params, { name: 'echo', arguments: { message: 'hello-governed-mcp' } });
    assert.equal(received[1].authorization, `Bearer ${EXPECTED_TOKEN}`);
    console.log('PASS MCP-07 governed execution invokes a real tool on the real MCP server and returns its exact result (2nd live HTTP request observed)');

    // ── MCP-08: the proposal/execution/audit records never carry the plaintext vaulted token ──
    const audits = runtime.listAudits(tenantId);
    const auditStr = JSON.stringify(audits);
    assert.ok(!auditStr.includes(EXPECTED_TOKEN), 'the audit trail must never leak the vaulted MCP bearer token');
    assert.ok(audits.some((a) => a.adapterId === 'mcp_generic' && a.status === 'EXECUTED'));
    console.log('PASS MCP-08 the full audit trail records governed MCP execution without leaking the vaulted credential');

    // ── MCP-09: revoking the credential immediately removes readiness and blocks further execution ──
    runtime.revokeCredential({ tenantId, adapterId: 'mcp_generic', reason: 'test revocation' });
    assert.equal(isSecretReferenceResolvable(reference), true, 'revocation removes runtime readiness, not the underlying sealed secret');
    assert.equal(runtime.listAdapters(tenantId).find((a) => a.adapterId === 'mcp_generic')?.configured, false);
    const revokedProposal = runtime.createProposal({ tenantId, adapterId: 'mcp_generic', actionKind: 'read', naturalLanguageRequest: 'list tools after revocation', owner: 'operator', resources: ['mcp server target'], payload: { providerServiceId: 'mcp', providerActionId: 'listTools' } });
    runtime.approveProposal({ tenantId, proposalId: revokedProposal.proposalId, operatorConfirmed: true, approvedBy: 'operator', approvalAuthMethod: 'SESSION' });
    const beforeRevokedCall = received.length;
    const beforeRevokedHandshake = handshake.filter((h) => h.method === 'initialize').length;
    const revokedExec = await runtime.executeApproved({ tenantId, proposalId: revokedProposal.proposalId, operatorConfirmed: true });
    assert.equal(revokedExec.state, 'CONFIG_REQUIRED');
    assert.equal(received.length, beforeRevokedCall, 'a revoked credential must reach the MCP server zero additional times');
    assert.equal(handshake.filter((h) => h.method === 'initialize').length, beforeRevokedHandshake, 'a revoked credential must not even initialize a session');
    console.log('PASS MCP-09 revoking the credential immediately fails execution closed, with no further MCP traffic');

    // Helper for the extended cases: vault a server config under its own secret type and run one proposal.
    const registerAt = (secretType: string, cfg: Record<string, unknown>) => {
      secrets.storeManagedSecret({ scope, secretType, clearText: JSON.stringify(cfg), actorId: 'test-operator', metadata: { tenantId, adapterId: 'mcp_generic' } });
      runtime.registerCredential({ tenantId, adapterId: 'mcp_generic', scopes: ['mcp.tools.read', 'mcp.tools.execute'], secretReference: `sealed:${scope}:${secretType}`, tokenRefreshReady: true });
    };
    const runProposal = async (payload: Record<string, unknown>, actionKind: 'read' | 'apply' = 'read') => {
      const proposal = runtime.createProposal({ tenantId, adapterId: 'mcp_generic', actionKind, naturalLanguageRequest: `mcp ${String(payload.providerActionId)}`, owner: 'operator', resources: ['mcp server target'], payload: { providerServiceId: 'mcp', ...payload } });
      runtime.approveProposal({ tenantId, proposalId: proposal.proposalId, operatorConfirmed: true, approvedBy: 'operator', approvalAuthMethod: 'SESSION' });
      return runtime.executeApproved({ tenantId, proposalId: proposal.proposalId, operatorConfirmed: true });
    };

    // ── MCP-10: the official SDK's STATEFUL Streamable-HTTP server through the governed lane ──
    const { loadSdk } = await import('../mcp-client-conformance/fixtures/sdk.mjs');
    const { buildDemoServer } = await import('../mcp-client-conformance/fixtures/demo-server.mjs');
    const { startHttpFixture } = await import('../mcp-client-conformance/fixtures/http-fixture.mjs');
    const loaded = loadSdk() as { sdk?: any; z?: any; error?: string };
    let sdkSkipped = false;
    if (loaded.error || !loaded.sdk) {
      sdkSkipped = true;
      console.log(`SKIP MCP-10 the official MCP SDK is not resolvable from server/package.json (${loaded.error})`);
    } else {
      const sdkServer = await startHttpFixture({ sdk: loaded.sdk, stateful: true, build: () => buildDemoServer({ sdk: loaded.sdk, z: loaded.z }) });
      try {
        registerAt('stateful', { serverUrl: sdkServer.url });
        const statefulList = await runProposal({ providerActionId: 'listTools' });
        assert.equal(statefulList.state, 'EXECUTED', `stateful SDK listTools must execute (got ${statefulList.state}: ${statefulList.summary})`);
        assert.ok((statefulList.output as { tools: Array<{ name: string }> }).tools.some((t) => t.name === 'echo'));
        const statefulCall = await runProposal({ providerActionId: 'callTool', toolName: 'echo', toolArguments: { message: 'stateful-governed' } }, 'apply');
        assert.equal(statefulCall.state, 'EXECUTED', `stateful SDK callTool must execute (got ${statefulCall.state}: ${statefulCall.summary})`);
        assert.equal((statefulCall.output as { result: { content: Array<{ text: string }> } }).result.content[0].text, 'stateful-governed');
        assert.ok(sdkServer.count('initialize') >= 2, 'each governed execution initializes a real MCP session');
        assert.ok(sdkServer.log.some((e: { http: string }) => e.http === 'DELETE'), 'the governed lane ends its session (DELETE) after the call');
        console.log('PASS MCP-10 the official SDK STATEFUL server (sessionIdGenerator: randomUUID) lists + calls through the governed lane (base connector: MCP_HTTP_400)');
      } finally {
        await sdkServer.close();
      }
    }

    // ── MCP-11: OFFLINE blocks a REMOTE MCP server before any egress; loopback stays allowed ──
    const priorOffline = process.env.SOLOMON_OFFLINE;
    process.env.SOLOMON_OFFLINE = '1';
    try {
      registerAt('remote', { serverUrl: 'https://mcp.remote.invalid/mcp' });
      const attemptsBefore = remoteAttempts.length;
      const offlineExec = await runProposal({ providerActionId: 'listTools' });
      assert.equal(offlineExec.state, 'BLOCKED', `a remote MCP server in OFFLINE mode must be BLOCKED (got ${offlineExec.state}: ${offlineExec.summary})`);
      assert.match(offlineExec.summary, /offline/i);
      assert.equal(offlineExec.providerTransportExecuted, false);
      assert.equal(remoteAttempts.length, attemptsBefore, 'zero fetch attempts may be made to a remote MCP server in OFFLINE mode');
      registerAt('credential-offline-loopback', { serverUrl, headers: { authorization: `Bearer ${EXPECTED_TOKEN}` } });
      const loopbackExec = await runProposal({ providerActionId: 'listTools' });
      assert.equal(loopbackExec.state, 'EXECUTED', `a LOOPBACK MCP server stays allowed in OFFLINE mode (got ${loopbackExec.state}: ${loopbackExec.summary})`);
      console.log('PASS MCP-11 the mcp network channel: OFFLINE blocks a remote MCP server with zero egress attempts; a loopback server still works');
    } finally {
      if (priorOffline === undefined) delete process.env.SOLOMON_OFFLINE; else process.env.SOLOMON_OFFLINE = priorOffline;
    }

    // ── MCP-12: a hung MCP server is bounded by the transport timeout (fail closed, not held open) ──
    const hungSockets = new Set<import('node:net').Socket>();
    const hung = createServer(() => { /* never answers */ });
    hung.on('connection', (socket) => { hungSockets.add(socket); });
    await new Promise<void>((resolve) => hung.listen(0, '127.0.0.1', resolve));
    __setConnectorTransportTimeoutForTests(400);
    __resetConnectorTransportBreakers();
    try {
      registerAt('hung', { serverUrl: `http://127.0.0.1:${(hung.address() as { port: number }).port}/mcp` });
      const started = Date.now();
      const bounded = await Promise.race([
        runProposal({ providerActionId: 'listTools' }),
        new Promise<'NO_TIMEOUT'>((resolve) => setTimeout(() => resolve('NO_TIMEOUT'), 5000)),
      ]);
      assert.notEqual(bounded, 'NO_TIMEOUT', 'a hung MCP server must not hold the governed call open (no timeout fired within 5 s)');
      const hungExec = bounded as Awaited<ReturnType<typeof runProposal>>;
      assert.equal(hungExec.state, 'FAILED');
      assert.match(hungExec.summary, /MCP_TIMEOUT|timed out/i);
      assert.ok(Date.now() - started < 4000, 'the timeout must fire near the configured bound');
      console.log(`PASS MCP-12 a hung MCP server fails closed after the transport timeout (${Date.now() - started} ms)`);
    } finally {
      for (const socket of hungSockets) socket.destroy();
      await new Promise<void>((resolve) => hung.close(() => resolve()));
    }

    // ── MCP-13: transport failures count toward the connector breaker (then nothing is sent) ──
    const refused = createServer();
    await new Promise<void>((resolve) => refused.listen(0, '127.0.0.1', resolve));
    const deadPort = (refused.address() as { port: number }).port;
    await new Promise<void>((resolve) => refused.close(() => resolve())); // the port now refuses connections
    registerAt('refused', { serverUrl: `http://127.0.0.1:${deadPort}/mcp` });
    // MCP-12 already recorded one transport failure; four more reach the threshold of five.
    for (let i = 0; i < 4; i += 1) {
      const failed = await runProposal({ providerActionId: 'listTools' });
      assert.equal(failed.state, 'FAILED');
      assert.equal((failed.output as { breakerOpen?: boolean } | null)?.breakerOpen, undefined, `attempt ${i + 1} must still reach the transport`);
    }
    const shorted = await runProposal({ providerActionId: 'listTools' });
    assert.equal(shorted.state, 'FAILED');
    assert.equal((shorted.output as { breakerOpen?: boolean } | null)?.breakerOpen, true, 'after repeated MCP transport failures the breaker must short-circuit the next call');
    __resetConnectorTransportBreakers();
    __setConnectorTransportTimeoutForTests(null);
    console.log('PASS MCP-13 MCP transport failures count toward the connector breaker; once open, nothing is sent');

    assert.equal(remoteAttempts.length, 0, 'the suite made zero remote egress attempts');
    console.log(`\ngeneric MCP connector governance proof PASSED (${received.length} real HTTP tool requests reached the mock MCP server)`);
    if (sdkSkipped) process.exitCode = 2;
  } finally {
    globalThis.fetch = realFetch;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

main().catch((error) => { console.error(error); process.exit(1); });
