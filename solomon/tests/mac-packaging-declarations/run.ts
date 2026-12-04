#!/usr/bin/env tsx
// MAC PACKAGING DECLARATIONS — static proof that the packaged app DECLARES what osascript/AX control
// needs under the hardened runtime (the grant itself is operator-given on the Mac and is not provable
// here):
//   - desktop/entitlements.mac.plist grants com.apple.security.automation.apple-events (<true/>);
//   - package.json build.mac.extendInfo carries a non-empty NSAppleEventsUsageDescription, and the
//     existing microphone/camera strings are kept;
//   - scripts/solomon-mac-tcc-reset.mjs resets Accessibility, AppleEvents and ScreenCapture (and still
//     Microphone/Camera), listed through its --services-json flag (runs on any host).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
let passed = 0;
const failures: string[] = [];
function check(label: string, fn: () => void): void {
  try { fn(); passed += 1; console.log(`PASS ${label}`); }
  catch (error) { failures.push(label); console.log(`FAIL ${label}\n     ${error instanceof Error ? error.message.split('\n')[0] : String(error)}`); }
}

check('entitlements.mac.plist grants com.apple.security.automation.apple-events = true', () => {
  const plist = readFileSync(join(root, 'desktop/entitlements.mac.plist'), 'utf8');
  assert.match(plist, /<key>com\.apple\.security\.automation\.apple-events<\/key>\s*<true\/>/);
  assert.match(plist, /<key>com\.apple\.security\.device\.audio-input<\/key>\s*<true\/>/, 'the existing microphone entitlement is kept');
});

check('package.json build.mac.extendInfo declares NSAppleEventsUsageDescription (and keeps mic/camera)', () => {
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  const info = pkg?.build?.mac?.extendInfo ?? {};
  assert.equal(typeof info.NSAppleEventsUsageDescription, 'string');
  assert.ok(info.NSAppleEventsUsageDescription.trim().length >= 40, 'a real usage string, not a placeholder');
  assert.ok(info.NSMicrophoneUsageDescription && info.NSCameraUsageDescription, 'existing usage strings kept');
});

check('solomon-mac-tcc-reset.mjs resets Accessibility, AppleEvents and ScreenCapture', () => {
  const r = spawnSync(process.execPath, [join(root, 'scripts/solomon-mac-tcc-reset.mjs'), '--services-json'], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const services = JSON.parse(r.stdout) as string[];
  for (const s of ['Accessibility', 'AppleEvents', 'ScreenCapture', 'Microphone', 'Camera']) assert.ok(services.includes(s), `${s} in ${JSON.stringify(services)}`);
});

console.log(`\nMAC PACKAGING DECLARATIONS: ${passed}/3 PASS`);
if (failures.length) process.exit(1);
