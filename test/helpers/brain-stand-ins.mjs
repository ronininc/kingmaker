// Stand-ins for a Mac that has no brain yet (lib/brain-card.mjs): an Ollama that downloads a model in steps and keeps what has
// arrived when it is stopped, as the real one does, and the whole console started the way the app starts it. No real model, no
// network, no closed engine; every folder is a throw-away and nothing is left running.
//
//   const o = await brainOllama(t, { sizes: { 'a/writer:8b': 5e9 } });   o.models, o.pulls [{ tag, from }], o.have.get(tag)
//   const k = await brainConsole(t, o);   await k.line('brain start', (e) => e.brainCard?.kind === 'ready')   await k.type('Hello')
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const wait = (ms) => new Promise((done) => setTimeout(done, ms));
const listen = (server, port = 0) => new Promise((done, fail) => { server.once('error', fail); server.listen(port, '127.0.0.1', () => done(server.address().port)); });
export const digestOf = (tag) => createHash('sha256').update(tag).digest('hex');

/** Ollama as far as a download needs it. `steps` pieces, one every `everyMs`; `dir`: a models folder where a half download lies as files. */
export async function brainOllama(t, { models = [], sizes = {}, steps = 6, everyMs = 15, dir = null, port = 0, refuse = null } = {}) {
  const o = { models: [...models], sizes, have: new Map(), pulls: [], asked: [], refuse, everyMs };
  const server = createServer(async (req, res) => {
    let raw = ''; for await (const chunk of req) raw += chunk;
    const body = raw ? JSON.parse(raw) : {}, json = (x, status = 200) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(`${JSON.stringify(x)}\n`); };
    if (req.url === '/api/tags') return json({ models: o.models.map((m) => ({ name: m.name, model: m.name, size: m.gb * 1e9, details: {} })) });
    if (req.url === '/api/version') return json({ version: '0.40.0' });
    if (req.url === '/api/ps') return json({ models: [] });
    if (req.url === '/api/pull') {
      const tag = body.model, total = o.sizes[tag], digest = `sha256:${digestOf(tag)}`, blob = dir && join(dir, 'blobs', `sha256-${digestOf(tag)}`);
      o.pulls.push({ tag, from: o.have.get(tag) ?? 0 });
      res.writeHead(200, { 'content-type': 'application/x-ndjson' });
      const say = (x) => res.write(`${JSON.stringify(x)}\n`);
      say({ status: 'pulling manifest' });
      if (o.refuse || !total) { say({ error: o.refuse ?? 'pull model manifest: file does not exist' }); return res.end(); }
      if (blob) { mkdirSync(dirname(blob), { recursive: true }); writeFileSync(`${blob}-partial`, ''); writeFileSync(`${blob}-partial-0`, '{}'); }
      while ((o.have.get(tag) ?? 0) < total) {
        if (res.destroyed) return;
        o.have.set(tag, Math.min(total, (o.have.get(tag) ?? 0) + total / steps));
        say({ status: `pulling ${digest.slice(7, 19)}`, digest, total, completed: o.have.get(tag) });
        await wait(o.everyMs);
      }
      say({ status: 'verifying sha256 digest' }); say({ status: 'writing manifest' });
      if (blob) { for (const part of ['-partial', '-partial-0']) rmSync(blob + part); writeFileSync(blob, ''); }
      o.models.push({ name: tag, gb: total / 1e9 });
      say({ status: 'success' }); return res.end();
    }
    if (!['/api/chat', '/api/generate'].includes(req.url)) return json({ error: 'not here' }, 404);
    if (!o.models.some((m) => m.name === body.model)) return json({ error: `model '${body.model}' not found` }, 404);
    o.asked.push(body.model);
    const said = body.format?.properties?.lane ? '{"lane":"write"}' : `Written by ${body.model}.`;
    json(req.url === '/api/chat' ? { model: body.model, message: { role: 'assistant', content: said }, done: true } : { model: body.model, response: said, done: true });
  });
  o.port = await listen(server, port); o.url = `http://127.0.0.1:${o.port}`;
  o.close = () => new Promise((done) => { server.closeAllConnections(); server.close(() => done()); });
  t.after(() => o.close());
  return o;
}

// The closed engine as far as the console needs it: every turn is answered with the model it was started with.
const ENGINE = `import { createServer } from 'node:http';
const json = (res, body) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
createServer(async (req, res) => {
  let raw = ''; for await (const chunk of req) raw += chunk;
  const path = req.url.split('?')[0];
  if (path === '/api/agent/status') return json(res, { ok: true, toolCount: 0, providers: [] });
  if (path === '/api/control/status') return json(res, { ok: true, data: { enforced: true, principal: { kind: 'operator_typed' } } });
  if (path === '/api/control/proposals') return json(res, { ok: true, data: { proposals: [] } });
  if (path.endsWith('events')) { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.write('event: snapshot\\ndata: {"proposals":[]}\\n\\n'); return; }
  if (path === '/api/conversation/turn') return json(res, { ok: true, data: { conversationId: 'engine', spokenResponse: 'The core answered with ' + (process.env.SOLOMON_OLLAMA_MODEL || 'no model') + ': ' + JSON.parse(raw).userText } });
  json(res, { ok: true, data: { status: 'ok' } });
}).listen(Number(process.env.SOLOMON_PORT), '127.0.0.1', () => console.log('Solomon runtime listening on http://127.0.0.1:' + process.env.SOLOMON_PORT));
process.on('SIGTERM', () => process.exit(0));
const parent = process.ppid; setInterval(() => { if (process.ppid !== parent) process.exit(0); }, 500).unref();
`;

/** The console of one Mac. `home` of an earlier call keeps its data: that is a restart. */
export async function brainConsole(t, ollama, { home = mkdtempSync(join(tmpdir(), 'km-brain-')), env = {} } = {}) {
  const app = join(home, 'Kingmaker.app'), launcher = join(app, 'Contents', 'Resources', 'app.asar', 'desktop'), state = join(home, 'Library', 'Application Support', 'sol-ghost');
  for (const dir of [state, launcher, join(app, 'Contents', 'MacOS')]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(launcher, 'headless-server.mjs'), ENGINE);
  try { symlinkSync(process.execPath, join(app, 'Contents', 'MacOS', 'KingmakerEngine')); } catch { /* there from the start before */ }
  const free = createServer(), port = await listen(free); await new Promise((done) => free.close(done));
  const child = spawn(process.execPath, [fileURLToPath(new URL('../../lib/kingmaker.mjs', import.meta.url)), 'start', '--agent', '--voice-mode', 'text'], { cwd: home, stdio: ['pipe', 'pipe', 'pipe'], env: {
    PATH: [dirname(process.execPath), process.env.PATH].join(delimiter), HOME: home, TMPDIR: tmpdir(), LANG: 'C.UTF-8', KINGMAKER_RUNTIME_APP: app, SOL_GHOST_RUNTIME: 'app',
    SOL_GHOST_PORT: String(port), KINGMAKER_ADDONS: 'off', ...(ollama ? { OLLAMA_HOST: ollama.url } : {}), ...env } });
  const events = []; let rest = '', printed = '';
  child.stdin.on('error', () => {});
  child.stdout.setEncoding('utf8').on('data', (chunk) => { printed += chunk; const lines = (rest + chunk).split('\n'); rest = lines.pop(); for (const line of lines) if (line.startsWith('@@ghost ')) events.push(JSON.parse(line.slice(8))); });
  child.stderr.setEncoding('utf8').on('data', (chunk) => { printed += chunk; });
  const until = async (is, from = 0, what = 'that') => {
    for (const end = Date.now() + 60_000; Date.now() < end; await wait(20)) { const at = events.findIndex((e, i) => i >= from && is(e)); if (at >= 0) return events[at]; if (child.exitCode !== null) break; }
    throw new Error(`The console never showed ${what}. It said:\n${printed.slice(-3000)}`);
  };
  const stop = async () => {
    if (child.exitCode === null && child.signalCode === null) { const gone = new Promise((done) => child.once('exit', done)), late = setTimeout(() => child.kill('SIGKILL'), 20_000); child.kill('SIGTERM'); await gone; clearTimeout(late); }
  };
  t.after(async () => { await stop(); rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); });
  await until((e) => 'commands' in e, 0, 'its commands');
  return {
    home, state, events, until, stop, printed: () => printed,
    /** A line from the bar; with `is`, the first message after it for which `is` is true. */
    line: async (text, is, what = text) => { const from = events.length; child.stdin.write(`${text}\n`); return is ? until(is, from, what) : null; },
    /** A sentence typed in the bar → everything the bar shows for it, in order. */
    async type(text, more = {}) {
      const from = events.length, requestId = `t-${from}`;
      child.stdin.write(`typed-turn ${Buffer.from(JSON.stringify({ model: 'kingmaker', programs: [], text, requestId, ...more }), 'utf8').toString('base64')}\n`);
      await until((e) => e.turnComplete && e.requestId === requestId, from, `an answer to “${text}”`);
      return events.slice(from);
    },
  };
}
export const saidIn = (events) => events.filter((e) => typeof e.said === 'string').map((e) => e.said).join('\n');
