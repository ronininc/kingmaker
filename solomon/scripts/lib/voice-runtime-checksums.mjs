// VOICE RUNTIME CHECKSUMS — what checksums.json may and may not cover.
//
// desktop/main.mjs (verifyPackagedVoiceRuntime) refuses to arm voice when any file listed in the
// packaged voice-runtime/checksums.json is missing or differs. checksums.json is written at STAGING
// time, before packaging signs the app inside-out with the "Solomon Local" identity — and codesign
// rewrites every Mach-O it signs. So a Mach-O listed here can never match the signed bundle, and
// voice never arms ("voice runtime unverified"). Mach-O integrity is codesign's job; this manifest
// covers only the immutable data files (models, config, keywords, licenses, Python sources).
//
// Mach-O is detected by its magic bytes, not by name: a name list missed tts/solomon-system-tts and
// the extensionless Python.framework binary inside the Kokoro onedir bundle.
//
//   node scripts/lib/voice-runtime-checksums.mjs write  <voice-runtime dir>   rewrite checksums.json
//   node scripts/lib/voice-runtime-checksums.mjs verify <voice-runtime dir>   exit 1 on any mismatch

import { closeSync, openSync, readFileSync, readSync, readdirSync, realpathSync, statSync, writeFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// thin 32/64-bit (both byte orders) and universal ("fat") Mach-O headers.
const MACHO_MAGICS = new Set([0xfeedface, 0xfeedfacf, 0xcefaedfe, 0xcffaedfe, 0xcafebabe, 0xbebafeca]);

export function isMachO(absPath) {
  let fd;
  try {
    fd = openSync(absPath, 'r');
    const head = Buffer.alloc(4);
    if (readSync(fd, head, 0, 4, 0) < 4) return false;
    return MACHO_MAGICS.has(head.readUInt32BE(0));
  } catch {
    return false;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/** Files that signing may rewrite, so checksums.json must not list them. */
export function isSignedCode(relPath, absPath) {
  return relPath.endsWith('.dylib') || relPath.endsWith('.so') || isMachO(absPath);
}

const sha256 = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');

/**
 * SHA-256 of every immutable file under `dir`, keyed by path relative to `dir`. The onedir Kokoro
 * bundle contains SYMLINKED directories (PyInstaller framework/version links inside _internal):
 * entries are resolved with statSync (follows symlinks) and a realpath visited-set guards cycles.
 */
export function computeVoiceRuntimeChecksums(dir) {
  const checksums = {};
  const seen = new Set();
  const walk = (current) => {
    let real; try { real = realpathSync(current); } catch { return; }
    if (seen.has(real)) return;
    seen.add(real);
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const abs = path.join(current, entry.name);
      let st; try { st = statSync(abs); } catch { continue; }
      if (st.isDirectory()) walk(abs);
      else if (st.isFile()) {
        const rel = path.relative(dir, abs);
        if (!isSignedCode(rel, abs)) checksums[rel] = sha256(abs);
      }
    }
  };
  walk(dir);
  // checksums.json + manifest.json are written after the walk; a reused staging dir must not
  // checksum its own stale copies.
  delete checksums['checksums.json'];
  delete checksums['manifest.json'];
  return checksums;
}

export function writeVoiceRuntimeChecksums(dir) {
  const checksums = computeVoiceRuntimeChecksums(dir);
  writeFileSync(path.join(dir, 'checksums.json'), JSON.stringify(checksums, null, 2));
  return checksums;
}

/** The same check desktop/main.mjs runs before arming voice. */
export function verifyVoiceRuntimeChecksums(dir) {
  const file = path.join(dir, 'checksums.json');
  if (!existsSync(file)) return { ok: false, checked: 0, problems: ['MISSING:checksums.json'] };
  const sums = JSON.parse(readFileSync(file, 'utf8'));
  const problems = [];
  for (const [rel, want] of Object.entries(sums)) {
    const abs = path.join(dir, rel);
    if (!existsSync(abs)) problems.push(`MISSING:${rel}`);
    else if (sha256(abs) !== want) problems.push(`CHECKSUM_MISMATCH:${rel}`);
  }
  return { ok: problems.length === 0, checked: Object.keys(sums).length, problems };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [mode, dir] = process.argv.slice(2);
  if (!dir || !['write', 'verify'].includes(mode)) {
    console.error('usage: node scripts/lib/voice-runtime-checksums.mjs write|verify <voice-runtime dir>');
    process.exit(2);
  }
  if (mode === 'write') {
    console.log(`[voice-checksums] wrote ${Object.keys(writeVoiceRuntimeChecksums(dir)).length} entries → ${path.join(dir, 'checksums.json')}`);
  } else {
    const result = verifyVoiceRuntimeChecksums(dir);
    for (const problem of result.problems.slice(0, 20)) console.error(`[voice-checksums] ${problem}`);
    console.log(`[voice-checksums] ${result.ok ? 'OK' : 'FAIL'}: ${result.checked} checked, ${result.problems.length} problem(s)`);
    process.exit(result.ok ? 0 : 1);
  }
}
