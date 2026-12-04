// Brain socket (lib/brain-socket.mjs) — FIXTURE-GRADE suite: the library is a small synthetic
// library.json in the real schema, the battery draw runs through the real rack code (the grok
// pack DOCKED under the Armor wrap, per the corrected pack model) against a fake provider
// transport, and the local runtime is a fake Ollama transport. No live credential and no
// Ollama exist on this VM, so no live draw is claimed. What is proven: one candidate shape
// for both kinds, one selection path, the governance gates, and the tool registration.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createBrainSocket, registryFromLibrary, socketTools, runSocketTool } from '../lib/brain-socket.mjs';
import { createBatteryRack } from '../lib/battery-packs.mjs';
import { createSpineContext, SPINES, tapSession } from '../lib/governance-spine.mjs';
import { pickPrompt, pickSchema, fitsSchema } from '../lib/tool-call.mjs';

const SHA = 'a'.repeat(64);
const LIB = {
  schema: 'kingmaker.brain-library/1',
  classes: [{ class: 24, roles: { router: 'lib-router:1b', writer: 'lib-writer:8b', coder: 'lib-writer:8b', vision: 'lib-vision:4b', reasoning: 'lib-writer:8b' } }],
  models: [
    { tag: 'lib-router:1b', status: 'pick', kind: 'abliterated', license: 'apache-2.0', weights: { release: 'model-lib-router-1b', sha256: SHA } },
    { tag: 'lib-writer:8b', status: 'pick', kind: 'abliterated', license: 'apache-2.0', weights: null },
    { tag: 'lib-vision:4b', status: 'pick', kind: 'stock', license: 'mit', weights: null },
    { tag: 'lib-option:70b', status: 'option', kind: 'stock', license: 'mit', weights: null },
  ],
  bigOptions: [],
};
const MSGS = [{ role: 'user', content: 'Say the word socket.' }];
// Provider-shaped transports, one per seam.
const packFetch = async () => ({ ok: true, status: 200, json: async () => ({ model: 'grok-4', choices: [{ message: { content: 'socket' } }], usage: { prompt_tokens: 5, completion_tokens: 1 } }) });
const ollamaFetch = async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ message: { content: 'socket' }, prompt_eval_count: 7, eval_count: 1 }), json: async () => ({ message: { content: 'socket' }, prompt_eval_count: 7, eval_count: 1 }) });
const noMeter = () => {};
// The rack under the corrected model: grok's login is DOCKED (sealed in a throwaway install
// vault); every other pack sits undocked. The socket receives the rack itself.
const rack = createBatteryRack({ vaultDir: mkdtempSync(join(tmpdir(), 'km-vault-')), fetchImpl: packFetch, meter: noMeter });
await rack.dockWithKey('grok-api', 'fixture-key-never-real');

test('one candidate list: library brains and battery packs mounted side by side', () => {
  const s = createBrainSocket({ library: LIB, rack });
  const cs = s.candidates();
  assert.equal(cs.filter((c) => c.kind === 'library').length, 4);
  assert.equal(cs.filter((c) => c.kind === 'battery').length, 6);
  const writer = cs.find((c) => c.id === 'lib:lib-writer:8b');
  assert.deepEqual(writer.roles.sort(), ['coder', 'reasoning', 'writer']);
  const grok = cs.find((c) => c.id === 'pack:grok-api');
  assert.equal(grok.available, true);
  assert.equal(cs.find((c) => c.id === 'pack:claude-api').available, false);
});

test('one selection path ranks both kinds by the same rule (role fit, availability, local first)', () => {
  const s = createBrainSocket({ library: LIB, rack, installed: ['lib-writer:8b'] });
  const ranked = s.select({ role: 'writer' });
  // The installed library writer (1000+100+10) outranks the docked pack (1000+100), which
  // outranks everything unavailable — one table, both kinds interleaved by one score.
  assert.equal(ranked[0].id, 'lib:lib-writer:8b');
  assert.equal(ranked[1].id, 'pack:grok-api');
  assert.ok(ranked.every((c, i) => i === 0 || ranked[i - 1].score >= c.score));
});

test('dispatch by role draws the battery pack through the rack when no local brain can serve', async () => {
  const s = createBrainSocket({ library: LIB, rack });
  const r = await s.dispatch({ role: 'writer', messages: MSGS });
  assert.equal(r.ok, true);
  assert.equal(r.via, 'pack:grok-api');
  assert.equal(r.text, 'socket');
  assert.deepEqual(r.usage, { prompt: 5, generated: 1 });
});

test('dispatch by id to a library brain runs the local runtime through the same envelope', async () => {
  const s = createBrainSocket({ library: LIB, rack, installed: ['lib-router:1b'], fetchImpl: ollamaFetch });
  const r = await s.dispatch({ id: 'lib:lib-router:1b', messages: MSGS });
  assert.equal(r.ok, true);
  assert.equal(r.kind, 'library');
  assert.equal(r.text, 'socket');
  assert.match(r.governance.checked, /pinned weights resolved/);
});

test('a library brain that is not installed refuses at the runtime stage, naming the pull', async () => {
  const s = createBrainSocket({ library: LIB, rack });
  const r = await s.dispatch({ id: 'lib:lib-writer:8b', messages: MSGS });
  assert.equal(r.ok, false);
  assert.equal(r.stage, 'runtime');
  assert.match(r.reason, /kingmaker models library pull lib-writer:8b/);
});

test('governance: heretic spine refuses an unpinned pointer model and an untapped pinned one', async () => {
  const spine = createSpineContext(SPINES.HERETIC);
  const s = createBrainSocket({ library: LIB, rack, spine, installed: ['lib-writer:8b', 'lib-router:1b'], fetchImpl: ollamaFetch });
  const pointer = await s.dispatch({ id: 'lib:lib-writer:8b', messages: MSGS, sessionId: 's1' });
  assert.equal(pointer.ok, false);
  assert.equal(pointer.stage, 'governance');
  assert.match(pointer.reason, /cannot be verified/);
  const untapped = await s.dispatch({ id: 'lib:lib-router:1b', messages: MSGS, sessionId: 's1' });
  assert.equal(untapped.ok, false);
  assert.match(untapped.reason, /no founder tap/);
  tapSession(spine, 's1');
  const tapped = await s.dispatch({ id: 'lib:lib-router:1b', messages: MSGS, sessionId: 's1' });
  assert.equal(tapped.ok, true);
});

test('registryFromLibrary pins exactly the models with published weights', () => {
  const reg = registryFromLibrary(LIB);
  assert.equal(reg.pins.size, 1);
  const [pin] = [...reg.pins.values()];
  assert.equal(pin.name, 'lib-router:1b');
  assert.equal(pin.abliterated, true);
});

test('tool registration: the socket is callable through the tool-calling layer shapes', async () => {
  const s = createBrainSocket({ library: LIB, rack });
  const tools = socketTools(s);
  assert.deepEqual(tools.map((t) => t.function.name), ['kingmaker_brains', 'kingmaker_draw']);
  for (const t of tools) {
    assert.ok(t.function.description.length > 20, `${t.function.name} carries a purpose`);
    assert.equal(t.function.parameters.type, 'object', `${t.function.name} carries a parameter schema`);
  }
  // The router's own picker machinery reads the registration: the names appear in the pick
  // prompt and in the pick schema's enum.
  assert.match(pickPrompt(tools), /kingmaker_draw/);
  assert.ok(pickSchema(tools).properties.tool.enum.includes('kingmaker_brains'));
  // Calls are held to the registered schema: a fitting call runs, a misfitting one is refused.
  assert.equal(fitsSchema({ prompt: 'hi' }, tools[1].function.parameters), true);
  assert.equal(fitsSchema({}, tools[1].function.parameters), false);
  const listed = await runSocketTool(s, 'kingmaker_brains', {});
  assert.equal(listed.ok, true);
  assert.equal(listed.brains.length, 10);
  const drawn = await runSocketTool(s, 'kingmaker_draw', { prompt: 'Say the word socket.', role: 'writer' });
  assert.equal(drawn.ok, true);
  assert.equal(drawn.via, 'pack:grok-api');
  const refused = await runSocketTool(s, 'kingmaker_draw', {});
  assert.equal(refused.ok, false);
  assert.match(refused.reason, /do not fit the registered schema/);
});
