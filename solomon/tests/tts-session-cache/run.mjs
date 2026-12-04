import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createTtsSessionCache } from '../../desktop/tts-session-cache.mjs';

// Session-scoped TTS audio (operator, 2026-09-28): replies are never deleted one by one during a session;
// the session directory is cleared on quit, a crashed launch's directory is swept at the next start, and a
// size cap drops the oldest replies so a long session cannot fill the disk.
const base = mkdtempSync(join(tmpdir(), 'tts-session-test-'));
let passed = 0;
const pass = (name) => { passed += 1; console.log(`PASS ${name}`); };
try {
  const root = join(base, 'sessions');
  let t = 1_000_000;
  const cache = createTtsSessionCache({ root, pid: process.pid, now: () => t, maxBytes: 10_000, capCheckEveryMs: 0 });

  const a = cache.replyDir('kokoro-ane-');
  writeFileSync(join(a, 'reply.wav'), Buffer.alloc(4_000));
  assert.ok(a.startsWith(cache.dir) && existsSync(a), 'a reply folder lives inside this session');
  assert.ok(cache.dir.startsWith(root), 'the session lives under the configured root');
  pass('TSC-1 reply folders are created inside the per-launch session directory');

  // Cap: oldest reply folders go first; the newest (being written/played) and the clip cache never do.
  const clips = cache.pinnedDir('clips');
  writeFileSync(join(clips, 'clip-0.wav'), Buffer.alloc(1_000));
  utimesSync(a, new Date(1_000), new Date(1_000));
  const b = cache.replyDir('kokoro-ane-'); writeFileSync(join(b, 'reply.wav'), Buffer.alloc(4_000)); utimesSync(b, new Date(2_000), new Date(2_000));
  const c = cache.replyDir('kokoro-ane-'); writeFileSync(join(c, 'reply.wav'), Buffer.alloc(4_000)); utimesSync(c, new Date(3_000), new Date(3_000));
  const removed = cache.enforceCap({ force: true });
  assert.ok(removed >= 4_000, 'over the cap: bytes were removed');
  assert.equal(existsSync(a), false, 'the oldest reply folder was dropped');
  assert.ok(existsSync(c), 'the newest reply folder is kept');
  assert.ok(existsSync(join(clips, 'clip-0.wav')), 'the clip cache is pinned');
  assert.ok(cache.bytes() <= 10_000, 'the session is back under the cap');
  pass('TSC-2 a size cap trims the oldest replies, never the newest or the clip cache');

  // Under the cap nothing is touched (no per-reply deletion during the session).
  const big = createTtsSessionCache({ root, pid: process.pid, now: () => t + 1, capCheckEveryMs: 0 });
  const kept = big.replyDir('say-'); writeFileSync(join(kept, 'reply.wav'), Buffer.alloc(2_000));
  const kept2 = big.replyDir('say-');
  assert.equal(big.enforceCap({ force: true }), 0);
  assert.ok(existsSync(kept) && existsSync(kept2), 'every reply stays for the session');
  pass('TSC-3 below the cap, no reply is ever removed during the session');

  // Quit clears the whole session.
  assert.equal(big.clear(), true);
  assert.equal(existsSync(big.dir), false, 'the session directory is gone after clear()');
  pass('TSC-4 clear() on quit removes the whole session directory');

  // Startup sweep: a dead launch's directory goes; a live other launch's stays; legacy tmp folders go when old.
  const deadPid = (() => { const r = spawnSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))']); return Number(String(r.stdout)); })();
  const deadDir = join(root, `session-${deadPid}-123`); mkdirSync(join(deadDir, 'kokoro-ane-x'), { recursive: true });
  const liveDir = join(root, `session-${process.ppid}-456`); mkdirSync(liveDir, { recursive: true });
  const legacyTmp = join(base, 'tmp'); mkdirSync(legacyTmp);
  const oldLegacy = join(legacyTmp, 'solomon-kokoro-ane-abc'); mkdirSync(oldLegacy); utimesSync(oldLegacy, new Date(0), new Date(0));
  const freshLegacy = join(legacyTmp, 'solomon-say-def'); mkdirSync(freshLegacy);
  const unrelated = join(legacyTmp, 'someone-else'); mkdirSync(unrelated); utimesSync(unrelated, new Date(0), new Date(0));
  const next = createTtsSessionCache({ root, pid: process.pid, now: () => Date.now() });
  const swept = next.sweepStale({ legacyTmp, legacyMinAgeMs: 60_000 });
  assert.equal(existsSync(deadDir), false, 'a crashed launch\'s session is swept');
  assert.ok(existsSync(liveDir), 'a running launch\'s session is left alone');
  assert.equal(existsSync(oldLegacy), false, 'an old per-reply folder from an earlier build is swept');
  assert.ok(existsSync(freshLegacy), 'a recent legacy folder (maybe in use) is kept');
  assert.ok(existsSync(unrelated), 'unrelated temp folders are never touched');
  assert.ok(swept.sessions >= 1 && swept.legacy === 1);
  assert.ok(readdirSync(root).includes(`session-${process.ppid}-456`));
  pass('TSC-5 the startup sweep removes only dead launches\' sessions and old legacy reply folders');
} finally { rmSync(base, { recursive: true, force: true }); }

console.log(`\ntts-session-cache ${passed}/5`);
if (passed !== 5) process.exit(1);
