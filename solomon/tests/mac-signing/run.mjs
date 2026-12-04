// MAC SIGNING — the existing "Solomon Local" identity is the default (pinned hash), ad-hoc only with a loud
// warning, the designated-requirement check tells a stable cert DR from an ad-hoc cdhash, and the packaging
// path signs → verifies → builds the DMG FROM THE SIGNED APP. No real signing here: no keychain use.
// On macOS it also builds a tiny DMG from an ad-hoc temp .app to prove the DMG path + the in-DMG check.
// Run: node tests/mac-signing/run.mjs
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkDesignatedRequirement, DEFAULT_SIGNING_IDENTITY, makeDmgFromApp, parseIdentities, PINNED_SOLOMON_LOCAL_SHA1, resolveLocalSigning } from '../../scripts/solomon-mac-signing.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
let pass = 0;
const ok = (name, cond, detail = '') => { assert.ok(cond, `${name} ${detail}`); pass += 1; console.log(`  PASS ${name}`); };
const read = (p) => readFileSync(join(ROOT, p), 'utf8');

const TWO = `Policy: Code Signing
  Matching identities
  1) 3F7E2899428AF2EB6EBD1237977A90FFD423637B "Solomon Local" (CSSMERR_TP_NOT_TRUSTED)
  2) F7124C98CC345C946A6ECBB07F2D3E356074DC14 "Solomon Local" (CSSMERR_TP_NOT_TRUSTED)
     2 identities found

  Valid identities only
     0 valid identities found`;

console.log('1. identity resolution');
ok('default identity is the EXISTING "Solomon Local"', DEFAULT_SIGNING_IDENTITY === 'Solomon Local');
ok('parses untrusted (self-signed) identities — not -v only', parseIdentities(TWO).length === 2);
const r1 = resolveLocalSigning({ env: {}, identitiesText: TWO });
ok('two same-named certs → the PINNED hash, never "ambiguous"', r1.mode === 'identity' && r1.hash === PINNED_SOLOMON_LOCAL_SHA1 && r1.pinned && /PINNED/.test(r1.warnings[0]));
const onlyLogin = TWO.split('\n').filter((l) => !l.includes('F7124C98')).join('\n');
ok('pinned cert absent → first match, still an identity', resolveLocalSigning({ env: {}, identitiesText: onlyLogin }).hash.startsWith('3F7E2899'));
const missing = resolveLocalSigning({ env: {}, identitiesText: 'Policy: Code Signing\n  0 identities found' });
ok('identity missing → ad-hoc with a LOUD warning', missing.mode === 'adhoc' && /AD-HOC SIGNING FALLBACK/.test(missing.warnings[0]) && /change on EVERY rebuild|changes on EVERY rebuild/.test(missing.warnings[0]));
ok('explicit SHA-1 honoured', resolveLocalSigning({ env: { SOLOMON_SIGNING_IDENTITY: '3F7E2899428AF2EB6EBD1237977A90FFD423637B' }, identitiesText: TWO }).hash.startsWith('3F7E'));
ok('explicit "-" = deliberate ad-hoc, still warned', resolveLocalSigning({ env: { SOLOMON_SIGNING_IDENTITY: '-' }, identitiesText: TWO }).mode === 'adhoc');

console.log('2. designated requirement check');
const stable = 'designated => identifier "com.ronin.solomon" and certificate leaf = H"f7124c98cc345c946a6ecbb07f2d3e356074dc14"';
ok('certificate-leaf DR → stable', checkDesignatedRequirement(stable).ok);
ok('ad-hoc cdhash DR → NOT stable', !checkDesignatedRequirement('designated => cdhash H"e31a201e6f8c6ae5e3fd22ea238219443da75c21"').ok && checkDesignatedRequirement('designated => cdhash H"e31a"').cdhashOnly);
ok('wrong identifier → NOT stable', !checkDesignatedRequirement(stable.replace('com.ronin.solomon', 'com.other.app')).ok);

console.log('3. packaging path (static)');
const builder = read('desktop/run-electron-builder.mjs');
// The merged wrapper takes its env/paths as injectable options (main's argument handling), so the resolver runs on
// the wrapper's env and the proof on macAppPath; the check still requires the resolver default and the DR proof.
ok('electron-builder wrapper defaults to the resolver (not ad-hoc)', /options\.resolveSigning \?\? \(\(signingEnv\) => resolveLocalSigning\(\{ env: signingEnv \}\)\)/.test(builder)
  && /const signing = resolveSigning\(env\);/.test(builder) && /signing\?\.mode === 'identity' \? String\(signing\.hash\) : ''/.test(builder) && /verifySignedApp\(macAppPath\)/.test(builder));
// The merged wrapper reads the flag from its injectable env, trimmed: String(env.SOLOMON_DEFER_MAC_SIGN ?? '').trim() === '1'.
ok('wrapper can defer signing to the signed pipeline', /SOLOMON_DEFER_MAC_SIGN(?: \?\? ''\)\.trim\(\))? === '1'/.test(builder));
const pm = read('scripts/solomon-package-mac.mjs');
// main's packaging (PR #221, kept by the merge) does this inside the wrapper: package:mac hands its targets to
// run-electron-builder, which builds the app dir, signs + verifies it, and only then makes the dmg/zip FROM that app.
ok('package:mac builds the app dir, then the DMG FROM THE SIGNED APP', /run-electron-builder\.mjs'\), '--mac', \.\.\.macTargets/.test(pm)
  && /\['dmg-from-signed-app'\]/.test(builder) && /function dmgFromSignedApp\(/.test(builder)
  && builder.indexOf('signAndVerifyPrivateMacBundle();') > 0 && builder.indexOf('signAndVerifyPrivateMacBundle();') < builder.indexOf("if (macPlan.steps.includes('dmg-from-signed-app')) dmgFromSignedApp("));
const signed = read('scripts/solomon-package-mac-signed.mjs');
const order = ['solomon-package-mac.mjs', 'solomon-mac-selfsigned-sign.mjs', 'verifySignedApp(appPath)', 'makeDmgFromApp('].map((s) => signed.indexOf(s));
ok('package:mac:signed = package → selfsigned-sign → verify → DMG, in that order', order.every((i, k) => i > 0 && (k === 0 || i > order[k - 1])), JSON.stringify(order));
ok('package:mac:signed fails closed without the identity', /FAIL_CLOSED/.test(signed));
const pkg = JSON.parse(read('package.json'));
ok('npm scripts wired', pkg.scripts['package:mac:signed'] && pkg.scripts['solomon:mac-verify-signing'] && pkg.scripts['kb:verify'] && pkg.scripts['solomon:clean-boot']);
ok('hardened runtime + entitlements unchanged', pkg.build.mac.hardenedRuntime === true && pkg.build.mac.entitlements === 'desktop/entitlements.mac.plist');
ok('docs/INSTALL_SIGNING.md explains it', /Solomon Local/.test(read('docs/INSTALL_SIGNING.md')) && /certificate leaf/.test(read('docs/INSTALL_SIGNING.md')));

if (process.platform === 'darwin') {
  console.log('4. DMG from an app (tiny ad-hoc temp bundle — no keychain)');
  const dir = mkdtempSync(join(tmpdir(), 'mac-signing-'));
  const app = join(dir, 'mac-arm64', 'Tiny.app');
  mkdirSync(join(app, 'Contents', 'MacOS'), { recursive: true });
  writeFileSync(join(app, 'Contents', 'Info.plist'), `<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd"><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>com.ronin.solomon</string><key>CFBundleExecutable</key><string>Tiny</string><key>CFBundlePackageType</key><string>APPL</string></dict></plist>`);
  writeFileSync(join(app, 'Contents', 'MacOS', 'Tiny'), '#!/bin/sh\nexit 0\n');
  chmodSync(join(app, 'Contents', 'MacOS', 'Tiny'), 0o755);
  const sign = spawnSync('codesign', ['--force', '--sign', '-', app], { encoding: 'utf8' });
  ok('temp app ad-hoc signed', sign.status === 0, sign.stderr);
  const dmg = makeDmgFromApp({ appPath: app, dmgPath: join(dir, 'Tiny.dmg') });
  ok('DMG built + checksum verified', dmg.checksumVerified === true, JSON.stringify(dmg));
  ok('the app INSIDE the DMG was mounted and checked: ad-hoc → reported NOT stable', dmg.inside && dmg.inside.adhoc === true && dmg.ok === false && dmg.inside.drCheck.cdhashOnly === true, JSON.stringify(dmg));
}

console.log(`\nmac-signing: ${pass} passed`);
