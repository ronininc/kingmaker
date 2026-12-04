// Battery packs (lib/battery-packs.mjs) under the CORRECTED model — a pack is a login docked
// under the Armor wrap (lib/armor-vault.mjs), not an env-key adapter. FIXTURE-GRADE transports
// throughout: no platform credential exists on this VM, so no live draw is claimed. What is
// proven: the dock lifecycle (undocked refuses, docked draws, undocked is gone), the sealing
// (a credential exists only in the vault, never in status/audit/results), each platform's
// request shape against its documented API contract, and the governance carried over from
// the socket spec (egress, audit-before-dispatch, metering).
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BATTERY_PACKS, createBatteryRack, packKeySlot } from '../lib/battery-packs.mjs';
import { createEgressPolicy, allowHost } from '../lib/egress-guard.mjs';

const KEY = 'fixture-key-never-real';
const MSGS = [{ role: 'system', content: 'Be terse.' }, { role: 'user', content: 'Say nothing.' }];
const tmpVault = () => mkdtempSync(join(tmpdir(), 'km-vault-'));
const okJson = (json) => ({ ok: true, status: 200, json: async () => json });
const capture = (respond) => {
  const calls = [];
  const fetchImpl = async (url, init) => { calls.push({ url, init }); return respond(url, init); };
  return { calls, fetchImpl };
};
const noMeter = () => {};
const rackWith = (opts = {}) => createBatteryRack({ vaultDir: tmpVault(), meter: noMeter, ...opts });

test('catalogue: six platforms; honest logins — only Google carries a real OAuth surface', () => {
  assert.deepEqual(BATTERY_PACKS.map((p) => p.provider), ['anthropic', 'openai', 'xai', 'google', 'mistral', 'deepseek']);
  assert.equal(new Set(BATTERY_PACKS.map((p) => p.id)).size, BATTERY_PACKS.length);
  for (const p of BATTERY_PACKS) {
    assert.ok(p.apiHost && p.defaultModel && p.loginNote.length > 40, `${p.id} states its login honestly`);
    assert.ok(!JSON.stringify(p).includes('sk-'), 'descriptor carries no key-like material');
    if (p.provider === 'google') {
      assert.deepEqual([...p.logins], ['oauth2-pkce', 'api-key']);
      assert.equal(p.oauth.authorizationEndpoint, 'https://accounts.google.com/o/oauth2/v2/auth');
      assert.equal(p.oauth.tokenEndpoint, 'https://oauth2.googleapis.com/token');
    } else {
      assert.deepEqual([...p.logins], ['api-key'], `${p.id}: no OAuth is faked where none exists`);
      assert.equal(p.oauth, undefined);
    }
  }
});

test('undocked: a draw refuses as "not docked" and never fetches; status shows the unplugged rack', async () => {
  const { calls, fetchImpl } = capture(() => { throw new Error('must not be called'); });
  const rack = rackWith({ fetchImpl });
  const status = rack.status();
  assert.equal(status.length, 6);
  assert.ok(status.every((s) => s.docked === false && s.available === false && s.state === 'undocked'));
  assert.deepEqual(status.find((s) => s.id === 'gemini-api').logins, ['oauth2-pkce', 'api-key']);
  const r = await rack.complete('grok-api', { messages: MSGS });
  assert.equal(r.ok, false);
  assert.match(r.reason, /not docked/);
  const none = await rack.complete({ messages: MSGS });
  assert.equal(none.ok, false);
  assert.match(none.reason, /no battery pack is docked/);
  assert.equal(calls.length, 0);
});

test('dock seals the key in the vault: at rest there is no plaintext, in status no credential', async () => {
  const dir = tmpVault();
  const rack = createBatteryRack({ vaultDir: dir, fetchImpl: async () => okJson({}), meter: noMeter });
  const d = await rack.dockWithKey('grok-api', KEY);
  assert.equal(d.ok, true);
  assert.equal(rack.status().find((s) => s.id === 'grok-api').docked, true);
  // Walk every file in the vault: the key appears in none of them.
  const walk = (d2) => readdirSync(d2, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(d2, e.name)) : [join(d2, e.name)]));
  const files = walk(dir);
  assert.ok(files.length >= 2, 'vault holds the install key and the sealed slot');
  for (const f of files) assert.ok(!readFileSync(f, 'utf8').includes(KEY), `no plaintext key in ${f}`);
  assert.ok(!JSON.stringify(rack.status()).includes(KEY), 'status never carries a credential');
  // A different installation's vault (different install key) does not have this dock.
  const foreign = createBatteryRack({ vaultDir: tmpVault(), fetchImpl: async () => okJson({}), meter: noMeter });
  assert.equal(foreign.status().find((s) => s.id === 'grok-api').docked, false);
  assert.equal(rack.vault.has(packKeySlot('grok-api')), true);
});

test('anthropic pack, docked: messages shape, x-api-key from the vault, system extraction, usage, metering', async () => {
  const { calls, fetchImpl } = capture(() => okJson({
    model: 'claude-sonnet-4-5',
    content: [{ type: 'text', text: 'Nothing.' }, { type: 'tool_use', name: 'x' }, { type: 'text', text: '' }],
    usage: { input_tokens: 21, output_tokens: 3 },
  }));
  const metered = [];
  const rack = rackWith({ fetchImpl, meter: (m) => metered.push(m) });
  await rack.dockWithKey('claude-api', KEY);
  const r = await rack.complete('claude-api', { messages: MSGS, maxTokens: 64 });
  assert.equal(r.ok, true);
  assert.equal(r.text, 'Nothing.');
  assert.deepEqual(r.usage, { prompt: 21, generated: 3 });
  const { url, init } = calls[0];
  assert.equal(url, 'https://api.anthropic.com/v1/messages');
  assert.equal(init.headers['x-api-key'], KEY, 'the draw carried the vault-sealed key');
  assert.equal(init.headers['anthropic-version'], '2023-06-01');
  const body = JSON.parse(init.body);
  assert.equal(body.system, 'Be terse.');
  assert.deepEqual(body.messages, [{ role: 'user', content: 'Say nothing.' }]);
  assert.equal(body.max_tokens, 64);
  assert.equal(metered.length, 1);
  assert.equal(metered[0].provider, 'anthropic');
  assert.ok(!JSON.stringify(r).includes(KEY), 'the result envelope never carries the credential');
});

test('openai-compatible packs (openai, xai, mistral, deepseek), docked: bearer auth + choices parsing', async () => {
  for (const d of BATTERY_PACKS.filter((p) => ['openai', 'xai', 'mistral', 'deepseek'].includes(p.provider))) {
    const { calls, fetchImpl } = capture(() => okJson({
      model: d.defaultModel, choices: [{ message: { content: 'done' } }],
      usage: { prompt_tokens: 9, completion_tokens: 1 },
    }));
    const rack = rackWith({ fetchImpl });
    await rack.dockWithKey(d.id, KEY);
    const r = await rack.complete(d.id, { messages: [{ role: 'user', content: 'hi' }] });
    assert.equal(r.ok, true, d.id);
    assert.equal(r.text, 'done');
    assert.deepEqual(r.usage, { prompt: 9, generated: 1 });
    assert.equal(calls[0].init.headers.authorization, `Bearer ${KEY}`);
    assert.match(calls[0].url, /\/chat\/completions$/);
    assert.equal(JSON.parse(calls[0].init.body).model, d.defaultModel);
  }
});

test('gemini pack with a docked API key (the fallback login): x-goog-api-key, role mapping, usageMetadata', async () => {
  const { calls, fetchImpl } = capture(() => okJson({
    modelVersion: 'gemini-2.5-flash',
    candidates: [{ content: { parts: [{ text: 'ge' }, { text: 'mini' }] } }],
    usageMetadata: { promptTokenCount: 12, candidatesTokenCount: 2 },
  }));
  const rack = rackWith({ fetchImpl });
  await rack.dockWithKey('gemini-api', KEY);
  const r = await rack.complete('gemini-api', { messages: [...MSGS, { role: 'assistant', content: 'prior' }] });
  assert.equal(r.ok, true);
  assert.equal(r.text, 'gemini');
  assert.deepEqual(r.usage, { prompt: 12, generated: 2 });
  assert.match(calls[0].url, /models\/gemini-2\.5-flash:generateContent$/);
  assert.equal(calls[0].init.headers['x-goog-api-key'], KEY);
  const body = JSON.parse(calls[0].init.body);
  assert.equal(body.systemInstruction.parts[0].text, 'Be terse.');
  assert.deepEqual(body.contents.map((c) => c.role), ['user', 'model']);
});

test('provider refusals: HTTP error, transport failure, and a dead login are values, never throws', async () => {
  const http = rackWith({ fetchImpl: async () => ({ ok: false, status: 429, json: async () => ({}) }) });
  await http.dockWithKey('openai-api', KEY);
  const r1 = await http.complete('openai-api', { messages: MSGS });
  assert.equal(r1.ok, false); assert.match(r1.reason, /429/);

  const dead = rackWith({ fetchImpl: async () => ({ ok: false, status: 401, json: async () => ({}) }) });
  await dead.dockWithKey('openai-api', KEY);
  const r2 = await dead.complete('openai-api', { messages: MSGS });
  assert.equal(r2.ok, false); assert.match(r2.reason, /revoked or expired/);

  const boom = rackWith({ fetchImpl: async () => { throw new Error('socket hang up'); } });
  await boom.dockWithKey('openai-api', KEY);
  const r3 = await boom.complete('openai-api', { messages: MSGS });
  assert.equal(r3.ok, false); assert.match(r3.reason, /socket hang up/);
});

test('egress: off-allowlist refused before dispatch; allowlisted host draws', async () => {
  const policy = createEgressPolicy();
  const { calls, fetchImpl } = capture(() => okJson({ choices: [{ message: { content: 'x' } }], usage: {} }));
  const rack = rackWith({ fetchImpl, egress: policy });
  await rack.dockWithKey('openai-api', KEY);
  const refused = await rack.complete('openai-api', { messages: MSGS });
  assert.equal(refused.ok, false);
  assert.match(refused.reason, /egress refused/);
  assert.equal(calls.length, 0);
  allowHost(policy, 'api.openai.com');
  const drawn = await rack.complete('openai-api', { messages: MSGS });
  assert.equal(drawn.ok, true);
  assert.equal(calls.length, 1);
});

test('audit: dock and undock are recorded; intent lands before dispatch, response after; a failing sink stops the call', async () => {
  const rows = [];
  const { calls, fetchImpl } = capture(() => okJson({ choices: [{ message: { content: 'x' } }], usage: { prompt_tokens: 1, completion_tokens: 1 } }));
  const rack = rackWith({ fetchImpl, audit: async (row) => { rows.push(row); } });
  await rack.dockWithKey('openai-api', KEY);
  const r = await rack.complete('openai-api', { messages: MSGS });
  assert.equal(r.ok, true);
  await rack.undock('openai-api');
  assert.deepEqual(rows.map((row) => row.action), ['battery-dock', 'battery-intent', 'battery-response', 'battery-undock']);
  assert.ok(!JSON.stringify(rows).includes(KEY), 'audit never carries the credential');
  assert.ok(!JSON.stringify(rows).includes('Say nothing'), 'audit never carries prompt content');

  const stopped = rackWith({ fetchImpl, audit: async () => { throw new Error('disk full'); } });
  await stopped.dockWithKey('openai-api', KEY).catch(() => {});
  // dockWithKey's own audit is best-effort; the draw's intent audit is the hard gate:
  const before = calls.length;
  const r2 = await stopped.complete('openai-api', { messages: MSGS });
  assert.equal(r2.ok, false);
  assert.match(r2.reason, /audit failed/);
  assert.equal(calls.length, before, 'no dispatch after a failed intent audit');
});

test('undock: the battery is gone — no candidate fuel, no draw, no sealed slot left behind', async () => {
  const { calls, fetchImpl } = capture(() => okJson({ choices: [{ message: { content: 'from grok' } }], usage: {} }));
  const rack = rackWith({ fetchImpl });
  await rack.dockWithKey('grok-api', KEY);
  const first = await rack.complete({ messages: MSGS });
  assert.equal(first.ok, true); assert.equal(first.pack, 'grok-api'); assert.equal(first.text, 'from grok');
  const named = await rack.complete('grok-api', { messages: MSGS });
  assert.equal(named.ok, true);
  const u = await rack.undock('grok-api');
  assert.equal(u.ok, true);
  assert.equal(rack.status().find((s) => s.id === 'grok-api').docked, false);
  assert.equal(rack.vault.has(packKeySlot('grok-api')), false, 'nothing resident: the sealed slot is revoked');
  const after = await rack.complete('grok-api', { messages: MSGS });
  assert.equal(after.ok, false); assert.match(after.reason, /not docked/);
  assert.equal(calls.length, 2, 'no fetch after undock');
  const unknown = await rack.complete('nope', { messages: MSGS });
  assert.equal(unknown.ok, false); assert.match(unknown.reason, /unknown battery pack/);
});
