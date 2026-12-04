// SOLOMON — sign the WHOLE packaged Solomon.app closure with the STABLE self-signed
// identity ("Solomon Local"), INSIDE-OUT, with hardened runtime + the mic/camera
// entitlements. This is the signing step that gives the private build a STABLE
// designated requirement so macOS TCC remembers the microphone + camera grant.
//
// ── WHY INSIDE-OUT (not a single `--deep`) ───────────────────────────────────
// An Electron bundle nests frameworks, helper .app's, dylibs, and native .node
// addons. codesign must seal the DEEPEST code first, then work outward; a signature
// applied only to the outer bundle (or `--deep`, which Apple deprecates and which
// does not apply per-component entitlements) can leave nested code unsealed or
// rejected under hardened-runtime library validation at launch. This walks the
// closure deepest-first and signs every Mach-O with the SAME stable identity, so the
// whole app validates under `codesign --verify --deep --strict`.
//
// ── ENTITLEMENTS ─────────────────────────────────────────────────────────────
// The outer app and the helper apps carry desktop/entitlements.mac.plist
// (com.apple.security.device.audio-input + com.apple.security.device.camera). Nested
// frameworks/dylibs/.node are signed without entitlements (they inherit).
//
// ── HONEST SCOPE ─────────────────────────────────────────────────────────────
// Self-signed = LOCAL-OWNER machine only. NOT notarized, NOT Gatekeeper-clean for
// other Macs. See docs/SOLOMON_MAC_SELFSIGNED_LOCAL_SOVEREIGNTY.md.
//
// ── PLATFORM ─────────────────────────────────────────────────────────────────
// codesign is macOS-only. On a non-darwin host this prints DEFERRED-TO-MAC and
// exits 0 (authored here, executed on the operator's Mac).

import { spawnSync } from 'node:child_process';
import { closeSync, existsSync, openSync, readSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { SOLOMON_SELF_SIGNED_IDENTITY, selfSignedIdentityPresent } from './solomon-mac-selfsigned-identity.mjs';

const ROOT = process.cwd();
const APP = process.env.SOLOMON_MAC_APP || path.join(ROOT, 'desktop', 'dist', 'mac-arm64', 'Solomon.app');
const ENTITLEMENTS = process.env.SOLOMON_MAC_ENTITLEMENTS || path.join(ROOT, 'desktop', 'entitlements.mac.plist');
const IDENTITY = String(process.env.SOLOMON_SIGNING_IDENTITY || SOLOMON_SELF_SIGNED_IDENTITY).trim() || SOLOMON_SELF_SIGNED_IDENTITY;

// codesign matches `--sign` against the cert common-name across EVERY keychain in the
// search list. When more than one cert shares the CN "Solomon Local" — e.g. a stray
// solomon-signing.keychain-db left by an earlier attempt, on top of the login keychain —
// signing BY NAME is "ambiguous" and every file fails. Resolve the requested identity to
// a SINGLE explicit SHA-1 hash up front and sign by THAT: unambiguous no matter how many
// same-named certs exist, and stable across rebuilds (login is first in the search list,
// so the first match is deterministic → a stable designated requirement → TCC keeps the
// grant). Also NOT `-v`: a self-signed cert is CSSMERR_TP_NOT_TRUSTED yet fully usable.
function resolveSigningIdentity(requested) {
  const r = spawnSync('security', ['find-identity', '-p', 'codesigning'], { encoding: 'utf8' });
  const out = `${r.stdout || ''}${r.stderr || ''}`;
  const rows = [...out.matchAll(/^\s*\d+\)\s+([0-9A-Fa-f]{40})\s+"([^"]*)"/gm)]
    .map((m) => ({ hash: m[1].toUpperCase(), name: m[2] }));
  const want = requested.trim();
  if (/^[0-9A-Fa-f]{40}$/.test(want)) return rows.find((row) => row.hash === want.toUpperCase())?.hash ?? null;
  return rows.find((row) => row.name === want)?.hash ?? null;
}
let ACTIVE_IDENTITY = IDENTITY;

function isMachO(file) {
  // Cheap, dependency-free Mach-O sniff via the file's magic bytes.
  try {
    const fd = openSync(file, 'r');
    const buf = Buffer.alloc(4);
    readSync(fd, buf, 0, 4, 0);
    closeSync(fd);
    const magic = buf.readUInt32BE(0);
    // feedface / feedfacf (32/64), cafebabe (fat), and their byte-swapped forms.
    return [0xfeedface, 0xfeedfacf, 0xcafebabe, 0xcefaedfe, 0xcffaedfe, 0xbebafeca].includes(magic);
  } catch {
    return false;
  }
}

function sign(target, { entitlements = false } = {}) {
  const args = ['--force', '--sign', ACTIVE_IDENTITY, '--timestamp=none', '--options', 'runtime'];
  if (entitlements) args.push('--entitlements', ENTITLEMENTS);
  args.push(target);
  const r = spawnSync('codesign', args, { encoding: 'utf8' });
  if ((r.status ?? 1) !== 0) {
    console.error(`  codesign FAILED for ${path.relative(APP, target) || path.basename(target)}: ${(r.stderr || '').trim().split('\n').pop()}`);
    return false;
  }
  return true;
}

/** Recursively collect signable Mach-O leaves (dylibs, .node, executables), deepest-first. */
function collectMachOLeaves(dir, acc) {
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    let st;
    try { st = statSync(full); } catch { continue; }
    if (st.isDirectory()) {
      // Frameworks and helper apps are sealed as bundles by name below — don't descend
      // into them to sign individual internal files (codesign seals the bundle).
      if (entry.endsWith('.framework') || entry.endsWith('.app')) continue;
      collectMachOLeaves(full, acc);
    } else if (st.isFile() && (entry.endsWith('.dylib') || entry.endsWith('.node') || entry.endsWith('.so') || isMachO(full))) {
      acc.push(full);
    }
  }
  return acc;
}

function main() {
  if (process.platform !== 'darwin') {
    console.log('DEFERRED-TO-MAC: codesign is macOS-only. On the operator\'s Mac this signs the whole Solomon.app closure inside-out with the stable self-signed identity.');
    console.log(`Target app (on Mac): ${APP}`);
    console.log(`Identity: "${IDENTITY}"  •  Entitlements: ${ENTITLEMENTS}`);
    process.exit(0);
  }
  if (!existsSync(APP)) { console.error(`SKIP: built app not found at ${APP} — run \`npm run package:mac\` first.`); process.exit(0); }
  if (!existsSync(ENTITLEMENTS)) { console.error(`entitlements missing: ${ENTITLEMENTS}`); process.exit(1); }
  const resolved = resolveSigningIdentity(IDENTITY);
  if (!resolved) {
    console.error(`FAIL_CLOSED: code-signing identity "${IDENTITY}" not found. Create it first: npm run solomon:mac-selfsigned-identity`);
    process.exit(1);
  }
  ACTIVE_IDENTITY = resolved; // sign by explicit hash — never ambiguous across keychains
  console.log(`Signing ${APP} inside-out with stable identity "${IDENTITY}" → ${ACTIVE_IDENTITY} (hardened runtime + mic/camera entitlements).`);

  let ok = true;
  const contents = path.join(APP, 'Contents');

  // 1) native Mach-O leaves (dylibs, .node addons, embedded executables), deepest-first.
  const leaves = collectMachOLeaves(contents, []).sort((a, b) => b.split(path.sep).length - a.split(path.sep).length);
  for (const leaf of leaves) {
    // Standalone Mach-O EXECUTABLES (the PyInstaller/Python/Go sidecars — wake-spotter,
    // kokoro-tts, speaker-id, guardrails, goose, whisper-cli, python) are spawned as their
    // OWN processes and do NOT inherit the app's entitlements, so the hardened-runtime
    // exceptions (disable-library-validation, allow-jit, allow-unsigned-executable-memory)
    // must be applied DIRECTLY. Without disable-library-validation a PyInstaller one-file
    // binary cannot dlopen its extracted libpython under hardened runtime and exits 255,
    // which silently kills wake-word, TTS, speaker-id and guardrails. Dylibs/.node/.so
    // load INTO a host process and inherit its entitlements, so they seal without any.
    const inheritsFromHost = /\.(dylib|node|so)$/.test(leaf);
    ok = sign(leaf, { entitlements: !inheritsFromHost }) && ok;
  }

  // 2) nested frameworks (sealed as bundles).
  const fw = path.join(contents, 'Frameworks');
  if (existsSync(fw)) {
    for (const e of readdirSync(fw)) {
      if (e.endsWith('.framework')) ok = sign(path.join(fw, e), { entitlements: false }) && ok;
    }
    // 3) helper apps carry the (inherited) entitlements.
    for (const e of readdirSync(fw)) {
      if (e.endsWith('.app')) ok = sign(path.join(fw, e), { entitlements: true }) && ok;
    }
  }

  // 4) the outer app, last, with the mic + camera entitlements.
  ok = sign(APP, { entitlements: true }) && ok;
  if (!ok) { console.error('One or more codesign steps failed.'); process.exit(1); }

  // Verify the full closure and the embedded entitlements.
  const verify = spawnSync('codesign', ['--verify', '--deep', '--strict', '--verbose=2', APP], { encoding: 'utf8' });
  const valid = (verify.status ?? 1) === 0;
  console.log(`codesign --verify --deep --strict: ${valid ? 'VALID' : 'INVALID'}`);
  const ent = spawnSync('codesign', ['-d', '--entitlements', ':-', APP], { encoding: 'utf8' });
  const entOut = `${ent.stdout || ''}${ent.stderr || ''}`;
  const micOk = entOut.includes('com.apple.security.device.audio-input');
  const camOk = entOut.includes('com.apple.security.device.camera');
  console.log(`audio-input entitlement embedded: ${micOk ? 'YES' : 'NO'}`);
  console.log(`camera entitlement embedded: ${camOk ? 'YES' : 'NO'}`);
  // The designated requirement — this is what TCC keys the grant to. It must be
  // IDENTICAL across rebuilds for the grant to persist.
  const dr = spawnSync('codesign', ['-d', '-r-', APP], { encoding: 'utf8' });
  console.log(`designated requirement:\n${(dr.stdout || dr.stderr || '').trim()}`);
  console.log('Scope: LOCAL-OWNER machine only — NOT notarized, NOT Gatekeeper-clean for other Macs.');
  if (!valid || !micOk || !camOk) process.exit(1);
}

main();
