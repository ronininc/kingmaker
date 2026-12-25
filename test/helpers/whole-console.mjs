// The whole console, started the way the Mac app starts it (`kingmaker start --agent`: one control line in, "@@ghost {…}"
// lines out) on a home folder of its own, with stand-ins for what a test must not need: the closed engine
// (engine-stand-in.mjs) and Ollama (test/fixtures/fake-ollama.mjs). What a person meets at the first start shows only here:
// every part on its own was fine while the sign-in window covered the bar for good.
//
//   const k = await wholeConsole({ home, env })     home: a folder of an earlier start keeps its data; env: extra settings
//   await k.ask('onboarding-check', 'onboarding')   sends the line, waits for that answer; every message up to there
//   await k.type('Write a thank-you note')          a sentence typed in the bar → what the bar shows as the answer
//   await k.stop()                                  (the home folder is the test's to remove)
import { spawn } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fakeOllama } from '../fixtures/fake-ollama.mjs';

const CONSOLE = fileURLToPath(new URL('../../lib/kingmaker.mjs', import.meta.url));
const WAIT_MS = 60_000;   // a busy machine, never a pass or fail by speed

export const dataFolder = (home) => join(home, 'Library', 'Application Support', 'sol-ghost');
const freePort = () => new Promise((done) => { const s = createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => done(port)); }); });

/** An app folder with the stand-in where the closed engine sits. */
function standInApp(dir) {
  const contents = join(dir, 'Stand-in.app', 'Contents'), launcher = join(contents, 'Resources', 'app.asar', 'desktop');
  mkdirSync(join(contents, 'MacOS'), { recursive: true }); mkdirSync(launcher, { recursive: true });
  symlinkSync(process.execPath, join(contents, 'MacOS', 'KingmakerEngine'));
  copyFileSync(new URL('./engine-stand-in.mjs', import.meta.url), join(launcher, 'headless-server.mjs'));
  return dirname(contents);
}

export async function wholeConsole({ home, env = {}, answer = 'Thank you for coming in.' }) {
  const dir = mkdtempSync(join(tmpdir(), 'km-console-'));
  const ollama = await fakeOllama([], { fallback: (body) => ({ content: body?.format?.properties?.lane ? '{"lane":"write"}' : answer }) });
  mkdirSync(home, { recursive: true });
  const child = spawn(process.execPath, [CONSOLE, 'start', '--agent', '--voice-mode', 'text'], { cwd: dir, stdio: ['pipe', 'pipe', 'pipe'], env: {
    PATH: [dirname(process.execPath), '/usr/bin', '/bin', '/usr/sbin', '/sbin'].join(':'), HOME: home, TMPDIR: tmpdir(), LANG: 'C.UTF-8',
    KINGMAKER_RUNTIME_APP: standInApp(dir), SOL_GHOST_RUNTIME: 'app', SOL_GHOST_PORT: String(await freePort()), OLLAMA_HOST: ollama.base,
    KINGMAKER_ADDONS: 'off',   // as in the app people install: it carries no addons/ folder
    ...env,
  } });
  const messages = []; let rest = '', printed = '', nudge = () => {}, turns = 0;
  child.stdout.setEncoding('utf8').on('data', (chunk) => {
    const lines = (rest + chunk).split('\n'); rest = lines.pop();
    for (const line of lines) {
      if (line.startsWith('@@ghost ')) messages.push(JSON.parse(line.slice(8))); else printed = `${printed}${line}\n`.slice(-4_000);
    }
    nudge();
  });
  child.stderr.setEncoding('utf8').on('data', (chunk) => { printed = `${printed}${chunk}`.slice(-4_000); });
  child.stdin.on('error', () => {});   // it stopped by itself: `until` below says so
  const until = async (is, from, what) => {
    for (const end = Date.now() + WAIT_MS; ;) {
      const at = messages.findIndex((m, i) => i >= from && is(m));
      if (at >= 0) return at;
      if (child.exitCode !== null || Date.now() > end) throw new Error(`The console ${child.exitCode === null ? `gave no ${what}` : `stopped (${child.exitCode}) before ${what}`}. It said:\n${messages.slice(from).map((m) => JSON.stringify(m).slice(0, 300)).join('\n')}\n${printed}`);
      await new Promise((next) => { nudge = next; setTimeout(next, 200); });
    }
  };
  const ask = async (line, key) => {
    const from = messages.length;
    child.stdin.write(`${line}\n`);
    if (key) await until((m) => key in m, from, `"${key}" to ${line}`);
    // Only `voice-out` is answered with "muted", and at once: whatever the line before it had to say is out by then.
    const mark = messages.length; child.stdin.write('voice-out off\n');
    return messages.slice(from, await until((m) => 'muted' in m, mark, `answer after ${line}`));
  };
  const type = async (text) => {
    const requestId = `typed-${++turns}`, from = messages.length;
    child.stdin.write(`typed-turn ${Buffer.from(JSON.stringify({ text, model: 'kingmaker', programs: [], speak: 'short', requestId })).toString('base64')}\n`);
    return messages[await until((m) => m.requestId === requestId && typeof m.said === 'string', from, `answer to “${text}”`)].said;
  };
  const stop = async () => {
    if (child.exitCode === null && child.signalCode === null) {
      const gone = new Promise((done) => child.once('exit', done)), late = setTimeout(() => child.kill('SIGKILL'), 20_000);
      child.kill('SIGTERM'); await gone; clearTimeout(late);
    }
    await ollama.close(); rmSync(dir, { recursive: true, force: true });
  };
  try { await until((m) => m.state && m.state !== 'starting', 0, 'first state'); }   // when the app sends its first lines
  catch (error) { await stop(); throw error; }
  return { ask, type, stop, messages, ollama, data: dataFolder(home), printed: () => printed };
}
