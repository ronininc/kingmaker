// Kingmaker stands alone: a public release carries no Ronin Launcher (it is private), installs without one, and starts
// without one. These run anywhere; test/installer.test.mjs runs the real installer on a Mac.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { buildManifest, issuanceProblems, manifestProblems, shipProblems } from '../lib/release-manifest.mjs';
import { main as releaseParts } from '../scripts/release-parts.mjs';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8'), h = 'a'.repeat(64), c = 'b'.repeat(40);
const pin = { sourceRepo: 'ronininc/ronin-launcher', sourceCommit: c, name: 'Ronin Launcher.app', bundleId: 'org.ronininc.launcher', format: 'zip', required: true, version: '0.3.30', archive: 'Ronin-Launcher.zip', sha256: h, size: 12, url: null };
const origin = { repo: 'ronininc/kingmaker', commit: c, version: '9.9.9' };
const build = (more = {}) => buildManifest({ version: '9.9.9', tag: 'v9.9.9', repo: 'ronininc/kingmaker', app: { bundleId: 'com.ronininc.solghost', version: '9.9.9' }, archive: { name: 'Kingmaker-9.9.9.tar.gz', size: 3, sha256: h }, parts: [{ name: 'Kingmaker-9.9.9.tar.gz.part01', size: 3, sha256: h }], partSize: 3, issuance: { tree: origin, installer: origin, launcher: null }, ...more });
const ship = (m) => shipProblems(m, { pkgVersion: '9.9.9', enroll: { url: 'https://u.example', code: 'x' } });

test('a release without a Launcher is complete', () => {
  const m = build(); assert.equal(m.launcher, null);
  assert.deepEqual(manifestProblems(m), []); assert.deepEqual(issuanceProblems(m, { required: true }), []); assert.deepEqual(ship(m), []);
});
test('the Launcher can never ship in the public repository', async () => {
  const issuance = { tree: origin, installer: origin, launcher: { repo: pin.sourceRepo, commit: c, version: pin.version } };
  assert.match(ship(build({ launcher: pin, issuance })).join(), /private: a public release must not/);
  assert.deepEqual(ship(build({ launcher: pin, issuance, repo: 'ronininc/kingmaker-private' })), []);
  assert.throws(() => build({ launcher: { ...pin, sha256: 'x' } }), /launcher\.sha256/, 'a pin that is given is still checked');
});
test('the installer skips a Launcher the release does not carry, and still checks one it does', () => {
  const sh = read('installer/engine.sh'), a = sh.indexOf('LAUNCHER_STAGED=""\nL_ARCHIVE='), b = sh.indexOf('fail_at launcher\n'); assert.ok(a > 0 && b > a);
  const run = (archive) => spawnSync('bash', ['-uc', `mf() { [ "$1" = launcher.archive ] && printf '%s' '${archive}'; }; mfn() { echo 0; }; note() { echo "note: $*"; }; fail() { echo "fail: $*"; exit 1; }\n${sh.slice(a, b)}\necho "staged=[$LAUNCHER_STAGED]"`], { encoding: 'utf8' });
  for (const none of ['', 'null']) { const r = run(none); assert.equal(r.status, 0, r.stderr); assert.match(r.stdout, /installs Kingmaker by itself[\s\S]*staged=\[\]/); }
  assert.match(run('../x.zip').stdout, /fail: The release manifest has a bad/); assert.match(run('Ronin-Launcher.zip').stdout, /fail: .*pin is incomplete/);
});
test('the app starts its engine by itself when no signed Launcher is on this Mac', () => {
  const swift = read('app/Kingmaker.swift'), at = swift.indexOf('if let launcher = signedLauncherForEngine() {'); assert.ok(at > 0);
  assert.match(swift.slice(at, at + 700), /\} else \{[\s\S]*p\.arguments = \[cli, "start", "--agent"\] \+ engineArguments/);
  assert.doesNotMatch(swift, /Ronin Launcher is (required|unavailable)/);
});
test('the release tool refuses to put the Launcher in the public repository', () => {
  assert.match(read('scripts/release-parts.mjs'), /if \(pinFile && PUBLIC_REPO\.test\(arg\(argv, '--repo', DEFAULT_REPO\)\)\)[^\n]*return 1/); assert.equal(typeof releaseParts, 'function');
});
