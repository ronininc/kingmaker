#!/usr/bin/env node
// npm run package:mac:signed — the one-command private Mac build that keeps macOS permission grants.
//
//   1. package   — scripts/solomon-package-mac.mjs, app dir only, final signing DEFERRED to step 2
//   2. sign      — scripts/solomon-mac-selfsigned-sign.mjs, inside-out, hardened runtime + entitlements,
//                  with the EXISTING "Solomon Local" identity (pinned SHA-1; nothing to create)
//   3. verify    — codesign --verify --deep --strict, and `codesign -d -r-` must show
//                  identifier "com.ronin.solomon" and certificate leaf = H"…" — NOT a cdhash
//   4. DMG       — built FROM THE SIGNED APP (hdiutil), checksum-verified, mounted read-only and the app
//                  inside re-verified
// Fails closed if the identity is missing (use `npm run package:mac` for the ad-hoc fallback with a warning).
// Env passthrough: SOLOMON_SKIP_PACKAGE_PREP=true reuses the last build:all output.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { formatVerify, makeDmgFromApp, resolveLocalSigning, verifySignedApp } from './solomon-mac-signing.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
if (process.platform !== 'darwin') { console.error('MAC_BUILD_REQUIRES_MACOS'); process.exit(1); }

const signing = resolveLocalSigning({ env: process.env });
for (const w of signing.warnings) console.warn(w);
if (signing.mode !== 'identity') {
  console.error('FAIL_CLOSED: package:mac:signed needs the "Solomon Local" identity (see warning above).');
  process.exit(1);
}
const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
const appPath = join(ROOT, 'desktop', 'dist', 'mac-arm64', `${pkg.build?.productName ?? 'Solomon'}.app`);
const step = (n, label) => console.log(`\n── ${n}/4 ${label} ${'─'.repeat(Math.max(4, 60 - label.length))}`);

step(1, 'package (app dir, signing deferred)');
const packaged = spawnSync(process.execPath, [join(ROOT, 'scripts', 'solomon-package-mac.mjs')], {
  cwd: ROOT, stdio: 'inherit',
  env: { ...process.env, SOLOMON_MAC_TARGET: 'dir', SOLOMON_DEFER_MAC_SIGN: '1', SOLOMON_RELEASE_SIGNING: 'local-unsigned' },
});
if ((packaged.status ?? 1) !== 0) process.exit(packaged.status || 1);

step(2, `sign inside-out with "${signing.name}" ${signing.hash}`);
const signed = spawnSync(process.execPath, [join(ROOT, 'scripts', 'solomon-mac-selfsigned-sign.mjs')], {
  cwd: ROOT, stdio: 'inherit',
  env: { ...process.env, SOLOMON_MAC_APP: appPath, SOLOMON_SIGNING_IDENTITY: signing.hash, SOLOMON_MAC_ENTITLEMENTS: join(ROOT, 'desktop', 'entitlements.mac.plist') },
});
if ((signed.status ?? 1) !== 0) process.exit(signed.status || 1);

step(3, 'verify the designated requirement');
const proof = verifySignedApp(appPath);
console.log(formatVerify(proof));
if (!proof.ok) { console.error('FAIL: the signed app is not stable — no DMG produced.'); process.exit(1); }

step(4, 'DMG from the signed app');
const dmg = makeDmgFromApp({ appPath, dmgPath: join(ROOT, 'desktop', 'dist', `Solomon-${pkg.version}-arm64.dmg`) });
if (!dmg.ok) { console.error(`FAIL: ${dmg.reason ?? 'the app inside the DMG did not verify'}`); if (dmg.inside) console.error(formatVerify(dmg.inside)); process.exit(1); }
console.log(`\nDONE: ${dmg.dmgPath}\n  signed by "${signing.name}" (${signing.hash}); designated requirement: ${proof.designatedRequirement}`);
console.log('  First launch of this install prompts for permissions once; later rebuilds keep them.');
