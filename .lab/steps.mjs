// The app's own source with its start cut off and a small program in its place (steps.swift), at three real sign-in servers.
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const root = process.cwd(), dir = mkdtempSync(join(tmpdir(), 'km-steps-'));
const from = (p) => import(pathToFileURL(join(root, p)).href);
const { createOnboardingServer } = await from('lib/onboarding-server.mjs'), { createOnboardingMailer } = await from('lib/onboarding-mailer.mjs'), { meetOnboarding } = await from('lib/onboarding.mjs');
const servers = {}, open = [];
for (const [name, fails] of [['first', false], ['second', false], ['failing', true]]) {
  const state = join(dir, name), outboxDir = join(dir, `${name}-mails`), box = createOnboardingMailer({ env: {}, outboxDir });
  const mailer = { status: () => ({ mode: 'smtp', from: 'x', live: true }), works: async () => true, send: fails ? async () => { throw new Error('gone'); } : box.send };
  meetOnboarding({ state, logs: join(state, 'logs') });
  const server = createOnboardingServer({ state, env: {}, mailer }); await server.start(); open.push(server);
  servers[name] = { ...(await server.barMessage('check')).onboarding }; servers[`${name}Mails`] = { at: outboxDir };
}
console.log('the engine says:', JSON.stringify(servers.first));
const app = readFileSync(join(root, 'app/Kingmaker.swift'), 'utf8'), cut = (s, line, by = '') => { if (s.split(`\n${line}\n`).length !== 2) throw new Error(`not once: ${line}`); return s.replace(`\n${line}\n`, () => `\n${by}\n`); };
let copy = cut(cut(app, 'let delegate = GhostApp()'), 'app.delegate = delegate'); copy = cut(copy, 'app.run()', readFileSync(join(root, '.lab/steps.swift'), 'utf8'));
writeFileSync(join(dir, 'main.swift'), copy);
const built = spawnSync('xcrun', ['swiftc', '-target', 'arm64-apple-macosx14.0', 'main.swift', '-o', 'steps', ...['AppKit', 'ApplicationServices', 'QuartzCore', 'ServiceManagement'].flatMap((f) => ['-framework', f])], { cwd: dir, encoding: 'utf8' });
if (built.status) { console.log(built.stderr.split('\n').filter((l) => /error:/.test(l)).slice(0, 40).join('\n')); process.exit(1); }
const child = spawn(join(dir, 'steps'), [], { stdio: 'inherit', env: { ...process.env, SERVERS: JSON.stringify(servers) } }), late = setTimeout(() => child.kill('SIGKILL'), 240_000);
const code = await new Promise((done) => child.once('exit', (c, s) => done(c ?? s))); clearTimeout(late);
await Promise.all(open.map((s) => s.stop())); rmSync(dir, { recursive: true, force: true });
console.log('steps exit', code); process.exit(code === 0 ? 0 : 1);
