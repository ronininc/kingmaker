// POE-PROVIDER — proves Poe (poe.com's OpenAI-compatible API) is a first-class, OPT-IN, GOVERNED external
// provider. Hermetic: a local fake OpenAI-compatible server stands in for api.poe.com; zero real network.
//
//   P01 registered as its own connector type ('poe') + consent connector; never touches the OpenAI lane
//   P02 off by default: nothing is sent to Poe (even with POE_API_KEY in env) until the operator enables it
//   P03 settings routes: save seals the key; every response/renderer payload carries keySet only
//   P04 gates: OFFLINE / SAFE_LOCAL / unapproved channel / no consent / plaintext → refused, zero requests
//   P05 request shape: POST {base}/chat/completions, Bearer key, model = chosen bot, messages
//   P06 honest errors: 401 key rejected · 402/429 out of points or rate-limited · network → local fallback
//   P07 lanes: connector fan-out falls back to local on Poe failure; ladder tries Poe first when usable;
//       delegation routes "ask poe" + prefers Poe only when usable
//   P08 list models only on demand; test connection = one tiny request
//   P09 route auth: /api/config (incl. /poe) is owner(ROOT)-only
//   P10 the key never appears in stdout/stderr, logs, data files, or the runtime .env
import { POE_TEST_ROOT } from './isolated-data-root.js';
import { strict as assert } from 'node:assert';
import { createServer, type Server } from 'node:http';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import express from '../../server/node_modules/express/index.js';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '../..');
const KEY = `poe-TESTKEY-${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;

// ── sink capture (P10) ───────────────────────────────────────────────────────────────────────────
const stdio: string[] = [];
for (const stream of [process.stdout, process.stderr]) {
  const write = stream.write.bind(stream) as (chunk: unknown, ...rest: unknown[]) => boolean;
  (stream as unknown as { write: typeof write }).write = (chunk: unknown, ...rest: unknown[]) => {
    stdio.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk as Uint8Array).toString('utf8'));
    return write(chunk, ...rest);
  };
}
const rendererPayloads: string[] = [];

let passed = 0;
function pass(label: string): void { passed += 1; console.log(`  PASS ${label}`); }

// ── fake OpenAI-compatible Poe ───────────────────────────────────────────────────────────────────
type Mode = 'ok' | 'reasoning' | '401' | '402' | '429' | '500';
interface Seen { method: string; path: string; auth?: string; body?: any }
const REASONING_JSON = JSON.stringify({
  framework: 'general', confidence: 0.7, confidenceDrivers: ['clear question'], verdict: 'APPROVED',
  executiveSummary: 'A Poe-backed answer.', nextSteps: ['verify'], keyRisks: [], changeMindFactors: [],
  reasoningTrace: [{ step: 'think', reasoning: 'answered', confidence: 0.7 }],
});
async function startFakePoe(): Promise<{ server: Server; base: string; seen: Seen[]; setMode: (m: Mode) => void }> {
  const seen: Seen[] = [];
  let mode: Mode = 'ok';
  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const entry: Seen = { method: req.method ?? '', path: req.url ?? '', auth: req.headers.authorization as string | undefined };
      try { entry.body = raw ? JSON.parse(raw) : undefined; } catch { entry.body = raw; }
      seen.push(entry);
      if (req.method === 'GET' && req.url === '/v1/models') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ object: 'list', data: [{ id: 'GPT-4o-Mini' }, { id: 'Claude-Sonnet-4.5' }, { id: 'Gemini-2.5-Pro' }] }));
        return;
      }
      if (req.method === 'POST' && req.url === '/v1/chat/completions') {
        if (mode === '401') { res.writeHead(401, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: { message: `invalid key ${KEY}` } })); return; }
        if (mode === '402') { res.writeHead(402, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: { message: 'insufficient points' } })); return; }
        if (mode === '500') { res.writeHead(500, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: { message: `upstream failed for key ${KEY}` } })); return; }
        if (mode === '429') { res.writeHead(429, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: { message: 'rate limited' } })); return; }
        const content = mode === 'reasoning' ? `Here you go:\n${REASONING_JSON}` : 'OK — this is a sufficiently long Poe answer for the ladder.';
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content } }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } }));
        return;
      }
      res.writeHead(404); res.end();
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  return { server, base: `http://127.0.0.1:${port}/v1`, seen, setMode: (m) => { mode = m; } };
}

async function http(base: string, method: string, path: string, body?: unknown, record = true): Promise<{ status: number; json: any; text: string }> {
  const res = await fetch(`${base}${path}`, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  if (record) rendererPayloads.push(text);
  let json: any = null;
  try { json = JSON.parse(text); } catch { json = null; }
  return { status: res.status, json, text };
}

function setStandard(): void {
  delete process.env.SOLOMON_OFFLINE; delete process.env.SOLOMON_SAFE_LOCAL; delete process.env.SOLOMON_MODE;
  process.env.SOLOMON_ALLOW_EXTERNAL_NETWORK = '1';
  process.env.SOLOMON_APPROVED_OUTBOUND_CHANNELS = 'external-llm';
}

async function main(): Promise<void> {
  const { initDb } = await import('../../server/src/storage/db.js');
  initDb();
  const internet = await import('../../server/src/runtime/internet-governance.js');
  internet.setInternetAccessEnabled({ enabled: true, actor: 'poe-provider-test', reason: 'test online mode' });
  // The real desktop owner runtime: sovereign loopback owner (licenses external connectors). P09 flips
  // to login-required to prove the route is owner-only for anyone who is not the authenticated owner.
  const sovereign = await import('../../server/src/runtime/sovereign-local-session.js');
  sovereign.markSovereignLocalRuntime({} as NodeJS.ProcessEnv);

  const registry = await import('../../server/src/providers/provider-registry.js');
  const configStore = await import('../../server/src/providers/config-store.js');
  const poe = await import('../../server/src/runtime/inference/poe-provider.js');
  const { connectorModule: poeModule } = await import('../../server/src/providers/adapters/poe.js');
  const grants = await import('../../server/src/runtime/connector-permission-grants.js');
  const netPolicy = await import('../../server/src/runtime/network-policy.js');
  const router = await import('../../server/src/runtime/inference/reasoning-router.js');
  const lane = await import('../../server/src/runtime/delegation-lane.js');
  const brains = await import('../../server/src/providers/brain-runner.js');
  const { configRouter, buildConfigResponse } = await import('../../server/src/routes/config.js');
  const { authSessionMiddleware, requireRoles } = await import('../../server/src/runtime/account-auth.js');
  const { runFanOut } = await import('../../server/src/providers/fan-out.js');
  const { resetProvider } = await import('../../server/src/providers/index.js');

  const fake = await startFakePoe();
  const app = express();
  app.use(express.json());
  app.use('/api/config', configRouter); // functional mount (auth proven separately in P09)
  const appServer = await new Promise<Server>((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  const appAddr = appServer.address();
  const appBase = `http://127.0.0.1:${typeof appAddr === 'object' && appAddr ? appAddr.port : 0}`;
  const guarded = express();
  guarded.use(express.json());
  guarded.use('/api/config', authSessionMiddleware, requireRoles(['ROOT']), configRouter);
  const guardedServer = await new Promise<Server>((r) => { const s = guarded.listen(0, '127.0.0.1', () => r(s)); });
  const gAddr = guardedServer.address();
  const guardedBase = `http://127.0.0.1:${typeof gAddr === 'object' && gAddr ? gAddr.port : 0}`;

  try {
    // ── P01 ──────────────────────────────────────────────────────────────────────────────────────
    const catalog = await registry.getConnectorCatalog();
    const poeEntry = catalog.find((c) => c.type === 'poe');
    assert.ok(poeEntry, 'poe adapter registered in the connector catalog');
    assert.equal(poeEntry!.connectorType, 'llm');
    assert.ok(catalog.some((c) => c.type === 'openai'), 'openai lane still registered separately');
    assert.equal(poe.POE_DEFAULT_BASE_URL, 'https://api.poe.com/v1', 'default base is the official Poe API over TLS');
    assert.ok(grants.PERMISSION_GRANT_CONNECTORS.some((c) => c.connectorId === 'poe' && c.supported && !c.writeCapable), 'poe is a consent (external_llm) connector');
    pass('P01 poe is its own connector type + consent connector; default base https://api.poe.com/v1; OpenAI lane separate');

    // ── P02 off by default ───────────────────────────────────────────────────────────────────────
    setStandard();
    process.env.POE_API_KEY = KEY; // a key in env alone is NOT opt-in
    assert.equal(poe.resolvePoeRuntimeConfig().enabled, false, 'fresh install: Poe not enabled');
    assert.equal(poe.isPoeUsable(), false, 'key in env alone does not make Poe usable');
    assert.equal(poe.assessPoeUse().code, 'POE_NOT_ENABLED');
    const before = fake.seen.length;
    const offLadder = await router.runReasoningWithFallback('why is the sky blue', { purpose: 'poe-test' }, {
      localReasoner: async () => ({ ok: false, model: 'local', response: '', error: 'local down' }) as any,
      kimiConfigured: () => false, nimConfigured: () => false,
    });
    assert.equal(offLadder.ok, false);
    assert.match(offLadder.error ?? '', /no-overflow-provider/, 'with Poe off, the ladder has no overflow tier');
    const offRun = await poe.runPoeReasoning('hello');
    assert.equal(offRun.ok, false); assert.equal(offRun.code, 'POE_NOT_ENABLED');
    assert.equal(lane.composeDelegationRequest('draft my emails to the new leads')?.brain, 'claude', 'auto-delegation unchanged while Poe is off');
    assert.equal(brains.brainAvailability().poe.configured, false);
    assert.equal(fake.seen.length, before, 'ZERO requests reached Poe while it is not enabled');
    delete process.env.POE_API_KEY;
    pass('P02 opt-in: not enabled → ladder/delegation/run never call Poe (0 requests), even with POE_API_KEY set');

    // ── P03 settings routes seal the key, never return it ────────────────────────────────────────
    // Point the (disabled) Poe connector at the fake server first — the base URL is the test seam.
    configStore.saveConnectorCollection(configStore.assertValidConnectorCollection([
      { id: 'poe-primary', type: 'poe', label: 'Poe (external AI)', enabled: false, authType: 'api_key', model: 'GPT-4o-Mini', baseUrl: fake.base, auth: { apiKey: '' } },
    ], catalog));
    resetProvider();
    const enableNoKey = await http(appBase, 'POST', '/api/config/poe', { enabled: true });
    assert.equal(enableNoKey.status, 400); assert.equal(enableNoKey.json.error, 'POE_KEY_MISSING', 'cannot enable without a key');
    const saved = await http(appBase, 'POST', '/api/config/poe', { apiKey: KEY, model: 'Claude-Sonnet-4.5', enabled: true });
    assert.equal(saved.status, 200, saved.text);
    assert.equal(saved.json.data.keySet, true); assert.equal(saved.json.data.enabled, true); assert.equal(saved.json.data.model, 'Claude-Sonnet-4.5');
    assert.ok(!('apiKey' in saved.json.data) && !('masked' in saved.json.data), 'status carries keySet only');
    const got = await http(appBase, 'GET', '/api/config/poe');
    assert.equal(got.json.data.keySet, true);
    const envFile = readFileSync(process.env.SOLOMON_ENV_PATH!, 'utf8');
    assert.ok(!envFile.includes(KEY), 'the runtime .env mirror never holds the key');
    assert.match(envFile, /"type":"poe"/, 'the Poe connector is persisted in SOLOMON_CONNECTORS');
    assert.equal(poe.resolvePoeCredentials().apiKey, KEY, 'the key is recoverable from sealed storage');
    assert.equal(poe.resolvePoeCredentials().keySource, 'sealed');
    assert.ok(!(process.env.OPENAI_BASE_URL ?? '').length && !(process.env.OPENAI_API_KEY ?? '').length, 'saving Poe never repoints/keys the OpenAI lane');
    const cfg = await buildConfigResponse();
    rendererPayloads.push(JSON.stringify(cfg));
    const badModel = await http(appBase, 'POST', '/api/config/poe', { model: 'rm -rf /; $(x)' });
    assert.equal(badModel.status, 400);
    pass('P03 settings: enable needs a key; key sealed (not in .env); responses keySet-only; OpenAI lane untouched; bad bot names refused');

    // ── P04 governance gates ─────────────────────────────────────────────────────────────────────
    const connector = configStore.readCurrentConnectorCollection(catalog).find((c) => c.type === 'poe')!;
    assert.equal(connector.auth.apiKey, KEY, 'runtime connector resolves the sealed key server-side');
    const adapter = poeModule.createAdapter(connector);
    const req = { tenantId: 'primary', query: 'What is a good way to structure a weekly plan?' } as any;
    const ctx = { intent: 'evaluate', capability: 'text_generation', request: req, requireStructuredJson: true, requireToolCalling: false, allowImageInput: false, allowStreaming: false } as any;
    const n0 = fake.seen.length;

    process.env.SOLOMON_OFFLINE = '1';
    assert.equal(poe.assessPoeUse().code, 'POE_BLOCKED_OFFLINE');
    assert.equal(netPolicy.connectorAllowedByNetworkPolicy({ type: 'poe', connectorType: 'llm', baseUrl: fake.base }), false, 'OFFLINE: registry blocks the poe connector');
    assert.equal((await poe.runPoeReasoning('hi')).code, 'POE_BLOCKED_OFFLINE');
    const offlineTest = await http(appBase, 'POST', '/api/config/poe/test', {});
    assert.equal(offlineTest.json.data.reachable, false); assert.equal(offlineTest.json.data.code, 'POE_BLOCKED_OFFLINE');
    delete process.env.SOLOMON_OFFLINE;

    process.env.SOLOMON_SAFE_LOCAL = '1';
    assert.equal(poe.assessPoeUse().code, 'POE_BLOCKED_SAFE_LOCAL');
    assert.equal(netPolicy.connectorAllowedByNetworkPolicy({ type: 'poe', connectorType: 'llm', baseUrl: fake.base }), false, 'SAFE_LOCAL: registry blocks poe even at a loopback URL');
    assert.equal((await poe.runPoeReasoning('hi')).code, 'POE_BLOCKED_SAFE_LOCAL');
    await assert.rejects(() => adapter.execute(ctx), /FRONTIER_CONSENT_REQUIRED|safe local/i);
    delete process.env.SOLOMON_SAFE_LOCAL;

    process.env.SOLOMON_APPROVED_OUTBOUND_CHANNELS = 'search';
    assert.equal(poe.assessPoeUse().code, 'POE_CHANNEL_NOT_APPROVED');
    process.env.SOLOMON_APPROVED_OUTBOUND_CHANNELS = 'external-llm';

    // STANDARD + approved channel, but no external_llm consent for 'poe' yet.
    assert.equal(poe.assessPoeUse().code, 'POE_CONSENT_REQUIRED');
    assert.equal(poe.isPoeUsable(), false);
    assert.equal((await adapter.isAvailable()).state, 'DEGRADED', 'no consent → health DEGRADED so fan-out skips it');
    await assert.rejects(() => adapter.execute(ctx), /FRONTIER_CONSENT_REQUIRED/);
    assert.equal((await http(appBase, 'POST', '/api/config/poe/test', {})).json.data.code, 'POE_CONSENT_REQUIRED');
    assert.equal(poe.assessPoeEgress({ baseUrl: 'http://api.poe.com/v1' }).code, 'POE_TLS_REQUIRED', 'plaintext to a non-loopback host is refused');
    assert.equal(fake.seen.length, n0, 'ZERO requests reached Poe while any gate was closed');

    const grant = grants.sharedConnectorPermissionGrantRuntime.request({ tenantId: 'primary', connectorId: 'poe', requestedScope: 'external_llm', duration: 'persistent_until_revoked' });
    grants.sharedConnectorPermissionGrantRuntime.voiceConfirm({ grantId: grant.grantId, tenantId: 'primary', transcriptText: 'Yes, allow Poe until I revoke.', transcriptReviewed: true, voiceConfirmed: true });
    assert.equal(poe.assessPoeUse().code, 'POE_ALLOWED');
    assert.equal(poe.isPoeUsable(), true);
    assert.equal((await adapter.isAvailable()).state, 'ACTIVE');
    assert.equal(fake.seen.length, n0, 'health check sends no request (spends no Poe points)');
    pass('P04 gates: OFFLINE, SAFE_LOCAL, unapproved channel, missing consent, plaintext → refused with 0 requests; consent → allowed; health spends nothing');

    // ── P05 request shape ────────────────────────────────────────────────────────────────────────
    fake.setMode('ok');
    const r1 = await poe.runPoeReasoning('Explain photosynthesis briefly.', { system: 'Be brief.' });
    assert.equal(r1.ok, true, JSON.stringify(r1));
    const call = fake.seen[fake.seen.length - 1];
    assert.equal(call.method, 'POST'); assert.equal(call.path, '/v1/chat/completions');
    assert.equal(call.auth, `Bearer ${KEY}`);
    assert.equal(call.body.model, 'Claude-Sonnet-4.5', 'the operator-selected Poe bot name is sent as model');
    assert.deepEqual(call.body.messages.map((m: any) => m.role), ['system', 'user']);
    assert.equal(call.body.messages[1].content, 'Explain photosynthesis briefly.');
    fake.setMode('reasoning');
    const exec = await adapter.execute(ctx);
    assert.equal(exec.result?.verdict, 'APPROVED'); assert.equal(exec.result?.rawModel, 'Claude-Sonnet-4.5');
    const execCall = fake.seen[fake.seen.length - 1];
    assert.equal(execCall.auth, `Bearer ${KEY}`); assert.equal(execCall.body.model, 'Claude-Sonnet-4.5');
    // Customer data never leaves on this lane (egress firewall).
    await assert.rejects(() => adapter.execute({ ...ctx, request: { tenantId: 'primary', query: 'customer context: annual revenue: 5000000 for this account' } }), /FAIL_CLOSED|egress|customer/i);
    const heldBack = await poe.runPoeReasoning('my api_key = sk-abcdefghijklmnopqrstuv please use it');
    assert.equal(heldBack.ok, false); assert.equal(heldBack.code, 'POE_EGRESS_BLOCKED', 'secret-shaped prompt is held back from Poe');
    pass('P05 request shape: POST /v1/chat/completions, Bearer key, model=bot name, system+user messages; adapter parses a verdict; customer data + secrets held back');

    // ── P06 honest errors ────────────────────────────────────────────────────────────────────────
    fake.setMode('401');
    const e401 = await poe.runPoeReasoning('hello there');
    assert.equal(e401.code, 'POE_KEY_REJECTED'); assert.match(e401.error!, /Poe key rejected/);
    assert.ok(!e401.error!.includes(KEY), 'Poe echoing the key back is scrubbed from the error');
    fake.setMode('402');
    const e402 = await poe.runPoeReasoning('hello there');
    assert.equal(e402.code, 'POE_OUT_OF_POINTS_OR_RATE_LIMITED'); assert.match(e402.error!, /out of Poe points or rate-limited/i); assert.match(e402.error!, /local model/);
    fake.setMode('429');
    const e429 = await poe.runPoeReasoning('hello there');
    assert.equal(e429.code, 'POE_OUT_OF_POINTS_OR_RATE_LIMITED');
    fake.setMode('500');
    const e500 = await poe.runPoeReasoning('hello there');
    assert.equal(e500.code, 'POE_UPSTREAM_ERROR'); assert.match(e500.error!, /Poe said/, 'upstream detail is surfaced');
    assert.ok(!e500.error!.includes(KEY), 'an upstream error body echoing the key is scrubbed before it is surfaced');
    const dead = await poe.poeChatCompletion({ baseUrl: 'http://127.0.0.1:1/v1', apiKey: KEY, model: 'x', messages: [{ role: 'user', content: 'hi' }], timeoutMs: 3000 });
    assert.equal(dead.code, 'POE_NETWORK_ERROR'); assert.match(dead.error!, /Could not reach Poe/); assert.ok(!dead.error!.includes(KEY));
    fake.setMode('401');
    const test401 = await http(appBase, 'POST', '/api/config/poe/test', {});
    assert.equal(test401.json.data.reachable, false); assert.match(test401.json.data.message, /Poe key rejected/);
    pass('P06 errors: 401 → "Poe key rejected"; 402/429 → "out of Poe points or rate-limited"; network → plain reason; key scrubbed');

    // ── P07 lanes + local fallback ───────────────────────────────────────────────────────────────
    // (a) Connector fan-out: Poe enabled + allowed but rate-limited → local deterministic fallback answers.
    resetProvider();
    fake.setMode('429');
    const fan = await runFanOut({ tenantId: 'primary', query: 'What is a good way to structure a weekly plan?' } as any, { sources: [] } as any, { requireToolCalling: false });
    assert.ok(fan.providerExecution.invoked.some((e) => e.connectorType === 'poe'), 'fan-out invoked the enabled, allowed Poe connector');
    assert.ok(fan.providerExecution.failed.some((e) => e.connectorType === 'poe' && /out of Poe points or rate-limited/i.test(e.reason ?? '')), 'the Poe failure is recorded with the honest reason');
    assert.ok(fan.providerExecution.fallback, 'local fallback executed');
    assert.ok(fan.aiResult, 'an answer was still produced locally');
    // (b) Inference ladder: local fails → Poe tried FIRST (before Kimi) when usable.
    fake.setMode('ok');
    let kimiCalled = false;
    const ladder = await router.runReasoningWithFallback('why is the sky blue', { purpose: 'poe-test' }, {
      localReasoner: async () => ({ ok: false, model: 'local', response: '', error: 'local down' }) as any,
      kimiConfigured: () => true, kimiReasoner: async () => { kimiCalled = true; return { ok: true, model: 'kimi', response: 'kimi answer that is long enough', latencyMs: 1 }; },
      nimConfigured: () => false,
    });
    assert.equal(ladder.tier, 'poe'); assert.equal(ladder.ok, true); assert.equal(kimiCalled, false);
    // Local usable → Poe never called.
    const nLocal = fake.seen.length;
    const localWins = await router.runReasoningWithFallback('why is the sky blue', {}, { localReasoner: async () => ({ ok: true, model: 'local', response: 'Rayleigh scattering of sunlight by air.' }) as any, kimiConfigured: () => false, nimConfigured: () => false });
    assert.equal(localWins.tier, 'local'); assert.equal(fake.seen.length, nLocal, 'local-first: Poe untouched when local answers');
    // Poe fails → falls through to Kimi; Poe the only tier → honest failure, caller keeps local path.
    fake.setMode('402');
    const through = await router.runReasoningWithFallback('why is the sky blue', {}, {
      localReasoner: async () => ({ ok: false, model: 'local', response: '', error: 'local down' }) as any,
      kimiConfigured: () => true, kimiReasoner: async () => ({ ok: true, model: 'kimi', response: 'kimi answer that is long enough', latencyMs: 1 }), nimConfigured: () => false,
    });
    assert.equal(through.tier, 'kimi', 'a Poe failure falls through to the next tier');
    const only = await router.runReasoningWithFallback('why is the sky blue', {}, { localReasoner: async () => ({ ok: false, model: 'local', response: '', error: 'local down' }) as any, kimiConfigured: () => false, nimConfigured: () => false });
    assert.equal(only.ok, false); assert.equal(only.tier, 'poe'); assert.match(only.error!, /out of Poe points/i);
    // Sensitive content never reaches Poe on the ladder.
    const nSens = fake.seen.length;
    const sens = await router.runReasoningWithFallback('customer SSN 123-45-6789', { containsSensitiveData: true }, { localReasoner: async () => ({ ok: false, model: 'local', response: '', error: 'x' }) as any, kimiConfigured: () => false, nimConfigured: () => false });
    assert.match(sens.error!, /egress-blocked/); assert.equal(fake.seen.length, nSens);
    // (c) Delegation.
    fake.setMode('ok');
    assert.equal(lane.composeExplicitHelperRequest('ask poe to summarize the benefits of sleep')?.brain, 'poe');
    assert.equal(lane.composeDelegationRequest('draft my emails to the new leads')?.brain, 'poe', 'auto-delegation prefers Poe once enabled + allowed');
    assert.equal(brains.brainAvailability().poe.configured, true);
    const packet = { taskId: 't1', goal: 'write a two-line poem about tea', acceptanceCriteria: ['under 50 words'], constraints: [], context: '', toolAllowlist: [], outputContract: 'plain text', escalation: 'ABORT' } as any;
    const brainOut = await brains.runPoeBrain(packet, 'primary');
    assert.equal(brainOut.brain, 'poe'); assert.match(brainOut.output, /Poe answer/);
    const runner = brains.makeBrainRunner({ runClaude: async () => ({ brain: 'claude', output: 'C' }), runOpenai: async () => ({ brain: 'openai', output: 'O' }), runPoe: async () => ({ brain: 'poe', output: 'P' }) });
    assert.equal((await runner({ packet, brain: 'poe' })).output, 'P');
    process.env.SOLOMON_OFFLINE = '1';
    await assert.rejects(() => brains.runPoeBrain(packet, 'primary'), /POE_BLOCKED_OFFLINE/);
    assert.notEqual(lane.composeDelegationRequest('draft my emails to the new leads')?.brain, 'poe', 'OFFLINE: auto-delegation stops preferring Poe');
    delete process.env.SOLOMON_OFFLINE;
    pass('P07 lanes: fan-out Poe failure → local fallback; ladder Poe-first (local-first kept, falls through, sensitive refused); delegation ask-poe + auto-prefer only when usable');

    // ── P08 models + test ────────────────────────────────────────────────────────────────────────
    const nm = fake.seen.length;
    const models = await http(appBase, 'POST', '/api/config/poe/models', {});
    assert.deepEqual([...models.json.data.models].sort(), ['Claude-Sonnet-4.5', 'GPT-4o-Mini', 'Gemini-2.5-Pro'].sort());
    assert.equal(fake.seen[fake.seen.length - 1].path, '/v1/models'); assert.equal(fake.seen[fake.seen.length - 1].auth, `Bearer ${KEY}`);
    fake.setMode('ok');
    const okTest = await http(appBase, 'POST', '/api/config/poe/test', {});
    assert.equal(okTest.json.data.reachable, true);
    const testCall = fake.seen[fake.seen.length - 1];
    assert.ok(testCall.body.max_tokens <= 5, 'test connection is one tiny request');
    assert.equal(fake.seen.length, nm + 2, 'exactly one models call + one test call');
    process.env.SOLOMON_SAFE_LOCAL = '1';
    assert.equal((await http(appBase, 'POST', '/api/config/poe/models', {})).json.data.code, 'POE_BLOCKED_SAFE_LOCAL');
    delete process.env.SOLOMON_SAFE_LOCAL;
    pass('P08 list models (GET /v1/models, on demand) + test connection (one ≤5-token request); both refused in SAFE_LOCAL');

    // ── P09 route auth ───────────────────────────────────────────────────────────────────────────
    sovereign.markSovereignLocalRuntime({ SOLOMON_REQUIRE_LOGIN: '1' } as unknown as NodeJS.ProcessEnv);
    const unauth = await http(guardedBase, 'GET', '/api/config/poe', undefined, false);
    assert.ok(unauth.status === 401 || unauth.status === 403, `unauthenticated /api/config/poe refused (got ${unauth.status})`);
    const unauthSave = await http(guardedBase, 'POST', '/api/config/poe', { apiKey: 'x'.repeat(20), enabled: true }, false);
    assert.ok(unauthSave.status === 401 || unauthSave.status === 403);
    const indexSrc = readFileSync(join(REPO, 'server/src/index.ts'), 'utf8');
    assert.ok(indexSrc.includes("app.use('/api/config', authSessionMiddleware, requireRoles(['ROOT']), configRouter);"), 'index.ts mounts /api/config owner-only');
    pass('P09 /api/config/poe* is behind authSessionMiddleware + requireRoles([ROOT]) (401/403 unauthenticated)');

    // ── P10 no key leak ──────────────────────────────────────────────────────────────────────────
    for (const payload of rendererPayloads) assert.ok(!payload.includes(KEY), 'a renderer/route payload carried the key');
    const logs = stdio.join('');
    assert.ok(!logs.includes(KEY), 'the key reached stdout/stderr');
    const walk = (dir: string): string[] => readdirSync(dir).flatMap((name) => { const p = join(dir, name); return statSync(p).isDirectory() ? walk(p) : [p]; });
    for (const file of walk(POE_TEST_ROOT)) {
      const buf = readFileSync(file);
      assert.ok(!buf.includes(KEY), `the key is stored in clear text in ${file}`);
    }
    pass(`P10 key absent from ${rendererPayloads.length} route/renderer payloads, stdout/stderr, and every file under the runtime root (sealed only)`);
  } finally {
    fake.server.close(); appServer.close(); guardedServer.close();
  }

  console.log(`\nPOE-PROVIDER: ALL PASS (${passed}/10)`);
}

main().then(() => process.exit(0)).catch((error) => { console.error(error); process.exit(1); });
