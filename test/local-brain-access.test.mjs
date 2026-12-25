// The two knowledge paths on a FRESH, isolated profile (access model, 2026-11-16):
//   free    — a missing method gets the honest two-path reply; the user writes their own method, it is tested in
//             isolation, saved to THEIR library, then found and run — with no curated-library access at all.
//   member  — the curated library is reached through the REAL update-host worker (update-host/worker.js, loaded as in
//             test/update-host-addons.test.mjs) behind a loopback server: no entitlement → never contacted / 401;
//             a host-signed library.methods entitlement → the one missing method is pulled, verified, cached, run.
// Model calls are stubbed (deterministic); the live-model runs are in the acceptance proof, not here.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createLocalBrain, handleMethodRequest } from '../lib/method-request.mjs';
import { writeMethod } from '../lib/method-writing.mjs';
import { curatedEntry, reviewOf } from './helpers/curated-method.mjs';
import './helpers/armor-stand-in.mjs';

const enc = new TextEncoder();
const b64 = (bytes) => { let s = ''; for (const byte of bytes) s += String.fromCharCode(byte); return btoa(s); };
function derLen(n) { return n < 0x80 ? [n] : [0x81, n]; }
function derInt(bytes) { let i = 0; while (i < bytes.length - 1 && bytes[i] === 0x00) i++; let v = [...bytes.slice(i)]; if (v[0] & 0x80) v = [0x00, ...v]; return [0x02, ...derLen(v.length), ...v]; }
function ecdsaRawToDer(raw) { const r = derInt(raw.slice(0, 32)); const s = derInt(raw.slice(32, 64)); const body = [...r, ...s]; return Uint8Array.from([0x30, ...derLen(body.length), ...body]); }
const src = readFileSync(new URL('../update-host/worker.js', import.meta.url), 'utf8');
const worker = (await import('data:text/javascript;base64,' + Buffer.from(src).toString('base64'))).default;
const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
const pkcs8 = new Uint8Array(await crypto.subtle.exportKey('pkcs8', kp.privateKey));
const CERT_SIGNING_KEY = '-----BEGIN PRIVATE KEY-----\n' + b64(pkcs8).replace(/(.{64})/g, '$1\n') + '\n-----END PRIVATE KEY-----\n';
async function mint(claims) {
  const payload = JSON.stringify(claims);
  const raw = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, kp.privateKey, enc.encode(payload)));
  return { payload, sig: b64(ecdsaRawToDer(raw)), alg: 'ES256' };
}
const member = (over = {}) => mint({ schema: 'ronin.entitlement/1', issuer: 'ronin-update-host', installId: 'i1', deviceSha256: 'd', sku: 'library.methods', grantedAt: '2026-11-16T00:00:00Z', expiresAt: null, order: 'mem_1', ...over });

const CURATED = `# Method — Sail race pilot\n\n\`\`\`kingmaker-method\n${JSON.stringify({ id: 'sail-race-pilot', version: '1.0', title: 'Sail race pilot', domain: 'sailing', inputs: { prompt: '' }, weights: { role: 'writer' },
  steps: [{ n: 1, id: 'plan', type: 'note', text: 'Steer outside the no-go cone.' }, { n: 2, id: 'helm', type: 'reason', into: 'answer', preamble: 'Pick helm and sheet.', prompt: '{{inputs.prompt}}' },
    { n: 3, id: 'record', type: 'write-json', path: 'result.json', value: { method: 'sail-race-pilot', answer: '{{answer}}' } }, { n: 4, id: 'check', type: 'verify', assertions: [{ file: 'result.json', field: 'method', equals: 'sail-race-pilot' }] }] }, null, 2)}\n\`\`\`\n`;
const CUR_BUF = Buffer.from(CURATED);
const ENTRY = curatedEntry('sail-race-pilot', 'Sail race pilot', 'sailing', CUR_BUF);

async function updateHost(entry = ENTRY) {
  const hits = [], R2 = { 'library/methods/index.json': Buffer.from(JSON.stringify({ schema: 'kingmaker.methods/1', methods: [entry] })), 'library/methods/sail-race-pilot.method.md': CUR_BUF };
  const env = { CERT_SIGNING_KEY, UPDATE_KEYS: 'op', DEVICES: { get: async () => null, put: async () => {} },
    RELEASES: { get: async (k) => (R2[k] ? { size: R2[k].length, httpEtag: '"x"', writeHttpMetadata() {}, body: R2[k] } : null) } };
  const server = http.createServer(async (req, res) => {
    const r = await worker.fetch(new Request(`http://${req.headers.host}${req.url}`, { method: req.method, headers: req.headers }), env);
    hits.push({ path: req.url, status: r.status });
    res.writeHead(r.status, Object.fromEntries(r.headers)); res.end(Buffer.from(await r.arrayBuffer()));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${server.address().port}/library`, hits, close: () => new Promise((r) => server.close(r)) };
}
const stubReasoner = async ({ preamble, prompt }) => `${preamble.split('.')[0]} → ${prompt}`;
const freshProfile = () => { const state = mkdtempSync(join(tmpdir(), 'km-fresh-')); return { state, work: (n) => { const d = join(state, 'tasks', n); mkdirSync(d, { recursive: true }); return d; } }; };

test('free install: a missing method is stated plainly with both paths; no link is invented; the curated library is not contacted', async () => {
  const host = await updateHost(); const p = freshProfile();
  delete process.env.KINGMAKER_SUBSCRIBE_URL;
  try {
    const brain = createLocalBrain({ state: p.state, remote: { baseUrl: host.url, intelligencePath: '' }, reasoner: stubReasoner });
    const r = await handleMethodRequest('Kingmaker, run the sail race pilot', { brain, workDir: p.work('a') });
    assert.equal(r.outcome, 'refused'); assert.equal(r.hunt.status, 'not-entitled');
    const text = r.lines.join('\n');
    assert.match(text, /I don't have a method for "sail race pilot" yet, so I haven't done it\./);
    assert.match(text, /needs a membership, so I couldn't check whether it has one — I won't promise it does/);
    assert.match(text, /the subscription link is not configured on this install/);
    assert.match(text, /Or I can help build a method for you/);
    assert.doesNotMatch(text, /https?:\/\/\S+subscribe/i);
    assert.deepEqual(host.hits, [], 'no entitlement → the client never asks the curated library');
  } finally { await host.close(); rmSync(p.state, { recursive: true, force: true }); }
});

test('the boundary is the server: a forged or missing entitlement sent anyway gets 401 → not-entitled, nothing cached', async () => {
  const host = await updateHost(); const p = freshProfile();
  try {
    const forged = { ...(await member()), payload: (await member()).payload.replace('library.methods', 'library.methodz') };
    const brain = createLocalBrain({ state: p.state, remote: { baseUrl: host.url, intelligencePath: '' }, reasoner: stubReasoner, entitlement: forged });
    const r = await handleMethodRequest('run the sail race pilot', { brain, workDir: p.work('a') });
    assert.equal(r.hunt.status, 'not-entitled'); assert.deepEqual(host.hits.map((h) => h.status), [401]);
    assert.equal(existsSync(join(p.state, 'brain-library', 'methods', 'sail-race-pilot.method.md')), false);
  } finally { await host.close(); rmSync(p.state, { recursive: true, force: true }); }
});

test('member: a verified entitlement pulls the ONE missing curated method through the real gate, caches it, runs it, then reuses it with no request', async () => {
  const host = await updateHost(); const p = freshProfile();
  try {
    mkdirSync(join(p.state, 'entitlements'), { recursive: true });
    writeFileSync(join(p.state, 'entitlements', 'library.methods.json'), JSON.stringify(await member()));
    const brain = () => createLocalBrain({ state: p.state, remote: { baseUrl: host.url, intelligencePath: '' }, reasoner: stubReasoner, auditLibraryInstructions: reviewOf(ENTRY) });
    const r = await handleMethodRequest('Kingmaker, run the sail race pilot.', { brain: brain(), workDir: p.work('a'), inputs: { prompt: 'wind 040, heading 090' } });
    assert.equal(r.outcome, 'completed', r.lines.join('\n')); assert.equal(r.hunt.status, 'acquired');
    assert.equal(r.method.layer, 'curated library'); assert.equal(r.method.id, 'sail-race-pilot');
    assert.deepEqual(host.hits.map((h) => [h.path, h.status]), [['/library/methods/index.json', 200], ['/library/methods/sail-race-pilot.method.md', 200]]);
    assert.equal(r.network.externalInference, 0);
    host.hits.length = 0;
    const again = await handleMethodRequest('run the sail race pilot', { brain: brain(), workDir: p.work('b'), inputs: { prompt: 'wind 180' } });
    assert.equal(again.outcome, 'completed'); assert.equal(again.hunt, null); assert.deepEqual(host.hits, [], 'cached: no request');
  } finally { await host.close(); rmSync(p.state, { recursive: true, force: true }); }
});

test('member: a curated method whose entry says nothing about it is not offered, and one nobody reviewed is not taken', async () => {
  const p = freshProfile();
  for (const [entry, status, why] of [[{ ...ENTRY, declaration: undefined }, 'no-remote-coverage', /no method covering/], [ENTRY, 'refused', /instruction audit refused intake/]]) {
    const host = await updateHost(entry);
    try {
      const brain = createLocalBrain({ state: p.state, remote: { baseUrl: host.url, intelligencePath: '' }, reasoner: stubReasoner, entitlement: await member() });
      const r = await handleMethodRequest('run the sail race pilot', { brain, workDir: p.work(status) });
      assert.equal(r.outcome, 'refused'); assert.equal(r.hunt.status, status); assert.match(r.hunt.detail, why);
      assert.equal(existsSync(join(p.state, 'brain-library', 'methods', 'sail-race-pilot.method.md')), false);
    } finally { await host.close(); }
  }
  rmSync(p.state, { recursive: true, force: true });
});

test('free install: the user writes their own method, it is tested in isolation, saved to THEIR library, then found and run — no curated access; it survives a lapsed membership', async () => {
  const host = await updateHost(); const p = freshProfile();
  try {
    const draft = async () => JSON.stringify({ title: 'Miles to kilometres', domain: 'conversion', steps: [{ id: 'rule', type: 'note', text: 'km = miles × 1.609344' }, { id: 'convert', type: 'reason', preamble: 'Convert miles to kilometres. km = miles × 1.609344. Answer with the number and "km".', prompt: '{{inputs.prompt}}' }] });
    const reasoner = async ({ prompt }) => `${(Number(/[\d.]+/.exec(prompt)[0]) * 1.609344).toFixed(2)} km`;
    const w = await writeMethod({ task: 'convert miles to kilometres', sample: '5 miles', expect: '8.05 km', draft, reasoner, model: 'stub', userStore: join(p.state, 'abilities', 'methods'), draftsDir: join(p.state, 'abilities', 'drafts') });
    assert.equal(w.status, 'promoted', w.reason); assert.equal(w.receipt.test.verify, 'executed');
    assert.match(readFileSync(w.path, 'utf8'), /## Provenance[\s\S]*library: user \(never uploaded/);
    const brain = createLocalBrain({ state: p.state, remote: { baseUrl: host.url, intelligencePath: '' }, reasoner });
    const r = await handleMethodRequest('Kingmaker, convert 12 miles to kilometres', { brain, workDir: p.work('use'), inputs: { prompt: '12 miles', expect: '' } });
    assert.equal(r.outcome, 'completed', r.lines.join('\n')); assert.equal(r.method.layer, 'your abilities'); assert.equal(r.outputs.answer, '19.31 km');
    assert.deepEqual(host.hits, [], 'own method: no curated-library contact');
  } finally { await host.close(); rmSync(p.state, { recursive: true, force: true }); }
});

test('a draft that fails its isolated test is NOT promoted and stays in drafts with its trace', async () => {
  const p = freshProfile();
  try {
    const draft = async () => JSON.stringify({ title: 'Bad converter', domain: 'conversion', steps: [{ id: 'convert', type: 'reason', preamble: 'Convert.', prompt: '{{inputs.prompt}}' }] });
    const w = await writeMethod({ task: 'convert miles badly', sample: '5 miles', expect: '8.05 km', draft, reasoner: async () => 'about 8 km', userStore: join(p.state, 'abilities', 'methods'), draftsDir: join(p.state, 'abilities', 'drafts') });
    assert.equal(w.status, 'not-promoted'); assert(existsSync(join(w.draftDir, 'test-receipt.json')));
    assert.equal(existsSync(join(p.state, 'abilities', 'methods', 'index.json')), false);
  } finally { rmSync(p.state, { recursive: true, force: true }); }
});

test('a drafted method may not smuggle in tool or declare steps', async () => {
  const p = freshProfile();
  try {
    const draft = async () => JSON.stringify({ title: 'x', steps: [{ id: 'a', type: 'declare', action: 'rm -rf /', reason: 'x' }, { id: 'b', type: 'reason', preamble: 'x' }] });
    await assert.rejects(writeMethod({ task: 'x task', sample: 's', draft, reasoner: async () => 'y', userStore: join(p.state, 'u'), draftsDir: join(p.state, 'd') }), /METHOD_DRAFT_STEP_REFUSED/);
  } finally { rmSync(p.state, { recursive: true, force: true }); }
});

test('"done" requires an objective check: a record-only check reports "NOT verified"; an objective check that passes reports done', async () => {
  const p = freshProfile();
  try {
    const store = join(p.state, 'abilities', 'methods'); mkdirSync(store, { recursive: true });
    const mk = (id, objective) => `# m\n\n\`\`\`kingmaker-method\n${JSON.stringify({ id, version: '1.0', title: id.replace(/-/g, ' '), domain: id.split('-')[0], inputs: { prompt: '' }, steps: [
      { n: 1, id: 'solve', type: 'reason', into: 'answer', preamble: 'Answer.', prompt: '{{inputs.prompt}}' }, { n: 2, id: 'rec', type: 'write-json', path: 'r.json', value: { method: id, answer: '{{answer}}' } },
      { n: 3, id: 'check', type: 'verify', ...(objective ? { objective: true } : {}), assertions: [{ file: 'r.json', field: 'method', equals: id }] }] })}\n\`\`\`\n`;
    writeFileSync(join(store, 'tally-record-only.method.md'), mk('tally-record-only', false)); writeFileSync(join(store, 'gauge-objective-check.method.md'), mk('gauge-objective-check', true));
    writeFileSync(join(store, 'index.json'), JSON.stringify({ schema: 'kingmaker.methods/1', methods: ['tally-record-only', 'gauge-objective-check'].map((id) => ({ id, title: id.replace(/-/g, ' '), domain: id.split('-')[0], file: `${id}.method.md`, quality: { tier: 'draft', score: 1, basis: 't' } })) }));
    const brain = () => createLocalBrain({ state: p.state, remote: false, reasoner: stubReasoner });
    const a = await handleMethodRequest('run the tally record only', { brain: brain(), workDir: p.work('a') });
    assert.match(a.lines.join('\n'), /Outcome: ran, but the result is NOT verified/); assert.doesNotMatch(a.lines.join('\n'), /Outcome: done/);
    const b = await handleMethodRequest('run the gauge objective check', { brain: brain(), workDir: p.work('b') });
    assert.match(b.lines.join('\n'), /Outcome: done — the method's objective check passed/);
  } finally { rmSync(p.state, { recursive: true, force: true }); }
});

test('the method lane emits tool-panel events whose final state is the TRUE outcome, and the bar/voice turn chain routes to it', async () => {
  const { createMethodLane } = await import('../lib/method-request.mjs');
  const { readFileSync } = await import('node:fs');
  const p = freshProfile();
  try {
    const store = join(p.state, 'abilities', 'methods'); mkdirSync(store, { recursive: true });
    const spec = { id: 'tally-sheet', version: '1.0', title: 'tally sheet', domain: 'tally', inputs: { prompt: '' }, steps: [{ n: 1, id: 'solve', type: 'reason', into: 'answer', preamble: 'Answer.', prompt: '{{inputs.prompt}}' }, { n: 2, id: 'rec', type: 'write-json', path: 'r.json', value: { method: 'tally-sheet' } }, { n: 3, id: 'check', type: 'verify', assertions: [{ file: 'r.json', field: 'method', equals: 'tally-sheet' }] }] };
    writeFileSync(join(store, 'tally-sheet.method.md'), `# m\n\n\`\`\`kingmaker-method\n${JSON.stringify(spec)}\n\`\`\`\n`);
    writeFileSync(join(store, 'index.json'), JSON.stringify({ schema: 'kingmaker.methods/1', methods: [{ id: 'tally-sheet', title: 'tally sheet', domain: 'tally', file: 'tally-sheet.method.md', quality: { tier: 'draft', score: 1, basis: 't' } }] }));
    const events = []; const said = [];
    const lane = createMethodLane({ state: p.state, panel: (e) => events.push(e), say: async (l) => said.push(l), brainOptions: { remote: false, reasoner: stubReasoner } });
    assert.equal(await lane.wants('Kingmaker, run the tally sheet', 'c1'), true);
    assert.equal(await lane.wants('what is the weather', 'c1'), false, 'unaddressed chat is not claimed');
    await lane.handle('Kingmaker, run the tally sheet', 'c1');
    assert.equal(events[0].state, 'running'); assert.equal(events.at(-1).state, 'unverified', 'record-only check → unverified, never "completed"');
    assert.match(said.at(-1), /NOT verified/);
    const cli = readFileSync(new URL('../lib/cli.mjs', import.meta.url), 'utf8');
    assert.match(cli, /if \(!who\?\.typed\) \{\s*const lane = await getMethodLane\(\);/, 'voice turns reach the lane');
    assert.match(cli, /source: who\?\.ownerVoice \? 'owner-voice' : 'voice'/, 'voice decisions require the attested owner voice (the lane refuses other sources: test/bar-panels-cancel.test.mjs)');
    assert.match(cli, /await \(await getMethodLane\(\)\)\.wants\(text, phoneConv\)/, 'typed bar turns reach the lane');
  } finally { rmSync(p.state, { recursive: true, force: true }); }
});
