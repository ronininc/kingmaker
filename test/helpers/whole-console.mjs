// The whole Kingmaker console in a test, started the way the app starts it and typed into the way the bar does. What a test machine
// does not have is stood in for: Ollama here, in the test's own process, so a test reads which model was asked what and in which
// order; the closed engine as a small script (engine-stand-in.mjs). A throw-away home, free ports, and nothing is left running.
import { spawn } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const listen = (server) => new Promise((done) => server.listen(0, '127.0.0.1', () => done(server.address().port)));
const freePort = async () => { const s = createServer(), port = await listen(s); await new Promise((r) => s.close(r)); return port; };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * A stand-in for Ollama. All of it may be changed between turns: `models` [{ name, gb }], `answers(body)` what a writing model
 * writes, `judge(question)` Jev's letter, `lane` what the router says. `calls` has every question in the order it came,
 * { kind, model, text }: answer, check, trust (the two easy questions that show Jev is sound), lane, next (the suggested next command).
 */
export async function ollamaStandIn(t, { models, answers = (b) => `Written by ${b.model}.`, judge = () => 'A', lane = 'write' }) {
  const o = { models, answers, judge, lane, calls: [] };
  const server = createServer(async (req, res) => {
    let raw = ''; for await (const chunk of req) raw += chunk;
    const body = raw ? JSON.parse(raw) : {}, json = (x, status = 200) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(`${JSON.stringify(x)}\n`); };
    const asked = (kind, text) => o.calls.push({ kind, model: body.model, text });
    if (req.url === '/api/version') return json({ version: '0.40.0' });
    if (req.url === '/api/tags') return json({ models: o.models.map(({ name, gb }) => ({ name, model: name, size: gb * 1e9, digest: 'a'.repeat(64), details: {} })) });
    if (req.url === '/api/ps') return json({ models: [] });
    if (!['/api/chat', '/api/generate'].includes(req.url)) return json({ error: 'not here' }, 404);
    if (!o.models.some((m) => m.name === body.model || m.name === `${body.model}:latest`)) return json({ error: `model '${body.model}' not found` }, 404);
    const text = body.messages?.at(-1)?.content ?? body.prompt ?? ''; if (!text) return json({ model: body.model, response: '', done: true }); // a model being loaded
    if (body.logprobs) {
      const easy = /^Is ice cold/.test(text) ? 'A' : /equal to nine/.test(text) ? 'B' : null; asked(easy ? 'trust' : 'check', text);
      const l = easy ?? await o.judge(text); return json({ model: body.model, message: { content: l }, logprobs: [{ top_logprobs: [{ token: l, logprob: -0.01 }] }], done: true });
    }
    const kind = body.format?.properties?.lane ? 'lane' : /^You help the owner use Kingmaker/.test(body.messages?.[0]?.content) ? 'next' : 'answer'; asked(kind, text);
    const said = kind === 'lane' ? JSON.stringify({ lane: o.lane }) : kind === 'next' ? 'NONE' : await o.answers(body);
    json(req.url === '/api/chat' ? { model: body.model, message: { role: 'assistant', content: said }, done: true } : { model: body.model, response: said, done: true });
  });
  o.url = `http://127.0.0.1:${await listen(server)}`; t.after(() => { server.closeAllConnections(); server.close(); });
  return o;
}

/** A throw-away home with the engine's stand-in where the console looks for it, and the settings that point the console at both. */
async function throwAway(t, ollama, env) {
  const home = mkdtempSync(join(tmpdir(), 'km-console-')), app = join(home, 'Kingmaker.app'), engine = join(app, 'Contents', 'Resources', 'app.asar', 'desktop', 'headless-server.mjs');
  for (const dir of [join(home, 'Library', 'Application Support', 'sol-ghost'), join(app, 'Contents', 'MacOS')]) mkdirSync(dir, { recursive: true });
  cpSync(fileURLToPath(new URL('./engine-stand-in.mjs', import.meta.url)), engine); symlinkSync(process.execPath, join(app, 'Contents', 'MacOS', 'KingmakerEngine'));
  t.after(() => rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  return { home, env: { PATH: [dirname(process.execPath), process.env.PATH].join(delimiter), HOME: home, TMPDIR: process.env.TMPDIR || tmpdir(), LANG: 'C.UTF-8',
    KINGMAKER_RUNTIME_APP: app, SOL_GHOST_RUNTIME: 'app', SOL_GHOST_PORT: String(await freePort()), OLLAMA_HOST: ollama.url, KINGMAKER_SYSTEMONE: 'ollama', ...env } };
}

/** One command to its end (`kingmaker say …`). → { code, out } */
export async function runKingmaker(t, args, ollama, { env = {} } = {}) {
  const at = await throwAway(t, ollama, env), child = spawn(process.execPath, [join(ROOT, 'lib', 'kingmaker.mjs'), ...args], { cwd: at.home, env: at.env, stdio: ['ignore', 'pipe', 'inherit'] });
  let out = ''; child.stdout.setEncoding('utf8').on('data', (c) => { out += c; });
  return new Promise((done) => child.on('close', (code) => done({ code, out: out.trim() })));
}

/** The console, ready for a first sentence. `type(text)` is one turn → { said, calls, ms }: what it said, what it had asked Ollama by then, how long that took. */
export async function wholeConsole(t, ollama, { env = {} } = {}) {
  const at = await throwAway(t, ollama, env), child = spawn(process.execPath, [join(ROOT, 'lib', 'kingmaker.mjs'), 'start', '--agent', '--voice-mode', 'text'], { cwd: at.home, env: at.env, stdio: ['pipe', 'pipe', 'pipe'] });
  const gone = new Promise((r) => child.on('close', r)), events = []; let rest = '', all = '';
  child.stdout.setEncoding('utf8').on('data', (c) => { all += c; const lines = (rest + c).split('\n'); rest = lines.pop(); for (const l of lines) if (l.startsWith('@@ghost ')) try { events.push({ at: ollama.calls.length, ...JSON.parse(l.slice(8)) }); } catch { /* not one of its own lines */ } });
  child.stderr.setEncoding('utf8').on('data', (c) => { all += c; });
  t.after(async () => { child.kill('SIGTERM'); await Promise.race([gone, wait(8000)]); child.kill('SIGKILL'); await gone; });
  const seen = async (from, key, ms) => { for (const end = Date.now() + ms; Date.now() < end; await wait(20)) { if (events.slice(from).some((e) => key in e)) return; if (child.exitCode !== null) break; } throw new Error(`the console never sent "${key}":\n${all.slice(-3000)}`); };
  await seen(0, 'commands', 60_000); await seen(0, 'said', 60_000); // it lists its commands, then says what it found on this Mac
  return {
    async type(text, more = {}) {
      const from = events.length, first = ollama.calls.length, t0 = Date.now();
      child.stdin.write(`typed-turn ${Buffer.from(JSON.stringify({ model: 'kingmaker', programs: [], text, ...more }), 'utf8').toString('base64')}\n`);
      await seen(from, 'said', 60_000); const ms = Date.now() - t0; await wait(400);
      const said = events.slice(from).filter((e) => 'said' in e); return { said: said.map((e) => e.said), calls: ollama.calls.slice(first, said[0].at), ms };
    },
  };
}
