// One runtime per data folder. A Solomon runtime home (.env, data/, keys/) must never be written by two
// runtimes at once: two servers on one SQLite/vault/memory set corrupt each other's state silently.
//
// Two kinds of holder can own a runtime home:
//   • a headless launcher (desktop/headless-server.mjs: Sol Ghost, the Linux service) — it takes
//     <runtimeHome>/runtime.lock, an O_EXCL file naming its pid;
//   • the desktop window app — Chromium's <userData>/SingletonLock symlink ("<host>-<pid>"), when the
//     runtime home is <userData>/runtime.
// The lock names a pid, so a crash never wedges the folder: a holder whose pid is gone is stale and is
// taken over. Pure apart from the injected fs/process seams.

import { closeSync, existsSync, openSync, readFileSync, readlinkSync, unlinkSync, writeSync } from 'node:fs';
import { hostname as osHostname } from 'node:os';
import { basename, dirname, join } from 'node:path';

export const RUNTIME_LOCK_FILE = 'runtime.lock';

export function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (error) { return error?.code === 'EPERM'; }
}

/** Chromium's SingletonLock target is "<hostname>-<pid>". { host, pid } or null. Pure. */
export function parseSingletonTarget(target) {
  const text = String(target ?? '');
  const at = text.lastIndexOf('-');
  if (at <= 0) return null;
  const pid = Number(text.slice(at + 1));
  return Number.isInteger(pid) && pid > 0 ? { host: text.slice(0, at), pid } : null;
}

/**
 * The desktop window app holding this runtime home, or null. Only a runtime home named `runtime` inside a
 * Chromium userData folder can be the window's (desktop/main.mjs getRuntimeHome = <userData>/runtime).
 */
export function windowAppHolder(runtimeHome, { readlink = readlinkSync, alive = pidAlive, host = osHostname() } = {}) {
  if (basename(runtimeHome) !== 'runtime') return null;
  let target;
  try { target = readlink(join(dirname(runtimeHome), 'SingletonLock')); } catch { return null; }
  const parsed = parseSingletonTarget(target);
  if (!parsed || (parsed.host && host && parsed.host !== host)) return null;
  return parsed.pid !== process.pid && alive(parsed.pid) ? { kind: 'window', pid: parsed.pid } : null;
}

/** The live headless launcher holding <runtimeHome>/runtime.lock, or null (no lock, unreadable, or stale). */
export function headlessHolder(runtimeHome, { read = (p) => readFileSync(p, 'utf8'), alive = pidAlive, selfPid = process.pid } = {}) {
  let held;
  try { held = JSON.parse(read(join(runtimeHome, RUNTIME_LOCK_FILE))); } catch { return null; }
  const pid = Number(held?.pid);
  if (!Number.isInteger(pid) || pid === selfPid || !alive(pid)) return null;
  return { kind: 'headless', pid, launcher: String(held?.launcher ?? 'headless'), port: held?.port ?? null, startedAt: held?.startedAt ?? null };
}

/** Whoever else is running on this runtime home right now (window first), or null. */
export function runtimeHomeHolder(runtimeHome, seams = {}) {
  return windowAppHolder(runtimeHome, seams) ?? headlessHolder(runtimeHome, seams);
}

/** One plain sentence for a refusal. Pure. */
export function holderSentence(holder, runtimeHome) {
  if (!holder) return '';
  if (holder.kind === 'window') return `The Solomon window app (pid ${holder.pid}) is running on this data folder (${runtimeHome}). Quit it first: one data folder, one Solomon.`;
  return `A headless Solomon (${holder.launcher}, pid ${holder.pid}${holder.port ? `, port ${holder.port}` : ''}) is running on this data folder (${runtimeHome}). Stop it first: one data folder, one Solomon.`;
}

/**
 * Take <runtimeHome>/runtime.lock for this process. Returns { ok: true, release } or { ok: false, holder }.
 * A stale lock (its pid is gone) is replaced; a live window or headless holder refuses.
 */
export function acquireRuntimeLock({ runtimeHome, launcher = 'headless-server', port = null, pid = process.pid, now = () => new Date().toISOString(), seams = {} }) {
  const fs = { open: openSync, write: writeSync, close: closeSync, unlink: unlinkSync, exists: existsSync, ...seams };
  const window = windowAppHolder(runtimeHome, seams);
  if (window) return { ok: false, holder: window };
  const lockPath = join(runtimeHome, RUNTIME_LOCK_FILE);
  for (let attempt = 0; attempt < 2; attempt += 1) {
    let fd;
    try {
      fd = fs.open(lockPath, 'wx', 0o600);
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error;
      const holder = headlessHolder(runtimeHome, { ...seams, selfPid: pid });
      if (holder) return { ok: false, holder };
      try { fs.unlink(lockPath); } catch { /* raced with another taker; the next open decides */ }
      continue;
    }
    try { fs.write(fd, JSON.stringify({ pid, launcher, port, startedAt: now() })); } finally { fs.close(fd); }
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      // Only remove the lock while it is still ours (a stale-takeover by someone else must survive).
      try { if (JSON.parse(readFileSync(lockPath, 'utf8')).pid === pid) fs.unlink(lockPath); } catch { /* gone */ }
    };
    return { ok: true, release, lockPath };
  }
  const holder = headlessHolder(runtimeHome, { ...seams, selfPid: pid });
  return { ok: false, holder: holder ?? { kind: 'headless', pid: 0, launcher: 'unknown (lock could not be taken)' } };
}
