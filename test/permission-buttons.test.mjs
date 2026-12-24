// Every permission is a button or the owner's voice: the card, the desk, the engine's proposals, the gate and the dialogs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { askOwner, MAX_DIALOG_TEXT } from '../lib/ask-owner.mjs';
import { createPermissionCards } from '../lib/permission-cards.mjs';
import { createDeskOfDevice } from '../lib/device-desk.mjs';
import { createOwnerSession } from '../lib/session.mjs';
import { createGatePrompter, ownerKey, ownerPublicKey } from '../lib/ask-gate.mjs';
import { createOwnerGate } from '../lib/owner-gate.mjs';
import { fileRequest, gateStatus, runApproved } from '../lib/gated-runner.mjs';

const temp = t => { const d = mkdtempSync(join(tmpdir(), 'km-buttons-')); t.after(() => rmSync(d, { recursive: true, force: true })); return d; };
const bar = () => { const sent = [], said = []; const cards = createPermissionCards({ emit: x => sent.push(x), show: async l => said.push(l) }); return { cards, sent, said, card: () => sent.filter(x => x.approvalAsk).at(-1)?.approvalAsk }; };
const makeDesk = (t, over = {}) => { const b = bar(), said = []; const desk = createDeskOfDevice({ paths: { state: temp(t), runtimeHome: temp(t) }, say: async l => { said.push(l); }, cards: b.cards, ...over }); return { ...b, desk, said }; };

test('one card at a time; a button answers only the question on it, once', async () => {
  const b = bar(), got = []; for (const id of ['a', 'b']) b.cards.open({ id, body: `do ${id}`, answer: async w => got.push(id + w) });
  assert.equal(b.card().body, 'do a'); assert.equal(b.card().yesCommand, 'permission yes a');
  await b.cards.answer('permission yes a'); assert.equal(b.card().body, 'do b');
  await b.cards.answer('permission yes a'); assert.deepEqual(got, ['ayes']); assert.match(b.said.at(-1), /no longer waiting/);
  assert.equal(await b.cards.answer('yes'), false); await b.cards.answer('permission no b'); assert.deepEqual(got, ['ayes', 'bno']);
  assert.deepEqual(b.sent.at(-1), { approvalAskClose: 'permission' });
});
test('everything the desk holds has buttons, and a yes aloud answers the same question', async t => {
  const d = makeDesk(t); let ran = 0; const act = async () => { ran += 1; };
  d.desk.holdForOwner('x', act, { line: 'Delete the draft' }); assert.equal(d.card().body, 'Delete the draft');
  await d.cards.answer(d.card().yesCommand); assert.equal(ran, 1); assert.equal(d.desk.pending(), false);
  d.desk.holdForOwner('x', act, { line: 'Again' }); const old = d.card().yesCommand;
  await d.desk.answer('yes', { spoken: true }); assert.equal(ran, 2); await d.cards.answer(old); assert.equal(ran, 2, 'the card went away with the spoken yes');
  const quiet = makeDesk(t, { voiceApproves: false }); quiet.desk.holdForOwner('x', act, { line: 'z' }); await quiet.desk.answer('yes', { spoken: true }); assert.equal(ran, 2);
  await quiet.cards.answer(quiet.card().yesCommand); assert.equal(ran, 3);
});
test('a button on an engine proposal confirms exactly that proposal', async t => {
  const calls = []; let list = [{ proposalId: 'p1', status: 'PENDING', summary: 'send it', createdAt: '1', challenge: 'red kite' }, { proposalId: 'p2', status: 'PENDING', summary: 'newer', createdAt: '2' }];
  const real = globalThis.fetch; t.after(() => { globalThis.fetch = real; });
  globalThis.fetch = async (url, init = {}) => { const path = new URL(url).pathname; if (init.method === 'POST') { calls.push([path, init.body && String(init.body)]); list = list.filter(p => !path.includes(p.proposalId)); } return new Response(JSON.stringify({ data: init.method === 'POST' ? {} : { proposals: list } }), { headers: { 'content-type': 'application/json' } }); };
  let waiting; const s = createOwnerSession({ port: 1, secrets: { nonce: 'n' }, voiceOut: false, out: () => {}, onWaiting: w => { waiting = w; } });
  await s.refreshPending(); assert.deepEqual(waiting.proposals.map(p => p.proposalId), ['p1', 'p2']); assert.doesNotMatch(s.describe(list[0], { words: false }), /red kite/);
  await s.decideExact('p1', 'yes'); assert.equal(calls.length, 1); assert.match(calls[0][0], /p1\/confirm$/); assert.match(calls[0][1], /red kite/);
  await s.decideExact('p1', 'yes'); assert.equal(calls.length, 1); await s.decideExact('p2', 'no'); assert.match(calls[1][0], /p2\/cancel$/);
});
test('the owner gate: asked aloud and on a card, runs once on a yes by button or voice, never on a no', async t => {
  const root = join(temp(t), 'gate'), keyFile = ownerKey(join(temp(t), 'key')), d = makeDesk(t); let runs = 0;
  const gate = createOwnerGate({ ownerPublicKey: ownerPublicKey(keyFile), tenant: 'studio', ledgerPath: ':memory:' }), handlers = { 'workflow-run': async () => { runs += 1; } };
  const p = createGatePrompter({ root, keyFile, desk: d.desk, say: async l => { d.said.push(l); } }), file = n => fileRequest({ root, tenant: 'studio', action: 'workflow-run', subject: { name: `job ${n}\u202e`, steps: ['read', 'write'] } });
  const state = r => gateStatus({ root }).find(x => x.nonce === r.nonce).state, go = () => runApproved({ root, gate, handlers });
  const one = file(1); await p.look(); assert.match(d.said.at(-1), /wants to run a workflow: job 1\. Yes or no\?/); assert.match(d.card().body, /name: job 1\nsteps:\n {2}0: read/);
  await go(); assert.equal(runs, 0); await d.cards.answer(d.card().yesCommand); await go(); await go(); assert.equal(runs, 1); assert.equal(state(one), 'completed');
  const two = file(2); await p.look(); await d.desk.answer('yes', { spoken: true }); await go(); assert.equal(runs, 2); assert.equal(state(two), 'completed');
  const three = file(3); await p.look(); await d.cards.answer(d.card().noCommand); await go(); assert.equal(runs, 2); assert.equal(state(three), 'declined'); assert.equal(await p.look(), null);
  const long = fileRequest({ root, tenant: 'studio', action: 'workflow-run', subject: { text: 'x'.repeat(5000) } }); await p.look(); assert.match(d.said.at(-1), /too long/); assert.equal(state(long), 'waiting-for-owner');
  assert.equal(readdirSync(join(root, 'approvals')).length, 2); assert.ok(existsSync(keyFile));
});
test('outside the app: real buttons, and anything but a pressed Yes is a no', async () => {
  const seen = []; const fake = (code, out) => (file, args) => { seen.push([file, args]); const c = new EventEmitter(); c.stdout = new EventEmitter(); c.kill = () => {}; setImmediate(() => { c.stdout.emit('data', out); c.emit('close', code); }); return c; };
  const none = { isTTY: false }, mac = (code, out) => askOwner({ body: 'Do "this"?' }, { platform: 'darwin', env: {}, input: none, output: none, spawnImpl: fake(code, out) });
  assert.equal((await mac(0, 'YES\n')).ok, true); for (const [c, o] of [[0, 'NO\n'], [0, 'TIMEOUT\n'], [1, ''], [0, '']]) assert.equal((await mac(c, o)).ok, false);
  assert.ok(seen[0][1].includes('Do "this"?')); assert.match(seen[0][1][1], /default button \(item 4 of argv\)/);
  assert.equal((await askOwner({ body: 'x' }, { platform: 'linux', env: {}, input: none, output: none })).answer, 'unanswerable');
  assert.equal((await askOwner({ body: 'x'.repeat(MAX_DIALOG_TEXT + 1) }, { platform: 'darwin', env: {}, spawnImpl: fake(0, 'YES') })).ok, false);
  const press = async (...keys) => { const input = Object.assign(new EventEmitter(), { isTTY: true, setRawMode() {}, resume() {}, pause() {} }), p = askOwner({ body: 'x', yes: 'Yes' }, { platform: 'linux', env: {}, input, output: { isTTY: true, write() {} } }); await null; for (const k of keys) input.emit('data', k); return (await p).answer; };
  assert.equal(await press('\r'), 'no'); assert.equal(await press('\x1b[D', '\r'), 'yes'); assert.equal(await press('\x1b[9;1R', '\x1b[<0;3;9M'), 'yes'); assert.equal(await press('\x1b[9;1R', '\x1b[<0;3;8M', '\x1b'), 'no'); assert.equal(await press('y', 'e', 's', '\r'), 'no');
});
test('a method plan has its own card, and an old card never approves a newer plan', async t => {
  process.env.KINGMAKER_OPEN_JEV = 'off'; const { createMethodLane } = await import('../lib/method-request.mjs');
  const b = bar(), said = [], dir = temp(t), kit = join(dir, 'README.md'); let models = 0; writeFileSync(kit, '# Kit\n');
  const lane = createMethodLane({ state: temp(t), say: async l => { said.push(l); }, cards: b.cards, brainOptions: { remote: false, complete: async () => { models += 1; return '{}'; } } });
  await lane.handle(`Kingmaker, run the race ${kit}`); const first = b.card(); assert.match(first.title, /Write a new method/);
  await lane.handle(`Kingmaker, run the race again ${kit}`); assert.notEqual(b.card().yesCommand, first.yesCommand);
  await b.cards.answer(first.yesCommand); assert.equal(models, 0); await b.cards.answer(b.card().noCommand); assert.match(said.at(-1), /Cancelled/); assert.equal(models, 0); assert.deepEqual(b.cards.waiting(), []);
});
test('no command asks for a typed yes any more', () => {
  const lib = new URL('../lib/', import.meta.url);
  for (const f of readdirSync(lib).filter(n => n.endsWith('.mjs'))) assert.doesNotMatch(readFileSync(new URL(f, lib), 'utf8'), /rl\.question\([^\n]*\[y\/N\]|Type "go ahead"|[Tt]ype yes at the Kingmaker/, f);
});
