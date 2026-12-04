import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// ONE AUDIO CACHE PER APP SESSION (operator, 2026-09-28: "the audio file cleanup should be session based
// not reply based. when the app is exited its cache is cleared but not before").
//
// Every synthesized reply WAV lives in its own sub-directory of a directory owned by THIS launch. Nothing
// deletes an individual reply during the session: a reply that timed out is still being written by the
// resident Kokoro server, and deleting its folder at the timeout made the late write fail with
// `NSCocoaErrorDomain Code=4` (2026-09-28 08:50). The whole session directory is removed when the app quits,
// and directories left behind by a crashed launch are swept at the next startup. A size cap (oldest first)
// keeps a very long session from filling the disk.
export const TTS_SESSION_MAX_BYTES = 500 * 1024 * 1024;
const SESSION_PREFIX = 'session-';
// Sub-directories the cap never removes (the short-phrase clip cache is re-used all session).
const PINNED = new Set(['clips']);
// Temp folders the per-reply code of earlier builds created directly under the OS temp dir.
const LEGACY_PREFIXES = ['solomon-kokoro-ane-', 'solomon-kokoro-ane-cache-', 'solomon-say-', 'solomon-voicetts-', 'solomon-kokoro-'];

export function defaultTtsSessionRoot(env = process.env) {
  return env.SOLOMON_TTS_SESSION_ROOT || join(tmpdir(), 'solomon-tts-sessions');
}

function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e?.code === 'EPERM'; }
}

function dirBytes(dir) {
  let total = 0;
  let entries = [];
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return 0; }
  for (const entry of entries) {
    const p = join(dir, entry.name);
    try { total += entry.isDirectory() ? dirBytes(p) : statSync(p).size; } catch { /* vanished */ }
  }
  return total;
}

/**
 * @param {object} [o]
 * @param {string} [o.root]      parent of every launch's session directory
 * @param {number} [o.pid]       this launch's process id (names the directory; used by the stale sweep)
 * @param {number} [o.maxBytes]  size cap for this session's audio; oldest reply folders go first
 * @param {number} [o.capCheckEveryMs] the cap scan is throttled to at most once per this interval
 * @param {() => number} [o.now]
 * @param {(tag: string, data: object) => void} [o.log]
 */
export function createTtsSessionCache(o = {}) {
  const root = o.root || defaultTtsSessionRoot();
  const pid = Number.isInteger(o.pid) ? o.pid : process.pid;
  const now = o.now || (() => Date.now());
  const maxBytes = Number(o.maxBytes) > 0 ? Number(o.maxBytes) : TTS_SESSION_MAX_BYTES;
  const capCheckEveryMs = Number.isFinite(o.capCheckEveryMs) ? Number(o.capCheckEveryMs) : 30_000;
  const log = (data) => { try { o.log?.('[tts-cache]', data); } catch { /* diagnostics only */ } };
  const dir = join(root, `${SESSION_PREFIX}${pid}-${now()}`);
  let lastCapCheck = 0;

  // Created lazily. A synthesis that lands after clear() re-creates it; the next startup sweep removes it.
  function ensureDir() {
    mkdirSync(dir, { recursive: true });
    return dir;
  }

  /** Remove the oldest reply folders until the session is under the cap. Returns bytes removed. */
  function enforceCap({ force = false } = {}) {
    const t = now();
    if (!force && t - lastCapCheck < capCheckEveryMs) return 0;
    lastCapCheck = t;
    let entries = [];
    try { entries = readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory() && !PINNED.has(e.name)); } catch { return 0; }
    const folders = entries.map((e) => {
      const p = join(dir, e.name);
      let mtimeMs = 0; try { mtimeMs = statSync(p).mtimeMs; } catch { /* vanished */ }
      return { p, mtimeMs, bytes: dirBytes(p) };
    }).sort((a, b) => a.mtimeMs - b.mtimeMs);
    let total = folders.reduce((n, f) => n + f.bytes, 0) + (existsSync(join(dir, 'clips')) ? dirBytes(join(dir, 'clips')) : 0);
    let removed = 0; let count = 0;
    // Never drop the newest folder: it is the reply being written or played right now.
    for (const f of folders.slice(0, -1)) {
      if (total <= maxBytes) break;
      try { rmSync(f.p, { recursive: true, force: true }); total -= f.bytes; removed += f.bytes; count += 1; } catch { /* in use */ }
    }
    if (count) log({ event: 'session_cap_trimmed', folders: count, bytes: removed, maxBytes });
    return removed;
  }

  return {
    get dir() { return dir; },
    get root() { return root; },
    /** A fresh folder for ONE reply, inside this session. Never deleted before the session ends. */
    replyDir(prefix = 'reply-') {
      ensureDir();
      enforceCap();
      return mkdtempSync(join(dir, String(prefix).replace(/[^a-z0-9_-]/gi, '') || 'reply-'));
    },
    /** A stable, pinned folder inside this session (the clip cache). */
    pinnedDir(name = 'clips') {
      ensureDir();
      const p = join(dir, PINNED.has(name) ? name : 'clips');
      mkdirSync(p, { recursive: true });
      return p;
    },
    enforceCap,
    bytes() { return existsSync(dir) ? dirBytes(dir) : 0; },
    /** App quit: remove this session's whole directory. */
    clear() {
      try { rmSync(dir, { recursive: true, force: true }); log({ event: 'session_cleared' }); return true; } catch { return false; }
    },
    /**
     * Startup: remove session directories of launches that are no longer running (a crash or a kill left
     * them), plus the per-reply temp folders earlier builds created directly in the OS temp dir.
     * `legacyMinAgeMs` keeps a folder another live process might still be writing.
     */
    sweepStale({ legacyTmp = tmpdir(), legacyMinAgeMs = 10 * 60_000 } = {}) {
      let sessions = 0; let legacy = 0;
      try {
        for (const e of readdirSync(root, { withFileTypes: true })) {
          if (!e.isDirectory() || !e.name.startsWith(SESSION_PREFIX)) continue;
          const p = join(root, e.name);
          if (p === dir) continue;
          const owner = Number.parseInt(e.name.slice(SESSION_PREFIX.length).split('-')[0], 10);
          if (owner !== pid && pidAlive(owner)) continue;
          try { rmSync(p, { recursive: true, force: true }); sessions += 1; } catch { /* in use */ }
        }
      } catch { /* no root yet */ }
      if (legacyTmp) {
        try {
          for (const e of readdirSync(legacyTmp, { withFileTypes: true })) {
            if (!e.isDirectory() || !LEGACY_PREFIXES.some((prefix) => e.name.startsWith(prefix))) continue;
            const p = join(legacyTmp, e.name);
            let age = 0; try { age = now() - statSync(p).mtimeMs; } catch { continue; }
            if (age < legacyMinAgeMs) continue;
            try { rmSync(p, { recursive: true, force: true }); legacy += 1; } catch { /* in use */ }
          }
        } catch { /* temp dir unreadable */ }
      }
      if (sessions || legacy) log({ event: 'stale_sessions_swept', sessions, legacy });
      return { sessions, legacy };
    },
  };
}

// The process-wide session cache the speech runners share. main configures it once at startup
// (configureTtsSessionCache) before any runner is created; modules used without main (tests, CLIs)
// get a default one lazily.
let shared = null;
export function configureTtsSessionCache(o = {}) { shared = createTtsSessionCache(o); return shared; }
export function ttsSessionCache() { if (!shared) shared = createTtsSessionCache(); return shared; }
/** A fresh folder for one reply inside the current app session. */
export function ttsReplyDir(prefix) { return ttsSessionCache().replyDir(prefix); }
