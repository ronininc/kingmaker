#!/usr/bin/env node
// bin/unseal.mjs — open a package this repo's packager produced, with the
// armor identity in an armor home. Wrong recipient or no key = refused,
// nothing written.
//
//   node bin/unseal.mjs <pkg.sealed> [--out <file>] [--armor-home <dir>]
//   node bin/unseal.mjs <pkg.sealed/> [--into <dir>] [--armor-home <dir>]
//
// Single packages open through the armor's own open-standalone.mjs. Folder
// (repo) packages restore OFFLINE against the armor's sealed manifest —
// the restore logic is adapted from the Armor-Discord v1 tool
// ~/workspace/discord/armor/tools/unseal-drop.mjs (the armor's own
// unwrap-repo requires a running vault daemon; the offline restore opens
// the sealed manifest, checks it is addressed to THIS identity, then opens
// every part and verifies per-part and whole-file hashes before anything
// moves into place). The cryptography is the armor's in both paths.
//
// Exit codes: 0 opened · 1 refused/failed · 2 usage.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openPackage, resolveArmorTree } from '../lib/armor.mjs';

const REPO = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

function usage(msg) {
  if (msg) console.error(`unseal: ${msg}`);
  console.error('usage: node bin/unseal.mjs <package.sealed | folder.sealed/> [--out <file> | --into <dir>] [--armor-home <dir>]');
  process.exit(2);
}

const args = process.argv.slice(2);
const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; };
const pkg = args[0] && !args[0].startsWith('--') ? path.resolve(args[0]) : null;
if (!pkg) usage('no package given');
if (!fs.existsSync(pkg)) usage(`no such package: ${pkg}`);
const isRepo = fs.statSync(pkg).isDirectory();

const armorHome = opt('--armor-home') || process.env.LIBRARY_FEEDER_ARMOR_HOME || path.join(REPO, 'armor-home');
if (!fs.existsSync(path.join(armorHome, 'identity.json'))) {
  console.error(`unseal: REFUSED — no armor identity in ${armorHome} (no key, no open). Nothing written.`);
  process.exit(1);
}
const tree = resolveArmorTree();

if (!isRepo) {
  const out = opt('--out')
    ? path.resolve(opt('--out'))
    : pkg.replace(/\.sealed$/, '') === pkg ? `${pkg}.unsealed` : pkg.replace(/\.sealed$/, '');
  const tmp = `${out}.partial-${process.pid}`;
  try {
    openPackage(tree, { armorHome, pkg, out: tmp });
  } catch {
    try { fs.unlinkSync(tmp); } catch { /* nothing landed */ }
    console.error('unseal: REFUSED — wrong recipient, no key, or a package that does not verify. Nothing written.');
    process.exit(1);
  }
  fs.renameSync(tmp, out);
  console.log(`unsealed: ${out}`);
  process.exit(0);
}

// ---- folder (repo) package: offline restore against the sealed manifest ---
if (!fs.existsSync(path.join(pkg, 'MANIFEST.scripture'))) usage(`directory package has no MANIFEST.scripture: ${pkg}`);
const into = opt('--into')
  ? path.resolve(opt('--into'))
  : pkg.replace(/\.sealed$/, '') === pkg ? `${pkg}.unsealed` : `${pkg.replace(/\.sealed$/, '')}.unsealed`;
if (fs.existsSync(into)) usage(`destination already exists: ${into}`);
const staging = `${into}.partial-${process.pid}`;
fs.mkdirSync(staging, { recursive: true });
const refuse = (why) => {
  fs.rmSync(staging, { recursive: true, force: true });
  console.error(`unseal: REFUSED — ${why}. Nothing written to ${into}.`);
  process.exit(1);
};

// Containment for manifest-named restore paths (pen test F8): the sealed
// manifest is attacker-controllable data — anyone holding the public seal
// key can address a package to this identity — so every entry.path and
// dirs[] entry is resolved against the staging root and refused when it
// escapes, whether by ../ chains or an absolute path. Staging is a fresh
// directory this process just created and nothing in a package can plant
// a symlink in it (only dirs and regular files are restored), so lexical
// resolution against the real staging root is the whole check.
const stagingRoot = fs.realpathSync(staging);
const containedPath = (rel, { allowRoot = false } = {}) => {
  if (typeof rel !== 'string' || rel.length === 0 || path.isAbsolute(rel)) return null;
  const dest = path.resolve(stagingRoot, rel);
  if (dest === stagingRoot) return allowRoot ? dest : null;
  return dest.startsWith(stagingRoot + path.sep) ? dest : null;
};

const manifestTmp = path.join(staging, '.manifest.json');
try {
  openPackage(tree, { armorHome, pkg: path.join(pkg, 'MANIFEST.scripture'), out: manifestTmp });
} catch {
  refuse('the sealed manifest does not open for this identity (wrong recipient or no key)');
}
let manifest;
try { manifest = JSON.parse(fs.readFileSync(manifestTmp, 'utf8')); }
catch { refuse('manifest plaintext is not JSON'); }
if (!/^scripture-armor-repo\/[12]$/.test(manifest.format || '')) refuse(`unrecognized manifest format: ${manifest.format}`);

// The manifest must be addressed to THIS identity's seal key.
const id = JSON.parse(fs.readFileSync(path.join(armorHome, 'identity.json'), 'utf8'));
const mySealFp = crypto.createHash('sha256').update(Buffer.from(id.seal_pub, 'base64url')).digest('hex');
if (manifest.recipient_seal_fp !== mySealFp)
  refuse('manifest is sealed to a different identity');

for (const d of manifest.dirs || []) {
  const dirDest = containedPath(d, { allowRoot: true });
  if (!dirDest) refuse(`manifest dir entry escapes the destination: ${JSON.stringify(d)}`);
  fs.mkdirSync(dirDest, { recursive: true });
}
let restored = 0;
for (const entry of manifest.files || []) {
  const dest = containedPath(entry.path);
  if (!dest) refuse(`manifest file entry escapes the destination: ${JSON.stringify(entry.path)}`);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const whole = crypto.createHash('sha256');
  const chunks = [];
  for (const [i, part] of (entry.parts || []).entries()) {
    const partTmp = path.join(staging, `.part-${process.pid}-${restored}-${i}`);
    try {
      openPackage(tree, { armorHome, pkg: path.join(pkg, part.package), out: partTmp });
    } catch {
      refuse(`part ${part.package} does not open for this identity`);
    }
    const bytes = fs.readFileSync(partTmp);
    fs.unlinkSync(partTmp);
    const partHash = crypto.createHash('sha256').update(bytes).digest('hex');
    if (partHash !== part.sha256 || bytes.length !== part.size) refuse(`part ${part.package} diverges from the sealed manifest (hash/size)`);
    whole.update(bytes);
    chunks.push(bytes);
  }
  const data = Buffer.concat(chunks);
  fs.writeFileSync(dest, data);
  if (data.length !== entry.size || whole.digest('hex') !== entry.sha256)
    refuse(`restored file ${entry.path} diverges from the sealed manifest (hash/size)`);
  if (entry.mode) { try { fs.chmodSync(dest, entry.mode); } catch { /* mode is advisory */ } }
  restored++;
}
fs.unlinkSync(manifestTmp);
fs.renameSync(staging, into);
console.log(`unsealed: ${into}/ (${restored} file(s), restored offline against the sealed manifest)`);
