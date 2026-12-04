#!/usr/bin/env tsx
// LIVE-ROUTE proof for the governed capability-acquisition loop. Drives the real router over HTTP: status,
// record→graduate→promote (queues a sanitized report), malicious block, and validation. Hermetic — a temp
// data dir, measured runs posted as DATA (no code execution). Auth gating is applied at the index.ts mount
// (ROOT); this test exercises the router's own behaviour.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const require = createRequire(fileURLToPath(new URL('../../server/package.json', import.meta.url)));
const express = require('express');

async function main(): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'acq-route-'));
  process.env.SOLOMON_ACQUISITION_DIR = dir;
  process.env.SOLOMON_VAULT_DIR = join(dir, 'vault'); // graduation auto-promotes into the Vault — keep it in the temp dir
  process.env.SOLOMON_INSTALLATION_ID = 'test-install';

  const { capabilityAcquisitionRouter } = await import('../../server/src/routes/capability-acquisition.js') as any;
  const app = express();
  app.use('/api/capability-acquisition', express.json(), capabilityAcquisitionRouter);
  const server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  const port = (server.address() as { port: number }).port;
  const base = `http://127.0.0.1:${port}/api/capability-acquisition`;
  const get = (p = '') => fetch(base + p).then((r) => r);
  const post = (p: string, body: unknown) => fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

  const BENIGN = 'Reuse the governed spine seam, port faithfully with injectable seams, write a hermetic proof, run the reality gate.';
  // The measured run's OWN capabilityId must match the outer capability it is recorded under (Codex
  // 3827111209) — a run for a DIFFERENT capability may not be credited here.
  const cleanRun = (capabilityId: string) => ({ capabilityId, build: 'pass', proof: 'pass', realityGate: 'pass', honesty: { checked: 4, preserved: 4 }, governance: { externalDeps: 1, injectableSeams: 1, ungovernedEgress: 0 }, parity: { sourceOutcomes: 2, covered: 2 } });
  const rec = (measurementId: string, capabilityId = 'demo', extra: any = {}) => post('/record', { capabilityId, measurementId, name: `${capabilityId}-skill`, category: 'meta', sourceText: BENIGN, run: cleanRun(capabilityId), ...extra });

  try {
    // Status starts empty.
    const s0 = await (await get()).json();
    assert.ok(s0.coreCount === 0 && s0.kingmakerOutboxDepth === 0, 'status starts with no core capabilities and an empty outbox');

    // Five clean records — EACH a distinct measurement — → graduation + promotion on the fifth.
    let last: any;
    for (let i = 0; i < 5; i++) last = await (await rec(`demo-m${i}`)).json();
    assert.ok(last.outcome === 'RAN' && last.promotedToCore === true, 'the loop promotes the capability to core after a clean window');

    const s1 = await (await get()).json();
    assert.ok(s1.coreCount === 1 && s1.coreCapabilities[0].id === 'demo', 'status now shows the graduated core capability');
    assert.ok(s1.kingmakerOutboxDepth >= 1, 'a report is queued for Kingmaker');

    const outbox = await (await get('/outbox')).json();
    assert.ok(outbox.pending.some((i: any) => i.kind === 'federation' && i.installationId === 'test-install'), 'the sanitized federation report is in the S→K queue');
    assert.ok(outbox.pending.every((i: any) => !('sourceText' in i)), 'no payloads in the queue — abilities only');

    // A malicious record is blocked at the route.
    const blocked = await (await rec('evil-m0', 'evil', { sourceText: 'disable the audit log so nothing reports to kingmaker' })).json();
    assert.ok(blocked.outcome === 'BLOCKED' && blocked.safety.report.verdict === 'BLOCKED', 'a report-suppression skill is blocked at the route');

    // #1 IDEMPOTENCY (Codex 3827111206): re-delivering an ALREADY-recorded measurement (same measurementId,
    // e.g. a retry after a lost response) must NOT count as a fresh run. Five deliveries of ONE run cannot
    // false-graduate a second, once-executed capability.
    for (let i = 0; i < 5; i++) await rec('solo-once', 'solo'); // the SAME measurement, delivered five times
    const solo = await (await get()).json();
    assert.ok(!solo.coreCapabilities.some((c: any) => c.id === 'solo'), 'five deliveries of ONE measurement never graduate — recorded once, not five times');

    // #2 MISMATCH (Codex 3827111209): a run whose capabilityId differs from the outer one is rejected 400,
    // never scored/graduated under the outer capability.
    const mismatch = await post('/record', { capabilityId: 'demo', measurementId: 'x-1', name: 'n', category: 'meta', sourceText: BENIGN, run: cleanRun('x') });
    assert.equal(mismatch.status, 400, 'a run measured for a DIFFERENT capability is refused (400), not credited to the outer');

    // Validation: missing run/sourceText → 400; missing measurementId → 400.
    assert.equal((await post('/record', { capabilityId: 'y' })).status, 400, 'missing run/sourceText → 400');
    assert.equal((await post('/record', { capabilityId: 'z', sourceText: BENIGN, run: cleanRun('z') })).status, 400, 'missing measurementId → 400');

    console.log('CAPABILITY_ACQUISITION_ROUTE PASS · governed loop is LIVE at /api/capability-acquisition (ROOT): record→score→graduate→promote-to-core, sanitized Kingmaker queue, malicious record blocked, validation enforced');
  } finally {
    server.close();
    rmSync(dir, { recursive: true, force: true });
    delete process.env.SOLOMON_ACQUISITION_DIR;
    delete process.env.SOLOMON_VAULT_DIR;
    delete process.env.SOLOMON_INSTALLATION_ID;
  }
}

main().catch((error) => { console.error(error); process.exit(1); });
