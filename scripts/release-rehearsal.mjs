#!/usr/bin/env node
// A practice run of the next Kingmaker release, on any Apple silicon Mac, without Ronin's keys. It gets the published app,
// puts the new one on it, signs it in the same order (with a signature only this Mac accepts), starts it, packs it and
// unpacks it again. The last check wants Ronin's certificate and Apple's ticket, so it is practised on the published
// release, which has both, and so is the installer. It uploads nothing. What it cannot practise: signing with the real
// certificate, Apple's scan, the release key and the two uploads.
//
//   node scripts/release-rehearsal.mjs        needs about 12 GB free; GitHub runs it from Actions → Release rehearsal
import { spawn, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, statfsSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_REPO } from '../lib/release-manifest.mjs';
import { AUTHORITY_SHA256, assembleApp, isPublished, publishedApp } from './mac-release.mjs';
import { signCommands, signPlan } from './mac-sign-plan.mjs';
import { candidateReceipt } from './release-candidate-receipt.mjs';
import { extractParts } from './release-gate.mjs';
import { inspectApp } from './release-parts.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..'), version = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version;
const free = () => { const s = statfsSync(ROOT); return `${((s.bavail * s.bsize) / 1e9).toFixed(1)} GB free`; };
const json = (file) => JSON.parse(readFileSync(file, 'utf8')), clear = (path) => rmSync(path, { recursive: true, force: true });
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

step('packing it and unpacking it again, with one unpacked copy at a time');
const parts = join(ROOT, 'dist', 'rehearsal'), receiptFile = join(ROOT, 'dist', 'rehearsal-receipt.json'), again = join(ROOT, 'dist', 'rehearsal-unpacked');
clear(join(ROOT, 'dist', 'from'));
sh(process.execPath, ['scripts/release-parts.mjs', '--app', app, '--tag', `v${version}`, '--out', parts, '--part-size', '300000000', '--skip-codesign', '--tree-repo', DEFAULT_REPO, '--tree-commit', sh('git', ['rev-parse', 'HEAD']), '--receipt', receiptFile, '--give-back'], { stdio: 'inherit' });
if (existsSync(app)) throw new Error('the packed app was not given back');
const receipt = json(receiptFile); console.log(`fingerprint ${receipt.appTreeSha256}, ${receipt.files} files`);
if (json(join(parts, 'kingmaker-manifest.json')).app.treeSha256 !== receipt.appTreeSha256) throw new Error('the list does not have the fingerprint of the app');
// Unpacked the way the installer does it (installer/engine.sh), and still sealed. The gate asks codesign that as well in the real
// release; here it would refuse this Mac's own signature.
sh('/bin/bash', ['-c', 'set -euo pipefail; mkdir -p "$1"; cat "$2"/*.part* | tar -x -z --xattrs -f - -C "$1"', 'unpack', again, parts]);
sh('/usr/bin/codesign', ['--verify', '--deep', '--strict', join(again, 'Kingmaker.app')]); console.log('unpacked as the installer does it, it still has its seal');
const named = sh('/bin/bash', ['-c', 'set -o pipefail; cat "$1"/*.part* | tar -t -v -z -f -', 'list', parts]).split('\n').find((line) => !/^\S+\s+(\d+\s+\d+\s+\d+|\d+\/\d+)\s/.test(line)); // an owner is a number, or it is a name
if (named) throw new Error(`the archive names the account it was made in: ${named}`);
clear(again); clear(parts);

step('building the installer');
sh('/bin/sh', ['scripts/build-installer.sh', '--no-dmg', '--out', join(ROOT, 'dist', 'rehearsal-installer')], { stdio: 'inherit' });

step(`the last check, on the published ${previous}: really signed, and stapled by Apple`);
const real = join(ROOT, 'dist', 'published'), proof = join(ROOT, 'dist', 'published-proof.json');
sh('gh', ['release', 'download', previous, '--repo', DEFAULT_REPO, '--dir', real, '--clobber', ...['*.tar.gz.part*', 'kingmaker-manifest.json*', 'Ronin-Launcher-*.zip'].flatMap((n) => ['--pattern', n])]);
const manifest = json(join(real, 'kingmaker-manifest.json')), { launcher } = manifest, beside = join(ROOT, 'dist', 'published-launcher');
const candidate = candidateReceipt(await extractParts({ manifest, partsDir: real, stageDir: again })); clear(again);
if (launcher) sh('/usr/bin/ditto', ['-x', '-k', join(real, launcher.archive), beside]);
writeFileSync(proof, JSON.stringify({ schema: 'ronin.kingmaker.owner-staging/1', tag: previous, candidate, launcherArchiveSha256: launcher?.sha256 }));
sh(process.execPath, ['scripts/owner-mac-release.mjs', 'check', real, 'parts', launcher ? join(beside, launcher.name) : 'none', join(ROOT, 'docs', 'releases', `${version}-notes.md`), proof], { stdio: 'inherit' });

step(`installing the published ${previous} into a folder, and starting from that one instead of a download`);
const kit = join(ROOT, 'dist', 'rehearsal-kit'), mac = join(ROOT, 'dist', 'rehearsal-mac'), seen = [];
for (const f of ['installer/engine.sh', 'lib/kingmaker-release-public.pem', 'lib/release-identity.json']) cpSync(join(ROOT, f), join(kit, basename(f)));
sh('/bin/bash', [join(kit, 'engine.sh'), '--wake-word', 'Kingmaker', '--prefix', mac, '--source', real, '--manifest', join(real, 'kingmaker-manifest.json')], { stdio: 'inherit' });
assembleApp({ from: join(mac, 'Applications', 'Kingmaker.app'), out: join(ROOT, 'dist', 'rehearsal-copy', 'Kingmaker.app'), proven: (copy) => {
  const same = () => isPublished(copy, { list: manifest, home: join(mac, 'home') }), language = join(copy, 'Contents', 'Frameworks', 'Electron Framework.framework', 'Versions', 'A', 'Resources', 'de.lproj');
  seen.push(same()); if (!existsSync(language)) throw new Error('there is no language to take out of it'); clear(language); seen.push(same()); return false;
} });
if (seen[0] !== true) throw new Error('the script does not recognise it as the published one, so it would download it');
if (seen[1] !== false) throw new Error('with a language missing it still counts as the published one');
console.log('it is recognised as exactly the published one, and no longer when one language is missing, which Apple\'s own check does not mind');
step(`✓ Kingmaker ${version} can be released from here`);
