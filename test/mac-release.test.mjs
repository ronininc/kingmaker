// The Mac release script, with a pretend Mac: what gets signed and in which order, what "check" says is missing, and
// that nothing is accepted or listed without a yes and the right key. Real signing and notarizing only happen on a Mac.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { INSTALL_IDENTITY_ID, machKind, signCommands, signPlan } from '../scripts/mac-sign-plan.mjs';
import { RECORD_FILE, RECORD_SIG_FILE, isReleaseKey, releaseRecordProblems, writeReleaseRecord } from '../scripts/release-record.mjs';
import { askWithButtons, cloudflare, look, reach, signApp, spoken, usableCertificates } from '../scripts/mac-release.mjs';
import { readPins } from '../lib/release-identity.mjs';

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
});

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
  const root = join(d, 'kingmaker'), engine = join(d, 'engine'), installed = join(d, 'Installed', 'Kingmaker.app');
  mkdirSync(root);
  put(join(engine, 'scripts', 'solomon-package-ghost.mjs'), ''); put(join(engine, 'desktop', 'public-authority-bootstrap.mjs'), '');
  put(join(installed, 'Contents/Resources/kingmaker-runtime/authority-bootstrap.json'), 'keys');
  const key = put(join(d, 'key.pem'), k.privateKey); chmodSync(key, 0o600);
  const pin = readPins().find((p) => p.name.startsWith('Developer ID Application:'));
  const run = (cmd, args) => {
    const line = [cmd, ...args].join(' ');
    if (line.includes('find-identity')) return { ok: true, out: `1) ${pin.sha1} "${pin.name}"`, err: '' };
    if (line.includes('releases/latest')) return { ok: true, out: 'v4.6.3', err: '' };
    if (line.includes('rev-parse')) return { ok: true, out: 'c'.repeat(40), err: '' };
    return { ok: true, out: '', err: '' };
  };
  const env = { KINGMAKER_ENGINE_SRC: engine, KINGMAKER_NOTARY_PROFILE: 'ronin', KINGMAKER_RELEASE_SIGNING_KEY: key, KINGMAKER_INSTALLED_APP: installed };
  return { env, run, key, d, opts: { platform: 'darwin', root, tag: 'v4.6.4', home: d, freeGb: 100, releaseKey: k.publicKey, authority: createHash('sha256').update('keys').digest('hex') } };
}

test('check passes on a Mac that has everything', (t) => {
  const mac = pretendMac(t), r = look({ ...mac.opts, env: mac.env, run: mac.run });
  assert.deepEqual(r.problems, []);
  assert.equal(r.found.previous, 'v4.6.3');
  assert.match(r.notes[0], /Whisper/);
});

test('check names each missing thing, all at once', (t) => {
  const mac = pretendMac(t), said = (env = {}, opts = {}, run = mac.run) => look({ ...mac.opts, ...opts, env: { ...mac.env, ...env }, run }).problems.join('\n');
  const all = look({ ...mac.opts, env: { KINGMAKER_INSTALLED_APP: join(mac.d, 'nowhere') }, run: () => ({ ok: false, out: '', err: '' }) }).problems;
  assert.ok(all.length >= 7, all.join('\n'));
  assert.match(said({}, { tag: 'v4.6.3' }), /already published/);
  assert.match(said({}, { freeGb: 3 }), /Only 3 GB/);
  assert.match(said({}, { authority: '0'.repeat(64) }), /trust keys/);
  assert.match(said({}, { releaseKey: undefined }), /not the release key/);
  assert.match(said({}, {}, (c, a, o) => (a.includes('--dry-run') ? { ok: false, out: '', err: 'FAIL_CLOSED: voice-runtime is required but not staged.' } : mac.run(c, a, o))), /voice-runtime is required/);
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
