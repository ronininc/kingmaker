#!/usr/bin/env tsx
// PROOF (hall-of-fame:transition-jsonl-recovery) — a single truncated/corrupt TRAILING line in the durable
// idea-transitions JSONL must NOT wipe every prior DRAWN/RELEASED state and reset public release telemetry on
// restart. Before the fix, readTransitions() did split->JSON.parse over ALL lines inside one try/catch and
// returned [] on any bad line, so a crash mid-recordTransition() erased all preceding lifecycle transitions.
// After the fix, readTransitions() parses record-by-record: every valid transition survives, only the damaged
// tail is skipped, and the file is repaired. Hermetic: temp data dir, loopback express app only.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(fileURLToPath(new URL('../../server/package.json', import.meta.url)));
const express = require('express');

async function main(): Promise<void> {
  const dataDir = mkdtempSync(join(tmpdir(), 'hof-transition-recovery-'));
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
    // Two real ideas through the live route → durable ideaIds the transitions overlay onto.
    const r1 = await post('/idea', { contributorId: 'c1', displayName: 'Ada', title: 'Auto-heal ledgers', descriptionPlain: 'Recover truncated JSONL.' });
    assert.equal(r1.status, 200, 'first idea submission accepted');
    const ideaId1 = (await r1.json()).idea.ideaId as string;
    const r2 = await post('/idea', { contributorId: 'c2', displayName: 'Grace', title: 'Weekly draw', descriptionPlain: 'Pot mechanics.' });
    assert.equal(r2.status, 200, 'second idea submission accepted');
    const ideaId2 = (await r2.json()).idea.ideaId as string;

    // Seed the durable idea-transitions store with THREE valid records (a DRAW→RELEASE lifecycle for idea1 with
    // a back-dated releasedAt, plus a DRAWN for idea2) and then a TRUNCATED trailing line — exactly what a
    // crash mid-recordTransition() append leaves on disk.
    const pastReleasedAt = new Date(Date.now() - 60 * 60 * 1000).toISOString(); // 1 hour ago
    const transitionsPath = join(dataDir, 'idea-transitions.jsonl');
    const t1 = JSON.stringify({ ideaId: ideaId1, status: 'DRAWN', drawnAt: pastReleasedAt, at: pastReleasedAt });
    const t2 = JSON.stringify({ ideaId: ideaId1, status: 'RELEASED', drawnAt: pastReleasedAt, releasedAt: pastReleasedAt, at: pastReleasedAt });
    const t3 = JSON.stringify({ ideaId: ideaId2, status: 'DRAWN', drawnAt: pastReleasedAt, at: pastReleasedAt });
    // Last line is a truncated JSON fragment (append crashed mid-write, no closing brace, no newline).
    writeFileSync(transitionsPath, t1 + '\n' + t2 + '\n' + t3 + '\n' + '{"ideaId":"' + ideaId2 + '","status":"RELEAS', 'utf8');

    // ── The overlaid states / release telemetry must SURVIVE the damaged tail (not reset to 0). ──
    const body = await (await get('/')).json();
    const t = body.telemetry;
    assert.ok(
      t.publicContributionExpansionCount >= 1,
      `the RELEASED transition must survive a truncated trailing line — got publicContributionExpansionCount=${t.publicContributionExpansionCount} (pre-fix: 0, whole file discarded)`,
    );
    assert.ok(
      t.timeSinceLastReleaseMs > 0,
      `the released idea's real age must survive (>0) — got ${t.timeSinceLastReleaseMs} (pre-fix: 0, telemetry reset)`,
    );
    // The DRAWN overlay for idea2 must also survive. The telemetry contract surfaces the active (DRAWN) idea
    // as activeIdeaTitle / activeContributorCreditPlain — NOT a nested {ideaId} object — so assert on those:
    // idea2 ('Weekly draw', by Grace) is the one DRAWN idea, and its title/credit only appear if t3 survived
    // the truncated tail (revert the record-by-record recovery → readTransitions returns [] → no overlay →
    // idea2 stays SUBMITTED → both fields go undefined).
    assert.equal(t.activeIdeaTitle, 'Weekly draw', `the DRAWN transition survives — activeIdeaTitle must be idea2's (got ${t.activeIdeaTitle})`);
    assert.equal(t.activeContributorCreditPlain, 'Contributor: Grace', `the DRAWN idea's contributor credit survives (got ${t.activeContributorCreditPlain})`);

    // Repair: the damaged tail must be dropped from disk, leaving only valid lines.
    const onDisk = readFileSync(transitionsPath, 'utf8').split('\n').filter(Boolean);
    assert.equal(onDisk.length, 3, `damaged tail truncated on repair — ${onDisk.length} valid lines remain (was 3 valid + 1 corrupt)`);
    assert.ok(onDisk.every((l) => { try { JSON.parse(l); return true; } catch { return false; } }), 'every on-disk transition line parses after repair');

    console.log('HALL_OF_FAME_TRANSITION_RECOVERY PASS · a truncated trailing transition line no longer wipes prior DRAWN/RELEASED state; valid transitions survive, telemetry is preserved, and the file is repaired.');
  } finally {
    server.close();
    delete process.env.SOLOMON_OPENDEV_DIR;
    rmSync(dataDir, { recursive: true, force: true });
  }
}

main().catch((error) => { console.error(error); process.exit(1); });
