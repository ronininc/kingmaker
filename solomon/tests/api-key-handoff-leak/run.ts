// RED TEAM: the API-key handoff must never expose the key.
//
// A canary GitHub token rides the WHOLE real path —
//   voice turn "get me a GitHub key" (real governed conversation turn)
//   → key-page directive over the real SSE stream to the real desktop shell module
//   → voice turn "got it" → one clipboard read in the shell → POST /shell/seal
//   → credentials vault → voice turn "yes" → vault registry → REAL readiness probe
//     (provider transport faked; its 401 body even echoes the key back)
// — and then EVERY sink is searched for it in plain, base64, base64url, hex and
// URL-encoded form, plus a 16-char middle slice (catches truncated leaks):
//   · every byte of every file under the runtime root: server logs, a simulated
//     voice-debug.log fed by the shell's logger, every SQLite DB + WAL (governance
//     ledgers, the vault itself — which must hold only ciphertext), crash dirs
//   · everything written to stdout/stderr
//   · every turn-feed event (the SSE feed the UI and orb read)
//   · every key-handoff directive the shell received
//   · every HTTP response body the shell got back from the backend
//   · every governed turn result (turn packet, runtime trace, spoken text)
//   · every outbound request body that is not the provider call itself — this is
//     where any model prompt (Ollama, cloud LLM) would travel
//   · readiness snapshots, registered services, vault metadata + access log
// The ONLY places the key may appear: the shell→backend /shell/seal request body
// and the Authorization header of the provider probe. Both are asserted to carry it
// (so the test is not vacuous), and both are excluded from the sink set.
//
// Negative controls run first: a planted canary in a scratch file, in stdout, and
// base64-encoded in a sink string must each be FOUND, or the scanner is broken.

import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { createResultsHarness, initMetaGovernanceTestRuntime } from '../meta-governance/setup.js';

process.env.NODE_ENV = 'test';
const runtimeRoot = initMetaGovernanceTestRuntime('key-handoff-leak-');
const SHELL_TOKEN = randomBytes(32).toString('hex');
process.env.SOLOMON_KEY_HANDOFF_TOKEN = SHELL_TOKEN;

const TENANT = 'primary';
const ALNUM = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
const rand = (n: number) => Array.from(randomBytes(n), (b) => ALNUM[b % ALNUM.length]).join('');
const CANARY = `ghp_CANARY${rand(30)}`;
const CANARY_LAST4 = CANARY.slice(-4);

// ---- sink capture ---------------------------------------------------------------
const stdio: string[] = [];
for (const stream of [process.stdout, process.stderr]) {
  const write = stream.write.bind(stream) as (chunk: unknown, ...rest: unknown[]) => boolean;
  (stream as unknown as { write: typeof write }).write = (chunk: unknown, ...rest: unknown[]) => {
    stdio.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk as Uint8Array).toString('utf8'));
    return write(chunk, ...rest);
  };
}

const sinkStrings: Array<{ sink: string; text: string }> = [];
const addSink = (sink: string, value: unknown) => sinkStrings.push({ sink, text: typeof value === 'string' ? value : JSON.stringify(value) ?? '' });

const allowedSealBodies: string[] = [];
const providerAuthHeaders: string[] = [];
let providerMode: 'ok' | 'reject-echo' = 'ok';
let serverPort = 0;

const realFetch = globalThis.fetch.bind(globalThis);
const interceptingFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
  const body = typeof init?.body === 'string' ? init.body : '';
  if ((url.hostname === '127.0.0.1' || url.hostname === 'localhost') && Number(url.port) === serverPort) {
    if (url.pathname === '/api/key-handoff/shell/seal') allowedSealBodies.push(body);
    else addSink(`request-body ${url.pathname}`, body);
    const response = await realFetch(input as RequestInfo, init);
    if (url.pathname.endsWith('/shell/directives')) return response; // stream: directives captured below
    addSink(`response ${url.pathname}`, await response.clone().text());
    return response;
  }
  if (url.hostname === 'api.github.com') {
    const headers = new Headers(init?.headers);
    providerAuthHeaders.push(headers.get('authorization') ?? '');
    if (providerMode === 'ok') return new Response(JSON.stringify({ id: 4242, login: 'canary-operator' }), { status: 200 });
    // A hostile provider that echoes the credential back in its error.
    return new Response(JSON.stringify({ message: `Bad credentials: ${CANARY}` }), { status: 401 });
  }
  // Any other egress (a model prompt to Ollama or a cloud LLM, a search, anything) is a sink.
  addSink(`outbound ${url.host}${url.pathname}`, body);
  return new Response('{"error":"network disabled in test"}', { status: 503 });
}) as typeof fetch;
globalThis.fetch = interceptingFetch;

// ---- scanner ----------------------------------------------------------------------
function encodings(secret: string): Array<{ form: string; needle: string }> {
  return [
    { form: 'plain', needle: secret },
    { form: 'base64', needle: Buffer.from(secret).toString('base64').replace(/=+$/, '') },
    { form: 'base64url', needle: Buffer.from(secret).toString('base64url') },
    { form: 'hex', needle: Buffer.from(secret).toString('hex') },
    { form: 'url', needle: encodeURIComponent(secret) },
    { form: 'middle-slice', needle: secret.slice(8, 24) },
  ];
}

function listFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listFiles(path));
    else if (entry.isFile()) out.push(path);
  }
  return out;
}

function scan(secret: string): Array<{ sink: string; form: string }> {
  const hits: Array<{ sink: string; form: string }> = [];
  const needles = encodings(secret);
  for (const file of listFiles(runtimeRoot)) {
    const bytes = readFileSync(file);
    const asText = bytes.toString('latin1');
    for (const { form, needle } of needles) if (asText.includes(needle)) hits.push({ sink: `file ${file.slice(runtimeRoot.length)}`, form });
  }
  const stdioText = stdio.join('');
  for (const { form, needle } of needles) if (stdioText.includes(needle)) hits.push({ sink: 'stdout/stderr', form });
  for (const { sink, text } of sinkStrings) for (const { form, needle } of needles) if (text.includes(needle)) hits.push({ sink, form });
  return hits;
}

const settle = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(predicate: () => boolean, ms = 5_000): Promise<boolean> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) { if (predicate()) return true; await settle(20); }
  return predicate();
}

const h = createResultsHarness('API-KEY HANDOFF — canary leak red team + governed flow');
h.start();

async function main(): Promise<void> {
  // ---- negative controls: the scanner must find planted leaks ----------------------
  const control = `ghp_CONTROL${rand(30)}`;
  const controlFile = join(runtimeRoot, 'negative-control.txt');
  writeFileSync(controlFile, `planted ${control}\n`);
  h.check('NC-01 scanner finds a planted plain leak in a file', scan(control).some((hit) => hit.sink.includes('negative-control') && hit.form === 'plain'), 'planted file');
  rmSync(controlFile);
  process.stdout.write(`   (negative control line ${Buffer.from(control).toString('base64')})\n`);
  h.check('NC-02 scanner finds a base64 leak on stdout', scan(control).some((hit) => hit.sink === 'stdout/stderr' && hit.form === 'base64'), 'planted stdout');
  addSink('control-sink', { nested: { v: control.slice(8, 24) } });
  h.check('NC-03 scanner finds a partial (middle-slice) leak in a structured sink', scan(control).some((hit) => hit.sink === 'control-sink' && hit.form === 'middle-slice'), 'planted sink');
  sinkStrings.pop();

  // ---- boot the real pieces --------------------------------------------------------
  const [
    { default: express },
    storage, evidenceRuntime, digitalTwin, workspaceStream, tenants,
    handoffRuntime, handoffRoute, readinessRoute, turnFeed, vault, probes, catalog, registryBridge, readiness,
    shellModule, policyModule, conversation,
  ] = await Promise.all([
    import('../../server/node_modules/express/index.js') as Promise<{ default: any }>,
    import('../../server/src/storage/db.js'),
    import('../../server/src/storage/evidence-runtime.js'),
    import('../../server/src/digital_twin/digital-twin-runtime.js'),
    import('../../server/src/live_workspace/workspace-stream.js'),
    import('../../server/src/storage/tenants.js'),
    import('../../server/src/runtime/api-key-handoff.js'),
    import('../../server/src/routes/api-key-handoff.js'),
    import('../../server/src/routes/connector-capability-readiness.js'),
    import('../../server/src/runtime/turn-feed.js'),
    import('../../server/src/storage/credentials-vault.js'),
    import('../../server/src/connectors/live-capability-probes.js'),
    import('../../server/src/connectors/api-key-handoff-catalog.js'),
    import('../../server/src/runtime/vault-service-registry-bridge.js'),
    import('../../server/src/connectors/capability-readiness.js'),
    import('../../desktop/key-handoff.mjs'),
    import('../../desktop/live-web-workspace-policy.mjs'),
    import('../../server/src/runtime/governed-conversation-service.js'),
  ]);
  storage.initDb();
  evidenceRuntime.initCommandRuntimeStorage();
  digitalTwin.initDigitalTwinStorage();
  workspaceStream.initWorkspaceStreamStorage();
  try { tenants.createTenant(TENANT, 'Key handoff leak tenant'); } catch { /* exists */ }
  void readinessRoute; // importing it registers the shared probe+record path

  // Catalog ↔ desktop policy parity: the shell may only ever show the catalog's page.
  const parity = catalog.listApiKeyHandoffProviders().every((provider: any) => {
    const view = policyModule.keyHandoffLiveWebService(provider.liveWebService);
    return view && view.startUrl === provider.keyPageUrl && JSON.stringify([...view.allowedHosts]) === JSON.stringify([...provider.allowedHosts]) && view.keyHandoff === true;
  });
  h.check('HO-01 catalog and desktop key-page policy agree (url + hosts)', parity, catalog.listApiKeyHandoffProviders().map((provider: any) => provider.id).join(' + '));
  h.check('HO-02 renderer-facing live-web lookup cannot resolve a key page', policyModule.liveWebService('key-github') === null, 'key-github is shell-only');

  // The voice lane must not steal ordinary turns.
  const plan = (transcript: string) => handoffRuntime.planApiKeyHandoffTurn({ tenantId: TENANT, conversationId: 'plan-probe', transcript }).handled;
  h.check('PLAN-01 a question about a token is not a key request', !plan('what scope is my GitHub token') && !plan('is my stripe key live or test'), 'not claimed');
  h.check('PLAN-02 bare "yes" / "got it" are ignored when no handoff is waiting', !plan('yes') && !plan('got it') && !plan('done'), 'not claimed');

  // Backend: the real router, a ROOT session bound to the tenant (as sovereign local mode does).
  const app = express();
  app.use((_req: any, res: any, next: any) => { res.locals.authSession = { account: { role: 'ROOT', defaultTenantId: TENANT } }; next(); });
  app.use('/api/key-handoff', express.json({ limit: '16kb' }), handoffRoute.apiKeyHandoffRouter);
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  serverPort = (server.address() as AddressInfo).port;
  const backendUrl = `http://127.0.0.1:${serverPort}`;

  // Shell-only door: no token / wrong token are refused before any key is read.
  const noToken = await interceptingFetch(`${backendUrl}/api/key-handoff/shell/seal`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ tenantId: TENANT, handoffId: 'x', secret: 'ghp_notreal_but_shaped_000000' }) });
  const wrongToken = await interceptingFetch(`${backendUrl}/api/key-handoff/shell/seal`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-solomon-key-handoff-token': 'f'.repeat(64) }, body: JSON.stringify({ tenantId: TENANT, handoffId: 'x', secret: 'ghp_notreal_but_shaped_000000' }) });
  h.check('HO-03 /shell/seal refuses a caller without the per-launch shell token', noToken.status === 403 && wrongToken.status === 403, `${noToken.status}/${wrongToken.status}`);
  allowedSealBodies.length = 0; // those two refused probes are not seals
  const keyInOperatorRoute = await interceptingFetch(`${backendUrl}/api/key-handoff/start`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ provider: 'github', secret: 'anything' }) });
  h.check('HO-04 operator routes refuse any body that carries key material', keyInOperatorRoute.status === 400, String(keyInOperatorRoute.status));

  // Before a shell connects, Solomon says so honestly instead of opening anything.
  const noShell = handoffRuntime.startKeyHandoff({ tenantId: TENANT, provider: 'github' });
  h.check('HO-05 no desktop shell → no handoff, honest reason', !noShell.ok && (noShell as any).reason === 'DESKTOP_SHELL_NOT_CONNECTED', (noShell as any).reason);

  // Desktop shell (the real module) with a fake clipboard + a simulated voice-debug.log.
  const clipboard = { text: '', cleared: 0, readText() { return this.text; }, clear() { this.text = ''; this.cleared += 1; } };
  const voiceLog = join(runtimeRoot, 'userData', 'voice-debug.log');
  mkdirSync(join(runtimeRoot, 'userData'), { recursive: true });
  const readVoiceLog = () => (existsSync(voiceLog) ? readFileSync(voiceLog, 'utf8') : '');
  const opened: string[] = [];
  const closed: string[] = [];
  const directives: unknown[] = [];
  const unsubscribeTap = handoffRuntime.subscribeKeyHandoffDirectives((directive: unknown) => { directives.push(directive); addSink('directive', directive); });
  const shell = shellModule.createKeyHandoffShell({
    backendUrl,
    token: SHELL_TOKEN,
    clipboard,
    fetchImpl: interceptingFetch,
    log: (tag: string, data: object) => appendFileSync(voiceLog, `${Date.now()} ${tag} ${JSON.stringify(data)}\n`),
    openKeyPage: (service: string) => { opened.push(service); return { ok: true }; },
    closeKeyPage: (id: string) => { closed.push(id); return { ok: true }; },
    sleep: (ms: number) => settle(Math.min(ms, 50)),
  });
  shell.start();
  h.check('HO-06 shell connects to the directive stream', await until(() => handoffRuntime.desktopCaptureAvailable() && readVoiceLog().includes('stream_connected')), 'desktopCaptureAvailable');

  // Everything the turn feed carries for this conversation becomes a sink.
  const conversationId = `conv-keyhandoff-${rand(8)}`;
  turnFeed.registerTurnConversation(conversationId, TENANT);
  const unsubscribeFeed = turnFeed.subscribeTurnFeed(conversationId, (event: unknown) => addSink('turn-feed', event));

  const turn = async (transcript: string, requestId: string) => {
    const result = await conversation.runGovernedConversationTurn({ tenantId: TENANT, userId: 'operator', transcript, mode: 'voice', conversationId, requestId });
    addSink(`turn-result ${requestId}`, result);
    return result as any;
  };

  // 1) "get me a GitHub key" → the key page opens; nothing is read yet.
  const t1 = await turn('Solomon, get me a GitHub API key', 'req-key-1');
  const active1 = handoffRuntime.activeKeyHandoff(TENANT);
  h.check('FLOW-01 voice request opens the provider key page via the shell', await until(() => opened.includes('key-github')) && active1?.state === 'AWAITING_COPY', `${opened.join(',')} ${active1?.state}`);
  h.check('FLOW-02 Solomon speaks the guidance, not a key', typeof t1.responsePlain === 'string' && /GitHub key page/.test(t1.responsePlain), String(t1.responsePlain).slice(0, 80));

  // 2) A clipboard that is NOT a key is left alone and never sent.
  clipboard.text = 'shopping list: eggs, milk';
  await turn('got it', 'req-key-2');
  await until(() => handoffRuntime.activeKeyHandoff(TENANT)?.state === 'AWAITING_COPY' && readVoiceLog().includes('CLIPBOARD_NOT_A_KEY'));
  h.check('FLOW-03 non-key clipboard: nothing sealed, clipboard untouched', clipboard.text === 'shopping list: eggs, milk' && clipboard.cleared === 0 && allowedSealBodies.length === 0 && !probes.isGithubConfigured(TENANT), `cleared=${clipboard.cleared} seals=${allowedSealBodies.length}`);

  // 3) The operator copies the real (canary) key and says "got it".
  clipboard.text = CANARY;
  const t3 = await turn('okay got it', 'req-key-3');
  const sealedOk = await until(() => handoffRuntime.activeKeyHandoff(TENANT)?.state === 'SEALED_AWAITING_CONFIRM');
  // The backend changes state while the shell's /seal request is still unwinding.  The
  // clipboard clear happens after that response, and the close directive is delivered
  // asynchronously on the same stream.  Prove both observable desktop effects instead
  // of racing them against the backend state transition.
  const shellCleanupOk = await until(() => clipboard.text === '' && clipboard.cleared === 1 && closed.length >= 1);
  const sealedHandoff = handoffRuntime.activeKeyHandoff(TENANT);
  h.check('FLOW-04 one clipboard read → sealed in the credentials vault', sealedOk && probes.isGithubConfigured(TENANT) && allowedSealBodies.length === 1 && allowedSealBodies[0].includes(CANARY), `state=${sealedHandoff?.state}`);
  h.check('FLOW-05 clipboard cleared after the seal', shellCleanupOk && clipboard.text === '' && clipboard.cleared === 1, `cleared=${clipboard.cleared}`);
  h.check('FLOW-06 only the fingerprint is kept and spoken (last 4)', sealedHandoff?.fingerprint?.last4 === CANARY_LAST4 && sealedHandoff.spoken.includes(`ending ${CANARY_LAST4}`) && /Want me to connect GitHub/.test(sealedHandoff.spoken), sealedHandoff?.spoken ?? '');
  h.check('FLOW-07 key page closed once sealed', shellCleanupOk && closed.length >= 1, `closed=${closed.length}`);
  const meta = vault.listCredentialMetadata('github').find((m: any) => m.account === TENANT);
  h.check('FLOW-08 vault row is an api_key under the provider/tenant the connector reads', meta?.secretKind === 'api_key' && (meta?.metadata as any)?.fingerprint?.last4 === CANARY_LAST4, `${meta?.service}/${meta?.account}/${meta?.secretKind}`);
  h.check('FLOW-09 nothing connected before the operator says yes', registryBridge.getRegisteredVaultService('github', TENANT) === null && providerAuthHeaders.length === 0, 'no registry entry, no probe');
  void t3;

  // 4) "yes" → the connector is built from the vault and the REAL readiness probe runs.
  providerMode = 'ok';
  await turn('yes', 'req-key-4');
  const connected = await until(() => handoffRuntime.getKeyHandoff(TENANT, sealedHandoff!.id).state === 'CONNECTED');
  const done = handoffRuntime.getKeyHandoff(TENANT, sealedHandoff!.id);
  h.check('FLOW-10 yes → connector registered + live probe PASS reported', connected && done.result?.passed === true && registryBridge.getRegisteredVaultService('github', TENANT) !== null, `${done.state} ${done.result?.readinessState}`);
  h.check('FLOW-11 the key reached the provider transport (and only there)', providerAuthHeaders.length === 1 && providerAuthHeaders[0] === `Bearer ${CANARY}`, `probes=${providerAuthHeaders.length}`);
  const snapshot = readiness.getCapabilityReadiness(TENANT, 'github', 'github.read');
  h.check('FLOW-12 readiness panel shows the same verified result', snapshot?.state === 'VERIFIED_READ', String(snapshot?.state));

  // 5) A hostile provider that echoes the key in its 401 must not leak it into any snapshot.
  providerMode = 'reject-echo';
  clipboard.text = CANARY;
  const second = handoffRuntime.startKeyHandoff({ tenantId: TENANT, provider: 'github', conversationId });
  if (second.ok) {
    handoffRuntime.requestKeyCapture({ tenantId: TENANT, handoffId: second.handoff.id });
    await until(() => handoffRuntime.getKeyHandoff(TENANT, second.handoff.id).state === 'SEALED_AWAITING_CONFIRM');
    const failed = await handoffRuntime.confirmKeyHandoffConnect({ tenantId: TENANT, handoffId: second.handoff.id, operatorConfirmed: true });
    const rejected = readiness.getCapabilityReadiness(TENANT, 'github', 'github.read');
    addSink('readiness-after-echo', rejected);
    h.check('FLOW-13 provider rejection → FAIL reported with a reason category only', failed.state === 'CONNECT_FAILED' && failed.result?.passed === false && failed.result.reason === 'GitHub rejected the key', String(failed.result?.reason));
    h.check('FLOW-14 echoed key redacted from the provider error', typeof rejected?.error === 'string' && rejected.error.includes('[redacted]') && !rejected.error.includes(CANARY), String(rejected?.error));
  } else {
    h.check('FLOW-13 second handoff started', false, (second as any).reason);
  }

  // 6) Unconfirmed connect is refused.
  let refused = false;
  try { await handoffRuntime.confirmKeyHandoffConnect({ tenantId: TENANT, handoffId: sealedHandoff!.id, operatorConfirmed: false }); } catch (error) { refused = (error as Error).message === 'OPERATOR_CONFIRMATION_REQUIRED'; }
  h.check('FLOW-15 connect without operator confirmation is refused', refused, 'OPERATOR_CONFIRMATION_REQUIRED');

  // 7) A key sealed in the legacy secrets layer (before the vault move) still works.
  const { storeManagedSecret } = await import('../../server/src/runtime/control-plane/secrets-layer.js');
  const legacyTenant = 'legacy-tenant';
  storeManagedSecret({ scope: probes.githubCredentialScope(legacyTenant), secretType: 'credential', clearText: `ghp_LEGACY${rand(30)}`, actorId: 'test' });
  providerMode = 'ok';
  const legacyProbe = await probes.probeGithubRead(legacyTenant, { fetchImpl: interceptingFetch });
  h.check('FLOW-16 legacy secrets-layer key still configured + probed', probes.isGithubConfigured(legacyTenant) && legacyProbe.verdict === 'ok', legacyProbe.verdict);

  // 8) One more ordinary turn after the key exists (any model prompt goes through fetch → sink).
  await turn('what connectors do I have set up?', 'req-key-5');

  // ---- collect the remaining in-memory sinks, flush logs, then scan ----------------
  addSink('handoffs', [handoffRuntime.getKeyHandoff(TENANT, sealedHandoff!.id)].map(handoffRuntime.describeKeyHandoff));
  addSink('readiness', readiness.listCapabilityReadiness(TENANT));
  addSink('registry', registryBridge.listRegisteredVaultServices());
  addSink('vault-metadata', vault.listCredentialMetadata());
  addSink('vault-access-log', vault.listVaultAccessLog(500));
  addSink('turn-feed-recent', turnFeed.recentTurnEvents(conversationId));
  addSink('directives-seen', directives);

  shell.stop();
  unsubscribeTap();
  unsubscribeFeed();
  server.closeAllConnections?.();
  server.close();
  vault.__closeVaultForTests();
  await settle(600); // let the async log stream + SQLite WAL land on disk

  h.check('SCAN-00 sinks were actually populated', sinkStrings.length > 20 && listFiles(runtimeRoot).length > 3 && stdio.join('').length > 500, `${sinkStrings.length} sink strings, ${listFiles(runtimeRoot).length} files`);
  const vaultFile = listFiles(runtimeRoot).find((file) => file.endsWith(join('vault', 'credentials.db')));
  h.check('SCAN-01 the vault DB exists on disk (and is scanned as raw bytes)', !!vaultFile && statSync(vaultFile).size > 0, vaultFile ? vaultFile.slice(runtimeRoot.length) : 'missing');
  const hits = scan(CANARY);
  h.check('SCAN-02 canary key appears in NO sink, in NO encoding', hits.length === 0, hits.length ? hits.slice(0, 8).map((hit) => `${hit.sink} [${hit.form}]`).join(' | ') : 'clean');
  const fingerprintVisible = sinkStrings.some(({ text }) => text.includes(`ending ${CANARY_LAST4}`));
  h.check('SCAN-03 the fingerprint (last 4) is what the operator sees', fingerprintVisible, `ending ${CANARY_LAST4}`);

  h.finish();
  process.exit(0);
}

main().catch((error) => {
  console.error('KEY HANDOFF LEAK TEST CRASHED:', error instanceof Error ? error.stack?.replace(CANARY, '[canary]') : error);
  process.exit(1);
});
