// Owner-private file helpers. Every file the router writes is 0600 inside a
// 0700 directory, written atomically (temp file + rename) so a crash never
// leaves a half-written config, vault, or approval record behind.

import {
  chmodSync,
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";

const POSIX = process.platform !== "win32";

export function ensurePrivateDir(dir) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (POSIX) chmodSync(dir, 0o700);
  return dir;
}

export function writePrivateFile(target, data, { mode = 0o600 } = {}) {
  ensurePrivateDir(path.dirname(target));
  const temp = `${target}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  const fd = openSync(temp, "wx", mode);
  try {
    writeSync(fd, typeof data === "string" ? data : Buffer.from(data));
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  if (POSIX) chmodSync(temp, mode);
  renameSync(temp, target);
  return target;
}

export function writePrivateJson(target, value) {
  return writePrivateFile(target, `${JSON.stringify(value, null, 2)}\n`);
}

export function readJson(target, fallback = undefined) {
  if (!existsSync(target)) return fallback;
  try {
    return JSON.parse(readFileSync(target, "utf8"));
  } catch {
    return fallback;
  }
}

// Strict variant: a corrupt file is an error, not a silent default. Used for
// state where "missing" and "unreadable" must not mean the same thing
// (approvals, vault).
export function readJsonStrict(target) {
  if (!existsSync(target)) return undefined;
  const text = readFileSync(target, "utf8");
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new Error(`FAIL_CLOSED: ${path.basename(target)} is not valid JSON (${error.message})`);
  }
}

export function fileMode(target) {
  try {
    return statSync(target).mode & 0o777;
  } catch {
    return undefined;
  }
}

// Cross-process exclusive lock using O_EXCL. A lock older than staleMs is
// assumed abandoned by a crashed writer and is broken.
export function withFileLock(lockPath, fn, { timeoutMs = 5000, staleMs = 15000 } = {}) {
  ensurePrivateDir(path.dirname(lockPath));
  const deadline = Date.now() + timeoutMs;
  let fd;
  for (;;) {
    try {
      fd = openSync(lockPath, "wx", 0o600);
      writeSync(fd, String(process.pid));
      break;
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      try {
        if (Date.now() - statSync(lockPath).mtimeMs > staleMs) unlinkSync(lockPath);
      } catch {
        // Another process removed or replaced it first.
      }
      if (Date.now() > deadline) {
        throw new Error(`FAIL_CLOSED: could not acquire ${path.basename(lockPath)} within ${timeoutMs}ms`);
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
    }
  }
  try {
    return fn();
  } finally {
    closeSync(fd);
    try {
      unlinkSync(lockPath);
    } catch {
      // Already gone.
    }
  }
}
