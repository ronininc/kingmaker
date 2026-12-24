import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer, request } from 'node:http';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { buildCatalogSources, createBrainLibraryAccess } from '../lib/brain-library-access.mjs';
import { createShardSearch } from '../lib/brain-shards.mjs';
import { connectSettings, createBrainGateway, createLibraryRecall, findLocalServer, groundMessages, libraryMcpMessage, serveLibraryMcp, upstreamUrl } from '../lib/brain-gateway.mjs';

const found = { text: 'PASSAGE', parts: [{ id: 'm/p' }] }, recall = { search: async (q) => q.includes('match') ? found : { text: '', parts: [] }, list: async () => [{ id: 'm' }] };
async function up(t, handler, options = {}) {
  const seen = [], model = createServer(async (req, res) => { let body = ''; for await (const c of req) body += c; seen.push({ url: req.url, headers: req.headers, body }); handler(req, res, body); });
  await new Promise((r) => model.listen(0, '127.0.0.1', r));
  const upstream = `http://127.0.0.1:${model.address().port}/v1`, gateway = createBrainGateway({ upstream, recall, ...options }), url = await gateway.listen({ port: 0 });
  t.after(async () => { await gateway.close(); model.closeAllConnections(); model.close(); });
  return { seen, url, upstream, gateway };
}
const ok = (_, res) => { res.setHeader('content-type', 'application/json'); res.end('{"data":[{"id":"local"}]}'); };
const chat = (url, body, headers = {}) => fetch(`${url}/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) });

test('passages join the newest user message; everything else reaches the model unchanged', async (t) => {
  const { seen, url } = await up(t, ok);
  const tools = [{ type: 'function', function: { name: 'x', parameters: {} } }], messages = [{ role: 'system', content: 'S' }, { role: 'user', content: 'match this' }, { role: 'assistant', content: null, tool_calls: [{ id: '1' }] }, { role: 'tool', tool_call_id: '1', content: 'R' }];
  const r = await chat(url, { model: 'local', messages, tools, stream: false }, { authorization: 'Bearer client-key' }), sent = JSON.parse(seen[0].body);
  assert.equal(r.headers.get('x-kingmaker-library'), 'm/p');
  assert.match(sent.messages[1].content, /^match this\n\n<library_reference>[\s\S]*PASSAGE/);
  assert.deepEqual([sent.messages[0], sent.messages[2], sent.messages[3], sent.tools], [messages[0], messages[2], messages[3], tools]);
  assert.equal(seen[0].headers.authorization, undefined, 'the client key is not passed on');
});
test('no match, or a broken library, leaves the request byte for byte', async (t) => {
  const { seen, url } = await up(t, ok, { recall: { search: async (q) => { if (q === 'boom') throw Error('disk'); return { text: '', parts: [] }; } } });
  for (const q of ['hello', 'boom']) { const body = `{ "model":"local", "messages":[{"role":"user","content":"${q}"}] }`; assert.equal((await chat(url, body)).status, 200); assert.equal(seen.at(-1).body, body); }
});
test('pictures stay in a mixed message', async () => {
  const image = { type: 'image_url', image_url: { url: 'data:x' } }, { messages } = await groundMessages([{ role: 'user', content: [{ type: 'text', text: 'match' }, image] }], recall);
  assert.deepEqual(messages[0].content[1], image); assert.match(messages[0].content[2].text, /PASSAGE/);
  assert.deepEqual((await groundMessages([{ role: 'system', content: 'match' }], recall)).parts, []);
});
test('answers stream as they are made, and a client that leaves stops the model', async (t) => {
  let finish, stopped; const left = new Promise((r) => { stopped = r; });
  const { url } = await up(t, (req, res) => { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.write('data: one\n\n'); finish = () => res.end('data: [DONE]\n\n'); res.on('close', () => { if (!res.writableFinished) stopped(true); }); });
  let r = await chat(url, { messages: [], stream: true }); const reader = r.body.getReader();
  assert.equal(Buffer.from((await reader.read()).value).toString(), 'data: one\n\n'); finish(); assert.match(Buffer.from((await reader.read()).value).toString(), /DONE/);
  const cut = new AbortController(); r = await fetch(`${url}/chat/completions`, { method: 'POST', signal: cut.signal, headers: { 'content-type': 'application/json' }, body: '{"messages":[]}' }); await r.body.getReader().read(); cut.abort();
  assert.equal(await left, true);
});
test('model errors keep their status; a dead model server is reported', async (t) => {
  const { url } = await up(t, (_, res) => { res.writeHead(404, { 'content-type': 'application/json' }); res.end('{"error":"no model"}'); });
  const r = await chat(url, { messages: [] }); assert.equal(r.status, 404); assert.deepEqual(await r.json(), { error: 'no model' });
  const dead = createBrainGateway({ upstream: 'http://127.0.0.1:9/v1' }), at = await dead.listen({ port: 0 }); t.after(() => dead.close());
  assert.equal((await fetch(`${at}/models`)).status, 502);
});
test('closed to web pages, renamed hosts, other routes and strangers', async (t) => {
  const { url, seen, upstream } = await up(t, ok), raw = (headers, path = '/v1/models') => new Promise((r) => request(url.replace('/v1', path), { headers }, (res) => { res.resume(); r(res.statusCode); }).end());
  assert.equal(await raw({ origin: 'https://site.test' }), 403); assert.equal(await raw({ host: 'evil.test' }), 401); assert.equal(await raw({}, '/v1/../api/delete'), 404); assert.equal(await raw({}, '/v1/files'), 404);
  assert.equal((await fetch(`${url}/chat/completions`, { method: 'POST', body: '{}' })).status, 415); assert.equal(seen.length, 0);
  assert.throws(() => createBrainGateway({ upstream, token: 'short' }), /24/); await assert.rejects(createBrainGateway({ upstream }).listen({ host: '0.0.0.0', port: 0 }), /access token/);
  const token = 'k'.repeat(24), shared = createBrainGateway({ upstream, token, upstreamKey: 'server-key' }), at = await shared.listen({ port: 0 }); t.after(() => shared.close());
  assert.equal((await fetch(`${at}/models`)).status, 401); assert.equal((await fetch(`${at}/models`, { headers: { authorization: `Bearer ${token}x` } })).status, 401);
  assert.equal((await fetch(`${at}/models`, { headers: { authorization: `Bearer ${token}` } })).status, 200); assert.equal(seen.at(-1).headers.authorization, 'Bearer server-key');
  for (const bad of ['file:///x', 'http://a:b@h/v1', 'nope']) assert.throws(() => upstreamUrl(bad));
});
test('it finds whichever local model server is running', async (t) => {
  const { upstream } = await up(t, ok);
  assert.deepEqual(await findLocalServer({ servers: { a: 'http://127.0.0.1:9/v1', b: upstream } }), { name: 'b', url: upstream }); assert.equal(await findLocalServer({ servers: { a: 'http://127.0.0.1:9/v1' } }), null);
});
test('the real bundled library answers a real question, and stays quiet on an unrelated one', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'km-gw-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const real = createLibraryRecall(createBrainLibraryAccess({ sources: await buildCatalogSources(), storeDir: join(dir, 's'), cacheDir: join(dir, 'c') }));
  const hit = await real.search('How should I be writing a method file so it survives?'); assert.match(hit.text, /Method File/); assert.ok(hit.parts.length);
  assert.deepEqual(await real.search('What is a good sourdough recipe?'), { text: '', parts: [] }); assert.ok((await real.list()).length > 3);
  const items = await real.items(), method = items.find((i) => i.kind === 'method'); assert.ok(method); assert.equal(Buffer.byteLength(await real.read(method.id)), method.size);
  assert.equal(await real.read('../../etc/passwd'), null); assert.ok(items.every((i) => !['model', 'tool'].includes(i.kind)));
});
test('the MCP tools list, search and refuse nonsense', async () => {
  const ask = (method, params) => libraryMcpMessage({ jsonrpc: '2.0', id: 1, method, params }, recall);
  assert.deepEqual((await ask('tools/list')).result.tools.map((x) => x.name), ['library_search', 'library_list', 'library_read']);
  assert.equal((await ask('tools/call', { name: 'library_search', arguments: { query: 'match' } })).result.content[0].text, 'PASSAGE');
  assert.equal((await ask('tools/call', { name: 'library_search', arguments: { query: 'match', max_parts: 99 } })).error.code, -32602); assert.equal((await ask('nope')).error.code, -32601);
  assert.equal(await libraryMcpMessage({ method: 'notifications/initialized' }, recall), null);
  const input = new PassThrough(), output = new PassThrough(); input.end('bad\n{"jsonrpc":"2.0","id":2,"method":"ping"}\n'); await serveLibraryMcp(recall, { input, output }); output.end();
  assert.deepEqual((await output.toArray()).join('').trim().split('\n').map((l) => JSON.parse(l).id), [null, 2]);
});
test('settings are printed for Hermes, plain MCP and any OpenAI-style agent', () => {
  assert.match(connectSettings('hermes', { model: 'm' }), /provider: custom\n {2}base_url: "http:\/\/127\.0\.0\.1:8765\/v1"\n {2}default: "m"/);
  assert.equal(JSON.parse(connectSettings('mcp')).mcpServers.brain_library.args[1], 'mcp'); assert.throws(() => connectSettings('x'));
});
test('the command reaches each verb', () => {
  const run = (...args) => spawnSync('bash', [fileURLToPath(new URL('../bin/kingmaker', import.meta.url)), 'library', ...args], { encoding: 'utf8', env: { ...process.env, KINGMAKER_LIBRARY_REMOTE: 'off' }, input: '{"jsonrpc":"2.0","id":1,"method":"ping"}\n' });
  assert.match(run('connect', 'hermes').stdout, /provider: custom/); assert.equal(run('mcp').stdout, '{"jsonrpc":"2.0","id":1,"result":{}}\n'); assert.match(run('list').stdout, /item\(s\)/); assert.equal(run('nonsense').status, 2);
});
test('the large knowledge library is searched by field, skips weak and broken matches, and cannot stall an answer', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'km-sh-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const make = (name, rows) => { const db = new DatabaseSync(join(dir, name)); db.exec('CREATE VIRTUAL TABLE chunks USING fts5(text, title, sourceId UNINDEXED, chunkNo UNINDEXED, refs UNINDEXED)'); for (const r of rows) db.prepare('INSERT INTO chunks VALUES (?,?,?,?,?)').run(...r, ''); db.close(); };
  make('medicine.db', [['Aspirin thins blood by blocking platelets.', 'Aspirin', 'med', 1]]); make('law.db', [['A contract needs offer and acceptance. Blood is thicker than water.', 'Contracts', 'law', 7]]); writeFileSync(join(dir, 'broken.db'), 'not a database'); writeFileSync(join(dir, 'law.vec.db'), 'x');
  const shards = createShardSearch(dir); t.after(() => shards.close());
  assert.deepEqual(shards.fields(), ['broken', 'law', 'medicine']);
  assert.deepEqual((await shards.search('How does aspirin affect blood platelets?')).map((h) => h.source), ['med#1']);
  assert.deepEqual(await shards.search('blood'), []); assert.deepEqual(await shards.search('"unclosed OR ( NEAR* sourdough bread'), []);
  const joined = createLibraryRecall({ listItems: async () => [] }, { shards }), hit = await joined.search('Does aspirin block platelets in blood?');
  assert.match(hit.text, /## Aspirin\n\[medicine · med#1\]/); assert.deepEqual(hit.parts.map((p) => p.id), ['medicine/med#1']);
  const slow = createShardSearch(dir, { timeoutMs: 0 }), notes = []; t.after(() => slow.close());
  assert.equal((await createLibraryRecall({ listItems: async () => [] }, { shards: slow, log: (l) => notes.push(l) }).search('aspirin blood platelets')).text, ''); assert.match(notes[0], /too long/);
});
