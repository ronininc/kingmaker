// lib/hashes.mjs — sha256 helpers used by the packager (integrity data only;
// the armor does its own cryptography and none of it lives here).
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const sha256Hex = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

export function sha256File(file) {
  return sha256Hex(fs.readFileSync(file));
}

/** Every file under `dir`, repo-relative with POSIX separators, sorted. */
export function listTree(dir, base = dir) {
  const out = [];
  for (const name of fs.readdirSync(dir).sort()) {
    const p = path.join(dir, name);
    if (fs.statSync(p).isDirectory()) out.push(...listTree(p, base));
    else out.push(path.relative(base, p).split(path.sep).join('/'));
  }
  return out;
}

/** Per-file { path, sizeBytes, sha256 } for a file or a whole folder tree. */
export function contentInventory(target) {
  if (!fs.statSync(target).isDirectory()) {
    const buf = fs.readFileSync(target);
    return [{ path: path.basename(target), sizeBytes: buf.length, sha256: sha256Hex(buf) }];
  }
  return listTree(target).map((rel) => {
    const buf = fs.readFileSync(path.join(target, rel));
    return { path: rel, sizeBytes: buf.length, sha256: sha256Hex(buf) };
  });
}

/** One digest over an inventory: sha256 of the sorted "path\0sha256\0size" lines. */
export function inventoryDigest(inventory) {
  const lines = inventory.map((e) => `${e.path}\0${e.sha256}\0${e.sizeBytes}`).sort().join('\n');
  return sha256Hex(Buffer.from(lines, 'utf8'));
}
