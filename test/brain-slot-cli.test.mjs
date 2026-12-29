// The brain slot from the CLI (lib/brain-cli.mjs): register a local brain, list it, bind the gateway seat, check it,
// unbind and remove. No key value is ever stored or printed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BRAIN_SLOT_USAGE, runBrainSlotCli } from '../lib/brain-cli.mjs';
import { readBrainSlot, seatBrain } from '../lib/brain-gateway.mjs';

const tempState = (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'km-brain-slot-cli-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return join(dir, 'state');
};
const sink = () => { let text = ''; return { write(s) { text += s; }, get text() { return text; } }; };
async function run(args, state, extra = {}) {
  const output = sink(), errors = sink();
  const code = await runBrainSlotCli(args, { state, output, errors, ...extra });
  return { code, out: output.text, err: errors.text };
}

test('register, list, bind, unbind and remove work from the CLI', async (t) => {
  const state = tempState(t);
  const reg = await run(['register', 'local-llama', '--runtime', 'llama.cpp', '--url', 'http://127.0.0.1:8080',
    '--model', 'qwen3:8b', '--capabilities', 'can answer,can route', '--key-env', 'LOCAL_BRAIN_KEY'], state);
  assert.equal(reg.code, 0, reg.err);
  assert.match(reg.out, /Registered local brain local-llama/);
  assert.deepEqual(readBrainSlot(state).brains['local-llama'].capabilities, ['can answer', 'can route']);
  assert.equal(readFileSync(join(state, 'brain-slot.json'), 'utf8').includes('sk-secret'), false);

  const listed = await run(['list', '--json'], state);
  assert.equal(listed.code, 0);
  const slot = JSON.parse(listed.out);
  assert.equal(slot.seat, null);
  assert.equal(slot.brains['local-llama'].url, 'http://127.0.0.1:8080/v1');
  assert.equal(slot.brains['local-llama'].keyEnv, 'LOCAL_BRAIN_KEY');

  assert.equal((await run(['bind', 'local-llama'], state)).code, 0);
  assert.equal(seatBrain(state).id, 'local-llama');
  const bound = await run(['list'], state);
  assert.match(bound.out, /local-llama \(seat\) — llama\.cpp · qwen3:8b · http:\/\/127\.0\.0\.1:8080\/v1 · can answer, can route · key env LOCAL_BRAIN_KEY/);
  assert.match(bound.out, /Gateway seat: local-llama/);

  const unbound = await run(['unbind'], state);
  assert.equal(unbound.code, 0);
  assert.match(unbound.out, /was local-llama/);
  assert.equal(seatBrain(state), null);

  assert.equal((await run(['remove', 'local-llama'], state)).code, 0);
  assert.equal(seatBrain(state), null);
  assert.equal((await run(['remove', 'local-llama'], state)).code, 1);

  const badUrl = await run(['register', 'ok-id', '--runtime', 'ollama', '--url', 'http://192.168.1.5:11434/v1', '--model', 'm'], state);
  assert.equal(badUrl.code, 1);
  assert.match(badUrl.err, /loopback/);
  assert.equal((await run([], state)).code, 0, 'no verb lists the slot');
  for (const bad of [['register'], ['register', 'ok-id', '--model', 'm'], ['list', '--bogus'], ['bind'], ['wat']]) {
    const r = await run(bad, state);
    assert.equal(r.code, 2, JSON.stringify(bad));
    assert.ok(r.err.includes(BRAIN_SLOT_USAGE), JSON.stringify(bad));
  }
});

test('check probes the bound brain or a named brain and fails closed when it is not ok', async (t) => {
  const state = tempState(t);
  assert.equal((await run(['check'], state)).code, 1, 'no seat, no check');
  assert.match((await run(['check'], state)).err, /No brain is bound/);
  await run(['register', 'ollama-one', '--runtime', 'ollama', '--url', 'http://127.0.0.1:11434/v1', '--model', 'qwen3:8b'], state);
  await run(['bind', 'ollama-one'], state);
  const good = async (url) => new Response(JSON.stringify(String(url).endsWith('/api/tags')
    ? { models: [{ name: 'qwen3:8b' }] } : { choices: [{ message: { content: 'ok' } }] }), { status: 200 });
  const ok = await run(['check', '--json'], state, { fetchImpl: good });
  assert.equal(ok.code, 0, ok.err);
  assert.equal(JSON.parse(ok.out).loaded, true);
  const human = await run(['check'], state, { fetchImpl: good });
  assert.equal(human.code, 0, human.err);
  assert.match(human.out, /^OK — ollama-one \(ollama, qwen3:8b\) at http:\/\/127\.0\.0\.1:11434\/v1 · loaded and answered/);
  const probeFail = await run(['check', 'ollama-one'], state, { fetchImpl: async (url) => new Response(JSON.stringify(
    String(url).endsWith('/api/tags') ? { models: [{ name: 'qwen3:8b' }] } : {}), { status: String(url).endsWith('/api/tags') ? 200 : 503 }) });
  assert.equal(probeFail.code, 1);
  assert.match(probeFail.out, /^NOT OK — ollama-one.*load probe failed.*HTTP 503/);
});

test('the installed command reaches the brain slot', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'km-brain-slot-cli-home-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const km = (args) => new Promise((done) => {
    const c = spawn(process.execPath, [fileURLToPath(new URL('../lib/kingmaker.mjs', import.meta.url)), ...args],
      { env: { ...process.env, HOME: home, KINGMAKER_ADDONS: 'off' }, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '';
    c.stdout.on('data', (d) => { out += d; }); c.stderr.on('data', (d) => { err += d; });
    c.on('close', (code) => done({ code, out, err }));
  });
  const reg = await km(['brain', 'slot', 'register', 'cli-brain', '--runtime', 'ollama', '--url', 'http://127.0.0.1:11434/v1', '--model', 'qwen3:8b']);
  assert.equal(reg.code, 0, reg.err);
  const listed = await km(['brain', 'slot', 'list', '--json']);
  assert.equal(listed.code, 0, listed.err);
  const slot = JSON.parse(listed.out);
  assert.equal(slot.brains['cli-brain'].model, 'qwen3:8b');
  assert.equal(slot.seat, null);
});

test('library serve uses the bound brain for the kingmaker seat when no model server is found', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'km-brain-slot-serve-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const seen = [];
  const brainServer = createServer(async (req, res) => {
    let body = ''; for await (const chunk of req) body += chunk;
    seen.push({ url: req.url, body: body ? JSON.parse(body) : null });
    res.writeHead(200, { 'content-type': 'application/json' });
    if (req.url === '/v1/models') return res.end(JSON.stringify({ data: [{ id: 'local:7b' }] }));
    res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'Answer from the bound brain.' } }] }));
  });
  await new Promise((r) => brainServer.listen(0, '127.0.0.1', r));
  t.after(() => { brainServer.closeAllConnections(); brainServer.close(); });
  const env = { ...process.env, HOME: home, KINGMAKER_ADDONS: 'off', KINGMAKER_LIBRARY_REMOTE: 'off' };
  const km = (args) => new Promise((done) => {
    const c = spawn(process.execPath, [fileURLToPath(new URL('../lib/kingmaker.mjs', import.meta.url)), ...args],
      { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '';
    c.stdout.on('data', (d) => { out += d; }); c.stderr.on('data', (d) => { err += d; });
    c.on('close', (code) => done({ code, out, err }));
  });
  const brainUrl = `http://127.0.0.1:${brainServer.address().port}/v1`;
  const reg = await km(['brain', 'slot', 'register', 'serve-brain', '--runtime', 'openai-compatible', '--url', brainUrl, '--model', 'local:7b']);
  assert.equal(reg.code, 0, reg.err);
  const bind = await km(['brain', 'slot', 'bind', 'serve-brain']);
  assert.equal(bind.code, 0, bind.err);

  const child = spawn(process.execPath, [fileURLToPath(new URL('../lib/kingmaker.mjs', import.meta.url)), 'library', 'serve', '--port', '0', '--plain'],
    { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '', err = '';
  child.stdout.on('data', (d) => { out += d; }); child.stderr.on('data', (d) => { err += d; });
  t.after(async () => { if (child.exitCode === null) { child.kill('SIGTERM'); await new Promise((r) => child.once('exit', r)); } });
  const deadline = Date.now() + 20_000;
  let url = null;
  while (Date.now() < deadline) {
    const m = /Brain Library is at (http:\/\/127\.0\.0\.1:\d+\/v1)/.exec(out);
    if (m) { url = m[1]; break; }
    if (child.exitCode !== null) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.ok(url, `library serve did not start: ${out}\n${err}`);
  const res = await fetch(`${url}/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'kingmaker', messages: [{ role: 'user', content: 'hello' }] }) });
  assert.equal(res.status, 200);
  assert.equal((await res.json()).choices[0].message.content, 'Answer from the bound brain.');
  assert.ok(seen.some((s) => s.url === '/v1/chat/completions' && s.body?.model === 'local:7b'), 'the bound brain answered the seat');
});
