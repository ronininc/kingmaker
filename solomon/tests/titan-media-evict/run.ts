#!/usr/bin/env tsx
// TITAN-MEDIA-EVICT — Codex titan:evict-media (comment 3826109308).
//
// Titan's video/GLB/re-bake/Godot producers write multi-MB .mp4/.glb artifacts into the SHARED
// persistent evidence dir, but the 2GB media cap (evictOldEvidenceScreenshots) was ONLY invoked by
// captureEvidenceScreenshot() — never by any Titan producer. So production output accumulated with the
// cap never running, and the dir grew unbounded.
//
// This proves produceTitanMediaArtifact() enforces the media cap on a real Titan MEDIA producer path.
// We drive the `rebake` producer WITHOUT inputGlbPath: it returns deterministically (no Blender spawn,
// no render, no artifact write) yet must still run the media eviction after the produce attempt. We
// pre-seed the shared evidence dir with over-budget .mp4 files; a correctly-wired dispatcher evicts the
// oldest until the total is under the cap.
//
// HERMETIC: no renderer, no network, no fs beyond a private temp data root.
// FAILS on the old code: with no eviction on the producer path, every seeded .mp4 survives → the total
// stays over budget and the oldest are never evicted.
import assert from 'node:assert/strict';
import { writeFileSync, readdirSync, statSync, utimesSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Set BEFORE importing the runtime so the path helpers read these values.
process.env.SOLOMON_DATA_DIR = mkdtempSync(join(tmpdir(), 'titan-evict-data-'));
process.env.SOLOMON_EVIDENCE_MEDIA_MAX_BYTES = '1500'; // tiny cap so the test needs no real 96MB files

async function main(): Promise<void> {
  const { produceTitanMediaArtifact } = await import('../../server/src/runtime/titan-media-production.js');
  const { getEvidenceScreenshotsDir } = await import('../../server/src/utils/runtime-paths.js');

  const dir = getEvidenceScreenshotsDir(); // ensured to exist by the helper
  // 3 mp4 of 1000 bytes = 3000 total; cap 1500 → evict the 2 OLDEST, keep only the newest.
  for (let i = 0; i < 3; i += 1) {
    const p = join(dir, `titan-seed-${i}.mp4`);
    writeFileSync(p, Buffer.alloc(1000));
    const t = new Date(1_700_000_000_000 + i * 60_000); // strictly increasing mtime: seed-0 oldest
    utimesSync(p, t, t);
  }

  // A real Titan MEDIA producer path (rebake) that returns without rendering: no inputGlbPath.
  const result = await produceTitanMediaArtifact({ mediaKind: 'rebake' });
  // Confirm nothing was actually rendered/written — the eviction we observe is purely the producer-path
  // wiring, not a side effect of a produced artifact.
  assert.equal(result.artifact, null, 'TME-00 rebake without inputGlbPath must NOT produce an artifact');
  assert.ok(
    result.productionStatus === 'FAILED' || result.productionStatus === 'RENDERER_UNAVAILABLE',
    `TME-00b rebake without inputGlbPath must fail closed, got ${result.productionStatus}`,
  );

  const mp4s = readdirSync(dir).filter((f) => f.startsWith('titan-seed-') && f.endsWith('.mp4')).sort();
  const total = mp4s.reduce((n, f) => n + statSync(join(dir, f)).size, 0);
  assert.ok(total <= 1500, `TME-01 the producer path must enforce the media cap: total ${total} must be <= 1500`);
  assert.deepEqual(mp4s, ['titan-seed-2.mp4'], 'TME-02 the OLDEST two seeds are evicted after the producer runs; newest kept');

  console.log('PASS TME-01/02 Titan media producer path enforces the shared-evidence-dir media cap');
  console.log('=== TITAN-MEDIA-EVICT: PASS ===');
}
main().catch((e) => { console.error(e); process.exit(1); });
