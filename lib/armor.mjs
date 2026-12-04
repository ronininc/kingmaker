// lib/armor.mjs — thin driver over the REAL Scripture Armor implementation.
//
// The crypto is never re-implemented here. Sealing is the armor tree's own
// `armor.mjs wrap` / `wrap-repo`; opening is its `open-standalone.mjs` —
// the exact entry points the Armor-Discord v1 proof sealed and opened with
// (~/workspace/discord/armor/tools/seal-drop.mjs / unseal-drop.mjs, SPEC.md
// there). This module only resolves which armor tree runs, manages the
// feeder's armor identity home, spawns those commands, and reads back what
// the armor itself reports (inspect: canary + recipient seal fingerprint).
//
// Armor tree resolution (same order as the house ports):
//   SCRIPTURE_ARMOR_HOME  →  ~/scripture-armor  →  ~/workspace/scripture-armor-v2 (dev fallback, reported)
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const hasArmor = (d) => Boolean(d) && fs.existsSync(path.join(d, 'armor.mjs')) && fs.existsSync(path.join(d, 'open-standalone.mjs'));

export function resolveArmorTree() {
  const env = process.env.SCRIPTURE_ARMOR_HOME;
  if (env) {
    if (!hasArmor(env)) throw new Error(`SCRIPTURE_ARMOR_HOME=${env} does not contain armor.mjs + open-standalone.mjs`);
    return { dir: env, via: 'SCRIPTURE_ARMOR_HOME' };
  }
  const canonical = path.join(os.homedir(), 'scripture-armor');
  if (hasArmor(canonical)) return { dir: canonical, via: 'default ~/scripture-armor' };
  const vmDev = path.join(os.homedir(), 'workspace', 'scripture-armor-v2');
  if (hasArmor(vmDev)) return { dir: vmDev, via: 'dev fallback ~/workspace/scripture-armor-v2 (canonical ~/scripture-armor not present)' };
  throw new Error('no Scripture Armor tree found — set SCRIPTURE_ARMOR_HOME to a checkout containing armor.mjs');
}

function run(file, argv, what) {
  const r = spawnSync(process.execPath, [file, ...argv], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (r.error) throw new Error(`${what}: failed to spawn: ${r.error.message}`);
  if (r.status !== 0) {
    const tail = (r.stderr || r.stdout || '').trim().split('\n').slice(-4).join('\n');
    throw new Error(`${what}: the armor refused or failed (exit ${r.status})${tail ? `\n${tail}` : ''}`);
  }
  return r.stdout || '';
}

/** Create the armor identity in `armorHome` if none exists; returns the identity's public block. */
export function ensureIdentity(tree, armorHome, label = 'library-feeder') {
  fs.mkdirSync(armorHome, { recursive: true, mode: 0o700 });
  const idFile = path.join(armorHome, 'identity.json');
  const argv = ['identity', '--identity-dir', armorHome];
  if (!fs.existsSync(idFile)) argv.splice(1, 0, '--label', label);
  const out = run(path.join(tree.dir, 'armor.mjs'), argv, 'armor identity');
  const block = out.trim().split('\n').filter(Boolean).pop();
  if (!block) throw new Error('armor identity: no public block in armor output');
  return block;
}

/** Trust this home's own identity under the label `self` (the seal-drop --to-self pattern). */
export function trustSelf(tree, armorHome) {
  const block = ensureIdentity(tree, armorHome);
  run(path.join(tree.dir, 'armor.mjs'), ['trust', 'self', block, '--identity-dir', armorHome], 'armor trust self');
}

/**
 * Seal one file with armor.mjs wrap. The armor writes `<file>.scripture`
 * beside its input — callers stage a copy in the output area first so a
 * source library tree is never written to. Returns the sealed path.
 */
export function sealFile(tree, { armorHome, file, to, expires = null }) {
  const argv = ['wrap', file, '--to', to, '--identity-dir', armorHome];
  if (expires) argv.push('--expires', expires);
  run(path.join(tree.dir, 'armor.mjs'), argv, 'armor wrap');
  const sealed = `${file}.scripture`;
  if (!fs.existsSync(sealed)) throw new Error(`armor wrap exited 0 but ${sealed} is missing`);
  return sealed;
}

/** Seal a folder with armor.mjs wrap-repo into `out` (a new directory). Returns out. */
export function sealRepo(tree, { armorHome, dir, out, to, expires = null }) {
  const argv = ['wrap-repo', dir, '--to', to, '--identity-dir', armorHome, '--out', out];
  if (expires) argv.push('--expires', expires);
  run(path.join(tree.dir, 'armor.mjs'), argv, 'armor wrap-repo');
  if (!fs.existsSync(path.join(out, 'MANIFEST.scripture'))) throw new Error(`armor wrap-repo exited 0 but ${out}/MANIFEST.scripture is missing`);
  return out;
}

/** Open a single package with the armor's offline opener. Plaintext lands in `out` only on success. */
export function openPackage(tree, { armorHome, pkg, out }) {
  run(path.join(tree.dir, 'open-standalone.mjs'), [pkg, '--identity-dir', armorHome, '--out', out], 'armor open');
  if (!fs.existsSync(out)) throw new Error(`armor open exited 0 but ${out} is missing`);
  return out;
}

/** Read a package's frame facts from the armor itself (armor.mjs inspect). */
export function inspectPackage(tree, pkg) {
  const out = run(path.join(tree.dir, 'armor.mjs'), ['inspect', pkg], 'armor inspect');
  const grab = (re) => (out.match(re) || [])[1] || null;
  return {
    canary: grab(/canary:\s+(\S+)/),
    recipientSealFingerprint: grab(/recipient:\s+seal fp\s+([0-9a-f]+)/),
    senderSignFingerprint: grab(/sender:\s+sign fp\s+([0-9a-f]+)/),
    signatureValid: /signature:\s+VALID/.test(out),
    format: grab(/format:\s+(.+)/)?.trim() || null,
  };
}
