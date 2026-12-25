#!/usr/bin/env node
// Make a Kingmaker release on the owner's Mac, start to finish. docs/OWNER-MAC-RELEASE.md says how to use it.
//
//   node scripts/mac-release.mjs check     look at everything a release needs and list what is missing; changes nothing
//   node scripts/mac-release.mjs build     put it together, sign, notarize and pack it; uploads nothing but Apple's scan
//   node scripts/mac-release.mjs try       open the new installer, with the release read from this Mac
//   node scripts/mac-release.mjs accept    after trying the installer: answer four questions, with buttons
//   node scripts/mac-release.mjs publish   after a button to confirm: tag it, put it on GitHub and on the update server
//   node scripts/mac-release.mjs reach     only the update server, if that part of publish was cut off
//
// A release starts from the last published Kingmaker. Its engine, voice, browser and knowledge parts (about 5 GB) stay
// as they are; Kingmaker's own code, the menu bar app and the icons come from this checkout. The published one is a copy of
// the Kingmaker in Applications, if that is exactly it, or else a download.
//
// A build that stopped is started again with "build": it carries on from the download, the signed app or the finished parts.
//
// Settings, from the environment:
//   KINGMAKER_NOTARY_PROFILE        the saved Apple notarization login (xcrun notarytool store-credentials), default ronin-notary
//   KINGMAKER_RELEASE_SIGNING_KEY   path of the offline release key; its text is never printed
//   KINGMAKER_ENROLL_URL, _CODE     update enrollment. Without them it is taken from the last published installer.
//   WRANGLER                        the Cloudflare command, default: npx --yes wrangler --profile ronin-personal
//
// "build --from-app <Kingmaker.app>" starts at the signing step, with an app from the engine's own packager: for when the
// engine itself has to change.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, existsSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, readSync, readdirSync, realpathSync, renameSync, rmSync, statSync, statfsSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readPins } from '../lib/release-identity.mjs';
import { DEFAULT_REPO } from '../lib/release-manifest.mjs';
import { RELEASE_PUBLIC_KEY_PEM } from '../lib/release-pubkey.mjs';
import { verifyManifestBytes } from '../lib/release-signing.mjs';
import { installedRelease } from '../lib/update.mjs';
import { buildPayload } from './build-payload.mjs';
import { validateProductionCapabilityClosure } from './capability-closure.mjs';
import { compareTags } from './owner-mac-release.mjs';
import { INSTALL_IDENTITY, signCommands, signPlan } from './mac-sign-plan.mjs';
import { verifyCandidateReceipt } from './release-candidate-receipt.mjs';
import { verifyStagedRelease } from './release-gate.mjs';
import { isReleaseKey, writeReleaseRecord } from './release-record.mjs';
import { validateEngineRuntimeClosure } from './runtime-closure.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const INSTALLED = '/Applications/Kingmaker.app';
const LIST = 'kingmaker-manifest.json';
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
const json = (file) => { try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return null; } };
/** What a file or a folder holds, in GB. */
const holds = (path) => {
  let st; try { st = lstatSync(path); } catch { return 0; }
  return st.isDirectory() ? readdirSync(path).reduce((n, name) => n + holds(join(path, name)), 0) : st.size / 1e9;
};

/**
 * What must be free for the rest of a release, and what is, in GB. `list` is a signed list: the sizes of the published
 * release, or of the finished one.
 * No step holds more than one packed and one unpacked Kingmaker at a time: signing and Apple's zip, both checks of the
 * parts, and the new app next to the installed one while its installer is tried. The installer keeps 2 GB free for itself,
 * small files take 0.3, and the Mac may use up 1 GB before it comes to that: 3.3 to `spare`. A later look leaves out what is
 * over by then, or it would stop a release that began with just enough. On a Mac without Kingmaker (`first`) the fullest
 * moment is another one: the new app is in Applications, and publishing unpacks the parts once more.
 * What this release already has in dist counts as there.
 */
function room({ list, tag, root = ROOT, freeGb = null, first = false, spare = 3.3 }) {
  const packed = list.parts.reduce((n, p) => n + p.size, 0) / 1e9, unpacked = list.app.unpackedBytes / 1e9, dist = (...p) => holds(join(root, 'dist', ...p));
  const most = packed + (first ? 2 * unpacked - 1 : unpacked) + spare; // - 1: the installer is over then, and of its 2 GB 1 is enough
  // The new app is a clone of the published one until it is signed, so before that it takes nothing, and later only the bigger of
  // the two counts. Made from the Kingmaker in Applications, it goes on sharing all but its programs and Kingmaker's own files with it.
  const signed = json(files(tag, root).signed), app = join(root, 'dist', 'app', 'Kingmaker.app');
  const written = () => signPlan(app).filter((p) => p.kind !== 'bundle').reduce((n, p) => n + holds(p.path), holds(join(app, 'Contents', 'Resources', 'sol-ghost')) + holds(`${app}.notarize.zip`));
  const made = !signed || !existsSync(app) ? 0 : signed.copied ? written() : dist('app');
  const here = Math.max(dist('from'), made) + dist('release', tag) + dist('payload'), disk = () => { const s = statfsSync(root); return (s.bavail * s.bsize) / 1e9; };
  return { needs: most - here, free: typeof freeGb === 'function' ? freeGb() : freeGb ?? disk() };
}
const tooFull = ({ needs, free }) => (free < needs ? `Only ${Math.floor(free)} GB is free and this release needs ${Math.ceil(needs)} GB, so make room first: node scripts/make-room.mjs` : null);

/** Everything a release needs, looked at and not changed: { problems: [plain sentences], found }. */
export function look({ env = process.env, run = shell, platform = process.platform, root = ROOT, tag = `v${version()}`, freeGb = null, installed = INSTALLED, uid = process.getuid?.(), releaseKey = RELEASE_PUBLIC_KEY_PEM } = {}) {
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
    const dir = mkdtempSync(join(tmpdir(), 'kingmaker-list-'));
    try { found.list = publishedList({ tag: latest.out, dir, run, publicPem: releaseKey }); } catch (error) { problems.push(error.message); } finally { rmSync(dir, { recursive: true, force: true }); }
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

  found.first = !existsSync(installed);
  if (found.list) { found.room = room({ list: found.list, tag, root, freeGb, first: found.first }); need(!tooFull(found.room), tooFull(found.room)); }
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

/** Is this app there, whole, and signed by Ronin? */
const byRonin = (app, { run, pins }) => existsSync(app) && run('/usr/bin/codesign', ['--verify', '--deep', '--strict', `-R=${publishedBy(pins)}`, app]).ok;
/** The list of files in a release, when Ronin signed exactly these bytes. Otherwise null. */
const signedList = (file, publicPem) => { try { const bytes = readFileSync(file); return verifyManifestBytes(bytes, readFileSync(`${file}.sig`, 'utf8').trim(), publicPem) ? JSON.parse(bytes) : null; } catch { return null; } };
/** The same, fetched from GitHub into `dir`. */
function publishedList({ tag, dir, run, publicPem }) {
  must(run('gh', ['release', 'download', tag, '--repo', DEFAULT_REPO, '--dir', dir, '--clobber', '--pattern', LIST, '--pattern', `${LIST}.sig`]), `Could not get the list of files in ${tag}.`);
  const list = signedList(join(dir, LIST), publicPem);
  if (list?.tag !== tag) throw new Error(`The list of files in ${tag} is not signed by Ronin.`);
  return list;
}

/** The last published app, exactly as Ronin signed it. It stays in dist/from until the new one is signed, so a second try
 *  does not download it again, and a cut-off download carries on where it stopped. */
export function publishedApp({ tag, run = shell, print = console.log, dir = join(ROOT, 'dist', 'from', tag), pins = readPins(), publicPem = RELEASE_PUBLIC_KEY_PEM } = {}) {
  const app = join(dir, 'Kingmaker.app'), whole = () => byRonin(app, { run, pins });
  // Once the app is out of its parts they go, also when the last try was stopped right there.
  const unpacked = () => { for (const n of readdirSync(dir)) if (/\.part\d+$/.test(n)) rmSync(join(dir, n)); return app; };
  if (whole()) return unpacked();
  rmSync(app, { recursive: true, force: true }); mkdirSync(dir, { recursive: true });
  const m = publishedList({ tag, dir, run, publicPem });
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
  return unpacked();
}

/** Is this app, file for file, the published one? It has to carry Ronin's seal, and the installer's receipt has to fit: the
 *  five files that fix all the others, every one of Kingmaker's own files, and the signed list the installer worked from,
 *  which has to name the same archive as `list`. It only reads. */
export function isPublished(app, { list, run = shell, pins = readPins(), home = homedir(), publicPem = RELEASE_PUBLIC_KEY_PEM }) {
  const was = installedRelease({ appRoot: app, dataDir: join(home, 'Library', 'Application Support', 'sol-ghost'), publicKeyPem: publicPem, verifyInstalledImpl: () => byRonin(app, { run, pins }) });
  return was?.tag === list.tag && was.app.sha256 === list.app.sha256;
}

/** This checkout's Kingmaker on the published app's engine. Unsigned: signApp comes next. With `proven`, that is asked about
 *  the copy before anything in it is changed: a no removes the copy and gives null. */
export function assembleApp({ from, out = join(ROOT, 'dist', 'app', 'Kingmaker.app'), run = shell, root = ROOT, payload = buildPayload, closures = [validateEngineRuntimeClosure, validateProductionCapabilityClosure], proven = null } = {}) {
  const contents = join(out, 'Contents'), resources = join(contents, 'Resources'), layout = JSON.parse(readFileSync(join(root, 'app', 'bundle.json'), 'utf8'));
  rmSync(out, { recursive: true, force: true }); mkdirSync(dirname(out), { recursive: true });
  // A clone takes no space until something in it changes. Only Apple's own disk format can do it.
  let copy = run('/bin/cp', ['-cRp', from, out]);
  if (!copy.ok) { rmSync(out, { recursive: true, force: true }); copy = run('/usr/bin/ditto', [from, out]); }
  // Only a real folder will do: a link is copied as a link, and then every change below would go into the app it leads to.
  const good = copy.ok && lstatSync(out, { throwIfNoEntry: false })?.isDirectory() && (!proven || proven(out));
  if (!good) { rmSync(out, { recursive: true, force: true }); if (proven) return null; must({ ...copy, ok: false }, 'Could not copy the published app.'); }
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

const files = (tag, root = ROOT) => {
  const dist = join(root, 'dist'), dir = join(dist, 'release', tag);
  return {
    dir, list: join(dir, LIST), receipt: join(dir, '.receipt.json'), dmg: join(dir, `Kingmaker-Installer-${tag}.dmg`), notes: join(root, 'docs', 'releases', `${tag.slice(1)}-notes.md`),
    signed: join(dist, `${tag}-signed.json`), staging: join(dist, `${tag}-staging.json`), acceptance: join(dist, `${tag}-acceptance.json`),
  };
};
/** The last check, and the upload. The app is taken out of the finished parts, so no other copy of it has to be here. */
const ownerRelease = (mode, f, proof, env, run) => run(process.execPath, ['scripts/owner-mac-release.mjs', mode, f.dir, 'parts', 'none', f.notes, proof], { env, show: true });

/** Did an earlier try get as far as the finished parts of this very source? They go through the same gate as new ones,
 *  held against the receipt that was made of the app before it was packed. `alone` first removes what else there is of
 *  their size: the gate unpacks them. */
async function partsFinished({ f, tag, commit, publicPem, gate, print, alone }) {
  const manifest = signedList(f.list, publicPem), receipt = json(f.receipt), stageDir = join(f.dir, '.gate-stage');
  if (!receipt || !existsSync(join(f.dir, 'SHA256SUMS')) || manifest?.tag !== tag || manifest.issuance?.tree?.commit !== commit) return false;
  print('· the parts are here from last time; checking them');
  alone(); rmSync(stageDir, { recursive: true, force: true });
  const { ok, problems } = await gate({ manifest, partsDir: f.dir, stageDir, expectedAppTreeSha256: receipt.appTreeSha256, requireIssuance: true });
  for (const p of problems) print(`! ${p}`);
  return ok;
}

/** From the published app to a finished release. Two rules keep it small and make it safe to stop: each big thing goes as soon
 *  as the next one is finished and written down, and a later try takes up only what it has checked again. */
export async function build({ print = console.log, app: given = null, assemble = assembleApp, authority = AUTHORITY_SHA256, gate = verifyStagedRelease, wait = (ms) => new Promise((done) => setTimeout(done, ms)), ...mac } = {}) {
  const { env: settings = process.env, run = shell, root = ROOT, releaseKey = RELEASE_PUBLIC_KEY_PEM, installed = INSTALLED, home = homedir() } = mac;
  const { problems, found } = look(mac), { tag, commit, previous } = found, env = { ...settings, KINGMAKER_NOTARY_PROFILE: found.profile };
  if (problems.length) { for (const p of problems) print(`✗ ${p}`); return 1; }
  const f = files(tag, root), pins = readPins(), from = join(root, 'dist', 'from'), own = join(root, 'dist', 'app', 'Kingmaker.app');
  // Never what holds the app that was given. And macOS guards apps: when it keeps one from this script, the Finder can still remove it.
  const clear = (...paths) => {
    for (const p of paths.filter((x) => !given || !inside(x, resolve(given)))) {
      try { rmSync(p, { recursive: true, force: true }); } catch (error) { throw new Error(`macOS did not let this script remove ${relative(root, p)} (${error.code}). Put it in the Trash, empty the Trash, and run "build" again: it carries on from there.`); }
    }
  };
  if (!existsSync(f.notes)) { print(`✗ There are no release notes at ${relative(root, f.notes)}.`); return 1; }
  if (existsSync(f.dir) && existsSync(f.staging)) { print(`✗ Kingmaker ${tag} is already built. Next: node scripts/mac-release.mjs try. To build it again, move ${relative(root, f.dir)} away first.`); return 1; }
  clear(f.staging, f.acceptance); // of an older build
  const enrolled = enrollment(env, previous, pins, run);

  if (!given && await partsFinished({ f, tag, commit, publicPem: releaseKey, gate, print, alone: () => clear(dirname(own), from) })) print('· they are finished; carrying on from there');
  else {
    const app = given ? resolve(given) : own, made = json(f.signed);
    clear(f.dir, `${own}.notarize.zip`);
    if (!given && made?.commit === commit && byRonin(own, { run, pins })) print(`· Kingmaker ${tag} is put together and signed from last time; carrying on from there`);
    else {
      let copied = false;
      if (!given) {
        clear(dirname(own), f.signed);
        const together = () => print(`· putting Kingmaker ${tag} together`);
        if (existsSync(installed)) {
          print(`· looking at the Kingmaker in Applications: if it is exactly the published ${previous}, nothing has to be downloaded`);
          // The copy is what gets proven, so nothing can change it afterwards. And macOS has to let it be changed here, which opening a file in it shows.
          const mayChange = (copy) => run('/bin/sh', ['-c', ': >> "$1"', 'sh', join(copy, 'Contents', 'Info.plist')]).ok;
          const proven = (copy) => { const yes = isPublished(copy, { list: found.list, run, pins, home, publicPem: releaseKey }) && mayChange(copy); if (yes) together(); return yes; };
          copied = Boolean(assemble({ from: installed, out: own, run, root, proven }));
        }
        if (!copied) {
          print(`· getting the published ${previous}, about 3 GB (this can take a while)`);
          const published = publishedApp({ tag: previous, run, print, dir: join(from, previous), pins, publicPem: releaseKey });
          together();
          assemble({ from: published, out: own, run, root });
        }
      }
      if (sha256(join(app, AUTHORITY_FILE)) !== authority) throw new Error('The built app does not carry the released public trust keys.');
      if (!existsSync(join(app, ...INSTALL_IDENTITY.split('/')))) must(run('/bin/sh', ['scripts/build-install-identity.sh', app], { show: true }), 'The install identity helper did not build.');
      signApp(app, { certificate: found.certificate, run, print });
      if (app === own) writeFileSync(f.signed, `${JSON.stringify({ commit, copied })}\n`);
    }
    clear(from); // about 3 GB: the signed app no longer shares its programs with it
    // Apple's check takes the longest, so look before it at all that still comes. A disk gives room back a little after something was removed.
    const again = () => tooFull(room({ ...mac, list: found.list, tag, first: found.first, spare: 2.3 }));
    let full = again(); for (let i = 0; full && i < 10; i += 1) { await wait(2000); full = again(); }
    if (full) { print(`✗ ${full}`); return 1; }

    print('· notarizing, packing and signing the release');
    must(run(process.execPath, ['scripts/release-parts.mjs', '--app', app, '--tag', tag, '--part-size', String(PART_BYTES), '--notarize', '--sign-key', env.KINGMAKER_RELEASE_SIGNING_KEY,
      '--tree-repo', DEFAULT_REPO, '--tree-commit', commit, '--receipt', f.receipt, ...(app === own ? ['--give-back'] : [])], { env: { ...env, GH_TOKEN: env.GH_TOKEN || run('gh', ['auth', 'token']).out }, show: true }), 'Packing the release stopped.');
  }
  clear(dirname(own), from); // from here on the parts are the release

  must(run('/bin/sh', ['scripts/build-installer.sh', '--manifest', f.list], {
    env: { ...env, ...enrolled, KINGMAKER_SIGN_IDENTITY: found.certificate.name, KINGMAKER_SIGN_SHA1: found.certificate.sha1 }, show: true }), 'Building the installer stopped.');
  renameSync(join(root, 'dist', `Kingmaker-Installer-${tag}.dmg`), f.dmg);

  const uploads = readdirSync(f.dir).filter((n) => /^(Kingmaker-.+\.(part\d+|dmg)|kingmaker-manifest\.json(\.sig)?|SHA256SUMS)$/.test(n)).map((n) => join(f.dir, n));
  await writeReleaseRecord({ repo: DEFAULT_REPO, tag, dir: f.dir, paths: uploads, privatePem: readFileSync(env.KINGMAKER_RELEASE_SIGNING_KEY, 'utf8') });
  const unchecked = `${f.staging}.unchecked`; // "accept" only knows a release that passed its last check
  writeFileSync(unchecked, `${JSON.stringify({ schema: 'ronin.kingmaker.owner-staging/1', tag, candidate: json(f.receipt) }, null, 2)}\n`);
  must(ownerRelease('check', f, unchecked, env, run), 'The finished release did not pass its own check.');
  renameSync(unchecked, f.staging);

  print(`\n✓ Kingmaker ${tag} is built. Nothing is published.`);
  print('Try it now: node scripts/mac-release.mjs try');
  print('Then: node scripts/mac-release.mjs accept');
  return 0;
}

/** Open the new installer. The parts are laid in its own download folder first: as clones they take no room there, and the
 *  installer asks for 3 GB less, because it would count them a second time otherwise. It checks every one of them again. */
export function tryOut({ env = process.env, run = shell, tag = `v${version()}`, root = ROOT, home = homedir(), print = console.log } = {}) {
  const f = files(tag, root), list = json(f.list), folder = join(home, 'Library', 'Caches', 'Kingmaker Installer', tag, 'parts');
  if (!list || !existsSync(f.staging)) { print(`✗ ${tag} is not built yet. Run: node scripts/mac-release.mjs build`); return 1; }
  rmSync(folder, { recursive: true, force: true }); mkdirSync(folder, { recursive: true });
  for (const p of list.parts) if (run('/bin/cp', ['-c', join(f.dir, p.name), join(folder, p.name)]).ok) writeFileSync(join(folder, `${p.name}.ok`), `${p.sha256}\n`);
  print('The installer opens now. Install Kingmaker, talk to it, pair a phone, quit it and open it again.');
  print('Then: node scripts/mac-release.mjs accept');
  must(run(join(root, 'dist', 'Kingmaker Installer.app', 'Contents', 'MacOS', 'Kingmaker Installer'), [], { env: { ...env, KINGMAKER_INSTALLER_ARGS: `--source|${f.dir}` }, show: true }), 'The installer did not open.');
  return 0;
}

export function accept({ tag = `v${version()}`, ask = askWithButtons, print = console.log, run = shell, verify = verifyCandidateReceipt, f = files(tag) } = {}) {
  if (!existsSync(f.staging)) { print(`✗ ${tag} is not built yet. Run: node scripts/mac-release.mjs build`); return 1; }
  const proof = { ...JSON.parse(readFileSync(f.staging, 'utf8')), schema: 'ronin.kingmaker.production-acceptance/1' };
  rmSync(f.acceptance, { force: true });
  // A yes proves nothing by itself, so the Mac is looked at first: this exact build, installed and open.
  const app = INSTALLED;
  let same = false; try { same = verify(app, proof.candidate).ok; } catch { /* not there, or not whole */ }
  if (!same) { print(`✗ The Kingmaker in Applications is not ${tag} as built here. Install it with: node scripts/mac-release.mjs try`); return 1; }
  if (!run('/usr/bin/pgrep', ['-f', `^${app}/Contents/MacOS/Kingmaker`]).ok) { print('✗ Kingmaker is not open. Open it, try it, and leave it open.'); return 1; }
  for (const [name, question] of QUESTIONS) {
    if (!ask(question, 'Yes, it did', 'No')) { print(`✗ Stopped: "${question}" was not a yes. Nothing was accepted.`); return 1; }
    proof[name] = true;
  }
  writeFileSync(f.acceptance, `${JSON.stringify(proof, null, 2)}\n`);
  print(`✓ ${tag} is accepted. To put it out: node scripts/mac-release.mjs publish`);
  return 0;
}

export function publish({ env = process.env, run = shell, tag = `v${version()}`, root = ROOT, freeGb = null, ask = askWithButtons, print = console.log } = {}) {
  const f = files(tag, root), list = json(f.list);
  if (!list || !existsSync(f.acceptance)) { print('✗ Try the installer and run "accept" first.'); return 1; }
  const full = tooFull(room({ list, tag, root, freeGb, spare: 0.3 })), { commit } = list.issuance.tree; // one unpacked copy: the installer is over
  if (full) { print(`✗ ${full}`); return 1; }
  must(ownerRelease('check', f, f.acceptance, env, run), 'The release did not pass its check, so nothing was published.');
  if (!ask(`Publish Kingmaker ${tag} to everyone?`, 'Publish', 'Not now')) { print('Not published.'); return 1; }
  const there = run('gh', ['api', `repos/${DEFAULT_REPO}/git/ref/tags/${tag}`, '--jq', '.object.sha']);
  if (!there.ok) must(run('gh', ['api', '-X', 'POST', `repos/${DEFAULT_REPO}/git/refs`, '-f', `ref=refs/tags/${tag}`, '-f', `sha=${commit}`]), `Could not tag ${tag} on GitHub.`);
  must(ownerRelease('publish', f, f.acceptance, { ...env, KINGMAKER_CONFIRM_PUBLISH: tag }, run), 'Publishing stopped. An unfinished upload stays a draft on GitHub.');
  return reach({ env, run, tag, print, f });
}

/** The release notes as Kingmaker reads them out: the first lines, without the marks. */
export const spoken = (markdown) => String(markdown).split('\n').map((l) => l.trim()).filter((l) => l.startsWith('- ')).map((l) => l.slice(2).replace(/[*`_]/g, '')).slice(0, 3).join(' ');

/** Put a published release on the update server. Every installed Kingmaker looks there when it starts or the Mac wakes. */
export function reach({ env = process.env, run = shell, tag = `v${version()}`, print = console.log, f = files(tag) } = {}) {
  const again = 'Kingmaker is on GitHub, but installed copies do not see it yet. Run: node scripts/mac-release.mjs reach';
  if (!existsSync(join(f.dir, 'kingmaker-manifest.json.sig'))) { print(`✗ There is no signed ${tag} here. Run "build" first.`); return 1; }
  const live = run('gh', ['api', `repos/${DEFAULT_REPO}/releases/latest`, '--jq', '.tag_name']);
  if (!live.ok || live.out !== tag) { print(`✗ ${tag} is not the published release on GitHub yet, so it does not go to installed copies.`); return 1; }
  const cf = cloudflare(env), parts = readdirSync(f.dir).filter((n) => /\.part\d+$/.test(n));
  if (parts.length) {
    writeFileSync(join(f.dir, 'NOTES.txt'), `${spoken(readFileSync(f.notes, 'utf8'))}\n`);
    print('· sending it to the update server, for every installed copy');
    must(run('/bin/bash', ['scripts/publish-update.sh', f.dir], { env: cf.env, show: true }), again);
  }
  const back = cf.get('latest.json', run);
  let served = null; try { served = JSON.parse(back.out).tag; } catch { /* said below */ }
  if (served !== tag) throw new Error(again);
  for (const n of parts) rmSync(join(f.dir, n)); // 3 GB that are on GitHub and on the update server now
  print(`✓ Kingmaker ${tag} is out. Installed copies take it the next time they start or their Mac wakes.`);
  return 0;
}

async function main([mode, ...rest]) {
  const from = rest.indexOf('--from-app');
  if (mode === 'check') {
    const { problems, found } = look();
    for (const p of problems) console.log(`✗ ${p}`);
    console.log(problems.length ? `${problems.length} thing${problems.length === 1 ? '' : 's'} to fix before Kingmaker ${found.tag} can be built.`
      : `✓ Everything Kingmaker ${found.tag} needs is here. It takes up to ${Math.ceil(found.room.needs)} GB while it is made, and ${Math.floor(found.room.free)} GB is free.\nNext: node scripts/mac-release.mjs build`);
    return problems.length ? 1 : 0;
  }
  if (mode === 'build') return build({ app: from >= 0 ? rest[from + 1] : null });
  if (mode === 'try') return tryOut();
  if (mode === 'accept') return accept();
  if (mode === 'publish') return publish();
  if (mode === 'reach') return reach();
  console.error('usage: node scripts/mac-release.mjs check | build [--from-app <Kingmaker.app>] | try | accept | publish | reach');
  return 2;
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2)).then((code) => process.exit(code), (error) => { console.error(`✗ ${error.message}`); process.exit(1); });
