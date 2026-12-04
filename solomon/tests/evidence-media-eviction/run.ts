#!/usr/bin/env tsx
// EVIDENCE-MEDIA-EVICTION — Titan renders (.mp4/.glb, up to ~96MB) share the evidence-screenshots dir but
// were never evicted (the routine only capped .png, and its early-return skipped everything else). Prove
// the extended eviction bounds them by TOTAL SIZE, evicting oldest first, without touching screenshots.
// This FAILS on the old code (every mp4 survives → total stays over budget).
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readdirSync, statSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.SOLOMON_EVIDENCE_MEDIA_MAX_BYTES = '3000'; // tiny cap so the test needs no real 96MB files

async function main(): Promise<void> {
  const { evictOldEvidenceScreenshots } = await import('../../server/src/runtime/evidence-screenshot-capture.js');
  const dir = mkdtempSync(join(tmpdir(), 'ev-media-'));
  // 5 mp4 of 1000 bytes = 5000 total; cap 3000 → keep the 3 newest, evict the 2 oldest.
  for (let i = 0; i < 5; i += 1) {
    const p = join(dir, `titan-${i}.mp4`);
    writeFileSync(p, Buffer.alloc(1000));
    const t = new Date(1_700_000_000_000 + i * 60_000); // strictly increasing mtime: titan-0 is oldest
    utimesSync(p, t, t);
  }
  writeFileSync(join(dir, 'shot.png'), Buffer.alloc(10)); // a screenshot that must survive the media cap

  evictOldEvidenceScreenshots(dir);

  const mp4s = readdirSync(dir).filter((f) => f.endsWith('.mp4')).sort();
  const total = mp4s.reduce((n, f) => n + statSync(join(dir, f)).size, 0);
  assert.ok(total <= 3000, `EME-01 mp4 total must be <= cap 3000, got ${total}`);
  assert.deepEqual(mp4s, ['titan-2.mp4', 'titan-3.mp4', 'titan-4.mp4'], 'EME-02 the OLDEST two (titan-0/1) are evicted, newest kept');
  assert.ok(readdirSync(dir).includes('shot.png'), 'EME-03 the .png screenshot is not touched by the media cap');
  console.log('PASS EME-01/02/03 titan mp4/glb bounded by total size; oldest evicted; png untouched');
  console.log('=== EVIDENCE-MEDIA-EVICTION: PASS ===');
}
main().catch((e) => { console.error(e); process.exit(1); });
