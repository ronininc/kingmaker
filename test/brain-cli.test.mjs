import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough, Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { parseLibraryArgs, pickModel, plainText, runLibraryCli, streamAnswer } from '../lib/brain-cli.mjs';

const recall = { search: async (q) => q.includes('match') ? { text: 'PASSAGE', parts: [{ id: 'm/p' }] } : { text: '', parts: [] }, read: async (id) => id === 'a' ? 'BODY\u001b[2J' : null };
const say = (...words) => [...words.map((w) => `data: ${JSON.stringify({ choices: [{ delta: { content: w } }] })}\n\n`), 'data: [DONE]\n\n'].join('');
async function model(t, reply = () => say('Hel', 'lo')) {
  const seen = [], s = createServer(async (req, res) => { let b = ''; for await (const c of req) b += c; if (req.url === '/api/tags') { res.statusCode = 404; return res.end(); } if (req.url === '/v1/models') return res.end('{"data":[{"id":"nomic-embed-text"},{"id":"chatty:latest"}]}'); seen.push({ body: JSON.parse(b), headers: req.headers }); res.end(reply(seen.length)); });
  await new Promise((r) => s.listen(0, '127.0.0.1', r)); t.after(() => { s.closeAllConnections(); s.close(); }); return { seen, url: `http://127.0.0.1:${s.address().port}/v1` };
}
const sink = () => { const p = new PassThrough(); let text = ''; p.on('data', (d) => { text += d; }); return { p, get text() { return text; } }; };
async function run(verb, args, { url = null, stdin = '' } = {}) {
  const o = sink(), e = sink(), code = await runLibraryCli(verb, parseLibraryArgs(args), { recall, server: async () => { if (!url) throw Error('no server wanted'); return url; }, key: 'k', input: Readable.from([stdin]), output: o.p, errors: e.p });
  await new Promise(setImmediate); return { code, out: o.text, err: e.text };
}

test('options and words are kept apart, and a mistyped option is refused', () => {
  assert.deepEqual(parseLibraryArgs(['how', 'to', '--model', 'x', 'win']), { text: 'how to win', opts: { model: 'x' } });
  assert.equal(parseLibraryArgs(['--', '--odd']).text, '--odd');
  for (const bad of [['--modle', 'x'], ['--model'], ['--model', '--json'], ['--max', '9']]) assert.throws(() => parseLibraryArgs(bad));
});
test('search and read need no model server; library text cannot drive the terminal', async () => {
  assert.deepEqual(await run('search', ['match']), { code: 0, out: 'PASSAGE\n', err: '' });
  assert.equal(JSON.parse((await run('search', ['match', '--json'])).out).parts[0].id, 'm/p');
  assert.equal((await run('search', ['zzz'])).code, 1); assert.equal((await run('search', [])).code, 2);
  assert.equal((await run('read', ['a'])).out, 'BODY[2J\n'); assert.equal((await run('read', ['b'])).code, 1);
  assert.equal(plainText('a\u009b1mb\tc\r\nd'), 'a1mb\tc\nd');
});
test('ask streams the answer to stdout and names its sources on stderr; piped text joins the question', async (t) => {
  const { seen, url } = await model(t), r = await run('ask', ['match', 'this'], { url, stdin: 'FILE TEXT' });
  assert.equal(r.code, 0); assert.equal(r.out, 'Hello\n'); assert.match(r.err, /chatty:latest · library: m\/p/);
  assert.equal(seen[0].body.model, 'chatty:latest'); assert.match(seen[0].body.messages[0].content, /^match this\n\nFILE TEXT\n\n<library_reference>[\s\S]*PASSAGE/); assert.equal(seen[0].headers.authorization, 'Bearer k');
  assert.deepEqual(JSON.parse((await run('ask', ['match', '--json'], { url })).out), { model: 'chatty:latest', answer: 'Hello', library: ['m/p'], finished: true });
  await run('ask', ['match', '--plain'], { url }); assert.equal(seen.at(-1).body.messages[0].content, 'match');
});
test('chat remembers the talk without the old passages; /new forgets it', async (t) => {
  const { seen, url } = await model(t), r = await run('chat', [], { url, stdin: 'match one\nsecond\n/new\nthird\n/exit\nnever\n' });
  assert.equal(r.code, 0); assert.equal(seen.length, 3);
  assert.deepEqual(seen[1].body.messages, [{ role: 'user', content: 'match one' }, { role: 'assistant', content: 'Hello' }, { role: 'user', content: 'second' }]);
  assert.equal(seen[2].body.messages.length, 1);
});
test('a cut-off, empty, reasoning-only or failed answer is an error, never an answer', async (t) => {
  const bodies = ['data: {"choices":[{"delta":{"content":"half"}}]}\n\n', say(''), 'data: {"choices":[{"delta":{"reasoning":"hm"}}]}\n\ndata: [DONE]\n\n', 'data: {"error":{"message":"out of memory"}}\n\n'], { url } = await model(t, (n) => bodies[n - 1]);
  for (const why of [/cut off/, /empty/, /only wrote its reasoning/, /out of memory/]) await assert.rejects(streamAnswer(url, { model: 'x', messages: [] }), why);
  await assert.rejects(pickModel(url, { wanted: 'gone' }), /no model called gone.*chatty/); assert.equal(await pickModel(url, { wanted: 'chatty' }), 'chatty:latest');
});
test('the installed command: search, ask, and a clear error when no server answers', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'km-cli-')); t.after(() => rmSync(home, { recursive: true, force: true })); const { url } = await model(t);
  const km = (...args) => new Promise((done) => { const c = spawn(process.execPath, [fileURLToPath(new URL('../lib/kingmaker.mjs', import.meta.url)), 'library', ...args], { env: { ...process.env, HOME: home, KINGMAKER_ADDONS: 'off' }, stdio: ['ignore', 'pipe', 'pipe'] }); let out = '', err = ''; c.stdout.on('data', (d) => { out += d; }); c.stderr.on('data', (d) => { err += d; }); c.on('close', (code) => done({ code, out, err })); });
  const [search, ask, typo, down] = await Promise.all([km('search', 'writing a method file'), km('ask', 'writing a method file', '--upstream', url), km('ask', 'x', '--modle', 'y'), km('ask', 'x', '--upstream', 'http://127.0.0.1:9/v1')]);
  assert.equal(search.code, 0, search.err); assert.match(search.out, /trigger/i);
  assert.equal(ask.code, 0, ask.err); assert.equal(ask.out, 'Hello\n'); assert.match(ask.err, /method-file-discipline/);
  assert.equal(typo.code, 2); assert.equal(down.code, 1); assert.match(down.err, /✗/);
});
