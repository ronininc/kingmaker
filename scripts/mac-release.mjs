#!/usr/bin/env node
// Make a Kingmaker release on the owner's Mac, start to finish. docs/OWNER-MAC-RELEASE.md says how to use it.
//
//   node scripts/mac-release.mjs check     look at everything a release needs and list what is missing; changes nothing
//   node scripts/mac-release.mjs build     put it together, sign, notarize and pack it; uploads nothing but Apple's scan
//   node scripts/mac-release.mjs accept    after trying the installer: answer four questions, with buttons
//   node scripts/mac-release.mjs publish   after a button to confirm: tag it, put it on GitHub and on the update server
//   node scripts/mac-release.mjs reach     only the update server, if that part of publish was cut off
//
// A release starts from the last published Kingmaker. Its engine, voice, browser and knowledge parts (about 5 GB) stay
// as they are; Kingmaker's own code, the menu bar app and the icons come from this checkout.
//
// Settings, from the environment:
//   KINGMAKER_NOTARY_PROFILE        the saved Apple notarization login (xcrun notarytool store-credentials), default ronin-notary
//   KINGMAKER_RELEASE_SIGNING_KEY   path of the offline release key; its text is never printed
//   KINGMAKER_ENROLL_URL, _CODE     update enrollment. Without them it is taken from the last published installer.
//   WRANGLER                        the Cloudflare command, default: npx --yes wrangler --profile ronin-personal
//
// "build --from-app <Kingmaker.app>" starts at the signing step: with an app this script put together earlier, or one
// from the engine's own packager when the engine itself has to change.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, existsSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, readSync, readdirSync, realpathSync, renameSync, rmSync, statSync, statfsSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readPins } from '../lib/release-identity.mjs';
import { DEFAULT_REPO } from '../lib/release-manifest.mjs';
import { RELEASE_PUBLIC_KEY_PEM } from '../lib/release-pubkey.mjs';
import { verifyManifestBytes } from '../lib/release-signing.mjs';
import { buildPayload } from './build-payload.mjs';
import { validateProductionCapabilityClosure } from './capability-closure.mjs';
import { compareTags } from './owner-mac-release.mjs';
import { INSTALL_IDENTITY, signCommands, signPlan } from './mac-sign-plan.mjs';
import { verifyCandidateReceipt } from './release-candidate-receipt.mjs';
import { isReleaseKey, writeReleaseRecord } from './release-record.mjs';
import { validateEngineRuntimeClosure } from './runtime-closure.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
/** The published app, the new one, its parts, and a second unpacked copy for the last check and for trying it. */
const FREE_GB = 20;
/** The update server takes files of at most 315 MB, so a release is cut to fit it. Installed copies read only that server. */
const PART_BYTES = 300_000_000;
const UPDATE_BUCKET = 'kingmaker-releases';
/** The Cloudflare command and its settings. A stray API token would win over the saved sign-in, so it is left out. */
export function cloudflare(env = process.env) {
  const { CLOUDFLARE_API_TOKEN: _drop, ...rest } = env;
  const command = String(env.WRANGLER ?? '').trim() || 'npx --yes wrangler --profile ronin-personal';
  return { command, env: { ...rest, WRANGLER: command }, get: (key, run) => { const [cmd, ...args] = command.split(/\s+/); return run(cmd, [...args, 'r2', 'object', 'get', `${UPDATE_BUCKET}/${key}`, '--pipe', '--remote'], { env: rest }); } };
}
/** The public authority keys in 4.6.0, 4.6.1 and 4.6.3 (4.5.2 and older had another set). New versions carry them on. */
export const AUTHORITY_SHA256 = '42a777d192fd09937655e67ec9a8d80235891435c75cb56354519716110c9870';
const AUTHORITY_FILE = 'Contents/Resources/kingmaker-runtime/authority-bootstrap.json';
const DEV_ID = 'Developer ID Application:';

export const QUESTIONS = Object.freeze([
  ['standaloneInstall', 'Did the installer finish on its own, with no Ronin Launcher on the way?'],
  ['macAppLaunch', 'Did Kingmaker open and answer you?'],
  ['uniqueDevicePairing', 'Did a phone pair with it, and show as its own device?'],
  ['relaunch', 'After you quit Kingmaker and opened it again, did it still work and still know the phone?'],
]);

function shell(cmd, args, { cwd = ROOT, env = process.env, show = false } = {}) {
  const r = spawnSync(cmd, args, { cwd, env, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: show ? 'inherit' : 'pipe' });
  return { ok: r.status === 0, out: String(r.stdout ?? '').trim(), err: String(r.stderr ?? r.error?.message ?? '').trim() };
}

/** A real Mac window with buttons. True only for the button that says yes; closing it or an error is a no. */
export function askWithButtons(text, yes, no, { run = shell } = {}) {
  const script = 'on run argv\nset r to display dialog (item 1 of argv) buttons {item 3 of argv, item 2 of argv} default button (item 3 of argv) with title "Kingmaker release"\nreturn button returned of r\nend run';
  const r = run('/usr/bin/osascript', ['-e', script, text, yes, no]);
  return r.ok && r.out === yes;
}

/** Pinned Developer ID certificates that are in this Mac's keychain, from `security find-identity -v`. The one pinned
 *  first comes first: the oldest installed copies know only that one. */
export function usableCertificates(listing, pins) {
  const here = new Map([...String(listing).matchAll(/^\s*\d+\)\s+([0-9A-Fa-f]{40})\s+"([^"]*)"/gm)].map((m) => [m[1].toUpperCase(), m[2]]));
  return pins.filter((p) => String(p.name).startsWith(DEV_ID)).map((p) => p.sha1.toUpperCase()).filter((sha1) => here.has(sha1)).map((sha1) => ({ sha1, name: here.get(sha1) }));
}
/** What codesign must find true of an app Ronin published. */
const publishedBy = (pins) => `identifier "com.ronininc.solghost" and anchor apple generic and (${pins.filter((p) => String(p.name).startsWith(DEV_ID)).map((p) => `certificate leaf = H"${p.sha1}"`).join(' or ')})`;

const inside = (parent, child) => { const p = relative(parent, child); return p === '' || (!p.startsWith('..') && !p.startsWith('/')); };
/** Read in pieces: a release part is bigger than this script should hold in memory. */
const sha256 = (file) => {
  const h = createHash('sha256'), fd = openSync(file, 'r'), b = Buffer.alloc(1 << 22);
  try { for (let n; (n = readSync(fd, b, 0, b.length, null)) > 0;) h.update(b.subarray(0, n)); } finally { closeSync(fd); }
  return h.digest('hex');
};
const version = () => JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version;

/** Everything a release needs, looked at and not changed: { problems: [plain sentences], found }. */
export function look({ env = process.env, run = shell, platform = process.platform, root = ROOT, tag = `v${version()}`, freeGb = null, uid = process.getuid?.(), releaseKey = RELEASE_PUBLIC_KEY_PEM } = {}) {
  const problems = [], found = { tag };
  const need = (ok, text) => { if (!ok) problems.push(text); return ok; };
  if (!need(platform === 'darwin', 'This has to run on a Mac: Apple only signs and notarizes there.')) return { problems, found };

  // The source.
  need(run('git', ['diff', '--quiet', 'HEAD'], { cwd: root }).ok, 'This checkout has changes that are not committed. Use a clean copy of main.');
  run('git', ['fetch', '--quiet', 'origin', 'main'], { cwd: root });
  found.commit = run('git', ['rev-parse', 'HEAD'], { cwd: root }).out;
  need(run('git', ['merge-base', '--is-ancestor', 'HEAD', 'origin/main'], { cwd: root }).ok, 'This checkout is not on main yet. Run: git checkout main, then git pull.');
  const latest = run('gh', ['api', `repos/${DEFAULT_REPO}/releases/latest`, '--jq', '.tag_name']);
  if (need(latest.ok, 'GitHub is not signed in on this Mac. Run: gh auth login')) {
    found.previous = latest.out;
    need(compareTags(tag, latest.out) > 0, `${latest.out} is already published, so ${tag} cannot be. Raise the version in package.json first.`);
  }

  // The three things only the owner has.
  found.certificate = usableCertificates(run('/usr/bin/security', ['find-identity', '-v', '-p', 'codesigning']).out, readPins())[0] ?? null;
  need(found.certificate, 'The Ronin Developer ID certificate is not in this Mac\'s keychain.');
  found.profile = String(env.KINGMAKER_NOTARY_PROFILE ?? '').trim() || 'ronin-notary';
  need(run('/usr/bin/xcrun', ['notarytool', 'history', '--keychain-profile', found.profile]).ok, `Apple did not accept the saved notarization login "${found.profile}". Save it again with: xcrun notarytool store-credentials ${JSON.stringify(found.profile)}`);
  const key = String(env.KINGMAKER_RELEASE_SIGNING_KEY ?? '').trim();
  if (need(key, 'KINGMAKER_RELEASE_SIGNING_KEY is not set: the path of the offline release key.')) {
    let st = null, real = null;
    try { st = lstatSync(key); real = realpathSync(key); } catch { /* said below */ }
    if (need(st?.isFile(), 'There is no release key at the path in KINGMAKER_RELEASE_SIGNING_KEY.')) {
      need((st.mode & 0o077) === 0 && st.uid === uid, 'Other accounts on this Mac can read the release key. Run chmod 600 on it.');
      need(!inside(root, real), 'The release key is inside the source folder. Move it out.');
      need(isReleaseKey(readFileSync(real, 'utf8'), releaseKey), 'That is not the release key Kingmaker already trusts.');
    }
  }

  // The update server: the one place installed copies look.
  need(cloudflare(env).get('latest.json', run).ok, 'Cloudflare is not signed in on this Mac, or cannot read Kingmaker\'s update server. Run: npx wrangler login --profile ronin-personal');

  need(run('/usr/bin/xcrun', ['--find', 'swiftc']).ok, 'Apple\'s command line tools are missing. Run: xcode-select --install');

  const free = freeGb ?? (() => { const s = statfsSync(root); return (s.bavail * s.bsize) / 1e9; })();
  need(free >= FREE_GB, `Only ${free.toFixed(0)} GB is free; a build needs about ${FREE_GB} GB.`);
  return { problems, found };
}

function must(result, text) { if (!result.ok) throw new Error(`${text}${result.err ? `\n${result.err.split('\n').slice(-6).join('\n')}` : ''}`); return result.out; }

/** Sign everything in the app, inside out, with the Developer ID and Apple's timestamp. */
export function signApp(app, { certificate, run = shell, entitlements = join(ROOT, 'app', 'Kingmaker.entitlements'), print = console.log }) {
  const plan = signPlan(app);
  if (!plan.some((p) => p.kind === 'identity')) throw new Error(`${app} has no ${INSTALL_IDENTITY}`);
  const commands = signCommands(plan, { identity: certificate.sha1, entitlements });
  print(`· signing ${plan.length} pieces of code`);
  for (const args of commands) must(run('/usr/bin/codesign', args), 'Signing stopped.');
  must(run('/usr/bin/codesign', ['--verify', '--deep', '--strict', app]), 'The signed app does not verify.');
}

/** The last published app, exactly as Ronin signed it. It stays in dist/from until the release is built, so a second try
 *  does not download it again, and a cut-off download carries on where it stopped. */
export function publishedApp({ tag, run = shell, print = console.log, dir = join(ROOT, 'dist', 'from', tag), pins = readPins(), publicPem = RELEASE_PUBLIC_KEY_PEM } = {}) {
  const app = join(dir, 'Kingmaker.app'), list = join(dir, 'kingmaker-manifest.json');
  const whole = () => existsSync(app) && run('/usr/bin/codesign', ['--verify', '--deep', '--strict', `-R=${publishedBy(pins)}`, app]).ok;
  if (whole()) return app;
  rmSync(app, { recursive: true, force: true }); mkdirSync(dir, { recursive: true });
  must(run('gh', ['release', 'download', tag, '--repo', DEFAULT_REPO, '--dir', dir, '--clobber', '--pattern', 'kingmaker-manifest.json', '--pattern', 'kingmaker-manifest.json.sig']), `Could not get the list of files in ${tag}.`);
  const bytes = readFileSync(list), m = JSON.parse(bytes);
  if (!verifyManifestBytes(bytes, readFileSync(`${list}.sig`, 'utf8').trim(), publicPem) || m.tag !== tag) throw new Error(`The list of files in ${tag} is not signed by Ronin.`);
  const parts = m.parts.map((p) => ({ ...p, file: join(dir, p.name) }));
  if (parts.some((p) => !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(p.name))) throw new Error(`The list of files in ${tag} has a bad name in it.`);
  for (const [i, p] of parts.entries()) {
    const size = () => (existsSync(p.file) ? statSync(p.file).size : 0);
    if (size() > p.size) rmSync(p.file);
    if (size() < p.size) {
      print(`· downloading part ${i + 1} of ${parts.length}`);
      must(run('/usr/bin/curl', ['-fL', '--retry', '20', '--retry-delay', '5', '-C', '-', '-o', p.file, `https://github.com/${DEFAULT_REPO}/releases/download/${tag}/${p.name}`], { show: true }), 'The download stopped. Run "build" again: it carries on from there.');
    }
    if (size() !== p.size || sha256(p.file) !== p.sha256) { rmSync(p.file, { force: true }); throw new Error(`${p.name} did not arrive as published, so it was thrown away. Run "build" again.`); }
  }
  must(run('/bin/bash', ['-c', 'set -euo pipefail; d="$1"; shift; cat "$@" | /usr/bin/tar -xzf - -C "$d"', 'unpack', dir, ...parts.map((p) => p.file)]), `Could not unpack ${tag}.`);
  if (!whole()) throw new Error(`The published ${tag} does not carry Ronin's signature.`);
  for (const p of parts) rmSync(p.file);
  return app;
}

/** This checkout's Kingmaker on the published app's engine. Unsigned: signApp comes next. */
export function assembleApp({ from, out = join(ROOT, 'dist', 'app', 'Kingmaker.app'), run = shell, root = ROOT, payload = buildPayload, closures = [validateEngineRuntimeClosure, validateProductionCapabilityClosure] } = {}) {
  const contents = join(out, 'Contents'), resources = join(contents, 'Resources'), layout = JSON.parse(readFileSync(join(root, 'app', 'bundle.json'), 'utf8'));
  rmSync(out, { recursive: true, force: true }); mkdirSync(dirname(out), { recursive: true });
  // A clone takes no space until something in it changes. Only Apple's own disk format can do it.
  if (!run('/bin/cp', ['-cRp', from, out]).ok) { rmSync(out, { recursive: true, force: true }); must(run('/usr/bin/ditto', [from, out]), 'Could not copy the published app.'); }
  // The old seal, Apple's ticket for it, and what this version replaces.
  for (const old of [join(contents, '_CodeSignature'), join(contents, 'CodeResources'), join(resources, 'sol-ghost'), join(out, ...INSTALL_IDENTITY.split('/'))]) rmSync(old, { recursive: true, force: true });
  const { tar, version: made } = payload({ root, out: join(root, 'dist', 'payload') });
  must(run('/usr/bin/tar', ['-xf', tar, '-C', resources]), 'Could not unpack Kingmaker\'s own files.');
  must(run('/usr/bin/xcrun', ['swiftc', '-O', '-target', 'arm64-apple-macosx14.0', '-o', join(contents, 'MacOS', layout.executable), ...layout.swift.map((f) => join(root, f)), ...layout.frameworks.flatMap((n) => ['-framework', n])], { show: true }), 'The menu bar app did not build.');
  must(run('/bin/sh', ['scripts/build-install-identity.sh', out], { show: true }), 'The install identity helper did not build.');
  for (const name of readdirSync(join(root, layout.resources))) must(run('/usr/bin/ditto', [join(root, layout.resources, name), join(resources, name)]), `Could not copy ${name}.`);
  const engine = JSON.parse(readFileSync(join(resources, 'kingmaker-runtime', 'solomon-build.json'), 'utf8')).buildId;
  writeFileSync(join(contents, 'Info.plist'), readFileSync(join(root, layout.infoPlist), 'utf8').replaceAll('@VERSION@', made).replaceAll('@SOLOMON_BUILD@', String(engine ?? 'unknown')));
  for (const complete of closures) complete(resources);
  return out;
}

/** The last published installer's update enrollment, read from its own signed app. Never printed. */
function enrollment(env, previous, pins, run) {
  if (env.KINGMAKER_ENROLL_URL && env.KINGMAKER_ENROLL_CODE) return { KINGMAKER_ENROLL_URL: env.KINGMAKER_ENROLL_URL, KINGMAKER_ENROLL_CODE: env.KINGMAKER_ENROLL_CODE };
  const work = mkdtempSync(join(tmpdir(), 'kingmaker-last-installer-')), mount = join(work, 'mount');
  try {
    must(run('gh', ['release', 'download', previous, '--repo', DEFAULT_REPO, '--pattern', `Kingmaker-Installer-${previous}.dmg`, '--dir', work]), 'Could not download the last installer.');
    must(run('/usr/bin/hdiutil', ['attach', '-nobrowse', '-readonly', '-mountpoint', mount, join(work, `Kingmaker-Installer-${previous}.dmg`)]), 'Could not open the last installer.');
    try {
      const app = join(mount, 'Kingmaker Installer.app');
      const leaves = pins.filter((p) => String(p.name).startsWith(DEV_ID)).map((p) => `certificate leaf = H"${p.sha1}"`).join(' or ');
      must(run('/usr/bin/codesign', ['--verify', '--deep', '--strict', `-R=anchor apple generic and (${leaves})`, app]), 'The last installer is not signed by Ronin.');
      const { url, code } = JSON.parse(readFileSync(join(app, 'Contents', 'Resources', 'enroll.json'), 'utf8'));
      if (!/^https:\/\//.test(url) || !code) throw new Error('The last installer has no update enrollment. Set KINGMAKER_ENROLL_URL and KINGMAKER_ENROLL_CODE.');
      return { KINGMAKER_ENROLL_URL: url, KINGMAKER_ENROLL_CODE: code };
    } finally { run('/usr/bin/hdiutil', ['detach', mount]); }
  } finally { rmSync(work, { recursive: true, force: true }); }
}

const releaseDir = (tag) => join(ROOT, 'dist', 'release', tag);
const files = (tag) => ({
  dir: releaseDir(tag), dmg: join(releaseDir(tag), `Kingmaker-Installer-${tag}.dmg`), notes: join(ROOT, 'docs', 'releases', `${tag.slice(1)}-notes.md`),
  where: join(ROOT, 'dist', `${tag}-app.json`), staging: join(ROOT, 'dist', `${tag}-staging.json`), acceptance: join(ROOT, 'dist', `${tag}-acceptance.json`),
});
const ownerRelease = (mode, app, f, proof, env, run) => run(process.execPath, ['scripts/owner-mac-release.mjs', mode, f.dir, app, 'none', f.notes, proof], { env, show: true });

export async function build({ env: settingsFrom = process.env, run = shell, print = console.log, app: given = null } = {}) {
  const { problems, found } = look({ env: settingsFrom, run }), env = { ...settingsFrom, KINGMAKER_NOTARY_PROFILE: found.profile };
  if (problems.length) { for (const p of problems) print(`✗ ${p}`); return 1; }
  const f = files(found.tag);
  if (!existsSync(f.notes)) { print(`✗ There are no release notes at ${relative(ROOT, f.notes)}.`); return 1; }
  if (existsSync(f.dir)) { print(`✗ ${relative(ROOT, f.dir)} already exists. Move it away to build ${found.tag} again.`); return 1; }
  const settings = enrollment(env, found.previous, readPins(), run);

  let app = given && resolve(given);
  const from = join(ROOT, 'dist', 'from', found.previous);
  if (!app) {
    print(`· getting the published ${found.previous}, about 3 GB (this can take a while)`);
    const published = publishedApp({ tag: found.previous, run, print, dir: from });
    print(`· putting Kingmaker ${found.tag} together`);
    app = assembleApp({ from: published, run });
  }
  if (sha256(join(app, AUTHORITY_FILE)) !== AUTHORITY_SHA256) throw new Error('The built app does not carry the released public trust keys.');
  if (!existsSync(join(app, ...INSTALL_IDENTITY.split('/')))) must(run('/bin/sh', ['scripts/build-install-identity.sh', app], { show: true }), 'The install identity helper did not build.');
  signApp(app, { certificate: found.certificate, run, print });

  print('· notarizing, packing and signing the release');
  must(run(process.execPath, ['scripts/release-parts.mjs', '--app', app, '--tag', found.tag, '--part-size', String(PART_BYTES), '--notarize', '--sign-key', env.KINGMAKER_RELEASE_SIGNING_KEY,
    '--tree-repo', DEFAULT_REPO, '--tree-commit', found.commit], { env: { ...env, GH_TOKEN: env.GH_TOKEN || run('gh', ['auth', 'token']).out }, show: true }), 'Packing the release stopped.');
  must(run('/bin/sh', ['scripts/build-installer.sh', '--manifest', join(f.dir, 'kingmaker-manifest.json')], {
    env: { ...env, ...settings, KINGMAKER_SIGN_IDENTITY: found.certificate.name, KINGMAKER_SIGN_SHA1: found.certificate.sha1 }, show: true }), 'Building the installer stopped.');
  renameSync(join(ROOT, 'dist', `Kingmaker-Installer-${found.tag}.dmg`), f.dmg);

  const uploads = readdirSync(f.dir).filter((n) => /^(Kingmaker-.+\.(part\d+|dmg)|kingmaker-manifest\.json(\.sig)?|SHA256SUMS)$/.test(n)).map((n) => join(f.dir, n));
  await writeReleaseRecord({ repo: DEFAULT_REPO, tag: found.tag, dir: f.dir, paths: uploads, privatePem: readFileSync(env.KINGMAKER_RELEASE_SIGNING_KEY, 'utf8') });
  const candidate = JSON.parse(must(run(process.execPath, ['scripts/release-candidate-receipt.mjs', 'describe', app]), 'Could not take the app\'s fingerprint.'));
  writeFileSync(f.where, `${JSON.stringify({ app, commit: found.commit }, null, 2)}\n`);
  writeFileSync(f.staging, `${JSON.stringify({ schema: 'ronin.kingmaker.owner-staging/1', tag: found.tag, candidate }, null, 2)}\n`);
  must(ownerRelease('check', app, f, f.staging, env, run), 'The finished release did not pass its own check.');
  rmSync(from, { recursive: true, force: true }); // 5 GB that trying the installer needs

  print(`\n✓ Kingmaker ${found.tag} is built. Nothing is published.`);
  print('Try the installer now, reading the release from this Mac:');
  print(`  KINGMAKER_INSTALLER_ARGS=${JSON.stringify(`--source|${f.dir}`)} ${JSON.stringify(join(ROOT, 'dist', 'Kingmaker Installer.app', 'Contents', 'MacOS', 'Kingmaker Installer'))}`);
  print('Then: node scripts/mac-release.mjs accept');
  return 0;
}

export function accept({ tag = `v${version()}`, ask = askWithButtons, print = console.log, run = shell, verify = verifyCandidateReceipt, f = files(tag) } = {}) {
  if (!existsSync(f.staging)) { print(`✗ ${tag} is not built yet. Run: node scripts/mac-release.mjs build`); return 1; }
  const proof = { ...JSON.parse(readFileSync(f.staging, 'utf8')), schema: 'ronin.kingmaker.production-acceptance/1' };
  rmSync(f.acceptance, { force: true });
  // A yes proves nothing by itself, so the Mac is looked at first: this exact build, installed and open.
  const app = '/Applications/Kingmaker.app';
  let same = false; try { same = verify(app, proof.candidate).ok; } catch { /* not there, or not whole */ }
  if (!same) { print(`✗ The Kingmaker in Applications is not ${tag} as built here. Install it with the line that "build" printed, then try again.`); return 1; }
  if (!run('/usr/bin/pgrep', ['-f', `^${app}/Contents/MacOS/Kingmaker`]).ok) { print('✗ Kingmaker is not open. Open it, try it, and leave it open.'); return 1; }
  for (const [name, question] of QUESTIONS) {
    if (!ask(question, 'Yes, it did', 'No')) { print(`✗ Stopped: "${question}" was not a yes. Nothing was accepted.`); return 1; }
    proof[name] = true;
  }
  writeFileSync(f.acceptance, `${JSON.stringify(proof, null, 2)}\n`);
  print(`✓ ${tag} is accepted. To put it out: node scripts/mac-release.mjs publish`);
  return 0;
}

export function publish({ env = process.env, run = shell, tag = `v${version()}`, ask = askWithButtons, print = console.log } = {}) {
  const f = files(tag);
  if (!existsSync(f.acceptance)) { print('✗ Try the installer and run "accept" first.'); return 1; }
  const { app, commit } = JSON.parse(readFileSync(f.where, 'utf8'));
  must(ownerRelease('check', app, f, f.acceptance, env, run), 'The release did not pass its check, so nothing was published.');
  if (!ask(`Publish Kingmaker ${tag} to everyone?`, 'Publish', 'Not now')) { print('Not published.'); return 1; }
  const there = run('gh', ['api', `repos/${DEFAULT_REPO}/git/ref/tags/${tag}`, '--jq', '.object.sha']);
  if (!there.ok) must(run('gh', ['api', '-X', 'POST', `repos/${DEFAULT_REPO}/git/refs`, '-f', `ref=refs/tags/${tag}`, '-f', `sha=${commit}`]), `Could not tag ${tag} on GitHub.`);
  must(ownerRelease('publish', app, f, f.acceptance, { ...env, KINGMAKER_CONFIRM_PUBLISH: tag }, run), 'Publishing stopped. An unfinished upload stays a draft on GitHub.');
  return reach({ env, run, tag, print });
}

/** The release notes as Kingmaker reads them out: the first lines, without the marks. */
export const spoken = (markdown) => String(markdown).split('\n').map((l) => l.trim()).filter((l) => l.startsWith('- ')).map((l) => l.slice(2).replace(/[*`_]/g, '')).slice(0, 3).join(' ');

/** Put a published release on the update server. Every installed Kingmaker looks there when it starts or the Mac wakes. */
export function reach({ env = process.env, run = shell, tag = `v${version()}`, print = console.log, f = files(tag) } = {}) {
  const again = 'Kingmaker is on GitHub, but installed copies do not see it yet. Run: node scripts/mac-release.mjs reach';
  if (!existsSync(join(f.dir, 'kingmaker-manifest.json.sig'))) { print(`✗ There is no signed ${tag} here. Run "build" first.`); return 1; }
  const live = run('gh', ['api', `repos/${DEFAULT_REPO}/releases/latest`, '--jq', '.tag_name']);
  if (!live.ok || live.out !== tag) { print(`✗ ${tag} is not the published release on GitHub yet, so it does not go to installed copies.`); return 1; }
  const cf = cloudflare(env);
  writeFileSync(join(f.dir, 'NOTES.txt'), `${spoken(readFileSync(f.notes, 'utf8'))}\n`);
  print('· sending it to the update server, for every installed copy');
  must(run('/bin/bash', ['scripts/publish-update.sh', f.dir], { env: cf.env, show: true }), again);
  const back = cf.get('latest.json', run);
  let served = null; try { served = JSON.parse(back.out).tag; } catch { /* said below */ }
  if (served !== tag) throw new Error(again);
  print(`✓ Kingmaker ${tag} is out. Installed copies take it the next time they start or their Mac wakes.`);
  return 0;
}

async function main([mode, ...rest]) {
  const from = rest.indexOf('--from-app');
  if (mode === 'check') {
    const { problems, found } = look();
    for (const p of problems) console.log(`✗ ${p}`);
    console.log(problems.length ? `${problems.length} thing${problems.length === 1 ? '' : 's'} to fix before Kingmaker ${found.tag} can be built.` : `✓ Everything Kingmaker ${found.tag} needs is here. Next: node scripts/mac-release.mjs build`);
    return problems.length ? 1 : 0;
  }
  if (mode === 'build') return build({ app: from >= 0 ? rest[from + 1] : null });
  if (mode === 'accept') return accept();
  if (mode === 'publish') return publish();
  if (mode === 'reach') return reach();
  console.error('usage: node scripts/mac-release.mjs check | build [--from-app <Kingmaker.app>] | accept | publish | reach');
  return 2;
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2)).then((code) => process.exit(code), (error) => { console.error(`✗ ${error.message}`); process.exit(1); });
