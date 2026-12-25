// The compiled app in a bundle of its own, its engine = this checkout's console, at the real home folder of this throwaway Mac.
import { execFileSync, spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

const root = process.cwd(), shots = process.env.PICTURES, home = homedir(), data = join(home, 'Library/Application Support/sol-ghost');
const from = (p) => import(pathToFileURL(join(root, p)).href);
const { mailStandIn } = await from('.lab/mail-stand-in.mjs'), { fakeOllama } = await from('test/fixtures/fake-ollama.mjs');
const ID = 'org.example.kingmaker-look', SENTENCE = 'Write a thank-you note to a customer', ANSWER = 'Thank you for coming in.';
const dir = mkdtempSync(join(tmpdir(), 'km-look-')), rest = (s) => new Promise((r) => setTimeout(r, s * 1000));
let bad = 0; const must = (ok, what) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) bad++; };

const app = join(dir, 'Kingmaker.app/Contents');
for (const d of ['MacOS', 'Resources']) mkdirSync(join(app, d), { recursive: true });
copyFileSync(process.env.APP_BIN, join(app, 'MacOS/Kingmaker')); execFileSync('chmod', ['755', join(app, 'MacOS/Kingmaker')]);
symlinkSync(root, join(app, 'Resources/sol-ghost'));
writeFileSync(join(app, 'Info.plist'), `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>CFBundleIdentifier</key><string>${ID}</string><key>CFBundleName</key><string>Kingmaker</string><key>CFBundleExecutable</key><string>Kingmaker</string>
<key>CFBundlePackageType</key><string>APPL</string><key>CFBundleShortVersionString</key><string>4.6.4</string><key>NSHighResolutionCapable</key><true/><key>LSMinimumSystemVersion</key><string>14.0</string></dict></plist>\n`);
execFileSync('codesign', ['--force', '--sign', '-', join(dir, 'Kingmaker.app')], { stdio: 'inherit' });
const standIn = join(dir, 'Stand-in.app/Contents'), launcher = join(standIn, 'Resources/app.asar/desktop');
mkdirSync(join(standIn, 'MacOS'), { recursive: true }); mkdirSync(launcher, { recursive: true });
symlinkSync(process.execPath, join(standIn, 'MacOS/KingmakerEngine'));
copyFileSync(join(root, '.lab/engine-stand-in.mjs'), join(launcher, 'headless-server.mjs'));
execFileSync('defaults', ['write', ID, 'km.voiceMode', 'text']);

const freePort = () => new Promise((done) => { const s = createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => done(port)); }); });
const ollama = await fakeOllama([], { fallback: (body) => ({ content: body?.format?.properties?.lane ? '{"lane":"write"}' : ANSWER }) });
const shot = async (name) => { await rest(1); execFileSync('screencapture', ['-x', join(shots, `${name}.png`)]); };
const record = () => { try { return JSON.parse(readFileSync(join(data, 'onboarding-account.json'), 'utf8')); } catch { return null; } };
const chats = () => { try { return readFileSync(join(data, 'chats.json'), 'utf8'); } catch { return ''; } };
const keys = (...lines) => { try { execFileSync('osascript', lines.flatMap((l) => ['-e', `tell application "System Events" to ${l}`]), { stdio: 'pipe', timeout: 30_000 }); return true; } catch (e) { console.log('keys:', String(e.stderr || e.message).trim().slice(0, 300)); return false; } };

async function start(env = {}) {
  const child = spawn(join(app, 'MacOS/Kingmaker'), [], { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'], env: {
    PATH: [dirname(process.execPath), '/usr/bin', '/bin', '/usr/sbin', '/sbin'].join(':'), HOME: home, USER: process.env.USER, TMPDIR: tmpdir(), LANG: 'en_US.UTF-8',
    KINGMAKER_RUNTIME_APP: dirname(standIn), SOL_GHOST_RUNTIME: 'app', SOL_GHOST_PORT: String(await freePort()), OLLAMA_HOST: ollama.base, KINGMAKER_ADDONS: 'off', ...env } });
  let out = ''; for (const s of [child.stdout, child.stderr]) s.on('data', (d) => { out = (out + d).slice(-3000); });
  const log = join(data, 'logs/voice.log'), size = existsSync(log) ? readFileSync(log, 'utf8').length : 0;
  for (let i = 0; i < 90 && !(existsSync(log) && readFileSync(log, 'utf8').slice(size).includes('"event":"onboarding"')); i++) await rest(1);
  await rest(14);   // its first state, the app's question, the answer
  if (child.exitCode !== null) console.log('the app stopped:', child.exitCode, out);
  return { out: () => out, stop: async () => { child.kill('SIGTERM'); await rest(3); try { execFileSync('pkill', ['-f', 'sol-ghost/lib/kingmaker.mjs']); } catch { /* gone already */ } await rest(3); } };
}
/** Types into the app's window, as a person would. */
const front = () => keys('set frontmost of first process whose name is "Kingmaker" to true');
const say = async (text) => { front(); await rest(1); const ok = keys(`keystroke "${text}"`); await rest(1); return ok && keys('key code 36'); };
const esc = async () => { front(); await rest(1); keys('key code 53'); await rest(2); };

console.log(execFileSync('sw_vers').toString().trim().replace(/\n/g, ', '));
// 1. The data folder an installed 4.6.3 leaves, none of the sign-in's files; no mail service.
rmSync(data, { recursive: true, force: true }); mkdirSync(join(data, 'logs'), { recursive: true });
writeFileSync(join(data, 'firstrun.json'), '{"seen":true,"how":"skipped","step":"access","at":"2026-12-13T09:00:00.000Z"}\n');
writeFileSync(join(data, 'chats.json'), JSON.stringify([{ id: 'a', title: 'Hello', at: 1, lines: [['You', 'Hello'], ['Kingmaker', 'Hello.']] }]));
writeFileSync(join(data, 'logs/voice.log'), '{"at":"2026-12-13T09:00:00.000Z","event":"request_intent"}\n');
let k = await start(); await shot('a1-updated-from-4.6.3');
let typed = await say(SENTENCE); await rest(10); await shot('a2-updated-first-sentence');
must(typed && chats().includes(ANSWER), 'updated from 4.6.3: the first sentence typed has its answer in the bar');
await k.stop();
// 2. A fresh install, no mail service.
rmSync(data, { recursive: true, force: true });
k = await start(); await shot('b1-fresh-tour'); await esc();
typed = await say(SENTENCE); await rest(10); await shot('b2-fresh-first-sentence');
must(typed && chats().includes(ANSWER), 'fresh install: a sentence has its answer in the bar'); await k.stop();
// 3. A fresh install with a mail service: what the window shows, whether Esc leads past it, and what the next start shows.
rmSync(data, { recursive: true, force: true }); const mail = await mailStandIn();
k = await start(mail.env); await shot('c1-mail-service-window'); await esc(); await rest(1); await shot('c2-after-esc');
typed = await say(SENTENCE); await rest(10); await shot('c3-after-a-sentence'); console.log('with a mail service, before signing up, a sentence has its answer:', typed && chats().includes(ANSWER)); await k.stop();
// 4. The mail service is gone again (as on a Mac that never had one): the next start is free.
k = await start(); await shot('d1-without-the-mail-service'); await esc(); typed = await say(SENTENCE); await rest(10); await shot('d2-sentence');
must(typed && chats().includes(ANSWER), 'without the mail service the window is free again'); await k.stop();
await mail.close(); await ollama.close();
console.log(bad ? `${bad} did not hold` : 'all held'); process.exit(bad ? 1 : 0);
