#!/usr/bin/env node
// SOLOMON macOS SIGNING — identity resolution, signature verification, and the DMG-from-signed-app step.
//
// The stable identity ALREADY EXISTS: "Solomon Local" (self-signed code-signing cert in the login keychain,
// created by scripts/solomon-mac-selfsigned-identity.mjs; macOS marks it CSSMERR_TP_NOT_TRUSTED, which is
// expected and does not stop codesign). The operator creates nothing.
//
// Why it matters: TCC keys every permission grant (Accessibility / Screen Recording / Microphone / Camera) to
// the app's DESIGNATED REQUIREMENT. Ad-hoc signing gives `cdhash H"…"` — a new value every rebuild, so every
// grant silently breaks. Signing with "Solomon Local" gives
//     designated => identifier "com.ronin.solomon" and certificate leaf = H"<sha1 of the cert>"
// which is identical across rebuilds, so a grant given once persists.
//
// CLI:
//   node scripts/solomon-mac-signing.mjs --resolve                 which identity packaging will use (or ad-hoc + why)
//   node scripts/solomon-mac-signing.mjs --verify [App.app]        codesign --verify --deep --strict, -dvvv, -d -r-
//   node scripts/solomon-mac-signing.mjs --dmg [App.app] [out.dmg] build the DMG from the (already signed) app
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync, symlinkSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const DEFAULT_SIGNING_IDENTITY = 'Solomon Local';
export const BUNDLE_ID = 'com.ronin.solomon';
// Two certificates are named "Solomon Local" on the operator's Mac (login keychain 3F7E2899…, and the
// dedicated solomon-signing keychain F7124C98…). Signing by NAME picks whichever the keychain search lists
// first — which can change — and a different cert means a different designated requirement (grants lost).
// So the canonical one is PINNED by hash. Override with SOLOMON_SIGNING_IDENTITY_SHA1 (or a 40-hex
// SOLOMON_SIGNING_IDENTITY). Only used when that hash is actually present; otherwise the first match wins.
export const PINNED_SOLOMON_LOCAL_SHA1 = 'F7124C98CC345C946A6ECBB07F2D3E356074DC14';
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const DEFAULT_APP = join(ROOT, 'desktop', 'dist', 'mac-arm64', 'Solomon.app');

/** Parse `security find-identity -p codesigning` (NOT -v: a self-signed cert is untrusted yet usable). */
export function parseIdentities(text) {
  const rows = [];
  const seen = new Set();
  for (const m of String(text || '').matchAll(/^\s*\d+\)\s+([0-9A-Fa-f]{40})\s+"([^"]*)"(.*)$/gm)) {
    const hash = m[1].toUpperCase();
    // find-identity prints a "Valid identities only" section too — de-dupe by hash.
    if (seen.has(hash)) continue;
    seen.add(hash);
    rows.push({ hash, name: m[2], note: m[3].trim() });
  }
  return rows;
}

/**
 * Decide how a private (non-notarized) build is signed.
 * env.SOLOMON_SIGNING_IDENTITY (default "Solomon Local") → the identity, resolved to ONE SHA-1 hash so a
 * duplicate same-named cert can never make codesign "ambiguous". Missing → ad-hoc, with a LOUD warning.
 */
export function resolveLocalSigning({ env = process.env, identitiesText = null } = {}) {
  const requested = String(env.SOLOMON_SIGNING_IDENTITY ?? '').trim() || DEFAULT_SIGNING_IDENTITY;
  if (requested === '-' || requested.toLowerCase() === 'adhoc') {
    return { mode: 'adhoc', requested, identity: '-', hash: null, warnings: [adhocWarning('SOLOMON_SIGNING_IDENTITY explicitly requests ad-hoc')] };
  }
  const text = identitiesText ?? (process.platform === 'darwin'
    ? (() => { const r = spawnSync('security', ['find-identity', '-p', 'codesigning'], { encoding: 'utf8' }); return `${r.stdout || ''}${r.stderr || ''}`; })()
    : '');
  const rows = parseIdentities(text);
  const matches = /^[0-9A-Fa-f]{40}$/.test(requested)
    ? rows.filter((r) => r.hash === requested.toUpperCase())
    : rows.filter((r) => r.name === requested);
  if (!matches.length) {
    return { mode: 'adhoc', requested, identity: '-', hash: null, warnings: [adhocWarning(`code-signing identity "${requested}" not found in the keychain`)] };
  }
  const pin = String(env.SOLOMON_SIGNING_IDENTITY_SHA1 ?? '').trim().toUpperCase() || (requested === DEFAULT_SIGNING_IDENTITY ? PINNED_SOLOMON_LOCAL_SHA1 : '');
  const chosen = matches.find((m) => m.hash === pin) ?? matches[0];
  const warnings = matches.length > 1
    ? [`NOTE: ${matches.length} certificates are named "${requested}" (${matches.map((m) => m.hash.slice(0, 8)).join(', ')}); signing by ${chosen.hash === pin ? 'the PINNED' : 'the first'} hash ${chosen.hash} so the designated requirement stays the same on every build. Keep that certificate.`]
    : [];
  return { mode: 'identity', requested, identity: chosen.hash, hash: chosen.hash, name: chosen.name, pinned: chosen.hash === pin, warnings };
}

export function adhocWarning(why) {
  const bar = '!'.repeat(92);
  return [bar,
    `!! AD-HOC SIGNING FALLBACK — ${why}.`,
    '!! The app\'s designated requirement will be a cdhash that changes on EVERY rebuild, so macOS forgets',
    '!! Accessibility / Screen Recording / Microphone / Camera grants after each install.',
    `!! Fix: make sure the existing "${DEFAULT_SIGNING_IDENTITY}" identity is in the login keychain`,
    '!!      (security find-identity -p codesigning), or run: npm run solomon:mac-selfsigned-identity',
    bar].join('\n');
}

/** Is this designated requirement the stable, certificate-based one (not an ad-hoc cdhash)? */
export function checkDesignatedRequirement(drText, bundleId = BUNDLE_ID) {
  // Judge ONLY the designated line: `codesign -d -r-` also prints e.g. `host => … anchor apple` for a script
  // executable, which must not count. A leading "# " means an implicit (ad-hoc) designated requirement.
  const raw = String(drText || '');
  const line = (raw.match(/^#?\s*designated\s*=>.*$/m) || [raw])[0];
  const t = line;
  const identifierOk = t.includes(`identifier "${bundleId}"`);
  const certificateBased = /certificate\s+leaf\s*=\s*H"[0-9A-Fa-f]{40}"/.test(t) || /certificate\s+(leaf|root|\d+)\s*\[/.test(t) || /anchor\s+apple/.test(t);
  const cdhashOnly = /cdhash\s+H"/.test(t) && !certificateBased;
  return { ok: identifierOk && certificateBased && !cdhashOnly, identifierOk, certificateBased, cdhashOnly };
}

function run(cmd, args) {
  const r = spawnSync(cmd, args, { encoding: 'utf8' });
  return { code: r.status ?? 1, out: `${r.stdout || ''}${r.stderr || ''}`.trim() };
}

/** Full signature proof of a built app. Returns a report; `ok` only when TCC grants will persist. */
export function verifySignedApp(appPath = DEFAULT_APP, { bundleId = BUNDLE_ID } = {}) {
  if (process.platform !== 'darwin') return { ok: false, deferred: true, reason: 'codesign is macOS-only' };
  if (!existsSync(appPath)) return { ok: false, reason: `app not found: ${appPath}` };
  const strict = run('codesign', ['--verify', '--deep', '--strict', '--verbose=2', appPath]);
  const details = run('codesign', ['-dvvv', appPath]);
  const dr = run('codesign', ['-d', '-r-', appPath]);
  const ent = run('codesign', ['-d', '--entitlements', ':-', appPath]);
  const drCheck = checkDesignatedRequirement(dr.out, bundleId);
  const adhoc = /Signature=adhoc/.test(details.out);
  const hardened = /flags=0x[0-9a-f]*\(.*runtime.*\)/i.test(details.out);
  const authority = (details.out.match(/^Authority=(.*)$/m) || [])[1] ?? null;
  const report = {
    appPath,
    strictVerify: strict.code === 0,
    adhoc,
    hardenedRuntime: hardened,
    authority,
    identifier: (details.out.match(/^Identifier=(.*)$/m) || [])[1] ?? null,
    designatedRequirement: (dr.out.match(/designated\s*=>\s*(.*)$/m) || [])[1] ?? dr.out,
    drCheck,
    micEntitlement: ent.out.includes('com.apple.security.device.audio-input'),
    cameraEntitlement: ent.out.includes('com.apple.security.device.camera'),
  };
  report.ok = report.strictVerify && !adhoc && hardened && drCheck.ok && report.micEntitlement && report.cameraEntitlement;
  return report;
}

export function formatVerify(r) {
  if (r.deferred) return `DEFERRED-TO-MAC: ${r.reason}`;
  if (r.reason) return `FAIL: ${r.reason}`;
  return [
    `codesign --verify --deep --strict : ${r.strictVerify ? 'VALID' : 'INVALID'}`,
    `signature                         : ${r.adhoc ? 'AD-HOC (grants will NOT persist)' : `certificate — ${r.authority}`}`,
    `identifier                        : ${r.identifier}`,
    `hardened runtime                  : ${r.hardenedRuntime ? 'yes' : 'NO'}`,
    `designated requirement            : ${r.designatedRequirement}`,
    `  certificate-based (not cdhash)  : ${r.drCheck.certificateBased && !r.drCheck.cdhashOnly ? 'yes' : 'NO'}`,
    `  identifier "${BUNDLE_ID}"      : ${r.drCheck.identifierOk ? 'yes' : 'NO'}`,
    `entitlements mic / camera         : ${r.micEntitlement ? 'yes' : 'NO'} / ${r.cameraEntitlement ? 'yes' : 'NO'}`,
    r.ok ? 'RESULT: STABLE — macOS permission grants persist across rebuilds.' : 'RESULT: NOT STABLE — see the NO lines above.',
  ].join('\n');
}

/**
 * Build a drag-to-Applications DMG from the SIGNED app (electron-builder's own DMG is made before the final
 * signature, so it would carry the unsigned bytes). Staging uses an APFS clone (cp -c): no extra disk.
 */
export function makeDmgFromApp({ appPath = DEFAULT_APP, dmgPath, volname = 'Solomon', verifyInside = true } = {}) {
  if (process.platform !== 'darwin') return { ok: false, deferred: true, reason: 'hdiutil is macOS-only' };
  if (!existsSync(appPath)) return { ok: false, reason: `app not found: ${appPath}` };
  const out = dmgPath ?? join(dirname(dirname(appPath)), `${basename(appPath, '.app')}.dmg`);
  const staging = mkdtempSync(join(dirname(dirname(appPath)), '.dmg-staging-'));
  try {
    const clone = run('cp', ['-cR', appPath, join(staging, basename(appPath))]);
    if (clone.code !== 0) { const copy = run('ditto', [appPath, join(staging, basename(appPath))]); if (copy.code !== 0) return { ok: false, reason: `staging copy failed: ${copy.out}` }; }
    symlinkSync('/Applications', join(staging, 'Applications'));
    const made = run('hdiutil', ['create', '-volname', volname, '-srcfolder', staging, '-ov', '-format', 'UDZO', out]);
    if (made.code !== 0) return { ok: false, reason: `hdiutil create failed: ${made.out}` };
  } finally { rmSync(staging, { recursive: true, force: true }); } // build-temp clone only
  const checksum = run('hdiutil', ['verify', out]);
  const result = { ok: checksum.code === 0, dmgPath: out, checksumVerified: checksum.code === 0 };
  if (verifyInside && result.ok) {
    const mnt = mkdtempSync(join(dirname(out), '.dmg-mount-'));
    const att = run('hdiutil', ['attach', '-nobrowse', '-readonly', '-noautoopen', '-mountpoint', mnt, out]);
    if (att.code === 0) {
      try { result.inside = verifySignedApp(join(mnt, basename(appPath))); }
      finally { run('hdiutil', ['detach', mnt, '-quiet']); rmSync(mnt, { recursive: true, force: true }); }
      result.ok = result.ok && result.inside.ok;
    } else { result.ok = false; result.reason = `could not mount the DMG to verify it: ${att.out}`; }
  }
  return result;
}

function main(argv = process.argv.slice(2)) {
  const pos = argv.filter((a) => !a.startsWith('--'));
  if (argv.includes('--verify')) {
    const r = verifySignedApp(pos[0] ? resolve(pos[0]) : DEFAULT_APP);
    console.log(formatVerify(r));
    return r.ok || r.deferred ? 0 : 1;
  }
  if (argv.includes('--dmg')) {
    const r = makeDmgFromApp({ appPath: pos[0] ? resolve(pos[0]) : DEFAULT_APP, dmgPath: pos[1] ? resolve(pos[1]) : undefined });
    console.log(r.deferred ? `DEFERRED-TO-MAC: ${r.reason}` : r.ok ? `DMG OK: ${r.dmgPath} (checksum verified; signed app inside verified)` : `DMG FAIL: ${r.reason ?? JSON.stringify(r.inside ?? {})}`);
    if (r.inside) console.log(formatVerify(r.inside));
    return r.ok || r.deferred ? 0 : 1;
  }
  const plan = resolveLocalSigning();
  for (const w of plan.warnings) console.warn(w);
  console.log(plan.mode === 'identity'
    ? `SIGNING: "${plan.name}" → ${plan.hash} (stable certificate-based designated requirement)`
    : 'SIGNING: ad-hoc (see warning above)');
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exit(main());
