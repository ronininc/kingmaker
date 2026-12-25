#!/usr/bin/env node
// A practice run of the next Kingmaker release, on any Apple silicon Mac, without Ronin's keys. It gets the published app,
// puts the new one on it, signs it in the same order (with a signature only this Mac accepts), starts it, packs it and
// runs the same last checks. It uploads nothing. What it cannot practise: the real certificate, Apple's scan, the release
// key and the two uploads.
//
//   node scripts/release-rehearsal.mjs        needs about 20 GB free; GitHub runs it from Actions → Release rehearsal
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, statfsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_REPO } from '../lib/release-manifest.mjs';
import { AUTHORITY_SHA256, assembleApp, publishedApp } from './mac-release.mjs';
import { signCommands, signPlan } from './mac-sign-plan.mjs';
import { candidateReceipt } from './release-candidate-receipt.mjs';
import { inspectApp } from './release-parts.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..'), version = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version;
const free = () => { const s = statfsSync(ROOT); return `${((s.bavail * s.bsize) / 1e9).toFixed(0)} GB free`; };
const started = Date.now(), step = (text) => console.log(`\n== ${text} (${Math.round((Date.now() - started) / 1000)} s, ${free()})`);
const sh = (cmd, args, opts = {}) => { const r = spawnSync(cmd, args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 1 << 26, stdio: ['ignore', 'pipe', 'inherit'], ...opts }); if (r.status !== 0) throw new Error(`${cmd} ${args.slice(0, 3).join(' ')} ended with ${r.status ?? r.error?.message}`); return String(r.stdout ?? '').trim(); };

/** The engine, started the way Kingmaker starts it, in a home of its own. Resolves once it answers that it is healthy. */
async function engineStarts(app, { seconds = 180, port = 3977 } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'km-rehearsal-')); let said = '';
  const env = { HOME: home, PATH: '/usr/bin:/bin:/usr/sbin:/sbin', TMPDIR: tmpdir(), ELECTRON_RUN_AS_NODE: '1', SOLOMON_HEADLESS_HOME: join(home, 'runtime'), SOLOMON_PORT: String(port), SOLOMON_HEADLESS_SERVICES: '0' };
  const child = spawn(join(app, 'Contents/MacOS/KingmakerEngine'), [join(app, 'Contents/Resources/app.asar/desktop/headless-server.mjs')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  for (const s of [child.stdout, child.stderr]) s.on('data', (d) => { said = (said + d).slice(-6000); });
  let ended = null; child.once('exit', (code) => { ended = code ?? 'a signal'; });
  try {
    for (const until = Date.now() + seconds * 1000; Date.now() < until && ended === null;) {
      try { const r = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(4000) }); if (r.ok && (await r.json()).ok === true) return; } catch { /* not up yet */ }
      await new Promise((done) => setTimeout(done, 1500));
    }
    throw new Error(`the engine ${ended === null ? 'did not answer' : `ended with ${ended}`}. It last said:\n${said}`);
  } finally { child.kill('SIGTERM'); await new Promise((done) => (ended === null ? child.once('exit', done) : done())); rmSync(home, { recursive: true, force: true }); }
}

step(`Kingmaker ${version}: getting the published app`);
const previous = sh('gh', ['api', `repos/${DEFAULT_REPO}/releases/latest`, '--jq', '.tag_name']), from = publishedApp({ tag: previous });
console.log(`${previous} is whole and signed by Ronin`); console.log(sh('/bin/sh', ['-c', 'codesign -dvv "$1" 2>&1 | grep -E "^(Authority|Timestamp|TeamIdentifier)"; security find-certificate -h >/dev/null 2>&1; cd "$(mktemp -d)" && codesign -d --extract-certificates "$1" 2>/dev/null; shasum codesign0 | cut -d" " -f1 | sed "s/^/certificate /"', 'sh', from]));

step('putting the new one together');
const app = assembleApp({ from });

step('signing it, inside out');
const commands = signCommands(signPlan(app), { identity: '0'.repeat(40), entitlements: join(ROOT, 'app', 'Kingmaker.entitlements') });
for (const args of commands) sh('/usr/bin/codesign', args.filter((a) => a !== '--timestamp').map((a) => (a === '0'.repeat(40) ? '-' : a)), { stdio: 'pipe' });
sh('/usr/bin/codesign', ['--verify', '--deep', '--strict', app]);

step('looking it over and starting it');
const facts = inspectApp(app, { allowAdhoc: true }); console.log(facts);
if (facts.version !== version) throw new Error(`the app says it is ${facts.version}`);
const keys = sh('/usr/bin/shasum', ['-a', '256', join(app, 'Contents/Resources/kingmaker-runtime/authority-bootstrap.json')]).slice(0, 64); if (keys !== AUTHORITY_SHA256) throw new Error(`it carries other public keys: ${keys}`);
await engineStarts(app); console.log('its engine answers that it is healthy');

step('packing it and unpacking it again');
rmSync(join(ROOT, 'dist', 'from'), { recursive: true, force: true });
sh(process.execPath, ['scripts/release-parts.mjs', '--app', app, '--tag', `v${version}`, '--out', join(ROOT, 'dist', 'rehearsal'), '--part-size', '300000000', '--skip-codesign', '--tree-repo', DEFAULT_REPO, '--tree-commit', sh('git', ['rev-parse', 'HEAD'])], { stdio: 'inherit' });
const receipt = candidateReceipt(app); console.log(`fingerprint ${receipt.appTreeSha256}, ${receipt.files} files`);

step('building the installer');
sh('/bin/sh', ['scripts/build-installer.sh', '--no-dmg', '--out', join(ROOT, 'dist', 'rehearsal-installer')], { stdio: 'inherit' });
step(`✓ Kingmaker ${version} can be released from here`);
