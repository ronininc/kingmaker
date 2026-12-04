// Ad-hoc sign the built Solomon.app WITH the microphone entitlement, INSIDE-OUT,
// so the app both LAUNCHES and carries com.apple.security.device.audio-input on
// this Mac. This is AD-HOC proof only — NOT Developer ID and NOT notarization
// (no signing credential is available); the exact missing credential is reported
// and notarization is never claimed.
//
// Electron bundles must be signed deepest-first (nested frameworks + helper apps
// before the outer app), or the framework signature is rejected at launch with a
// Team ID mismatch. electron-builder skips signing when identity:null, so this
// reproducible step applies the ad-hoc signature in the correct order.

import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, statSync, openSync, readSync, closeSync, realpathSync } from 'node:fs';
import path from 'node:path';

// True if the file begins with a Mach-O / universal-binary magic — catches extensionless
// executables (e.g. PyInstaller framework binaries) that `.so`/`.dylib` matching would miss.
function isMachO(p) {
  let fd;
  try {
    fd = openSync(p, 'r');
    const b = Buffer.alloc(4);
    if (readSync(fd, b, 0, 4, 0) < 4) return false;
    const m = b.readUInt32BE(0);
    return m === 0xfeedface || m === 0xfeedfacf || m === 0xcefaedfe || m === 0xcffaedfe
        || m === 0xcafebabe || m === 0xbebafeca   // FAT_MAGIC (32-bit universal) + byte-swapped
        || m === 0xcafebabf || m === 0xbfbafeca;  // FAT_MAGIC_64 (64-bit universal) + byte-swapped
  } catch { return false; } finally { if (fd !== undefined) try { closeSync(fd); } catch { /* */ } }
}

const ROOT = process.cwd();
const APP = process.env.SOLOMON_MAC_APP || path.join(ROOT, 'desktop', 'dist', 'mac-arm64', 'Solomon.app');
const ENTITLEMENTS = path.join(ROOT, 'desktop', 'entitlements.mac.plist');

if (process.platform !== 'darwin') { console.error('SKIP: not macOS'); process.exit(0); }
if (!existsSync(APP)) { console.error(`SKIP: built app not found at ${APP} — run electron-builder --mac dir first`); process.exit(0); }
if (!existsSync(ENTITLEMENTS)) { console.error(`entitlements missing: ${ENTITLEMENTS}`); process.exit(1); }

const hasDeveloperId = Boolean(process.env.CSC_LINK || process.env.CSC_NAME);
console.log(`signing credential: ${hasDeveloperId ? 'DEVELOPER_ID_PRESENT' : 'NONE (ad-hoc only; not notarized)'}`);
// Hardened runtime requires a real Team ID: with an ad-hoc signature, dyld
// library validation rejects the (differently-signed) Electron Framework at
// launch. So for the local ad-hoc proof we embed the entitlement WITHOUT
// hardened runtime (launchable). The electron-builder config keeps
// hardenedRuntime:true so a Developer-ID-signed build gets it; that path needs a
// signing identity which is not available here.
const useHardenedRuntime = hasDeveloperId;
console.log(`hardened runtime: ${useHardenedRuntime ? 'ENABLED (Developer ID)' : 'OMITTED for ad-hoc launchability (Developer-ID-gated)'}`);

function sign(target, useEntitlements) {
  const args = ['--force', '--sign', '-', '--timestamp=none'];
  if (useHardenedRuntime) args.push('--options', 'runtime');
  if (useEntitlements) args.push('--entitlements', ENTITLEMENTS);
  args.push(target);
  const r = spawnSync('codesign', args, { encoding: 'utf8' });
  if (r.status !== 0) { console.error(`codesign failed for ${path.basename(target)}:`, (r.stderr || '').trim().split('\n').pop()); return false; }
  return true;
}

// 0) nested native code in extraResources (packaged wake + STT runtimes).
//    Sign deepest-first (dylibs → executables) before the outer app.
const voiceRuntime = path.join(APP, 'Contents', 'Resources', 'voice-runtime');
let ok = true;
// whisper.cpp dylibs first, then whisper-cli.
const sttDir = path.join(voiceRuntime, 'stt');
if (existsSync(sttDir)) {
  for (const e of readdirSync(sttDir)) {
    if (e.endsWith('.dylib')) ok = sign(path.join(sttDir, e), false) && ok;
  }
  const whisperCli = path.join(sttDir, 'whisper-cli');
  if (existsSync(whisperCli)) ok = sign(whisperCli, false) && ok;
}
// wake sidecar executable.
const sidecarExe = path.join(voiceRuntime, 'solomon-wake-spotter');
if (existsSync(sidecarExe)) {
  ok = sign(sidecarExe, false) && ok;
}
// Kokoro TTS onedir bundle: a directory holding the exe + _internal/ with many nested
// Mach-O libraries. Sign every nested .so/.dylib DEEPEST-FIRST, then the exe last, so
// `codesign --verify --deep --strict` passes on the packaged app.
const ttsBundle = path.join(voiceRuntime, 'tts', 'solomon-kokoro-tts');
const ttsExe = path.join(ttsBundle, 'solomon-kokoro-tts');
if (existsSync(ttsExe)) {
  const seen = new Set();
  const signNestedMachO = (dir) => {
    let real; try { real = realpathSync(dir); } catch { return; }
    if (seen.has(real)) return; // symlink cycle / already signed
    seen.add(real);
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      let st; try { st = statSync(p); } catch { continue; } // statSync follows symlinked dirs
      if (st.isDirectory()) signNestedMachO(p);
      else if (st.isFile() && (/\.(so|dylib)$/.test(e.name) || isMachO(p))) ok = sign(p, false) && ok;
    }
  };
  const internal = path.join(ttsBundle, '_internal');
  if (existsSync(internal)) signNestedMachO(internal);
  ok = sign(ttsExe, false) && ok; // outer exe last
}
// Packaged NeMo Guardrails standalone executable (PyInstaller onefile).
const guardrailsExe = path.join(APP, 'Contents', 'Resources', 'guardrails-runtime', 'solomon-guardrails');
if (existsSync(guardrailsExe)) {
  ok = sign(guardrailsExe, false) && ok;
}

const fw = path.join(APP, 'Contents', 'Frameworks');
// 1) nested frameworks (deepest first)
if (existsSync(fw)) {
  for (const e of readdirSync(fw)) {
    if (e.endsWith('.framework')) ok = sign(path.join(fw, e), false) && ok;
  }
  // 2) helper apps (they can carry the inherited entitlements)
  for (const e of readdirSync(fw)) {
    if (e.endsWith('.app')) ok = sign(path.join(fw, e), true) && ok;
  }
  // 3) any loose dylibs
  for (const e of readdirSync(fw)) {
    if (e.endsWith('.dylib')) ok = sign(path.join(fw, e), false) && ok;
  }
}
// 4) the outer app, with the main entitlements
ok = sign(APP, true) && ok;
if (!ok) process.exit(1);
console.log(`ad-hoc signed inside-out with entitlements${useHardenedRuntime ? ' + hardened runtime' : ' (no hardened runtime — ad-hoc launchability)'}.`);

// Verify the entitlement embedded.
const ent = spawnSync('codesign', ['-d', '--entitlements', ':-', APP], { encoding: 'utf8' });
const embedded = (ent.stdout || ent.stderr || '').includes('com.apple.security.device.audio-input');
console.log(`audio-input entitlement embedded: ${embedded ? 'YES' : 'NO'}`);

// Verify the signature is valid (launchable).
const verify = spawnSync('codesign', ['--verify', '--deep', '--strict', '--verbose=2', APP], { encoding: 'utf8' });
const valid = verify.status === 0;
console.log(`codesign --verify --deep --strict: ${valid ? 'VALID' : 'INVALID'}`);
if (!embedded || !valid) process.exit(1);
