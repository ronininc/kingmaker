// The whole console the way the app runs it (`kingmaker start --agent`), on throw-away folders and free ports, with stand-ins
// only for what a test cannot have: the closed engine (standin-engine.mjs), Ollama (fixtures/fake-ollama.mjs), a microphone
// (standin-mic.mjs) and the transcriber. A sentence goes in by every way there is: the bar, the menu's text box, a paired
// phone, the job inbox, a held key. What comes back says who answered it:
//   const kc = await everyWayIn();   const t = await kc.bar('tell me a joke');   t.wrote → ['big-model:12b']   t.engine → []
// kc.router is what the small router says: a function (text) → lane, 'missing' (not installed) or 'late' (too slow to wait for).
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { phoneTurnLine } from '../../lib/cli.mjs';
import { defaultRouter } from '../../lib/fast-route.mjs';
import { submitJob } from '../../lib/job-inbox.mjs';
import { fakeOllama } from '../fixtures/fake-ollama.mjs';

export const BIG = 'big-model:12b', PINNED = 'pinned-model:7b';
const here = dirname(fileURLToPath(import.meta.url)), sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise((r) => { const s = createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => r(port)); }); });

export async function everyWayIn() {
  const dir = mkdtempSync(join(tmpdir(), 'km-ways-')), state = join(dir, 'state'), app = join(dir, 'Kingmaker.app'), resources = join(app, 'Contents', 'Resources');
  const heard = join(dir, 'heard.txt'), spokenLog = join(state, 'voice-turns.jsonl');
  const put = (path, text, mode = 0o644) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, text, { mode }); };
  mkdirSync(join(app, 'Contents', 'MacOS'), { recursive: true });
  symlinkSync(process.execPath, join(app, 'Contents', 'MacOS', 'KingmakerEngine'));
  put(join(resources, 'app.asar', 'desktop', 'headless-server.mjs'), readFileSync(join(here, 'standin-engine.mjs'), 'utf8'));
  put(join(resources, 'voice-runtime', 'stt', 'whisper-cli'), `#!/bin/sh\ncat > /dev/null\ncat "${heard}"\n`, 0o755);
  put(join(resources, 'voice-runtime', 'models', 'stt', 'ggml-base.bin'), '');
  put(join(state, 'bar-link.key'), randomBytes(24).toString('hex'), 0o600);
  put(join(state, 'calibration.json'), JSON.stringify({ suggest: { on: false } }));   // no second question to a model after each answer

  // The router is known by the schema it is asked with, a check of an answer by the one letter it wants; the rest is a turn to write.
  const kc = { router: () => 'write' }, forRouter = (body) => Boolean(body.format?.properties?.lane), toWrite = (body) => !forRouter(body) && !body.logprobs;
  const models = [{ name: defaultRouter(), size: 1.1e9 }, { name: PINNED, size: 1.3e9 }, { name: BIG, size: 1.6e9 }];
  const ollama = await fakeOllama([], { models, fallback: async (body) => {
    if (forRouter(body)) {
      if (kc.router === 'late') await sleep(4000);
      return typeof kc.router === 'function' ? { content: JSON.stringify({ lane: kc.router(body.messages.at(-1).content) }) } : { status: 404, error: `model '${body.model}' not found` };
    }
    return models.some((m) => m.name === body.model) ? { content: `Written by ${body.model}.` } : { status: 404, error: `model '${body.model}' not found` };
  } });

  const port = await freePort(), lines = [];
  // Nothing of the computer it runs on: its own home and settings, no warm-up, no scan, no second model server.
  const child = spawn(process.execPath, ['--import', join(here, 'standin-mic.mjs'), join(here, '..', '..', 'lib', 'kingmaker.mjs'), 'start', '--agent', '--voice-mode', 'voice', '--quiet'], {
    cwd: dir, stdio: ['pipe', 'pipe', 'pipe'],
    env: { PATH: process.env.PATH, TMPDIR: tmpdir(), LANG: 'en_US.UTF-8', HOME: dir, SOL_GHOST_HOME: state, KINGMAKER_RUNTIME_APP: app, SOL_GHOST_RUNTIME: 'app', SOL_GHOST_PORT: String(port), OLLAMA_HOST: ollama.base,
      SOL_GHOST_LANG: 'en', SOL_GHOST_PTT_TAIL_MS: '1', SOL_GHOST_KNOWLEDGE: '0', SOL_GHOST_DEVICE_SCAN: '0', KINGMAKER_HUGGINGBAY: '0', KINGMAKER_STARTUP_MODEL_WARM: 'off', KINGMAKER_SYSTEMONE: 'ollama', KINGMAKER_REFLEX: 'off' } });
  let err = '', wake = () => {}, turns = 0;
  child.stderr.setEncoding('utf8').on('data', (c) => { err += c; });
  createInterface({ input: child.stdout }).on('line', (l) => { lines.push(l); wake(); });
  const ended = new Promise((r) => child.once('exit', r));
  const until = async (what, test, ms = 30_000) => {
    for (const end = Date.now() + ms; !(await test());) {
      if (Date.now() > end || child.exitCode !== null) throw new Error(`${what} never came. The console's last words:\n${lines.slice(-15).map((l) => l.slice(0, 300)).join('\n')}\n${err.slice(-1500)}`);
      await new Promise((r) => { const t = setTimeout(r, 20); wake = () => { clearTimeout(t); r(); }; });
    }
  };
  const send = (line) => child.stdin.write(line.endsWith('\n') ? line : `${line}\n`);
  const events = (from = 0) => lines.slice(from).filter((l) => l.startsWith('@@ghost ')).map((l) => JSON.parse(l.slice(8)));
  const spoken = () => (existsSync(spokenLog) ? readFileSync(spokenLog, 'utf8').split('\n').length : 0);
  const engine = async (rules) => (await (await fetch(`http://127.0.0.1:${port}/stand-in`, rules && { method: 'POST', body: JSON.stringify(rules) })).json()).data;
  const typed = async (turn) => {
    const requestId = `turn-${turns += 1}`, from = lines.length;
    send(`typed-turn ${Buffer.from(JSON.stringify({ model: 'kingmaker', programs: [], ...turn, requestId })).toString('base64')}`);
    await until(`The end of "${turn.text}"`, () => events(from).some((e) => e.turnComplete && e.requestId === requestId));
  };
  // The other ways in do not say when they are over: an empty turn queued behind them does.
  const queued = async (put) => { await put(); await typed({ text: '' }); };
  const watched = async (run) => {
    const line = lines.length, asked = ollama.chats.length, before = (await engine()).turns.length;
    await run();
    const { turns: all, waiting, done } = await engine(), chats = ollama.chats.slice(asked);
    return { said: events(line).flatMap((e) => e.said ?? []), routed: chats.filter(forRouter).length, wrote: chats.filter(toWrite).map((b) => b.model),
      prompts: chats.filter(toWrite).map((b) => b.messages.at(-1).content), engine: all.slice(before), waiting: waiting.map((p) => p.summary), done };
  };
  Object.assign(kc, {
    models, engine,
    bar: (text, turn = {}) => watched(() => typed({ text, ...turn })),
    menu: (text) => watched(() => queued(() => send(`typed-command ${Buffer.from(text).toString('base64')}`))),
    phone: (text, conversationId = 'phone-1') => watched(() => queued(() => send(phoneTurnLine(text, { conversationId })))),
    job: (text, conversation = 'job-1') => watched(() => queued(() => submitJob({ state, text, conversation }))),
    voice: (text) => watched(async () => {
      const before = spoken(); writeFileSync(heard, text);
      send('ptt down'); await sleep(350); send('ptt up');   // a hold under 300 ms is a slip, not a sentence
      await until(`The end of the spoken "${text}"`, () => spoken() > before);
    }),
    /** The permission card on the screen now, or null. */
    card: () => events().reduce((card, e) => (e.approvalAsk?.kind === 'permission' ? e.approvalAsk : e.approvalAskClose === 'permission' ? null : card), null),
    press: (word) => watched(() => queued(() => send(kc.card()[`${word}Command`]))),
    async close() {
      send('quit');
      await Promise.race([ended, sleep(10_000).then(() => child.kill('SIGKILL'))]);
      await ollama.close(); rmSync(dir, { recursive: true, force: true });
    },
  });
  await until('The console', () => events().some((e) => e.commands) && existsSync(join(state, 'job-inbox.json')), 60_000);
  return kc;
}
