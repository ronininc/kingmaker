// test/light-runtime-v2.test.mjs — the light runtime made INTERACTIVE (Robbie's ruling,
// 2026-10-28): the window is a secondary runtime. The invariants under test are the seam and
// the honesty: an ask is routed by the SAME routeLane the bar uses (rules + the long-guard,
// unmodified), a write-lane ask may take a registered browser seat and nothing else may, the
// native fallback is the running engine's REAL job inbox (here with its engine turn stubbed —
// the inbox machinery, the bar guard and the answer path are the production ones), the sealed
// engine artifact verifies or refuses, and unmeasured diagnostics stay null.
import assert from 'node:assert/strict';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { payloadFiles, checkPayload } from '../lib/payload.mjs';
import { createJobInbox, barLogFile } from '../lib/job-inbox.mjs';
import { routeLane } from '../lib/fast-route.mjs';
import { TOOLS } from '../lib/mcp.mjs';
import { createAskRouter, meterWindow, LIGHT_ASK_TOOL, lightAskToolResult } from '../light-runtime/ask.mjs';
import { createProposalsClient, enginePort, proposalView, GUARDRAIL_HELD_LINE } from '../light-runtime/proposals.mjs';
import { DESKTOP_NONCE_HEADER } from '../lib/profile.mjs';
import { buildEngineArtifact, verifyAndOpenArtifact, createArtifactService, ensureDeviceIdentity } from '../light-runtime/artifact.mjs';
import { createLightRuntimeServer, listenLightRuntime } from '../light-runtime/server.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const LIGHT_DIR = join(ROOT, 'light-runtime');
const tmp = () => mkdtempSync(join(tmpdir(), 'light-v2-'));
const sha256 = (b) => createHash('sha256').update(b).digest('hex');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** A native-seat double at the ask-router boundary (NOT the inbox — that gets its own test). */
const stubNative = ({ available = true } = {}) => {
  const submitted = [];
  return {
    submitted,
    available: () => available,
    submit: async (text) => { submitted.push(text); return { ok: true, id: `job_stub_${submitted.length}`, state: 'queued' }; },
    get: async () => ({ ok: true, state: 'done', startedMs: Date.now() - 5, endedMs: Date.now(), answer: ['stub answer'] }),
  };
};

test('ask routing: a write-lane ask takes a ready browser seat; the seat answers it end-to-end', async () => {
  const r = createAskRouter({ engineStateDir: tmp(), native: stubNative() });
  const seat = r.registerSeat({ label: 'test seat', capabilities: { model: 'qwen3-0.6b', webgpu: false } });
  const v = await r.submitAsk('write one sentence about a taco truck in Phoenix');
  assert.equal(v.diagnostics.lane, 'write');
  assert.equal(v.seat, 'browser', 'the write lane leaves the governed brain for the ready seat');
  assert.equal(v.state, 'queued');
  const poll = r.seatPoll(seat.seatId, seat.token);
  assert.equal(poll.ask.id, v.id);
  assert.equal(r.seatPoll(seat.seatId, seat.token).ask, null, 'a busy seat is handed nothing else');
  const done = r.seatResult(seat.seatId, seat.token, v.id, { answer: 'The truck idles at dawn.', diagnostics: { model: 'qwen3-0.6b', generatedTokens: 6, decodeTokS: 12.5 } });
  assert.equal(done.ok, true);
  const after = await r.getAsk(v.id);
  assert.equal(after.state, 'done');
  assert.deepEqual(after.answer, ['The truck idles at dawn.']);
  assert.equal(after.diagnostics.source, 'browser seat self-report', 'seat numbers are labelled as its own report');
  assert.equal(after.diagnostics.decodeTokS, 12.5);
  assert.equal(r.seatPoll(seat.seatId, 'wrong-token').ok, false, 'a seat token is required');
});

test('ask routing: a long multi-part instruction reaches the governed brain, never the seat', async () => {
  const native = stubNative();
  const r = createAskRouter({ engineStateDir: tmp(), native });
  r.registerSeat({ label: 'test seat', capabilities: {} });
  const filler = 'The quarterly packet covers every merchant, every lead and every open invoice in the region, with notes. '.repeat(12);
  const v = await r.submitAsk(`Write the summary the packet needs. ${filler} Then email the finished summary to Yordi and charge the card on file.`);
  assert.equal(v.seat, 'native', 'a chained instruction is the governed brain\u2019s, seat or no seat');
  assert.equal(native.submitted.length, 1);
  assert.ok(native.submitted[0].length > 1000, 'the FULL text went to the native seat — the router\u2019s view never truncates what the brain reads');
});

test('ask routing: the long-guard — a router verdict of write on a long unseen text escalates to native', async () => {
  const native = stubNative();
  // The REAL routeLane with the router model stubbed at the fetch seam (the seam's own double):
  // it answers {"lane":"write"}; the text is >1000 chars with no rule match, so the guard must flip it.
  const fetchImpl = async () => ({ ok: true, json: async () => ({ message: { content: '{"lane":"write"}' }, prompt_eval_count: 10, eval_count: 2 }) });
  const route = (text) => routeLane(text, { fetchImpl });
  const r = createAskRouter({ engineStateDir: tmp(), route, native });
  r.registerSeat({ label: 'test seat', capabilities: {} });
  const v = await r.submitAsk(`Background for the thing we discussed at length follows here. ${'More background prose about the situation and its history. '.repeat(30)}`);
  assert.equal(v.diagnostics.by, 'long-guard');
  assert.equal(v.diagnostics.lane, 'act');
  assert.equal(v.seat, 'native');
});

test('ask routing: no seat and no engine is an honest failure, never a fake answer', async () => {
  const r = createAskRouter({ engineStateDir: tmp(), native: stubNative({ available: false }) });
  const v = await r.submitAsk('write one sentence about a taco truck in Phoenix');
  assert.equal(v.state, 'failed');
  assert.equal(v.error, 'ENGINE_NOT_RUNNING');
  assert.match(v.errorHint, /kingmaker start/);
});

test('ask routing: decisions and commands are refused before routing (propose-only, inherited)', async () => {
  const r = createAskRouter({ engineStateDir: tmp(), native: stubNative() });
  await assert.rejects(() => r.submitAsk('yes, send it'), (e) => e.code === 'DECISION_NOT_ALLOWED');
  await assert.rejects(() => r.submitAsk('/status'), (e) => e.code === 'COMMAND_NOT_ALLOWED');
  await assert.rejects(() => r.submitAsk('   '), (e) => e.code === 'EMPTY_TEXT');
});

test('native fallback: the round-trip through the REAL job inbox (engine turn stubbed at its submit)', async (t) => {
  const state = tmp();
  mkdirSync(join(state, 'logs'), { recursive: true });
  // The seam's own test double: the production inbox (bar guard, bearer key, bar.log answers),
  // with the engine's turn replaced by a canned bar turn — labelled as such, here and in the report.
  const inbox = createJobInbox({
    state,
    submit: (text, { onStart, onDone }) => {
      onStart();
      appendFileSync(barLogFile(state), `${new Date().toISOString()} You: ${text.replaceAll('\n', ' ')}\n${new Date().toISOString()} Kingmaker: One sentence, from the stubbed engine turn.\n`);
      onDone();
    },
  });
  await inbox.start();
  t.after(() => inbox.stop());
  const r = createAskRouter({ engineStateDir: state });
  const v = await r.submitAsk('write one sentence about a taco truck in Phoenix');
  assert.equal(v.seat, 'native', 'no browser seat registered: the fallback takes it');
  let after = null;
  for (let i = 0; i < 40; i++) { after = await r.getAsk(v.id); if (after.state === 'done') break; await sleep(250); }
  assert.equal(after.state, 'done');
  assert.deepEqual(after.answer, ['Kingmaker: One sentence, from the stubbed engine turn.']);
  assert.equal(after.diagnostics.promptTokens, null, 'no meter records in the window: tokens read UNMEASURED (null), never invented');
  assert.ok(after.diagnostics.turnMs >= 0);
});

test('meter window: only the ask\u2019s own calls are claimed, rates from the records\u2019 own durations', () => {
  const state = tmp();
  const dir = join(state, 'metrics');
  mkdirSync(dir, { recursive: true });
  const now = new Date();
  const f = join(dir, `model-calls-${now.toISOString().slice(0, 7)}.jsonl`);
  const rec = (atMs, extra) => JSON.stringify({ at: new Date(atMs).toISOString(), provider: 'ollama', kind: 'turn', outcome: 'ok', ...extra });
  const t0 = Date.now() - 60_000;
  writeFileSync(f, [
    rec(t0 - 10_000, { lane: 'writer', model: 'old-model', prompt: 999, generated: 999, promptNs: 1e9, evalNs: 1e9 }),
    rec(t0 + 1000, { lane: 'router', model: 'qwen3-1.7b', prompt: 50, generated: 2, promptNs: 5e7, evalNs: 1e7 }),
    rec(t0 + 2000, { lane: 'writer', model: 'qwen3-8b', prompt: 100, generated: 40, promptNs: 2e8, evalNs: 2e9 }),
    rec(t0 + 30_000, { lane: 'writer', model: 'late-model', prompt: 777, generated: 777, promptNs: 1e9, evalNs: 1e9 }),
  ].join('\n') + '\n');
  const m = meterWindow(state, t0, t0 + 10_000, { now });
  assert.equal(m.calls.length, 2);
  assert.equal(m.prompt, 150);
  assert.equal(m.generated, 42);
  assert.equal(m.decodeTokS, 20.9, 'decode rate from the records\u2019 evalNs, inside the window only');
  const empty = meterWindow(tmp(), t0, t0 + 10_000, { now });
  assert.deepEqual(empty, { calls: [], prompt: null, generated: null, decodeTokS: null, prefillTokS: null });
});

test('artifact: seal → verify → open round-trip; a tampered package and a wrong pin both refuse', () => {
  const identity = ensureDeviceIdentity(tmp());
  const bundleFiles = [{ path: 'seat.mjs', bytes: Buffer.from('// the seat\n') }];
  const pinnedFiles = [{ path: 'vendor/wllama/index.js', bytes: Buffer.from('// runtime\n') }];
  const weights = { name: 'model.gguf', bytes: Buffer.from('GGUF-bytes') };
  const { text, manifest } = buildEngineArtifact({ identity, bundleFiles, pinnedFiles, weights, model: 'test-model' });
  assert.equal(manifest.weights.sha256, sha256(weights.bytes));
  assert.equal(manifest.signer.signFp, identity.signFp);
  const opened = verifyAndOpenArtifact({ identity, text, pinSignFp: identity.signFp });
  assert.equal(opened.files.get('seat.mjs').toString(), '// the seat\n');
  assert.throws(() => verifyAndOpenArtifact({ identity, text, pinSignFp: 'f'.repeat(40) }), (e) => e.code === 'ARTIFACT_PIN');
  const mid = Math.floor(text.length * 0.6);
  const tampered = text.slice(0, mid) + (text[mid] === 'A' ? 'B' : 'A') + text.slice(mid + 1);
  assert.throws(() => verifyAndOpenArtifact({ identity, text: tampered, pinSignFp: identity.signFp }),
    (e) => ['ARTIFACT_SIGNATURE', 'ARTIFACT_OPEN', 'ARTIFACT_PARSE'].includes(e.code), 'a single flipped character refuses the package');
  const stranger = ensureDeviceIdentity(tmp());
  assert.throws(() => verifyAndOpenArtifact({ identity: stranger, text, pinSignFp: identity.signFp }),
    (e) => ['ARTIFACT_RECIPIENT', 'ARTIFACT_OPEN'].includes(e.code), 'a package sealed to another device does not open here');
});

test('artifact service: manifest, session handoff and pinned bytes over a real seat dir', () => {
  const seatDir = tmp();
  mkdirSync(join(seatDir, 'vendor', 'wllama'), { recursive: true });
  writeFileSync(join(seatDir, 'seat.mjs'), '// seat code\n');
  writeFileSync(join(seatDir, 'vendor', 'wllama', 'index.js'), '// runtime\n');
  const artifactsDir = tmp();
  writeFileSync(join(artifactsDir, 'tiny.gguf'), 'GGUF-tiny');
  const svc = createArtifactService({ seatDir, artifactsDir, identityDir: tmp() });
  const m = svc.manifest();
  assert.equal(m.schema, 'kingmaker.light-engine/1');
  assert.equal(m.weights.name, 'tiny.gguf');
  assert.equal(m.weights.sha256, sha256(Buffer.from('GGUF-tiny')));
  assert.equal(svc.sessionFile('seat.mjs').toString(), '// seat code\n');
  assert.equal(svc.sessionFile('vendor/wllama/index.js'), null, 'the session handoff serves the sealed bundle only, never the filesystem');
  assert.equal(svc.pinnedFile('vendor/wllama/index.js').toString(), '// runtime\n');
  assert.equal(svc.pinnedFile('weights/tiny.gguf').toString(), 'GGUF-tiny');
  assert.equal(svc.pinnedFile('weights/other.gguf'), null);
  assert.ok(svc.sealedText().startsWith('SCRIPTURE-ARMOR v4'));
});

test('server: ask + seat round-trip over HTTP, refusals mapped, engine legs served', async (t) => {
  const askRouter = createAskRouter({ engineStateDir: tmp(), native: stubNative({ available: false }) });
  const artifactService = {
    manifest: () => ({ schema: 'kingmaker.light-engine/1', weights: null, artifactSha256: 'abc' }),
    sealedText: () => 'SCRIPTURE-ARMOR v4\nstub',
    sessionFile: (p) => (p === 'seat.mjs' ? Buffer.from('// seat') : null),
    pinnedFile: () => null,
  };
  const server = createLightRuntimeServer({ assetsDir: LIGHT_DIR, stateDir: tmp(), askRouter, artifactService });
  const addr = await listenLightRuntime(server, 0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${addr.port}`;

  const page = await fetch(`${base}/`);
  assert.equal(page.headers.get('cross-origin-opener-policy'), 'same-origin', 'the window is served cross-origin-isolated (the spec\u2019s Wasm requirement)');
  const html = await page.text();
  for (const token of ['Ask', '/ask', '/engine/session/seat.mjs', 'BROWSER SEAT']) assert.ok(html.includes(token), `the window carries ${token}`);

  const refused = await fetch(`${base}/ask`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: 'yes, send it' }) });
  assert.equal(refused.status, 403);
  assert.equal((await refused.json()).error, 'DECISION_NOT_ALLOWED');

  const reg = await (await fetch(`${base}/seat/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ label: 'http seat', capabilities: { model: 'm' } }) })).json();
  assert.equal(reg.ok, true);
  const posted = await fetch(`${base}/ask`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: 'write one sentence about a taco truck in Phoenix' }) });
  assert.equal(posted.status, 202);
  const v = await posted.json();
  assert.equal(v.seat, 'browser');
  const poll = await (await fetch(`${base}/seat/poll`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ seatId: reg.seatId, token: reg.token }) })).json();
  assert.equal(poll.ask.id, v.id);
  await fetch(`${base}/seat/result`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ seatId: reg.seatId, token: reg.token, askId: v.id, answer: 'Answered in the tab.', diagnostics: { model: 'm', generatedTokens: 4 } }) });
  const done = await (await fetch(`${base}/ask/${v.id}`)).json();
  assert.equal(done.state, 'done');
  assert.deepEqual(done.answer, ['Answered in the tab.']);
  assert.equal((await (await fetch(`${base}/engine/session/seat.mjs`)).text()), '// seat');
  assert.equal((await (await fetch(`${base}/engine/manifest`)).json()).schema, 'kingmaker.light-engine/1');
  assert.equal((await fetch(`${base}/engine/file/..%2Fsecret`)).status, 400, 'a traversal path is refused');
});

test('tool wiring: the ask capability is registered in the MCP manifest from its one definition', () => {
  const entry = TOOLS.find((x) => x.name === 'kingmaker_light_ask');
  assert.ok(entry, 'lib/mcp.mjs TOOLS carries kingmaker_light_ask');
  assert.equal(entry, LIGHT_ASK_TOOL, 'the registry entry IS the definition in light-runtime/ask.mjs — one source, no drift');
  assert.equal(entry.inputSchema.required[0], 'text');
});

test('tool payload: lightAskToolResult waits for the answer and surfaces refusals as data', async () => {
  const r = createAskRouter({ engineStateDir: tmp(), native: stubNative() });
  const seat = r.registerSeat({ label: 's', capabilities: {} });
  const pending = lightAskToolResult({ text: 'write one sentence about a taco truck in Phoenix', waitSeconds: 10 }, { askRouter: r, sleep: () => sleep(25) });
  // Drive the seat while the tool waits.
  await sleep(10);
  const poll = r.seatPoll(seat.seatId, seat.token);
  r.seatResult(seat.seatId, seat.token, poll.ask.id, { answer: 'Done.', diagnostics: {} });
  const out = await pending;
  assert.equal(out.state, 'done');
  assert.deepEqual(out.answer, ['Done.']);
  const refused = await lightAskToolResult({ text: 'approve it' }, { askRouter: r });
  assert.equal(refused.ok, false);
  assert.equal(refused.error, 'DECISION_NOT_ALLOWED');
});

test('payload wiring: the v2 surface files are payload parts and the payload still checks', () => {
  const files = payloadFiles(ROOT);
  for (const f of ['light-runtime/ask.mjs', 'light-runtime/artifact.mjs', 'light-runtime/seat/seat.mjs',
    'light-runtime/seat/vendor/wllama/index.js', 'light-runtime/seat/vendor/wllama/wasm/wllama.wasm']) {
    assert.ok(files.includes(f), `the payload lists ${f}`);
  }
  assert.equal(checkPayload(ROOT).ok, true);
});

// ── The approval loop (Robbie's order, 2026-10-28 15:17 MST): ask → held → approve → answer,
// entirely inside the window. The engine seam is lib/client.mjs's control surface; here the
// client fns are stubbed at their own boundary and every header/argument is captured, so the
// wiring — nonce server-side only, cancel unguarded, challenge passthrough — is what is proven.

const NONCE = 'a'.repeat(64);
const readFileWithNonce = (p) => { if (String(p).endsWith('owner-console.nonce')) return `${NONCE}\n`; throw new Error('ENOENT'); };
const readFileNoNonce = () => { throw new Error('ENOENT'); };
const stubEngineClient = ({ proposals = [], confirmData = { spoken: 'Done. It is made.' } } = {}) => {
  const calls = [];
  return {
    calls,
    pendingProposals: async (port, opts) => { calls.push(['list', port, opts]); return { ok: true, status: 200, json: { data: { proposals } } }; },
    confirmProposal: async (port, id, opts) => { calls.push(['confirm', port, id, opts]); return { ok: true, status: 200, json: { data: confirmData } }; },
    cancelProposal: async (port, id, opts) => { calls.push(['cancel', port, id, opts]); return { ok: true, status: 200, json: { data: { spoken: 'Cancelled. Nothing was changed.' } } }; },
  };
};

test('proposals: the port comes from the engine daemon state, else the default', () => {
  const dir = tmp();
  writeFileSync(join(dir, 'daemon.json'), JSON.stringify({ pid: 1, port: 3456 }));
  assert.equal(enginePort(dir), 3456);
  assert.equal(enginePort(tmp()), 3001);
});

test('proposals: list normalizes the console fields and keeps only PENDING', async () => {
  const client = stubEngineClient({ proposals: [
    { proposalId: 'p1', status: 'PENDING', summary: 'Send the invoice', riskTier: 'high', challenge: 'send it', requester: { kind: 'mcp_tool' } },
    { proposalId: 'p2', status: 'EXECUTED', summary: 'old' },
    { proposalId: 'p3', origin: 'bar turn', requester: { kind: 'operator_typed' } },
  ] });
  const c = createProposalsClient({ engineStateDir: tmp(), client, readFile: readFileWithNonce });
  const r = await c.list();
  assert.equal(r.ok, true);
  assert.equal(r.approveAvailable, true);
  assert.deepEqual(r.proposals.map((p) => p.proposalId), ['p1', 'p3']);
  assert.equal(r.proposals[0].challenge, 'send it');
  assert.equal(r.proposals[1].summary, 'bar turn');
  assert.equal(proposalView({}).summary, '(no summary)');
});

test('proposals: approve carries the owner nonce header server-side and the typed challenge', async () => {
  const client = stubEngineClient();
  const c = createProposalsClient({ engineStateDir: tmp(), client, readFile: readFileWithNonce });
  const r = await c.approve('p1', { typedChallenge: 'send it' });
  assert.equal(r.ok, true);
  assert.equal(r.spoken, 'Done. It is made.');
  const [, , , opts] = client.calls.find(([k]) => k === 'confirm');
  assert.equal(opts.headers[DESKTOP_NONCE_HEADER], NONCE);
  assert.equal(opts.typedChallenge, 'send it');
});

test('proposals: without the nonce file, approve refuses honestly and confirm is never called; cancel still works', async () => {
  const client = stubEngineClient();
  const c = createProposalsClient({ engineStateDir: tmp(), client, readFile: readFileNoNonce });
  const r = await c.approve('p1', {});
  assert.equal(r.ok, false);
  assert.equal(r.error, 'OWNER_NONCE_UNAVAILABLE');
  assert.equal(client.calls.some(([k]) => k === 'confirm'), false);
  const x = await c.cancel('p1');
  assert.equal(x.ok, true);
  assert.equal(x.spoken, 'Cancelled. Nothing was changed.');
});

test('proposals: an unreachable engine reads ENGINE_NOT_RUNNING, never an empty list dressed as truth', async () => {
  const client = { pendingProposals: async () => { throw new Error('ECONNREFUSED'); }, confirmProposal: async () => null, cancelProposal: async () => null };
  const c = createProposalsClient({ engineStateDir: tmp(), client, readFile: readFileNoNonce });
  const r = await c.list();
  assert.equal(r.ok, false);
  assert.equal(r.error, 'ENGINE_NOT_RUNNING');
});

test('ask view: a guardrail-held native answer renders as HELD with its reason, not as an answer', async () => {
  const heldNative = {
    available: () => true,
    submit: async () => ({ ok: true, id: 'job_held', state: 'queued' }),
    get: async () => ({ ok: true, state: 'done', startedMs: Date.now() - 5, endedMs: Date.now(), answer: [`This request was ${GUARDRAIL_HELD_LINE} and was not acted on. Confirm what you want to happen and I will proceed.`] }),
  };
  const r = createAskRouter({ engineStateDir: tmp(), route: async () => ({ lane: 'act', by: 'test', ms: 1 }), native: heldNative, meterWindowFor: () => ({ calls: [], prompt: null, generated: null, decodeTokS: null, prefillTokS: null }) });
  const v0 = await r.submitAsk('do the long thing');
  const v = await r.getAsk(v0.id);
  assert.equal(v.state, 'held');
  assert.equal(v.heldKind, 'guardrail');
  assert.match(v.answer.join(' '), /held for review by the input guardrail/);
});

test('HTTP: /proposals lists, approve and cancel round-trip through the light server', async (t) => {
  const client = stubEngineClient({ proposals: [{ proposalId: 'p9', status: 'PENDING', summary: 'Make the thing', riskTier: 'medium' }] });
  const proposalsClient = createProposalsClient({ engineStateDir: tmp(), client, readFile: readFileWithNonce });
  const server = createLightRuntimeServer({ assetsDir: LIGHT_DIR, stateDir: tmp(), proposalsClient });
  const addr = await listenLightRuntime(server, 0);
  t.after(() => server.close());
  {
    const base = `http://127.0.0.1:${addr.port}`;
    const list = await (await fetch(`${base}/proposals`)).json();
    assert.equal(list.ok, true);
    assert.equal(list.proposals[0].proposalId, 'p9');
    const ok = await (await fetch(`${base}/proposals/p9/approve`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({}) })).json();
    assert.equal(ok.ok, true);
    assert.equal(ok.spoken, 'Done. It is made.');
    const cx = await (await fetch(`${base}/proposals/p9/cancel`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({}) })).json();
    assert.equal(cx.ok, true);
  }
});
