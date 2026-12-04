// Marked-block editing for text config files (TOML), plus the byte-exact
// snapshot that makes rollback restore the pre-install file exactly.

import { createHash } from "node:crypto";
import { copyFileSync, existsSync, readFileSync, unlinkSync } from "node:fs";

import { writePrivateFile } from "../fsx.mjs";

export function fileSha256(target) {
  return existsSync(target) ? createHash("sha256").update(readFileSync(target)).digest("hex") : null;
}

export function blockMarkers(name) {
  return { begin: `# BEGIN ${name}`, end: `# END ${name}` };
}

export function hasBlock(text, name) {
  const { begin, end } = blockMarkers(name);
  return text.includes(begin) && text.includes(end);
}

export function removeBlock(text, name) {
  const { begin, end } = blockMarkers(name);
  const lines = text.split("\n");
  const out = [];
  let inside = false;
  for (const line of lines) {
    if (line.trim() === begin) {
      inside = true;
      continue;
    }
    if (inside && line.trim() === end) {
      inside = false;
      continue;
    }
    if (!inside) out.push(line);
  }
  if (inside) throw new Error(`FAIL_CLOSED: managed block "${name}" has no end marker; refusing to edit`);
  return out.join("\n");
}

export function renderBlock(name, body) {
  const { begin, end } = blockMarkers(name);
  return `${begin}\n${body.trimEnd()}\n${end}`;
}

// Lines that belong to the TOML root table (before the first [table] header),
// skipping multi-line strings so a "[" inside one is not mistaken for a header.
export function rootLines(text) {
  const lines = text.split("\n");
  const root = [];
  let inString = false;
  for (const line of lines) {
    const triple = (line.match(/"""|'''/g) || []).length;
    if (!inString && /^\s*\[/.test(line)) break;
    root.push(line);
    if (triple % 2 === 1) inString = !inString;
  }
  return root;
}

export function rootKeyDefined(text, key) {
  const pattern = new RegExp(`^\\s*${key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*=`);
  return rootLines(text).some((line) => pattern.test(line));
}

export function tableDefined(text, table) {
  const escaped = table.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`^\\s*\\[\\s*${escaped}\\s*\\]\\s*$`, "m").test(text);
}

// Snapshot the pre-install bytes once. A later enable never overwrites it, so
// rollback always returns to the state before the router was ever installed.
export function snapshotOnce(target, backupPath) {
  if (existsSync(backupPath)) return { created: false };
  if (!existsSync(target)) return { created: false, absent: true };
  copyFileSync(target, backupPath);
  return { created: true };
}

export function restoreExact({ target, backupPath, existedBefore, preSha256, preMode }) {
  if (!existedBefore) {
    if (existsSync(target)) unlinkSync(target);
    return { restored: true, sha256: null };
  }
  if (!existsSync(backupPath)) throw new Error(`FAIL_CLOSED: backup ${backupPath} is missing; cannot restore exactly`);
  const bytes = readFileSync(backupPath);
  const sha = createHash("sha256").update(bytes).digest("hex");
  if (preSha256 && sha !== preSha256) throw new Error("FAIL_CLOSED: the backup no longer matches the recorded pre-install hash");
  writePrivateFile(target, bytes, { mode: preMode ?? 0o600 });
  return { restored: true, sha256: fileSha256(target) };
}
