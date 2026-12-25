// The Mac release script, with a pretend Mac: what gets signed and in which order, what "check" says is missing, and
// that nothing is accepted or listed without a yes and the right key. Real signing and notarizing only happen on a Mac.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, randomBytes } from 'node:crypto';
import { accessSync, appendFileSync, chmodSync, constants, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { INSTALL_IDENTITY_ID, machKind, signCommands, signPlan } from '../scripts/mac-sign-plan.mjs';
import { RECORD_FILE, RECORD_SIG_FILE, isReleaseKey, releaseRecordProblems, writeReleaseRecord } from '../scripts/release-record.mjs';
import { AUTHORITY_SHA256, QUESTIONS, accept, askWithButtons, assembleApp, build, cloudflare, look, publish, publishedApp, reach, signApp, spoken, tryOut, usableCertificates } from '../scripts/mac-release.mjs';
import { signFile } from '../scripts/kingmaker-release-identity.mjs';
import { workflow as lastCheck } from '../scripts/owner-mac-release.mjs';
import { candidateReceipt } from '../scripts/release-candidate-receipt.mjs';
import { treeDiff, treeHash, verifyStagedRelease } from '../scripts/release-gate.mjs';
import { REQUIRED_RUNTIMES, githubAssetPin } from '../scripts/release-parts.mjs';
import { buildManifest } from '../lib/release-manifest.mjs';
import { signManifestBytes } from '../lib/release-signing.mjs';
import { spawnSync } from 'node:child_process';
import { gunzipSync } from 'node:zlib';
import { pinSha1s, readPin, readPins } from '../lib/release-identity.mjs';

const SHA = 'A'.repeat(40);
const scratch = (t) => { const d = mkdtempSync(join(tmpdir(), 'km-mac-release-')); t.after(() => rmSync(d, { recursive: true, force: true })); return d; };
const put = (path, bytes) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, bytes); return path; };
function mach(type) { const b = Buffer.alloc(64); b.writeUInt32LE(0xfeedfacf, 0); b.writeUInt32LE(type, 12); return b; }
function fat(type) { const b = Buffer.alloc(256); b.writeUInt32BE(0xcafebabe, 0); b.writeUInt32BE(1, 4); b.writeUInt32BE(128, 16); mach(type).copy(b, 128); return b; }
const PROGRAM = mach(2), LIBRARY = mach(6), OK = { ok: true, out: '', err: '' };
/** The release key of these tests. Making one is slow, so they share it; the real one is "another key" to them. */
const KEYS = generateKeyPairSync('rsa', { modulusLength: 2048, publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } });

function pretendApp(root) {
  const app = join(root, 'Kingmaker.app'), c = join(app, 'Contents'), fw = join(c, 'Frameworks', 'Electron Framework.framework');
  put(join(c, 'Info.plist'), '<dict><key>CFBundleExecutable</key><string>Kingmaker</string></dict>');
  for (const n of ['Kingmaker', 'KingmakerEngine', 'KingmakerInstallIdentity']) put(join(c, 'MacOS', n), PROGRAM);
  put(join(c, 'Resources', 'voice-runtime', 'tts', 'speak'), fat(2));
  put(join(c, 'Resources', 'voice-runtime', 'lib', 'a.so'), LIBRARY);
  put(join(c, 'Resources', 'readme.txt'), 'words, not code, and long enough to be read as a header');
  put(join(fw, 'Versions', 'A', 'Electron Framework'), LIBRARY);
  put(join(fw, 'Versions', 'A', 'Libraries', 'libffmpeg.dylib'), LIBRARY);
  put(join(fw, 'Versions', 'A', 'Helpers', 'chrome_crashpad_handler'), PROGRAM);
  put(join(fw, 'Versions', 'A', 'Resources', 'Info.plist'), '<dict/>');
  put(join(c, 'Resources', 'voice-runtime', 'Python.framework', 'Versions', '3.12', 'Python'), LIBRARY);
  symlinkSync('A', join(fw, 'Versions', 'Current'));
  symlinkSync('Versions/Current/Electron Framework', join(fw, 'Electron Framework'));
  return app;
}

test('Mac code is told apart from everything else by its bytes', (t) => {
  const d = scratch(t);
  assert.equal(machKind(put(join(d, 'p'), PROGRAM)), 'program');
  assert.equal(machKind(put(join(d, 'l'), LIBRARY)), 'library');
  assert.equal(machKind(put(join(d, 'f'), fat(2))), 'program');
  const java = Buffer.alloc(64); java.writeUInt32BE(0xcafebabe, 0); java.writeUInt32BE(61, 4);
  assert.equal(machKind(put(join(d, 'j.class'), java)), null, 'a Java class starts with the same four bytes');
  assert.equal(machKind(put(join(d, 's'), 'x')), null);
});

test('everything is signed once, inside out, frameworks included, the app last', (t) => {
  const app = pretendApp(scratch(t));
  const plan = signPlan(app), names = plan.map((p) => p.path.slice(app.length + 1));
  assert.equal(new Set(names).size, names.length);
  assert.equal(plan.at(-1).path, app);
  const at = (end) => names.findIndex((n) => n.endsWith(end));
  assert.ok(at('libffmpeg.dylib') >= 0 && at('chrome_crashpad_handler') >= 0, 'code inside the framework is signed too');
  assert.ok(at('libffmpeg.dylib') < at('Versions/A') && at('chrome_crashpad_handler') < at('Versions/A'));
  assert.ok(!names.some((n) => n.includes('Current')), 'links are not followed');
  assert.equal(at('MacOS/Kingmaker'), -1, 'the app\'s own program is signed with the app');
  assert.equal(at('readme.txt'), -1);
  assert.ok(at('3.12/Python') >= 0 && at('Versions/3.12') === -1, 'a cut-down framework has its library signed, not the folder');
  const of = (end) => plan[at(end)];
  assert.equal(of('KingmakerEngine').entitlements, true);
  assert.equal(of('a.so').entitlements, false);
  assert.equal(of('KingmakerInstallIdentity').kind, 'identity');
});

test('every signature asks for the hardened runtime and Apple\'s timestamp', (t) => {
  const plan = signPlan(pretendApp(scratch(t)));
  const commands = signCommands(plan, { identity: SHA, entitlements: '/e.plist' });
  for (const c of commands) {
    assert.ok(c.includes('--timestamp') && !c.some((a) => a.startsWith('--timestamp=')), 'a secure timestamp, or Apple refuses it');
    assert.equal(c[c.indexOf('--options') + 1], 'runtime');
    assert.equal(c[c.indexOf('--sign') + 1], SHA);
  }
  const helper = commands.find((c) => c.at(-1).endsWith('KingmakerInstallIdentity'));
  assert.equal(helper[helper.indexOf('--identifier') + 1], INSTALL_IDENTITY_ID);
  assert.ok(!helper.includes('--entitlements'));
  assert.equal(commands.filter((c) => c.includes('--identifier')).length, 1);
  assert.throws(() => signCommands(plan, { identity: 'Developer ID Application: X', entitlements: '/e' }), /fingerprint/);
});

test('signing stops at the first refusal', (t) => {
  const app = pretendApp(scratch(t));
  let calls = 0;
  assert.throws(() => signApp(app, { certificate: { sha1: SHA }, print: () => {}, run: () => { calls += 1; return { ok: false, out: '', err: 'no' }; } }), /Signing stopped/);
  assert.equal(calls, 1);
});

test('only a pinned Developer ID certificate is used', () => {
  const pin = readPins().find((p) => p.name.startsWith('Developer ID Application:'));
  const list = `  1) ${SHA} "Developer ID Application: Someone Else (AAAAAAAAAA)"\n  2) ${pin.sha1} "${pin.name}"\n     2 valid identities found`;
  assert.deepEqual(usableCertificates(list, readPins()), [{ sha1: pin.sha1, name: pin.name }]);
  assert.deepEqual(usableCertificates('0 valid identities found', readPins()), []);
  const ids = readPins().filter((p) => p.name.startsWith('Developer ID Application:'));
  const reversed = [...ids].reverse().map((p, i) => `  ${i + 1}) ${p.sha1} "${p.name}"`).join('\n');
  assert.equal(usableCertificates(reversed, readPins())[0].sha1, ids[0].sha1, 'the first pinned one, which the oldest copies know, wherever the keychain lists it');
});

test('the update script is signed with a pinned certificate this Mac has', (t) => {
  const f = put(join(scratch(t), 'engine.sh'), 'x'), all = pinSha1s(readPin());
  const with_ = (has) => { const used = []; signFile(f, { run: (c, a) => { if (c === 'security') return { status: 0, stdout: has.map((s) => `1) ${s} "x"`).join('\n'), stderr: '' }; used.push(a.includes('--sign') ? a[a.indexOf('--sign') + 1] : a.find((x) => x.startsWith('-R='))); return { status: 0, stdout: '', stderr: '' }; } }); return used; };
  assert.equal(with_([...all].reverse())[0], all[0]);
  const second = with_([all[1]]); assert.equal(second[0], all[1]); assert.ok(second[1].toUpperCase().includes(all[1]), 'and checked against the same one');
});

/** gh, bringing the signed list of a published release. */
function givesList(args, list, key) { const dir = args[args.indexOf('--dir') + 1]; put(join(dir, 'kingmaker-manifest.json'), list); put(join(dir, 'kingmaker-manifest.json.sig'), signManifestBytes(list, key)); return OK; }
/** A published release on disk, and a curl that can be cut off. */
function published(t, { cut = 0, tamper = false, tag = 'v1.0.0', make = pretendApp, unpacked = null } = {}) {
  const d = scratch(t), k = KEYS;
  const src = join(d, 'src'), app = make(src), dir = join(d, 'from'); put(join(app, 'Contents', 'Resources', 'kingmaker-runtime', 'solomon-build.json'), '{"buildId":"abc123"}');
  const tar = join(d, 'all.tgz'); assert.equal(spawnSync('tar', ['-czf', tar, '-C', src, 'Kingmaker.app']).status, 0);
  const all = readFileSync(tar), half = Math.ceil(all.length / 2), remote = { 'K.part01': all.subarray(0, half), 'K.part02': all.subarray(half) };
  const parts = Object.entries(remote).map(([name, b]) => ({ name, size: b.length, sha256: createHash('sha256').update(b).digest('hex') }));
  const list = Buffer.from(JSON.stringify({ schema: 'kingmaker.release/1', product: 'Kingmaker', version: tag.slice(1), tag, app: { bundleId: 'com.ronininc.solghost', version: tag.slice(1), sha256: createHash('sha256').update(all).digest('hex'), unpackedBytes: unpacked ?? all.length }, engine: { sha256: 'a'.repeat(64) }, parts })), state = { downloads: [], signed: true, cut };
  if (tamper) remote['K.part02'] = Buffer.from(remote['K.part02']).fill(0, 0, 9);
  const run = (cmd, args) => {
    if (cmd === 'gh') return givesList(args, list, k.privateKey);
    if (cmd === '/usr/bin/codesign') return { ok: typeof state.signed === 'function' ? state.signed(args.at(-1)) : state.signed, out: '', err: '' };
    if (cmd === '/usr/bin/curl') {
      const file = args[args.indexOf('-o') + 1], name = args.at(-1).split('/').at(-1), have = existsSync(file) ? readFileSync(file).length : 0; state.downloads.push([name, have]);
      const stop = state.cut && name === 'K.part02'; appendFileSync(file, remote[name].subarray(have, stop ? have + 10 : undefined)); if (stop) { state.cut -= 1; return { ok: false, out: '', err: 'cut off' }; }
      return { ok: true, out: '', err: '' };
    }
    const r = spawnSync(cmd, args.map((a) => a.replace('/usr/bin/tar', 'tar')), { encoding: 'utf8' }); return { ok: r.status === 0, out: r.stdout, err: r.stderr };
  };
  return { get: (extra = {}) => publishedApp({ tag, dir, run, print() {}, publicPem: k.publicKey, ...extra }), state, dir, app, run, list };
}

test('the published app comes back whole, once, and a cut-off download carries on', (t) => {
  const p = published(t, { cut: 1 });
  assert.throws(() => p.get(), /carries on/);
  const app = p.get();
  assert.deepEqual(p.state.downloads, [['K.part01', 0], ['K.part02', 0], ['K.part02', 10]]);
  assert.equal(treeHash(app).hash, treeHash(p.app).hash); assert.ok(!existsSync(join(p.dir, 'K.part01')), 'the parts are gone once it is unpacked');
  put(join(p.dir, 'K.part02'), 'left, because it was stopped right after unpacking');
  p.get(); assert.equal(p.state.downloads.length, 3, 'nothing is downloaded twice'); assert.ok(!existsSync(join(p.dir, 'K.part02')), 'nor kept twice');
});

test('a published app that is not exactly what Ronin signed is refused', (t) => {
  assert.throws(() => published(t, { tamper: true }).get(), /did not arrive as published/);
  assert.throws(() => published(t).get({ publicPem: undefined }), /not signed by Ronin/, 'another key');
  assert.throws(() => published(t).get({ tag: 'v2.0.0' }), /not signed by Ronin/, 'another version\'s list');
  const p = published(t); p.state.signed = false; assert.throws(() => p.get(), /does not carry Ronin's signature/);
});

test('the new app is this checkout\'s Kingmaker on the published engine', (t) => {
  const d = scratch(t), from = pretendApp(join(d, 'old')), c = join(from, 'Contents'), root = join(d, 'checkout'), out = join(d, 'new', 'Kingmaker.app');
  put(join(c, '_CodeSignature', 'CodeResources'), 'seal'); put(join(c, 'CodeResources'), 'ticket'); put(join(c, 'Resources', 'sol-ghost', 'lib', 'gone.mjs'), 'old'); put(join(c, 'Resources', 'Icon.icns'), 'old');
  put(join(c, 'Resources', 'kingmaker-runtime', 'solomon-build.json'), '{"buildId":"abc123"}');
  put(join(root, 'app', 'bundle.json'), JSON.stringify({ executable: 'Kingmaker', swift: ['app/K.swift'], frameworks: ['AppKit'], resources: 'app/Resources', infoPlist: 'app/Info.plist' }));
  put(join(root, 'app', 'Info.plist'), '<v>@VERSION@</v><e>@SOLOMON_BUILD@</e>'); put(join(root, 'app', 'Resources', 'Icon.icns'), 'new');
  const ran = [], run = (cmd, args) => {
    ran.push([cmd, ...args].join(' '));
    if (cmd === '/bin/cp') return { ok: false, out: '', err: 'no clones on this disk' };
    if (cmd === '/usr/bin/ditto') { cpSync(args[0], args[1], { recursive: true, verbatimSymlinks: true }); return { ok: true, out: '', err: '' }; }
    if (args[0] === 'swiftc') { writeFileSync(args[args.indexOf('-o') + 1], 'new menu bar app'); return { ok: true, out: '', err: '' }; }
    if (cmd === '/bin/sh') { assert.ok(!existsSync(join(out, 'Contents/MacOS/KingmakerInstallIdentity')), 'the helper\'s builder refuses to replace one'); put(join(out, 'Contents/MacOS/KingmakerInstallIdentity'), 'new helper'); return { ok: true, out: '', err: '' }; }
    const r = spawnSync('tar', args); return { ok: r.status === 0, out: '', err: '' };
  };
  const payload = () => { put(join(d, 'p', 'sol-ghost', 'lib', 'new.mjs'), 'new'); spawnSync('tar', ['-cf', join(d, 'p.tar'), '-C', join(d, 'p'), 'sol-ghost']); return { tar: join(d, 'p.tar'), version: '9.0.0' }; };
  const checked = [], before = treeHash(from).hash; assembleApp({ from, out, run, root, payload, closures: [(r) => checked.push(r)] });
  const at = (f) => readFileSync(join(out, 'Contents', f), 'utf8');
  assert.equal(at('MacOS/Kingmaker'), 'new menu bar app'); assert.equal(at('Resources/sol-ghost/lib/new.mjs'), 'new'); assert.equal(at('Resources/Icon.icns'), 'new'); assert.equal(at('Info.plist'), '<v>9.0.0</v><e>abc123</e>');
  for (const gone of ['_CodeSignature', 'CodeResources', 'Resources/sol-ghost/lib/gone.mjs']) assert.ok(!existsSync(join(out, 'Contents', gone)), gone);
  assert.deepEqual(readFileSync(join(out, 'Contents/MacOS/KingmakerEngine')), PROGRAM, 'the engine is the published one'); assert.deepEqual(checked, [join(out, 'Contents', 'Resources')]);
  assert.equal(treeHash(from).hash, before, 'the published copy is not touched'); assert.match(ran.join('\n'), /swiftc -O -target arm64-apple-macosx14\.0/);
  // With a condition, it is asked of the copy, before anything in it is changed. A no leaves nothing behind.
  const seen = [], ask = (yes) => assembleApp({ from, out, run, root, payload, closures: [], proven: (copy) => { seen.push([copy, treeHash(copy).hash]); return yes; } });
  assert.equal(ask(true), out); assert.equal(ask(false), null); assert.ok(!existsSync(out)); assert.deepEqual(seen, [[out, before], [out, before]]);
  // cp copies a link as a link. Then every change would go through it, into the app it leads to.
  const link = join(d, 'link.app'), linked = (cmd, args) => { if (cmd === '/bin/cp') symlinkSync(from, args.at(-1)); return OK; }; symlinkSync(from, link);
  for (const proven of [() => true, null]) { if (proven) assert.equal(assembleApp({ from: link, out, run: linked, root, payload, proven }), null); else assert.throws(() => assembleApp({ from: link, out, run: linked, root, payload }), /Could not copy/); assert.equal(treeHash(from).hash, before); assert.ok(!existsSync(out)); }
  assert.equal(assembleApp({ from: join(d, 'nowhere.app'), out, root, payload, run: () => ({ ok: false, out: '', err: 'no such file' }), proven: () => true }), null, 'nor does a copy that cannot be made');
});

test('the app\'s fingerprint is taken, and notices a program that can no longer be started', (t) => {
  const app = pretendApp(scratch(t)), c = join(app, 'Contents'), ghost = join(c, 'Resources', 'sol-ghost'), files = ['package.json', 'bin/kingmaker', 'lib/cli.mjs'];
  put(join(c, 'Resources', 'app.asar'), 'asar'); for (const f of files) put(join(ghost, f), f);
  put(join(ghost, 'payload.json'), JSON.stringify({ schema: 'kingmaker.payload/1', version: '9.0.0', count: 3, files: files.map((path) => ({ path, size: path.length, sha256: createHash('sha256').update(path).digest('hex') })) }));
  const programs = [join(c, 'MacOS', 'Kingmaker'), join(c, 'MacOS', 'KingmakerEngine'), join(ghost, 'bin', 'kingmaker')]; for (const p of programs) chmodSync(p, 0o755);
  assert.equal(candidateReceipt(app).version, '9.0.0');
  const whole = treeHash(app); chmodSync(programs[0], 0o644);
  assert.match(treeDiff(whole, treeHash(app)).join(), /MacOS\/Kingmaker: cannot be started/); assert.throws(() => candidateReceipt(app), /executable/);
  chmodSync(programs[0], 0o711); assert.equal(treeHash(app).hash, whole.hash, 'only whether it can be started counts');
});

/** A Kingmaker.app with everything a release looks for in one, small enough to pack in a test. */
function wholeApp(root, version = '9.0.0') {
  const app = join(root, 'Kingmaker.app'), c = join(app, 'Contents'), r = join(c, 'Resources'), ghost = join(r, 'sol-ghost'), start = `#!/bin/sh\necho ${version}\n`;
  put(join(c, 'Info.plist'), `<dict><key>CFBundleIdentifier</key><string>com.ronininc.solghost</string><key>CFBundleExecutable</key><string>Kingmaker</string><key>CFBundleShortVersionString</key><string>${version}</string></dict>`);
  for (const [n, text] of [['Kingmaker', start], ['KingmakerEngine', `#!/bin/sh\nexec "${process.execPath}" "$@"\n`]]) chmodSync(put(join(c, 'MacOS', n), text), 0o755);
  for (const n of REQUIRED_RUNTIMES) if (n !== 'sol-ghost' && n !== 'app.asar') put(join(r, n, 'part'), n);
  put(join(r, 'app.asar'), 'asar'); put(join(r, 'kingmaker-runtime', 'app', 'dist', 'index.html'), '<!doctype html>'); put(join(r, 'big.bin'), randomBytes(60_000)); symlinkSync('big.bin', join(r, 'link'));
  const own = { 'package.json': '{}', 'bin/kingmaker': start, 'lib/cli.mjs': '//', 'vendor/a': 'a', 'catalog/a': 'a', 'core/a': 'a', 'assets/a': 'a' };
  for (const [path, text] of Object.entries(own)) put(join(ghost, path), text); chmodSync(join(ghost, 'bin/kingmaker'), 0o755);
  put(join(ghost, 'payload.json'), JSON.stringify({ schema: 'kingmaker.payload/1', version, count: Object.keys(own).length, files: Object.entries(own).map(([path, text]) => ({ path, size: text.length, sha256: createHash('sha256').update(text).digest('hex') })) }));
  return app;
}

/** The packing script itself, as "build" starts it, with stand-ins for the two Mac tools it needs. `other`: a tar that packs something else than it was asked to. */
function packs(d, app, { other = '', extra = ['--receipt', join(d, 'receipt.json'), '--give-back'] } = {}) {
  const bin = join(d, 'bin'), tool = (name, text) => chmodSync(put(join(bin, name), `#!/bin/sh\n${text}\n`), 0o755);
  tool('plutil', `for f in "$@"; do :; done; exec "${process.execPath}" -e 'console.log(JSON.stringify(Object.fromEntries([...require("fs").readFileSync(process.argv[1], "utf8").matchAll(/<key>(.*?)<.key><string>(.*?)<.string>/g)].map((m) => [m[1], m[2]]))))' "$f"`);
  tool('tar', `n=$#; while [ $n -gt 0 ]; do a="$1"; shift; n=$((n-1)); [ "$n" = 0 ] && [ "$a" = Kingmaker.app ] && [ -n "$OTHER" ] && set -- "$@" -C "$OTHER"; case "$a" in --options) shift; n=$((n-1));; *) set -- "$@" "$a";; esac; done; echo "$*" >> "${join(d, 'tar.log')}"; PATH=/usr/bin:/bin exec tar "$@"`);
  const out = join(d, 'release'), r = spawnSync(process.execPath, ['scripts/release-parts.mjs', '--app', app, '--out', out, '--part-size', '20000', '--level', '1', '--offline', '--skip-codesign', '--tree-repo', 'o/r', '--tree-commit', 'a'.repeat(40), ...extra],
    { cwd: new URL('..', import.meta.url), encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, OTHER: other, KINGMAKER_RELEASE_SIGNING_KEY: '' } });
  return { code: r.status, said: r.stdout + r.stderr, out, receipt: existsSync(join(d, 'receipt.json')) ? JSON.parse(readFileSync(join(d, 'receipt.json'), 'utf8')) : null };
}

test('the packing step gives the app back before it unpacks the parts, and still holds them against it', (t) => {
  const d = scratch(t), app = wholeApp(join(d, 'app')), before = candidateReceipt(app), r = packs(d, app);
  assert.equal(r.code, 0, r.said); assert.match(r.said, /staged gate: the archived app is identical/);
  assert.deepEqual(r.receipt, before, 'the receipt is the app that was packed'); assert.ok(!existsSync(app), 'one unpacked copy at a time');
  assert.ok(readdirSync(r.out).filter((n) => /\.part\d+$/.test(n)).length > 2); assert.ok(!existsSync(join(r.out, '.gate-stage')));
  const e = scratch(t), kept = wholeApp(join(e, 'app')), k = packs(e, kept, { extra: [] }); assert.equal(k.code, 0, k.said); assert.ok(existsSync(kept), 'an app is only given back when the caller says so'); assert.equal(k.receipt, null);
  const f = scratch(t), mine = wholeApp(join(f, 'app')), stale = wholeApp(join(f, 'other')); appendFileSync(join(stale, 'Contents/Resources/voice-runtime/part'), '!');
  const bad = packs(f, mine, { other: join(f, 'other') }); assert.equal(bad.code, 1); assert.match(bad.said, /fails the gate: .*voice-runtime\/part: content differs from the inspected app/);
});

/** What the packing step leaves in `dir`: the app in parts, the signed list of them, and the app's receipt. */
function pack(dir, app, { version, commit = 'c'.repeat(40), key, receipt = join(dir, '.receipt.json') }) {
  const all = spawnSync('tar', ['-cz', '-C', dirname(app), 'Kingmaker.app'], { maxBuffer: 1 << 26 }).stdout, half = Math.ceil(all.length / 2), sha256 = (b) => createHash('sha256').update(b).digest('hex'), tree = { repo: 'ronininc/Kingmaker', commit, version };
  const parts = [all.subarray(0, half), all.subarray(half)].map((b, i) => { const name = `Kingmaker-${version}.tar.gz.part0${i + 1}`; put(join(dir, name), b); return { name, size: b.length, sha256: sha256(b) }; });
  const list = Buffer.from(JSON.stringify(buildManifest({ version, tag: `v${version}`, app: { bundleId: 'com.ronininc.solghost', version, unpackedBytes: all.length }, archive: { name: `Kingmaker-${version}.tar.gz`, size: all.length, sha256: sha256(all) }, parts, partSize: half, issuance: { tree, installer: tree } })));
  put(join(dir, 'kingmaker-manifest.json'), list); put(join(dir, 'kingmaker-manifest.json.sig'), signManifestBytes(list, key)); put(join(dir, 'SHA256SUMS'), 'sums'); put(receipt, JSON.stringify(candidateReceipt(app)));
  return { parts, receipt };
}
/** Apple's answers about an app that Ronin signed. */
const SIGNED = { strictOk: true, pinVerified: true, verifiedPin: readPins()[0].sha1, requirementText: '', detailsText: 'Identifier=com.ronininc.solghost\nflags=0x10000(runtime)' };

test('what goes out is the app, not what this Mac wrote on its files', (t) => {
  const d = scratch(t), r = packs(d, wholeApp(join(d, 'app'))); assert.equal(r.code, 0, r.said);
  const packed = readFileSync(join(d, 'tar.log'), 'utf8').split('\n').find((l) => l.startsWith('-c ')); assert.match(packed, / --no-xattrs /, 'macOS marks files with where they came from, and that is nobody else\'s business'); assert.doesNotMatch(packed, / --xattrs /);
  const all = gunzipSync(Buffer.concat(readdirSync(r.out).filter((n) => /\.part\d+$/.test(n)).sort().map((n) => readFileSync(join(r.out, n))))), text = (from, to) => all.subarray(from, to).toString().replaceAll('\0', '');
  assert.equal(text(0, 100), 'Kingmaker.app/'); assert.equal(text(265, 297) + text(297, 329), '', 'nor does it say whose account it was made in');
});

test('the last check takes the app out of the parts, looks at that one, and leaves nothing behind', async (t) => {
  const d = scratch(t), k = KEYS, dir = join(d, 'release'), app = wholeApp(join(d, 'app')); chmodSync(put(join(app, 'Contents/MacOS/KingmakerInstallIdentity'), PROGRAM), 0o755);
  const { receipt, parts } = pack(dir, app, { version: '9.0.0', key: k.privateKey }), candidate = JSON.parse(readFileSync(receipt, 'utf8')), stage = join(realpathSync(dir), '.gate-stage'), named = join(d, 'named', 'Kingmaker.app'); mkdirSync(dirname(named)); spawnSync('cp', ['-R', app, named]); rmSync(app, { recursive: true });
  const go = async ({ from = 'parts', proof = {}, refuse = null, probe = SIGNED } = {}) => {
    const ran = [], file = put(join(d, 'proof.json'), JSON.stringify({ schema: 'ronin.kingmaker.owner-staging/1', tag: 'v9.0.0', candidate, ...proof }));
    const run = async (cmd, args) => { ran.push([cmd.split('/').at(-1), ...args].join(' ')); if (refuse && ran.at(-1).includes(refuse)) throw new Error(`${cmd} refused`); if (/codesign|stapler|spctl/.test(ran.at(-1))) assert.ok(existsSync(args.at(-1)), 'the app is there while Apple\'s tools look at it'); return ''; };
    let error = ''; try { await lastCheck(['check', dir, from, 'none', put(join(d, 'notes.md'), 'n'), file], { platform: 'darwin', run, publicKey: k.publicKey, probe, print() {} }); } catch (e) { error = e.message; }
    assert.ok(!existsSync(stage), 'nothing stays unpacked'); return { ran, error };
  };
  const good = await go(), byName = await go({ from: named }); assert.deepEqual([good.error, byName.error], ['', '']); assert.ok(existsSync(named), 'an app that was named is never removed');
  assert.ok(byName.ran.every((l) => !l.includes(stage)) && byName.ran.some((l) => l.includes('spctl') && l.includes(realpathSync(named))), 'by name, the named app is looked at, and the parts are held against it');
  for (const tool of ['codesign --verify --deep --strict -R=identifier "com.ronininc.solghost"', 'stapler validate', 'spctl -a -vv -t execute', 'codesign --verify --strict -R=identifier "com.ronininc.solghost.install-identity"']) assert.ok(good.ran.some((l) => l.includes(tool) && l.includes(join(stage, 'Kingmaker.app'))), `${tool} looks at the app from the parts`);
  assert.match((await go({ proof: { candidate: { ...candidate, appTreeSha256: 'f'.repeat(64) } } })).error, /not the one in the receipt/); assert.match((await go({ proof: { candidate: undefined } })).error, /nothing to compare/);
  assert.match((await go({ proof: { candidate: { ...candidate, engineExecutableSha256: 'f'.repeat(64) } } })).error, /different app bytes/); assert.match((await go({ proof: { tag: 'v8.0.0' } })).error, /does not match the intended release/);
  assert.match((await go({ probe: { ...SIGNED, pinVerified: false } })).error, /pinned/); for (const tool of ['--deep', 'stapler', 'spctl', 'install-identity']) assert.match((await go({ refuse: tool })).error, /refused/);
  appendFileSync(join(named, 'Contents/Resources/voice-runtime/part'), '!'); assert.match((await go({ from: named })).error, /different app bytes/); assert.match((await go({ from: join(d, 'nowhere.app') })).error, /ENOENT/);
  appendFileSync(join(dir, parts[1].name), 'x'); assert.match((await go()).error, /part02 is \d+ bytes/);
});

test('new versions carry on the public keys of the last releases', () => assert.match(AUTHORITY_SHA256, /^42a777d192fd/));

test('the signed list names exactly the files in the release', async (t) => {
  const dir = scratch(t), k = KEYS;
  const paths = [put(join(dir, 'b.dmg'), 'installer'), put(join(dir, 'a.json'), 'manifest')];
  const assets = await writeReleaseRecord({ repo: 'o/r', tag: 'v1.2.3', dir, paths, privatePem: k.privateKey });
  assert.deepEqual(assets.map((a) => a.name), ['a.json', 'b.dmg']);
  const args = { bytes: readFileSync(join(dir, RECORD_FILE)), signature: readFileSync(join(dir, RECORD_SIG_FILE), 'utf8'), repo: 'o/r', tag: 'v1.2.3', assets, publicPem: k.publicKey };
  assert.deepEqual(releaseRecordProblems(args), []);
  assert.match(releaseRecordProblems({ ...args, bytes: Buffer.concat([args.bytes, Buffer.from(' ')]) })[0], /not signed/);
  assert.match(releaseRecordProblems({ ...args, tag: 'v1.2.4' })[0], /another release/);
  assert.equal(releaseRecordProblems({ ...args, assets: [assets[0], { ...assets[1], size: 1 }] }).length, 1);
  assert.equal(releaseRecordProblems({ ...args, assets: assets.slice(1) }).length, 1);
  assert.equal(releaseRecordProblems(args.publicPem && { ...args, publicPem: undefined }).length, 1, 'the pinned key refuses another key\'s list');
  assert.equal(isReleaseKey(k.privateKey, k.publicKey), true);
  assert.equal(isReleaseKey(k.privateKey), false);
});

/** What 4.6.3 really is, from its signed list: 2.9 GB in two parts, 5.0 GB unpacked. */
const PACKED = 2_902_863_841, UNPACKED = 5_018_402_816, LIST = Buffer.from(JSON.stringify({ tag: 'v4.6.3', app: { unpackedBytes: UNPACKED }, parts: [{ name: 'K.part01', size: 1_900_000_000 }, { name: 'K.part02', size: PACKED - 1_900_000_000 }] }));
function pretendMac(t, { list = LIST } = {}) {
  const d = scratch(t), k = KEYS;
  const root = join(d, 'kingmaker');
  mkdirSync(root);
  const key = put(join(d, 'key.pem'), k.privateKey); chmodSync(key, 0o600);
  const pin = readPins().find((p) => p.name.startsWith('Developer ID Application:'));
  const run = (cmd, args) => {
    const line = [cmd, ...args].join(' ');
    if (line.includes('find-identity')) return { ok: true, out: `1) ${pin.sha1} "${pin.name}"`, err: '' };
    if (line.includes('releases/latest')) return { ok: true, out: 'v4.6.3', err: '' };
    if (line.includes('rev-parse')) return { ok: true, out: 'c'.repeat(40), err: '' };
    if (line.includes('gh release download')) return givesList(args, list, k.privateKey);
    return { ok: true, out: '', err: '' };
  };
  return { env: { KINGMAKER_RELEASE_SIGNING_KEY: key }, run, key, d, opts: { platform: 'darwin', root, tag: 'v4.6.4', freeGb: 100, releaseKey: k.publicKey, installed: put(join(d, 'Applications', 'Kingmaker.app'), '') } };
}

test('check passes on a Mac that has everything', (t) => {
  const mac = pretendMac(t), r = look({ ...mac.opts, env: mac.env, run: mac.run });
  assert.deepEqual(r.problems, []);
  assert.equal(r.found.previous, 'v4.6.3');
  assert.equal(r.found.profile, 'ronin-notary');
});

test('check names each missing thing, all at once', (t) => {
  const mac = pretendMac(t), said = (env = {}, opts = {}, run = mac.run) => look({ ...mac.opts, ...opts, env: { ...mac.env, ...env }, run }).problems.join('\n');
  const all = look({ ...mac.opts, env: {}, run: () => ({ ok: false, out: '', err: '' }) }).problems;
  assert.ok(all.length >= 7, all.join('\n'));
  assert.match(said({}, { tag: 'v4.6.3' }), /already published/);
  assert.match(said({}, { freeGb: 3 }), /Only 3 GB/);
  assert.match(said({}, { releaseKey: undefined }), /not the release key/);
  assert.match(said({}, {}, (c, a, o) => (a.includes('swiftc') ? { ok: false, out: '', err: '' } : mac.run(c, a, o))), /command line tools/);
  assert.match(said({ KINGMAKER_NOTARY_PROFILE: 'mine' }, {}, (c, a, o) => (a.includes('notarytool') ? { ok: false, out: '', err: '' } : mac.run(c, a, o))), /"mine"/);
  chmodSync(mac.key, 0o644);
  assert.match(said(), /chmod 600/);
  assert.deepEqual(look({ platform: 'linux', run: mac.run }).problems.length, 1);
});

test('check asks for the room a release really takes, and what is already here counts', (t) => {
  const mac = pretendMac(t), dist = (...p) => join(mac.opts.root, 'dist', ...p), big = (path, bytes) => truncateSync(put(path, ''), bytes), clear = () => rmSync(dist(), { recursive: true, force: true });
  const says = (freeGb, opts = {}) => look({ ...mac.opts, freeGb, ...opts, env: mac.env, run: mac.run }).problems.join('\n'), needs = (opts) => Number(/needs (\d+) GB/.exec(says(0, opts))[1]);
  assert.equal(says(11), 'Only 11 GB is free and this release needs 12 GB, so make room first: node scripts/make-room.mjs');
  assert.equal(says(11.9), '', 'one packed and one unpacked Kingmaker, and 3.3 GB to spare'); assert.ok(!existsSync(dist()), 'looking changes nothing');
  assert.equal(needs({ installed: '/nowhere' }), 16, 'on a Mac without Kingmaker the new one comes on top');
  const written = /^- About (\d+) GB free, or (\d+) on a Mac that has no Kingmaker in Applications\./m.exec(readFileSync(new URL('../docs/OWNER-MAC-RELEASE.md', import.meta.url), 'utf8')); assert.deepEqual(written?.slice(1).map(Number), [needs(), needs({ installed: '/nowhere' })], 'the document says the same');
  big(dist('from', 'v4.6.3', 'K.part01'), 1_900_000_000); assert.equal(needs(), 10, 'half of the download is here'); clear();
  big(dist('from', 'v4.6.3', 'Kingmaker.app', 'all'), UNPACKED); assert.equal(needs(), 7, 'the published app is here');
  big(dist('app', 'Kingmaker.app', 'all'), UNPACKED); assert.equal(needs(), 7, 'the new one is a clone of it, so it does not count twice');
  rmSync(dist('from'), { recursive: true }); assert.equal(needs(), 12, 'an app that was not finished is made again'); put(dist('v4.6.4-signed.json'), '{}'); assert.equal(needs(), 7, 'the signed app is here'); clear();
  big(dist('app', 'Kingmaker.app', 'Contents', 'data'), 2_000_000_000); truncateSync(put(dist('app', 'Kingmaker.app', 'Contents', 'program'), PROGRAM), 3_000_000_000); put(dist('v4.6.4-signed.json'), '{"copied":true}'); assert.equal(needs(), 9, 'made from the installed one, it shares all but its programs with it'); big(dist('app', 'Kingmaker.app', 'Contents', 'Resources', 'sol-ghost', 'new'), 2_000_000_000); assert.equal(needs(), 7, 'and all but Kingmaker\'s own files'); clear();
  big(dist('release', 'v4.6.4', 'K.part01'), PACKED); assert.equal(needs(), 9, 'the finished parts are here'); clear();
  // A try that began with just enough room does not run out of it by its own doing: what it wrote is what it needs less.
  const own = 150_000_000; big(dist('app', 'Kingmaker.app', 'all'), UNPACKED + own); big(dist('payload', 'tar'), own); put(dist('v4.6.4-signed.json'), '{}'); assert.equal(says(11.3 - (UNPACKED + 2 * own) / 1e9), ''); clear();
  const cut = look({ ...mac.opts, env: mac.env, run: (c, a, o) => (a[0] === 'release' ? { ok: false, out: '', err: 'no network' } : mac.run(c, a, o)) }).problems; assert.equal(cut.length, 1); assert.match(cut[0], /list of files in v4\.6\.3/);
});

/** A release from start to finish on a pretend Mac: small files, every tool played, and a power switch for any step. */
function pretendRelease(t, { unpacked } = {}) {
  const p = published(t, { tag: 'v4.6.3', unpacked, make: (src) => { const app = wholeApp(src); chmodSync(put(join(app, 'Contents/MacOS/KingmakerInstallIdentity'), PROGRAM), 0o755); put(join(app, 'Contents/_CodeSignature/CodeResources'), 'the seal'); return app; } });
  const mac = pretendMac(t, p), dist = (...x) => join(mac.opts.root, 'dist', ...x), now = { off: null, commit: 'c'.repeat(40), good: true, did: [], said: [], pack: null, check: null };
  put(join(mac.opts.root, 'docs', 'releases', '4.6.4-notes.md'), '- New.\n');
  const off = (step) => { if (now.off === step) { now.off = null; throw new Error('the Mac was switched off'); } };
  const run = (cmd, args, o) => {
    const line = [cmd, ...args].join(' '), step = cmd === '/usr/bin/curl' ? 'download' : args.includes('--sign') ? 'sign' : { 'release-parts.mjs': 'pack', 'build-installer.sh': 'installer', 'owner-mac-release.mjs': 'check' }[args[0]?.split('/').at(-1)];
    if (step && now.did.at(-1) !== step) now.did.push(step); if (step) off(step);
    if (line.includes('rev-parse')) return { ...OK, out: now.commit };
    if (step === 'pack') {
      const at = (n) => args[args.indexOf(n) + 1]; now.pack = { args, from: existsSync(dist('from')) };
      pack(dist('release', 'v4.6.4'), at('--app'), { version: '4.6.4', commit: at('--tree-commit'), key: KEYS.privateKey, receipt: at('--receipt') });
      off('packed'); if (args.includes('--give-back')) rmSync(at('--app'), { recursive: true }); off('gate'); return OK;
    }
    if (step === 'installer') { put(dist('Kingmaker-Installer-v4.6.4.dmg'), 'installer'); return OK; }
    if (cmd === '/bin/sh' && args[0] === '-c') return { ...OK, ok: now.free !== false };
    if (step === 'check') { now.check = { args, app: existsSync(dist('app', 'Kingmaker.app')) }; return { ...OK, ok: now.good }; }
    return args[0] === 'release' || ['/usr/bin/curl', '/usr/bin/codesign', '/bin/bash'].includes(cmd) ? p.run(cmd, args) : mac.run(cmd, args, o);
  };
  const assemble = ({ from, out, proven = null }) => { cpSync(from, out, { recursive: true, verbatimSymlinks: true }); if (proven && !proven(out)) { rmSync(out, { recursive: true }); return null; } put(join(out, 'Contents/Resources/kingmaker-runtime/authority-bootstrap.json'), 'the keys'); return out; };
  const go = async (extra = {}) => { now.did = []; now.said = []; return build({ ...mac.opts, env: { ...mac.env, KINGMAKER_ENROLL_URL: 'https://x', KINGMAKER_ENROLL_CODE: 'y' }, run, assemble, authority: createHash('sha256').update('the keys').digest('hex'), gate: (x) => { now.beside = existsSync(dist('app', 'Kingmaker.app')); return verifyStagedRelease({ ...x, probe: SIGNED }); }, print: (x) => now.said.push(x), ...extra }); };
  return { go, now, dist, mac, p, assemble, run };
}
const ALL = ['download', 'sign', 'pack', 'installer', 'check'];

test('a build gives back every big thing as soon as nothing needs it, and never an app it was given', async (t) => {
  const r = pretendRelease(t); assert.equal(await r.go(), 0, r.now.said.join('\n')); assert.deepEqual(r.now.did, ALL);
  assert.equal(r.now.pack.from, false, 'the published copy is gone before Apple\'s check'); assert.ok(r.now.pack.args.includes('--give-back'), 'the signed one makes room for the unpacked parts');
  assert.deepEqual(r.now.check.args.slice(1, 4), ['check', r.dist('release', 'v4.6.4'), 'parts']); assert.equal(r.now.check.app, false);
  assert.ok(!existsSync(r.dist('from')) && !existsSync(r.dist('app', 'Kingmaker.app')), 'the parts are all that stays'); assert.match(r.now.said.join('\n'), /mac-release\.mjs try\n.*mac-release\.mjs accept/);
  for (const place of [(x) => join(x.mac.d, 'elsewhere'), (x) => x.dist('from', 'mine'), (x) => x.dist('app', 'mine')]) {
    const x = pretendRelease(t), mine = x.assemble({ from: x.p.app, out: join(place(x), 'Kingmaker.app') });
    assert.equal(await x.go({ app: mine }), 0); assert.deepEqual(x.now.did, ALL.slice(1), 'an app that was given is signed and packed'); assert.ok(existsSync(join(mine, 'Contents')) && !x.now.pack.args.includes('--give-back'), `${mine} is still there`);
  }
});

test('a build that was cut off carries on from the last thing it finished', async (t) => {
  for (const [off, then] of [['download', ALL], ['sign', ALL.slice(1)], ['pack', ALL.slice(2)], ['packed', ALL.slice(3)], ['gate', ALL.slice(3)], ['installer', ALL.slice(3)], ['check', ALL.slice(3)]]) {
    const r = pretendRelease(t); r.now.off = off; await assert.rejects(r.go(), /switched off/); assert.equal(await r.go(), 0, r.now.said.join('\n'));
    assert.deepEqual(r.now.did, then, `switched off at: ${off}`); if (then.length === 2) assert.equal(r.now.beside, false, 'one unpacked copy at a time, this way too'); assert.ok(existsSync(r.dist('release', 'v4.6.4', 'Kingmaker-Installer-v4.6.4.dmg'))); assert.ok(!existsSync(r.dist('app', 'Kingmaker.app')));
  }
});

test('a build starts from the Kingmaker in Applications when it is exactly the published one, and downloads it otherwise', async (t) => {
  const FIVE = ['Contents/MacOS/Kingmaker', 'Contents/MacOS/KingmakerEngine', 'Contents/Resources/sol-ghost/payload.json', 'Contents/Info.plist', 'Contents/_CodeSignature/CodeResources'];
  // An app where the installer puts it, and the receipt it leaves beside the owner's data.
  const start = (harm = () => {}, { list = (l) => l, key = KEYS.privateKey } = {}) => {
    const r = pretendRelease(t), app = join(r.mac.d, 'Apps', 'Kingmaker.app'), home = join(r.mac.d, 'home'), receipt = join(home, 'Library/Application Support/sol-ghost/installed-release.json'), signed = Buffer.from(list(r.p.list.toString()));
    mkdirSync(dirname(app)); cpSync(r.p.app, app, { recursive: true, verbatimSymlinks: true });
    put(receipt, JSON.stringify({ schema: 'kingmaker.installed-release/1', manifest: signed.toString('base64'), signature: signManifestBytes(signed, key), files: Object.fromEntries(FIVE.map((f) => [f, createHash('sha256').update(readFileSync(join(app, f))).digest('hex')])) })); harm({ ...r, app, receipt });
    const before = treeHash(app).hash; return { ...r, go: (x = {}) => r.go({ installed: app, home, ...x }), whole: () => assert.equal(treeHash(app).hash, before, 'the Kingmaker in Applications is only read') };
  };
  const same = start(); assert.equal(await same.go(), 0, same.now.said.join('\n')); assert.deepEqual(same.now.did, ALL.slice(1), 'nothing is downloaded'); same.whole(); assert.ok(!existsSync(same.dist('from')));
  for (const [off, then] of [['sign', ALL.slice(1)], ['pack', ALL.slice(2)], ['gate', ALL.slice(3)]]) { const r = start(); r.now.off = off; await assert.rejects(r.go(), /switched off/); if (off === 'pack') assert.equal(JSON.parse(readFileSync(r.dist('v4.6.4-signed.json'), 'utf8')).copied, true); assert.equal(await r.go(), 0); assert.deepEqual(r.now.did, then, `switched off at: ${off}`); r.whole(); }
  const add = (path) => (x) => appendFileSync(join(x.app, path), ' '), other = (key, value) => ({ list: (l) => JSON.stringify({ ...JSON.parse(l), [key]: value }) }), mine = generateKeyPairSync('rsa', { modulusLength: 2048, publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } }).privateKey;
  for (const [what, ...how] of [
    ['one of Kingmaker\'s own files was changed', add('Contents/Resources/sol-ghost/lib/cli.mjs')], ['one of the five files in the receipt was changed', add('Contents/Info.plist')],
    ['there is no receipt', (x) => rmSync(x.receipt)], ['another version was installed', undefined, other('tag', 'v4.6.2')], ['another build of the same version was installed', undefined, { list: (l) => l.replace(/"sha256":"[0-9a-f]{64}"/, `"sha256":"${'b'.repeat(64)}"`) }],
    ['the list in the receipt was signed by somebody else', undefined, { key: mine }], ['macOS does not let the copy be changed', (x) => { x.now.free = false; }],
  ]) { const r = start(...how); assert.equal(await r.go(), 0, what); assert.deepEqual(r.now.did, ALL, `downloaded, because ${what}`); r.whole(); assert.ok(!JSON.parse(readFileSync(r.dist('v4.6.4-signed.json'), 'utf8')).copied); }
  const seal = start(); seal.p.state.signed = (app) => !app.startsWith(seal.dist('app')) || existsSync(seal.dist('from')); assert.equal(await seal.go(), 0); assert.deepEqual(seal.now.did, ALL, 'downloaded, because Ronin\'s seal is broken'); seal.whole();
});

test('a build carries on only with what was made from this very source, and only when it is whole', async (t) => {
  for (const off of ['pack', 'gate']) { const r = pretendRelease(t); r.now.off = off; await assert.rejects(r.go()); r.now.commit = 'd'.repeat(40); assert.equal(await r.go(), 0); assert.deepEqual(r.now.did, ALL, `another commit after: ${off}`); assert.equal(r.now.pack.args.at(r.now.pack.args.indexOf('--tree-commit') + 1), 'd'.repeat(40)); }
  const r = pretendRelease(t); r.now.off = 'pack'; await assert.rejects(r.go()); r.p.state.signed = false; await assert.rejects(r.go(), /does not carry Ronin's signature|does not verify/, 'an app whose seal is broken is not carried on with');
  const receipt = (x) => { const f = x.dist('release', 'v4.6.4', '.receipt.json'), j = JSON.parse(readFileSync(f, 'utf8')); writeFileSync(f, JSON.stringify({ ...j, appTreeSha256: 'f'.repeat(64) })); };
  for (const [what, harm] of [['parts of another app', receipt], ['no receipt', (x) => rmSync(x.dist('release', 'v4.6.4', '.receipt.json'))], ['a broken part', (x) => appendFileSync(x.dist('release', 'v4.6.4', 'Kingmaker-4.6.4.tar.gz.part02'), 'x')], ['an unsigned list', (x) => appendFileSync(x.dist('release', 'v4.6.4', 'kingmaker-manifest.json'), ' ')], ['no checksums', (x) => rmSync(x.dist('release', 'v4.6.4', 'SHA256SUMS'))]]) {
    const x = pretendRelease(t); x.now.off = 'gate'; await assert.rejects(x.go()); harm(x); assert.equal(await x.go(), 0, what); assert.deepEqual(x.now.did, ALL, `${what}: it starts over`);
  }
});

test('an app that macOS keeps is named, with the way out, and nothing is done twice after that', async (t) => {
  const r = pretendRelease(t), held = dirname(put(r.dist('from', 'held', 'part'), 'x')), d = scratch(t), app = wholeApp(join(d, 'app')), lock = (mode) => { for (const dir of [held, dirname(app)]) chmodSync(dir, mode); };
  lock(0o500); try { accessSync(held, constants.W_OK); lock(0o700); return t.skip('this account may remove everything'); } catch { /* it is kept, as on a Mac */ }
  let said = '', p; try { await r.go(); } catch (e) { said = e.message; } finally { p = packs(d, app); lock(0o700); }
  assert.equal(said, 'macOS did not let this script remove dist/from (EACCES). Put it in the Trash, empty the Trash, and run "build" again: it carries on from there.'); assert.deepEqual(r.now.did, ['download', 'sign']);
  assert.equal(await r.go(), 0, r.now.said.join('\n')); assert.deepEqual(r.now.did, ALL.slice(2));
  assert.equal(p.code, 1); assert.match(p.said, /The parts are finished, but macOS did not let this script remove .*Kingmaker\.app .*\(EACCES\).* the parts stay\./); assert.ok(existsSync(join(p.out, 'SHA256SUMS')) && !existsSync(join(p.out, '.gate-stage')), 'they are whole, and not unpacked next to it');
});

test('only a release that passed its last check can be accepted, and it is not built over', async (t) => {
  const r = pretendRelease(t), staging = r.dist('v4.6.4-staging.json'); r.now.good = false; await assert.rejects(r.go(), /did not pass its own check/); assert.ok(!existsSync(staging), 'nothing to accept');
  r.now.good = true; assert.equal(await r.go(), 0); assert.deepEqual(r.now.did, ALL.slice(3)); const proof = JSON.parse(readFileSync(staging, 'utf8')); assert.equal(proof.tag, 'v4.6.4'); assert.match(proof.candidate.appTreeSha256, /^[0-9a-f]{64}$/);
  const before = treeHash(r.dist('release')).hash; assert.equal(await r.go(), 1); assert.deepEqual(r.now.did, []); assert.match(r.now.said.join(), /already built/); assert.equal(treeHash(r.dist('release')).hash, before);
  writeFileSync(r.dist('v4.6.4-acceptance.json'), '{}'); rmSync(r.dist('release'), { recursive: true }); assert.equal(await r.go(), 0); assert.deepEqual(r.now.did, ALL); assert.ok(!existsSync(r.dist('v4.6.4-acceptance.json')), 'a yes to an older build does not count for this one');
});

test('there is a second look at the room before the long wait for Apple', async (t) => {
  let waited = 0; const after = (...free) => ({ freeGb: () => (free.length > 1 ? free.shift() : free[0]), wait: async (ms) => { waited += ms; } }), r = pretendRelease(t);
  assert.equal(await r.go(after(3.4, 2.2)), 1); assert.deepEqual(r.now.did, ['download', 'sign']); assert.match(r.now.said.join('\n'), /Only 2 GB is free .*make-room\.mjs/); assert.ok(waited >= 10_000 && waited <= 60_000, `${waited} ms`);
  waited = 0; assert.equal(await r.go(after(3.4, 2.4)), 0, 'the 1 GB for what the Mac uses up in the meantime may be used up by then'); assert.deepEqual(r.now.did, ALL.slice(2), 'with room it carries on from the signed app'); assert.equal(waited, 0);
  const late = pretendRelease(t); assert.equal(await late.go(after(3.4, 2.2, 2.2, 2.4)), 0, 'a disk gives room back a little after something was removed'); assert.deepEqual(late.now.did, ALL); assert.ok(waited > 0); assert.doesNotMatch(late.now.said.join('\n'), /Only/);
  // On a Mac without Kingmaker too, where the fullest moment is another one. Here the published app has its real size.
  const x = pretendRelease(t, { unpacked: UNPACKED }), asks = (2 * UNPACKED) / 1e9 + 2.3, bare = (...free) => x.go({ installed: x.dist('nowhere'), ...after(...free) });
  assert.equal(await bare(asks - 0.01), 1); assert.deepEqual(x.now.did, []); assert.equal(await bare(asks + 0.01, asks - 1.01), 1); assert.deepEqual(x.now.did, ['download', 'sign']); assert.equal(await bare(asks + 0.01, asks - 0.99), 0, x.now.said.join('\n'));
});

test('only the yes button is a yes', () => {
  const says = (r) => askWithButtons('Publish?', 'Publish', 'Not now', { run: () => r });
  assert.equal(says({ ok: true, out: 'Publish' }), true);
  assert.equal(says({ ok: true, out: 'Not now' }), false);
  assert.equal(says({ ok: false, out: 'Publish' }), false, 'no window, no yes');
});

test('check says when this Mac cannot reach the update server, where installed copies look', (t) => {
  const mac = pretendMac(t), run = (c, a, o) => (a.includes('kingmaker-releases/latest.json') ? { ok: false, out: '', err: '' } : mac.run(c, a, o));
  assert.match(look({ ...mac.opts, env: mac.env, run }).problems.join(), /update server/);
});

test('"try" lays the parts in the installer\'s own folder, where they take no room, and opens it', (t) => {
  const d = scratch(t), root = join(d, 'kingmaker'), dir = join(root, 'dist', 'release', 'v9.9.9'), home = join(d, 'home'), cache = join(home, 'Library/Caches/Kingmaker Installer/v9.9.9/parts'), said = [];
  const go = (cp) => { const ran = []; const code = tryOut({ env: { PATH: 'x' }, tag: 'v9.9.9', root, home, print: (x) => said.push(x), run: (c, a, o = {}) => { ran.push([c, a, o.env?.KINGMAKER_INSTALLER_ARGS, existsSync(cache) ? readdirSync(cache).sort() : null]); return c === '/bin/cp' ? cp(a) : OK; } }); return { code, ran, opened: ran.at(-1) }; };
  assert.equal(go(() => OK).code, 1); put(join(root, 'dist', 'v9.9.9-staging.json'), '{}'); assert.equal(go(() => OK).code, 1, 'the release folder was moved away'); assert.match(said.join(), /not built yet.*not built yet/);
  const { parts } = pack(dir, wholeApp(join(d, 'app')), { version: '9.9.9', key: KEYS.privateKey }); put(join(cache, 'old.partial'), 'half');
  const clone = ([flag, from, to]) => { assert.equal(flag, '-c'); copyFileSync(from, to); return OK; }, r = go(clone); assert.equal(r.code, 0);
  assert.deepEqual(r.opened, [join(root, 'dist/Kingmaker Installer.app/Contents/MacOS/Kingmaker Installer'), [], `--source|${dir}`, parts.flatMap((p) => [p.name, `${p.name}.ok`])], 'only the parts of this release are there when the installer opens'); assert.match(said.join('\n'), /accept/);
  // The installer's own room check, as it is in installer/engine.sh: with the parts in its folder it asks for the app and its 2 GB only.
  const engine = readFileSync(new URL('../installer/engine.sh', import.meta.url), 'utf8'), room = engine.slice(engine.indexOf('CACHED=0; i=0'), engine.indexOf('# Existing corpora are inventoried')); assert.ok(room.includes('NEED='));
  assert.match(engine, /CACHE="\$H\/Library\/Caches\/Kingmaker Installer\/\$TAG"/);
  const asks = () => Number(spawnSync('/bin/bash', ['-c', `mf() { case "$1" in ${parts.map((p, i) => `parts.${i}.name) echo ${p.name};; parts.${i}.sha256) echo ${p.sha256};;`).join(' ')} esac; }; fsize() { wc -c < "$1" 2>/dev/null || echo 0; }; PART_COUNT=${parts.length}; UNPACKED=5000000000; ARCHIVE_SIZE=${parts.reduce((n, p) => n + p.size, 0)}; CACHE='${dirname(cache)}'; ${room}\necho $NEED`], { encoding: 'utf8' }).stdout);
  assert.equal(asks(), 7_000_000_000); rmSync(cache, { recursive: true }); assert.ok(asks() > 7_000_000_000);
  const no = go(() => ({ ok: false, out: '', err: 'no clones on this disk' })); assert.equal(no.code, 0); assert.deepEqual(no.opened[3], [], 'then the installer takes them from the release itself');
});

test('publish takes the app from the parts, asks in between, and says so first when there is no room to check it', (t) => {
  const d = scratch(t), root = join(d, 'kingmaker'), dir = join(root, 'dist', 'release', 'v9.9.9'), dist = (n) => join(root, 'dist', n), key = KEYS.privateKey; put(join(root, 'docs/releases/9.9.9-notes.md'), '- New.\n');
  const go = ({ yes = true, freeGb = 100, good = true } = {}) => {
    const ran = [], said = []; let error = '', code = null;
    const run = (c, a, o = {}) => { const line = a.join(' '); ran.push(line.includes('owner-mac-release') ? [...a.slice(1), o.env.KINGMAKER_CONFIRM_PUBLISH ?? ''].join(' ') : line); if (line.includes('owner-mac-release')) return { ...OK, ok: good }; if (line.includes('git/ref/tags')) return { ok: false, out: '', err: '' }; if (line.includes('latest.json')) return { ...OK, out: '{"tag":"v9.9.9"}' }; if (line.includes('releases/latest')) return { ...OK, out: 'v9.9.9' }; return OK; };
    try { code = publish({ env: {}, run, root, tag: 'v9.9.9', freeGb, ask: (q) => { ran.push(`asked: ${q}`); return yes; }, print: (x) => said.push(x) }); } catch (e) { error = e.message; } return { ran, said: said.join('\n'), error, code };
  };
  assert.match(go().said, /accept/); pack(dir, wholeApp(join(d, 'app')), { version: '9.9.9', commit: 'e'.repeat(40), key }); put(dist('v9.9.9-acceptance.json'), '{}');
  const args = (mode) => `${mode} ${dir} parts none ${join(root, 'docs/releases/9.9.9-notes.md')} ${dist('v9.9.9-acceptance.json')}`;
  const tight = go({ freeGb: 0.2 }); assert.deepEqual([tight.code, tight.ran], [1, []]); assert.match(tight.said, /Only 0 GB is free .* needs 1 GB, .*make-room/);
  const no = go({ yes: false }); assert.deepEqual([no.code, no.ran], [1, [`${args('check')} `, 'asked: Publish Kingmaker v9.9.9 to everyone?']]); assert.match(go({ good: false }).error, /nothing was published/);
  const r = go(); assert.equal(r.code, 0, r.error); assert.equal(r.ran[0], `${args('check')} `); assert.ok(r.ran.some((l) => l.includes(`sha=${'e'.repeat(40)}`)), 'the tag is put on the commit the signed list names'); assert.ok(r.ran.includes(`${args('publish')} v9.9.9`)); assert.match(r.said, /is out/);
  const real = JSON.parse(readFileSync(join(dir, 'kingmaker-manifest.json'))); real.app.unpackedBytes = UNPACKED; writeFileSync(join(dir, 'kingmaker-manifest.json'), JSON.stringify(real));
  for (const [more, code] of [[0.29, 1], [0.31, 0]]) assert.equal(go({ freeGb: UNPACKED / 1e9 + more }).code, code, 'it needs one unpacked copy and the small files: the installer and its own 2 GB are over');
});

test('a published release is sent to installed copies, and it is said only when the server really has it', (t) => {
  const d = scratch(t), f = { dir: d, notes: put(join(d, 'n.md'), 'Kingmaker 9\n\n- It is **faster**.\n- It is `kinder`.\n') }, part = put(join(d, 'Kingmaker-9.0.0.tar.gz.part01'), 'x'); put(join(d, 'kingmaker-manifest.json.sig'), 'x');
  const go = ({ live = 'v9.0.0', served = 'v9.0.0', sent = true } = {}) => {
    const ran = [], said = []; let error = '', code = null;
    const run = (c, a, o = {}) => { ran.push([c, ...a].join(' ')); if (c === 'gh') return { ok: true, out: live, err: '' }; if (a[0] === 'scripts/publish-update.sh') { assert.equal(o.env.CLOUDFLARE_API_TOKEN, undefined); assert.match(o.env.WRANGLER, /ronin-personal/); return { ok: sent, out: '', err: '' }; } return { ok: true, out: JSON.stringify({ tag: served }), err: '' }; };
    try { code = reach({ env: { CLOUDFLARE_API_TOKEN: 'stray' }, run, tag: 'v9.0.0', f, print: (x) => said.push(x) }); } catch (e) { error = e.message; }
    return { ran, said: said.join('\n'), error, code };
  };
  const good = go(); assert.equal(good.code, 0); assert.match(good.said, /is out/); assert.equal(readFileSync(join(d, 'NOTES.txt'), 'utf8'), 'It is faster. It is kinder.\n');
  assert.ok(!existsSync(part) && existsSync(join(d, 'kingmaker-manifest.json.sig')), 'then this Mac no longer keeps the parts'); const twice = go({ sent: false }); assert.equal(twice.code, 0); assert.ok(!twice.ran.some((l) => l.includes('publish-update')), 'there is nothing left to send'); assert.match(go({ served: 'v8.0.0' }).error, /reach/);
  put(part, 'x'); const early = go({ live: 'v8.0.0' }); assert.equal(early.code, 1); assert.equal(early.ran.length, 1, 'nothing is sent before GitHub has it');
  for (const bad of [{ sent: false }, { served: 'v8.0.0' }]) { assert.match(go(bad).error, /mac-release\.mjs reach/); assert.ok(existsSync(part), 'the parts stay until every installed copy can get them'); }
});

test('releases are cut to what the update server can hold', () => {
  const src = readFileSync(new URL('../scripts/mac-release.mjs', import.meta.url), 'utf8'), limit = Number(/^LIMIT=(\d+)/m.exec(readFileSync(new URL('../scripts/publish-update.sh', import.meta.url), 'utf8'))[1]);
  assert.ok(Number(/PART_BYTES = ([\d_]+)/.exec(src)[1].replaceAll('_', '')) < limit); assert.match(src, /'--part-size', String\(PART_BYTES\)/);
  assert.equal(cloudflare({ WRANGLER: 'wrangler' }).command, 'wrangler'); assert.equal(spoken('# Title\n- One.\n- Two.'), 'One. Two.');
});

test('nothing is accepted until this exact build is installed and open on this Mac', () => {
  const dir = mkdtempSync(join(tmpdir(), 'accept-')), f = { staging: join(dir, 'staging.json'), acceptance: join(dir, 'acceptance.json') };
  writeFileSync(f.staging, JSON.stringify({ schema: 'ronin.kingmaker.owner-staging/1', tag: 'v9.9.9', candidate: { appTreeSha256: 'this build' } }));
  const go = ({ installed = 'this build', open = true, yes = true } = {}) => {
    const asked = [], said = [];
    const code = accept({ tag: 'v9.9.9', f, print: (t) => said.push(t), ask: (q) => { asked.push(q); return yes; }, run: (cmd) => ({ ok: cmd.endsWith('pgrep') && open, out: '', err: '' }),
      verify: (app, expected) => { assert.equal(app, '/Applications/Kingmaker.app'); if (!installed) throw Error('no app there'); return { ok: installed === expected.appTreeSha256 }; } });
    return { code, asked: asked.length, said: said.join(), accepted: existsSync(f.acceptance) };
  };
  for (const [state, says] of [[{ installed: null }, /not v9\.9\.9/], [{ installed: 'the old one' }, /not v9\.9\.9/], [{ open: false }, /not open/]]) {
    const r = go(state); assert.deepEqual([r.code, r.asked, r.accepted], [1, 0, false]); assert.match(r.said, says);
  }
  assert.deepEqual([go({ yes: false }).code, existsSync(f.acceptance)], [1, false]);
  const r = go(); assert.deepEqual([r.code, r.asked, r.accepted], [0, QUESTIONS.length, true]);
  const proof = JSON.parse(readFileSync(f.acceptance, 'utf8')); assert.equal(proof.schema, 'ronin.kingmaker.production-acceptance/1'); for (const [name] of QUESTIONS) assert.equal(proof[name], true);
});

test('GitHub is asked as the signed-in person, and every lookup comes before the long wait for Apple', async () => {
  const asked = [], fetcher = async (url, { headers }) => { asked.push([url, headers.authorization]); return Response.json({ tag_name: 'v1', assets: [{ name: 'a.zip', digest: `sha256:${'a'.repeat(64)}`, size: 1, browser_download_url: 'https://github.com/o/r/a.zip' }] }); };
  assert.equal((await githubAssetPin('o/r', /a\.zip/, { fetcher, token: 'mine' })).version, 'v1'); await githubAssetPin('o/r', /a\.zip/, { fetcher, token: '' });
  assert.deepEqual(asked, [['https://api.github.com/repos/o/r/releases/latest', 'Bearer mine'], ['https://api.github.com/repos/o/r/releases/latest', undefined]]);
  const main = readFileSync(new URL('../scripts/release-parts.mjs', import.meta.url), 'utf8').split('export async function main(')[1];
  const at = (text) => { const i = main.indexOf(text); assert.ok(i > 0, text); return i; };
  for (const lookup of ['githubAssetPin(', 'tailscalePin(', 'registryPin(', 'knowledgePlan(app)']) assert.ok(at(lookup) < at('notarizeApp(app'), `${lookup} comes first`);
  assert.ok(at('notarizeApp(app') < at('The archive, streamed'), 'what is packed carries Apple\'s ticket');
});
