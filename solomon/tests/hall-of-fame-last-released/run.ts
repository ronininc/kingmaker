#!/usr/bin/env tsx
// HALL OF FAME LAST-RELEASED proof — the public expansion telemetry's timeSinceLastReleaseMs must reflect the
// REAL age of the most recent release, not a fabricated 0. Before the fix, GET '/' omitted lastReleasedAt, so
// createPublicExpansionTelemetry defaulted it to `now` and reported timeSinceLastReleaseMs: 0 on every request
// (the metric was always false). After the fix, the route derives the newest valid releasedAt from the
// overlaid ideas and passes it in. Hermetic: temp data dir, no network beyond the loopback express app.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(fileURLToPath(new URL('../../server/package.json', import.meta.url)));
const express = require('express');

async function main(): Promise<void> {
  const dataDir = mkdtempSync(join(tmpdir(), 'hof-last-released-'));
  // env must be set BEFORE the route module first constructs its file-backed ledger.
  process.env.SOLOMON_OPENDEV_DIR = dataDir;

  const { hallOfFameRouter } = await import('../../server/src/routes/hall-of-fame.js') as any;

  const app = express();
  app.use('/api/hall-of-fame', express.json({ limit: '1mb' }), hallOfFameRouter);
  const server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  const port = (server.address() as { port: number }).port;
  const base = `http://127.0.0.1:${port}/api/hall-of-fame`;
  const get = (path: string) => fetch(base + path);
  const post = (path: string, body: unknown) =>
    fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

  try {
    // ── with NO releases, the telemetry is honest — no fabricated elapsed-since-release ──
    let t = (await (await get('/')).json()).telemetry;
    assert.equal(t.timeSinceLastReleaseMs, 0, 'with no releases the age is an honest 0 (no release has happened)');

    // Submit a real idea through the live route to get a durable idea + ideaId.
    const submitRes = await post('/idea', { contributorId: 'c1', displayName: 'Yordi', organizationName: 'Orosolu LLC', title: 'Merchant onboarding wizard', descriptionPlain: 'A guided flow' });
    assert.equal(submitRes.status, 200, 'a valid idea submission is accepted');
    const ideaId = (await submitRes.json()).idea.ideaId as string;

    // Seed a durable RELEASED transition with a releasedAt in the PAST (the durable lifecycle store the route
    // overlays onto the ledger). This is exactly the record shape a ROOT release writes, but back-dated so the
    // age is verifiably > 0 rather than ~0 from a same-instant release.
    const pastReleasedAt = new Date(Date.now() - 60 * 60 * 1000).toISOString(); // 1 hour ago
    const transitionsPath = join(dataDir, 'idea-transitions.jsonl');
    appendFileSync(transitionsPath, JSON.stringify({ ideaId, status: 'RELEASED', releasedAt: pastReleasedAt, at: pastReleasedAt }) + '\n', 'utf8');

    // ── with a released idea whose releasedAt is in the past, the age reflects the REAL elapsed time ──
    t = (await (await get('/')).json()).telemetry;
    assert.ok(t.publicContributionExpansionCount >= 1, 'the released idea is counted (overlay applied)');
    assert.ok(
      t.timeSinceLastReleaseMs > 0,
      `timeSinceLastReleaseMs must reflect the real age of the last release (>0), not a fabricated 0 — got ${t.timeSinceLastReleaseMs}`,
    );
    // Sanity: the age is on the order of the hour we back-dated (not tiny, not absurd).
    assert.ok(t.timeSinceLastReleaseMs >= 55 * 60 * 1000, 'the age is close to the ~1h since the seeded release');

    console.log('HALL_OF_FAME_LAST_RELEASED PASS · timeSinceLastReleaseMs reflects the newest real releasedAt from the overlaid ideas (honest 0 when there has been no release, real age after a past release) — never a fabricated 0.');
  } finally {
    server.close();
    delete process.env.SOLOMON_OPENDEV_DIR;
    rmSync(dataDir, { recursive: true, force: true });
  }
}

main().catch((error) => { console.error(error); process.exit(1); });
