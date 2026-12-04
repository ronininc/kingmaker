// Write the macOS packaging proof that tests/mac-microphone-boundary (MIC-24..26) reads — FROM the built,
// signed Solomon.app, never from the source config.
//
//   .test-runtime/proofs/mac-packaging/Info.plist.json    the app's own Contents/Info.plist (plutil → JSON)
//   .test-runtime/proofs/mac-packaging/entitlements.plist the EFFECTIVE entitlements embedded in its signature
//                                                         (codesign -d --entitlements), not desktop/entitlements.mac.plist
//   .test-runtime/proofs/mac-packaging/proof.json         provenance: which app, when, sha256 of both inputs
//
// `npm run package:mac` runs this after a successful package (every target — `dir` included). Run it on its own after
// any mac package:  npm run solomon:mac-packaging-proof   [--app <path/to/Solomon.app>]
//
// Honest by construction: the previous proof is removed FIRST, so a failed read (no app, no plutil, an unsigned app,
// unparsable output) leaves NO proof — the suite then skips and names the command — rather than a stale or invented one.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const defaultRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const MAC_PACKAGING_PROOF_REL = path.join('.test-runtime', 'proofs', 'mac-packaging');
export const MAC_PACKAGING_PROOF_COMMAND = 'SOLOMON_MAC_TARGET=dir npm run package:mac   (or, after any mac package: npm run solomon:mac-packaging-proof)';

/** electron-builder's mac output dir for an arch (x64 is unsuffixed) — same rule as desktop/run-electron-builder.mjs. */
export function macUnpackedDir(arch) {
  return !arch || arch === 'x64' ? 'mac' : `mac-${arch}`;
}

/** The built app to prove: --app wins; else desktop/dist/<mac dir for arch>/Solomon.app; else any other mac dir. */
export function findBuiltMacApp({ rootDir = defaultRoot, arch = process.arch, explicit = '', exists = fs.existsSync } = {}) {
  if (explicit) return exists(explicit) ? path.resolve(explicit) : null;
  const dist = path.join(rootDir, 'desktop', 'dist');
  const preferred = macUnpackedDir(arch);
  for (const dir of [preferred, 'mac-arm64', 'mac', 'mac-universal']) {
    const app = path.join(dist, dir, 'Solomon.app');
    if (exists(app)) return app;
  }
  return null;
}

function run(cmd, args) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  return { ok: !r.error && r.status === 0, stdout: r.stdout ?? '', stderr: String(r.stderr ?? r.error?.message ?? '').trim() };
}

const sha256 = (text) => createHash('sha256').update(text).digest('hex');

/**
 * Read the proof inputs from `appPath` and write them under `outDir`. Returns { ok, reason?, files? }.
 * `exec` is injectable (tests); the default runs the real plutil / codesign.
 */
export function writeMacPackagingProof({ appPath, outDir, exec = run, now = () => new Date().toISOString() }) {
  for (const f of ['Info.plist.json', 'entitlements.plist', 'proof.json']) fs.rmSync(path.join(outDir, f), { force: true });
  if (!appPath || !fs.existsSync(appPath)) return { ok: false, reason: `no built Solomon.app found${appPath ? ` at ${appPath}` : ' under desktop/dist/mac*/'}` };
  const infoPlist = path.join(appPath, 'Contents', 'Info.plist');
  if (!fs.existsSync(infoPlist)) return { ok: false, reason: `${infoPlist} is missing — not a complete app bundle` };

  const plutil = exec('plutil', ['-convert', 'json', '-o', '-', infoPlist]);
  if (!plutil.ok) return { ok: false, reason: `plutil could not read ${infoPlist}: ${plutil.stderr || 'failed'}` };
  let info;
  try { info = JSON.parse(plutil.stdout); } catch { return { ok: false, reason: 'plutil did not return JSON for Info.plist' }; }
  if (!info || typeof info !== 'object' || typeof info.CFBundleIdentifier !== 'string') return { ok: false, reason: 'Info.plist has no CFBundleIdentifier — not a Solomon app bundle' };

  // The entitlements the SIGNATURE carries. `--xml` (macOS 12+) first; the older `:-` form as a fallback.
  let ent = exec('codesign', ['-d', '--entitlements', '-', '--xml', appPath]);
  if (!ent.ok || !/<plist|<dict/.test(ent.stdout)) ent = exec('codesign', ['-d', '--entitlements', ':-', appPath]);
  if (!ent.ok) return { ok: false, reason: `codesign could not read the app's signature (${ent.stderr || 'failed'}) — is it signed? (npm run package:mac signs it)` };
  const entitlements = ent.stdout.slice(Math.max(0, ent.stdout.search(/<\?xml|<plist|<dict/)));
  if (!/<dict/.test(entitlements)) return { ok: false, reason: 'the app signature embeds no entitlements plist' };

  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, 'Info.plist.json'), `${JSON.stringify(info, null, 2)}\n`);
  fs.writeFileSync(path.join(outDir, 'entitlements.plist'), entitlements.endsWith('\n') ? entitlements : `${entitlements}\n`);
  const proof = {
    kind: 'mac-packaging-proof',
    generatedAt: now(),
    app: appPath,
    infoPlist: { source: infoPlist, via: 'plutil -convert json', sha256: sha256(fs.readFileSync(infoPlist)) },
    entitlements: { via: 'codesign -d --entitlements', sha256: sha256(entitlements) },
    bundleId: info.CFBundleIdentifier,
    version: info.CFBundleShortVersionString ?? null,
  };
  fs.writeFileSync(path.join(outDir, 'proof.json'), `${JSON.stringify(proof, null, 2)}\n`);
  return { ok: true, files: ['Info.plist.json', 'entitlements.plist', 'proof.json'].map((f) => path.join(outDir, f)), proof };
}

export function main({ argv = process.argv.slice(2), env = process.env, rootDir = defaultRoot, arch, exec } = {}) {
  const appFlag = argv.indexOf('--app');
  const explicit = appFlag >= 0 ? String(argv[appFlag + 1] ?? '') : '';
  const macArch = arch ?? (String(env.SOLOMON_MAC_ARCH ?? '').trim() || process.arch);
  const appPath = findBuiltMacApp({ rootDir, arch: macArch, explicit });
  const outDir = path.join(rootDir, MAC_PACKAGING_PROOF_REL);
  const result = writeMacPackagingProof({ appPath, outDir, ...(exec ? { exec } : {}) });
  if (!result.ok) {
    console.error(`[mac-packaging-proof] NOT WRITTEN: ${result.reason}.`);
    console.error(`[mac-packaging-proof] Build the app first:  ${MAC_PACKAGING_PROOF_COMMAND}`);
    return 1;
  }
  console.log(`[mac-packaging-proof] wrote ${path.relative(rootDir, outDir)} from ${appPath} (bundle ${result.proof.bundleId})`);
  return 0;
}

function invokedDirectly() {
  if (!process.argv[1]) return false;
  try { return fs.realpathSync(fileURLToPath(import.meta.url)) === fs.realpathSync(path.resolve(process.argv[1])); } catch { return false; }
}

if (invokedDirectly()) process.exit(main());
