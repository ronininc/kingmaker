#!/usr/bin/env node
// Make a Kingmaker release on the owner's Mac, start to finish. docs/OWNER-MAC-RELEASE.md says how to use it.
//
//   node scripts/mac-release.mjs check     look at everything a release needs and list what is missing; changes nothing
//   node scripts/mac-release.mjs build     build, sign, notarize and pack the release; uploads nothing but Apple's scan
//   node scripts/mac-release.mjs accept    after trying the installer: answer four questions, with buttons
//   node scripts/mac-release.mjs publish   after a button to confirm: tag it, put it on GitHub and on the update server
//   node scripts/mac-release.mjs reach     only the update server, if that part of publish was cut off
//
// Settings, from the environment:
//   KINGMAKER_ENGINE_SRC            the engine's source checkout (the one that already has the voice and agent runtimes)
//   KINGMAKER_NOTARY_PROFILE        the saved Apple notarization login (xcrun notarytool store-credentials)
//   KINGMAKER_RELEASE_SIGNING_KEY   path of the offline release key; its text is never printed
//   KINGMAKER_ENROLL_URL, _CODE     update enrollment. Without them it is taken from the last published installer.
//   WRANGLER                        the Cloudflare command, default: npx --yes wrangler --profile ronin-personal
//   KINGMAKER_INSTALLED_APP         default /Applications/Kingmaker.app, then ~/Applications/Kingmaker.app
//
// "build --from-app <Kingmaker.app>" starts at the signing step, with an app this script built earlier.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statfsSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readPins } from '../lib/release-identity.mjs';
import { DEFAULT_REPO } from '../lib/release-manifest.mjs';
import { RELEASE_PUBLIC_KEY_PEM } from '../lib/release-pubkey.mjs';
import { compareTags } from './owner-mac-release.mjs';
import { INSTALL_IDENTITY, signCommands, signPlan } from './mac-sign-plan.mjs';
import { isReleaseKey, writeReleaseRecord } from './release-record.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const FREE_GB = 30;
/** The update server takes files of at most 315 MB, so a release is cut to fit it. Installed copies read only that server. */
const PART_BYTES = 300_000_000;
const UPDATE_BUCKET = 'kingmaker-releases';
/** The Cloudflare command and its settings. A stray API token would win over the saved sign-in, so it is left out. */
export function cloudflare(env = process.env) {
  const { CLOUDFLARE_API_TOKEN: _drop, ...rest } = env;
  const command = String(env.WRANGLER ?? '').trim() || 'npx --yes wrangler --profile ronin-personal';
  return { command, env: { ...rest, WRANGLER: command }, get: (key, run) => { const [cmd, ...args] = command.split(/\s+/); return run(cmd, [...args, 'r2', 'object', 'get', `${UPDATE_BUCKET}/${key}`, '--pipe', '--remote'], { env: rest }); } };
}
/** The public authority keys every installed Kingmaker already trusts. A build with others would break that trust. */
export const AUTHORITY_SHA256 = '516f86bc7e4c36b9f99de264bf3d22e1c2828125e0238bcf2eec7578472801b9';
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

/** Pinned Developer ID certificates that are in this Mac's keychain, from `security find-identity -v`. */
export function usableCertificates(listing, pins) {
  const wanted = new Map(pins.filter((p) => String(p.name).startsWith(DEV_ID)).map((p) => [p.sha1.toUpperCase(), p.name]));
  return [...String(listing).matchAll(/^\s*\d+\)\s+([0-9A-Fa-f]{40})\s+"([^"]*)"/gm)]
    .map((m) => ({ sha1: m[1].toUpperCase(), name: m[2] })).filter((c) => wanted.has(c.sha1));
}

const inside = (parent, child) => { const p = relative(parent, child); return p === '' || (!p.startsWith('..') && !p.startsWith('/')); };
const sha256 = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');
const version = () => JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version;

/** Everything a release needs, looked at and not changed: { problems, notes: [plain sentences], found }. */
export function look({ env = process.env, run = shell, platform = process.platform, root = ROOT, tag = `v${version()}`, home = homedir(), freeGb = null, uid = process.getuid?.(), releaseKey = RELEASE_PUBLIC_KEY_PEM, authority = AUTHORITY_SHA256 } = {}) {
  const problems = [], notes = [], found = { tag };
  const need = (ok, text) => { if (!ok) problems.push(text); return ok; };
  if (!need(platform === 'darwin', 'This has to run on a Mac: Apple only signs and notarizes there.')) return { problems, notes, found };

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
  const profile = String(env.KINGMAKER_NOTARY_PROFILE ?? '').trim();
  if (need(profile, 'KINGMAKER_NOTARY_PROFILE is not set: the name you gave Apple\'s notarization login.')) {
    need(run('/usr/bin/xcrun', ['notarytool', 'history', '--keychain-profile', profile]).ok, `Apple did not accept the saved notarization login "${profile}". Save it again with: xcrun notarytool store-credentials ${JSON.stringify(profile)}`);
  }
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

  // The engine.
  const engine = String(env.KINGMAKER_ENGINE_SRC ?? '').trim() ? resolve(env.KINGMAKER_ENGINE_SRC) : null;
  if (need(engine && existsSync(join(engine, 'scripts', 'solomon-package-ghost.mjs')), 'KINGMAKER_ENGINE_SRC does not point at the engine\'s source folder.')) {
    found.engine = engine;
    found.engineCommit = run('git', ['rev-parse', 'HEAD'], { cwd: engine }).out;
    need(run('git', ['diff', '--quiet', 'HEAD'], { cwd: engine }).ok, 'The engine\'s source folder has changes that are not committed.');
    if (need(existsSync(join(engine, 'desktop', 'public-authority-bootstrap.mjs')), 'The engine\'s source is too old to build a release. Update it to the latest main.')) {
      const plan = run(process.execPath, ['scripts/solomon-package-ghost.mjs', '--dry-run'], { cwd: engine, env: engineEnv(env, root) });
      const said = /^FAIL_CLOSED: (.+)$/m.exec(`${plan.err}\n${plan.out}`)?.[1];
      need(plan.ok, `The engine cannot be built yet: ${said ?? (plan.err.split('\n').at(-1) || 'its check failed')}`);
    }
  }

  if (!String(env.SOLOMON_PARAKEET_V3_MODEL_DIR ?? '').trim() || !String(env.SOLOMON_PARAKEET_V3_HELPER_DIR ?? '').trim()) {
    notes.push('The Parakeet speech model will not be in this build (SOLOMON_PARAKEET_V3_MODEL_DIR and SOLOMON_PARAKEET_V3_HELPER_DIR are not both set). Kingmaker will listen with Whisper.');
  }

  // What the last release leaves to the next one.
  found.installed = [env.KINGMAKER_INSTALLED_APP, '/Applications/Kingmaker.app', join(home, 'Applications', 'Kingmaker.app')].filter(Boolean).find((p) => existsSync(join(p, AUTHORITY_FILE))) ?? null;
  if (need(found.installed, 'No installed Kingmaker was found to take its public trust keys from. Install the current release, or set KINGMAKER_INSTALLED_APP.')) {
    need(sha256(join(found.installed, AUTHORITY_FILE)) === authority, 'The installed Kingmaker carries different public trust keys from the released ones, so they cannot be used.');
  }

  const free = freeGb ?? (() => { const s = statfsSync(root); return (s.bavail * s.bsize) / 1e9; })();
  need(free >= FREE_GB, `Only ${free.toFixed(0)} GB is free; a build needs about ${FREE_GB} GB.`);
  return { problems, notes, found };
}

/** The engine build's settings: every runtime required, and a plain local signature (the real one comes after). */
export function engineEnv(env, root = ROOT, installed = null) {
  return {
    ...env, SOL_GHOST_SOURCE: root, SOLOMON_REQUIRE_FULL_RUNTIME: '1', SOLOMON_RELEASE_SIGNING: 'local-unsigned', SOLOMON_SIGNING_IDENTITY: 'adhoc',
    ...(installed ? { SOLOMON_PUBLIC_AUTHORITY_BOOTSTRAP: join(installed, AUTHORITY_FILE), SOLOMON_PUBLIC_AUTHORITY_BOOTSTRAP_SHA256: AUTHORITY_SHA256 } : {}),
  };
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

export async function build({ env = process.env, run = shell, print = console.log, app: given = null } = {}) {
  const { problems, notes, found } = look({ env, run });
  for (const n of notes) print(`! ${n}`);
  if (problems.length) { for (const p of problems) print(`✗ ${p}`); return 1; }
  const f = files(found.tag);
  if (!existsSync(f.notes)) { print(`✗ There are no release notes at ${relative(ROOT, f.notes)}.`); return 1; }
  if (existsSync(f.dir)) { print(`✗ ${relative(ROOT, f.dir)} already exists. Move it away to build ${found.tag} again.`); return 1; }
  const settings = enrollment(env, found.previous, readPins(), run);

  let app = given && resolve(given);
  if (!app) {
    print('· building the engine and the app (this is the long part)');
    for (const dir of ['', 'server', 'app']) must(run('npm', ['ci', '--no-audit', '--no-fund'], { cwd: join(found.engine, dir), show: true }), `npm ci failed in the engine's ${dir || 'main'} folder.`);
    if (!existsSync(join(found.engine, 'node_modules', 'electron', 'dist', 'Electron.app'))) must(run(process.execPath, ['node_modules/electron/install.js'], { cwd: found.engine, show: true }), 'Electron did not download.');
    must(run('npm', ['run', 'package:ghost'], { cwd: found.engine, env: engineEnv(env, ROOT, found.installed), show: true }), 'The engine build stopped.');
    app = join(found.engine, 'desktop', 'dist-ghost', 'Kingmaker.app');
  }
  if (sha256(join(app, AUTHORITY_FILE)) !== AUTHORITY_SHA256) throw new Error('The built app does not carry the released public trust keys.');
  if (!existsSync(join(app, ...INSTALL_IDENTITY.split('/')))) must(run('/bin/sh', ['scripts/build-install-identity.sh', app], { show: true }), 'The install identity helper did not build.');
  signApp(app, { certificate: found.certificate, run, print });

  print('· notarizing, packing and signing the release');
  must(run(process.execPath, ['scripts/release-parts.mjs', '--app', app, '--tag', found.tag, '--part-size', String(PART_BYTES), '--notarize', '--sign-key', env.KINGMAKER_RELEASE_SIGNING_KEY,
    '--tree-repo', DEFAULT_REPO, '--tree-commit', found.commit], { env, show: true }), 'Packing the release stopped.');
  must(run('/bin/sh', ['scripts/build-installer.sh', '--manifest', join(f.dir, 'kingmaker-manifest.json')], {
    env: { ...env, ...settings, KINGMAKER_SIGN_IDENTITY: found.certificate.name, KINGMAKER_SIGN_SHA1: found.certificate.sha1 }, show: true }), 'Building the installer stopped.');
  renameSync(join(ROOT, 'dist', `Kingmaker-Installer-${found.tag}.dmg`), f.dmg);

  const uploads = readdirSync(f.dir).filter((n) => /^(Kingmaker-.+\.(part\d+|dmg)|kingmaker-manifest\.json(\.sig)?|SHA256SUMS)$/.test(n)).map((n) => join(f.dir, n));
  await writeReleaseRecord({ repo: DEFAULT_REPO, tag: found.tag, dir: f.dir, paths: uploads, privatePem: readFileSync(env.KINGMAKER_RELEASE_SIGNING_KEY, 'utf8') });
  const candidate = JSON.parse(must(run(process.execPath, ['scripts/release-candidate-receipt.mjs', 'describe', app]), 'Could not take the app\'s fingerprint.'));
  writeFileSync(f.where, `${JSON.stringify({ app, commit: found.commit, engineCommit: found.engineCommit }, null, 2)}\n`);
  writeFileSync(f.staging, `${JSON.stringify({ schema: 'ronin.kingmaker.owner-staging/1', tag: found.tag, candidate }, null, 2)}\n`);
  must(ownerRelease('check', app, f, f.staging, env, run), 'The finished release did not pass its own check.');

  print(`\n✓ Kingmaker ${found.tag} is built. Nothing is published.`);
  print('Try the installer now, reading the release from this Mac:');
  print(`  KINGMAKER_INSTALLER_ARGS=${JSON.stringify(`--source|${f.dir}`)} ${JSON.stringify(join(ROOT, 'dist', 'Kingmaker Installer.app', 'Contents', 'MacOS', 'Kingmaker Installer'))}`);
  print('Then: node scripts/mac-release.mjs accept');
  return 0;
}

export function accept({ tag = `v${version()}`, ask = askWithButtons, print = console.log } = {}) {
  const f = files(tag);
  if (!existsSync(f.staging)) { print(`✗ ${tag} is not built yet. Run: node scripts/mac-release.mjs build`); return 1; }
  const proof = { ...JSON.parse(readFileSync(f.staging, 'utf8')), schema: 'ronin.kingmaker.production-acceptance/1' };
  rmSync(f.acceptance, { force: true });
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
    const { problems, notes, found } = look();
    for (const p of problems) console.log(`✗ ${p}`);
    for (const n of notes) console.log(`! ${n}`);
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
