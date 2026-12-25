// The Mac release script, with a pretend Mac: what gets signed and in which order, what "check" says is missing, and
// that nothing is accepted or listed without a yes and the right key. Real signing and notarizing only happen on a Mac.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { appendFileSync, chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { INSTALL_IDENTITY_ID, machKind, signCommands, signPlan } from '../scripts/mac-sign-plan.mjs';
import { RECORD_FILE, RECORD_SIG_FILE, isReleaseKey, releaseRecordProblems, writeReleaseRecord } from '../scripts/release-record.mjs';
import { AUTHORITY_SHA256, QUESTIONS, accept, askWithButtons, assembleApp, cloudflare, look, publishedApp, reach, signApp, spoken, usableCertificates } from '../scripts/mac-release.mjs';
import { signFile } from '../scripts/kingmaker-release-identity.mjs';
import { candidateReceipt } from '../scripts/release-candidate-receipt.mjs';
import { treeDiff, treeHash } from '../scripts/release-gate.mjs';
import { githubAssetPin } from '../scripts/release-parts.mjs';
import { signManifestBytes } from '../lib/release-signing.mjs';
import { spawnSync } from 'node:child_process';
import { pinSha1s, readPin, readPins } from '../lib/release-identity.mjs';

const SHA = 'A'.repeat(40);
const scratch = (t) => { const d = mkdtempSync(join(tmpdir(), 'km-mac-release-')); t.after(() => rmSync(d, { recursive: true, force: true })); return d; };
const put = (path, bytes) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, bytes); return path; };
function mach(type) { const b = Buffer.alloc(64); b.writeUInt32LE(0xfeedfacf, 0); b.writeUInt32LE(type, 12); return b; }
function fat(type) { const b = Buffer.alloc(256); b.writeUInt32BE(0xcafebabe, 0); b.writeUInt32BE(1, 4); b.writeUInt32BE(128, 16); mach(type).copy(b, 128); return b; }
const PROGRAM = mach(2), LIBRARY = mach(6);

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

/** A published release on disk, and a curl that can be cut off. */
function published(t, { cut = 0, tamper = false } = {}) {
  const d = scratch(t), k = generateKeyPairSync('rsa', { modulusLength: 2048, publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } });
  const src = join(d, 'src'), app = pretendApp(src), dir = join(d, 'from'); put(join(app, 'Contents', 'Resources', 'kingmaker-runtime', 'solomon-build.json'), '{"buildId":"abc123"}');
  const tar = join(d, 'all.tgz'); assert.equal(spawnSync('tar', ['-czf', tar, '-C', src, 'Kingmaker.app']).status, 0);
  const all = readFileSync(tar), half = Math.ceil(all.length / 2), remote = { 'K.part01': all.subarray(0, half), 'K.part02': all.subarray(half) };
  const parts = Object.entries(remote).map(([name, b]) => ({ name, size: b.length, sha256: createHash('sha256').update(b).digest('hex') }));
  const list = Buffer.from(JSON.stringify({ tag: 'v1.0.0', parts })), state = { downloads: [], signed: true, cut };
  if (tamper) remote['K.part02'] = Buffer.from(remote['K.part02']).fill(0, 0, 9);
  const run = (cmd, args) => {
    if (cmd === 'gh') { put(join(dir, 'kingmaker-manifest.json'), list); put(join(dir, 'kingmaker-manifest.json.sig'), signManifestBytes(list, k.privateKey)); return { ok: true, out: '', err: '' }; }
    if (cmd === '/usr/bin/codesign') return { ok: state.signed, out: '', err: '' };
    if (cmd === '/usr/bin/curl') {
      const file = args[args.indexOf('-o') + 1], name = args.at(-1).split('/').at(-1), have = existsSync(file) ? readFileSync(file).length : 0; state.downloads.push([name, have]);
      const stop = state.cut && name === 'K.part02'; appendFileSync(file, remote[name].subarray(have, stop ? have + 10 : undefined)); if (stop) { state.cut -= 1; return { ok: false, out: '', err: 'cut off' }; }
      return { ok: true, out: '', err: '' };
    }
    const r = spawnSync(cmd, args.map((a) => a.replace('/usr/bin/tar', 'tar')), { encoding: 'utf8' }); return { ok: r.status === 0, out: r.stdout, err: r.stderr };
  };
  return { get: (extra = {}) => publishedApp({ tag: 'v1.0.0', dir, run, print() {}, publicPem: k.publicKey, ...extra }), state, dir, app };
}

test('the published app comes back whole, once, and a cut-off download carries on', (t) => {
  const p = published(t, { cut: 1 });
  assert.throws(() => p.get(), /carries on/);
  const app = p.get();
  assert.deepEqual(p.state.downloads, [['K.part01', 0], ['K.part02', 0], ['K.part02', 10]]);
  assert.equal(treeHash(app).hash, treeHash(p.app).hash); assert.ok(!existsSync(join(p.dir, 'K.part01')), 'the parts are gone once it is unpacked');
  p.get(); assert.equal(p.state.downloads.length, 3, 'nothing is downloaded twice');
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

test('new versions carry on the public keys of the last releases', () => assert.match(AUTHORITY_SHA256, /^42a777d192fd/));

test('the signed list names exactly the files in the release', async (t) => {
  const dir = scratch(t), k = generateKeyPairSync('rsa', { modulusLength: 2048, publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } });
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

function pretendMac(t) {
  const d = scratch(t), k = generateKeyPairSync('rsa', { modulusLength: 2048, publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } });
  const root = join(d, 'kingmaker');
  mkdirSync(root);
  const key = put(join(d, 'key.pem'), k.privateKey); chmodSync(key, 0o600);
  const pin = readPins().find((p) => p.name.startsWith('Developer ID Application:'));
  const run = (cmd, args) => {
    const line = [cmd, ...args].join(' ');
    if (line.includes('find-identity')) return { ok: true, out: `1) ${pin.sha1} "${pin.name}"`, err: '' };
    if (line.includes('releases/latest')) return { ok: true, out: 'v4.6.3', err: '' };
    if (line.includes('rev-parse')) return { ok: true, out: 'c'.repeat(40), err: '' };
    return { ok: true, out: '', err: '' };
  };
  return { env: { KINGMAKER_RELEASE_SIGNING_KEY: key }, run, key, d, opts: { platform: 'darwin', root, tag: 'v4.6.4', freeGb: 100, releaseKey: k.publicKey } };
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

test('a published release is sent to installed copies, and it is said only when the server really has it', (t) => {
  const d = scratch(t), f = { dir: d, notes: put(join(d, 'n.md'), 'Kingmaker 9\n\n- It is **faster**.\n- It is `kinder`.\n') }; put(join(d, 'kingmaker-manifest.json.sig'), 'x');
  const go = ({ live = 'v9.0.0', served = 'v9.0.0', sent = true } = {}) => {
    const ran = [], said = []; let error = '', code = null;
    const run = (c, a, o = {}) => { ran.push([c, ...a].join(' ')); if (c === 'gh') return { ok: true, out: live, err: '' }; if (a[0] === 'scripts/publish-update.sh') { assert.equal(o.env.CLOUDFLARE_API_TOKEN, undefined); assert.match(o.env.WRANGLER, /ronin-personal/); return { ok: sent, out: '', err: '' }; } return { ok: true, out: JSON.stringify({ tag: served }), err: '' }; };
    try { code = reach({ env: { CLOUDFLARE_API_TOKEN: 'stray' }, run, tag: 'v9.0.0', f, print: (x) => said.push(x) }); } catch (e) { error = e.message; }
    return { ran, said: said.join('\n'), error, code };
  };
  const good = go(); assert.equal(good.code, 0); assert.match(good.said, /is out/); assert.equal(readFileSync(join(d, 'NOTES.txt'), 'utf8'), 'It is faster. It is kinder.\n');
  const early = go({ live: 'v8.0.0' }); assert.equal(early.code, 1); assert.equal(early.ran.length, 1, 'nothing is sent before GitHub has it');
  for (const bad of [{ sent: false }, { served: 'v8.0.0' }]) assert.match(go(bad).error, /mac-release\.mjs reach/);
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
