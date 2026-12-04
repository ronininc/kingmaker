#!/usr/bin/env tsx
// HALL OF FAME HARDENING proof — the abuse/audit/lifecycle angles the base hall-of-fame proof does not cover.
// (a) public telemetry counts come ONLY from a server-owned audit artifact — attacker-controlled query params
//     (?proven=999999) are ignored. (b) an oversized or over-rate idea submission is refused before it can
//     touch the durable store. (c) the SUBMITTED->DRAWN->RELEASED lifecycle advances only through a
//     ROOT-operator-gated, durably-recorded transition; an unauthenticated transition is refused. Hermetic:
//     temp data dir + temp audit file, no network beyond the loopback express app.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(fileURLToPath(new URL('../../server/package.json', import.meta.url)));
const express = require('express');

async function main(): Promise<void> {
  const dataDir = mkdtempSync(join(tmpdir(), 'hof-hardening-'));
  const auditFile = join(dataDir, 'capability-audit.json');
  // env must be set BEFORE the route module first constructs its file-backed ledger / reads the audit.
  process.env.SOLOMON_OPENDEV_DIR = dataDir;
  process.env.SOLOMON_CAPABILITY_AUDIT_FILE = auditFile;

  const { hallOfFameRouter } = await import('../../server/src/routes/hall-of-fame.js') as any;

  const app = express();
  // Mirror the production mount: optional-auth populates req.solomonAuthSession when a session is present.
  app.use('/api/hall-of-fame', (req: any, _res: any, next: any) => {
    const role = req.headers['x-test-role'];
    if (role) req.solomonAuthSession = { account: { id: 'test-op', role, accountStatus: 'ACTIVE' } };
    next();
  }, express.json({ limit: '1mb' }), hallOfFameRouter);
  const server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  const port = (server.address() as { port: number }).port;
  const base = `http://127.0.0.1:${port}/api/hall-of-fame`;
  const get = (path: string) => fetch(base + path);
  const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
    fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });

  try {
    // ── (a) query params are NOT trusted; only the server-owned artifact feeds telemetry ──
    // No audit file yet → honest zero, and the injected query params are ignored.
    let t = (await (await get('/?proven=999999&inProgress=888&missing=777')).json()).telemetry;
    assert.equal(t.provenCount, 0, 'attacker query ?proven=999999 does NOT appear in telemetry');
    assert.ok(t.inProgressCount === 0 && t.missingCount === 0 && t.totalAudited === 0, 'no server-owned audit → honest zero, query ignored');
    assert.match(t.basisPlain, /not available|never fabricated/, 'the note says the audit is absent (not fabricated)');

    // Provide a REAL server-owned audit artifact → telemetry reflects the file, still ignoring the query.
    writeFileSync(auditFile, JSON.stringify({ proven: 3, inProgress: 5, missing: 2 }), 'utf8');
    t = (await (await get('/?proven=999999')).json()).telemetry;
    assert.ok(t.provenCount === 3 && t.inProgressCount === 5 && t.missingCount === 2 && t.totalAudited === 10, 'telemetry comes from the server-owned artifact, not the query');

    // ── (b) oversized + over-rate submissions are refused before persisting ──
    const oversized = await post('/idea', { contributorId: 'c1', displayName: 'Yordi', title: 'x', descriptionPlain: 'z'.repeat(50_000) });
    assert.equal(oversized.status, 413, 'an oversized description is rejected (413) before the durable append');

    // A valid submission is accepted (and used as the lifecycle subject below).
    const submitRes = await post('/idea', { contributorId: 'c1', displayName: 'Yordi', organizationName: 'Orosolu LLC', title: 'Merchant onboarding wizard', descriptionPlain: 'A guided flow' });
    assert.equal(submitRes.status, 200, 'a valid idea submission is accepted');
    const ideaId = (await submitRes.json()).idea.ideaId as string;

    // Exceed the per-IP rate limit — a burst eventually returns 429 (never unbounded).
    let saw200 = false, saw429 = false;
    for (let i = 0; i < 20 && !saw429; i++) {
      const r = await post('/idea', { contributorId: 'c1', displayName: 'Yordi', title: `burst ${i}` });
      if (r.status === 200) saw200 = true;
      if (r.status === 429) saw429 = true;
    }
    assert.ok(saw200 && saw429, 'submissions are rate-limited (429 after a burst), not unbounded');

    // ── (c) governed lifecycle transition — ROOT only, durable; unauth refused ──
    assert.equal((await post(`/idea/${ideaId}/draw`, {})).status, 401, 'an UNAUTHENTICATED transition is refused (401)');
    assert.equal((await post(`/idea/${ideaId}/draw`, {}, { 'x-test-role': 'OPERATOR' })).status, 403, 'a non-ROOT role is refused (403)');

    const drawRes = await post(`/idea/${ideaId}/draw`, {}, { 'x-test-role': 'ROOT' });
    assert.equal(drawRes.status, 200, 'a ROOT operator can DRAW the idea');
    assert.equal((await drawRes.json()).idea.status, 'DRAWN', 'the idea moves SUBMITTED -> DRAWN');
    // The DRAWN idea is now the active idea in public telemetry (durably, across a fresh read).
    assert.match((await (await get('/')).json()).telemetry.activeContributorCreditPlain ?? '', /Orosolu LLC/, 'the drawn idea surfaces as the active contribution');

    const releaseRes = await post(`/idea/${ideaId}/release`, {}, { 'x-test-role': 'ROOT' });
    assert.equal(releaseRes.status, 200, 'a ROOT operator can RELEASE the drawn idea');
    assert.equal((await releaseRes.json()).idea.status, 'RELEASED', 'the idea moves DRAWN -> RELEASED');
    // The released count is reflected in public telemetry — the lifecycle is NOT inert.
    const finalT = (await (await get('/')).json()).telemetry;
    assert.ok(finalT.publicContributionExpansionCount >= 1, 'a RELEASED idea advances the public expansion count (lifecycle is live, not inert)');

    // A release cannot run twice / out of order.
    assert.equal((await post(`/idea/${ideaId}/release`, {}, { 'x-test-role': 'ROOT' })).status, 409, 'releasing an already-released idea is a 409 (guarded transitions)');

    console.log('HALL_OF_FAME_HARDENING PASS · telemetry sourced only from the server-owned audit (query params ignored); oversized + over-rate submissions refused before persisting; SUBMITTED->DRAWN->RELEASED advances only via a ROOT-gated durable transition, unauth/non-ROOT refused.');
  } finally {
    server.close();
    delete process.env.SOLOMON_OPENDEV_DIR;
    delete process.env.SOLOMON_CAPABILITY_AUDIT_FILE;
    rmSync(dataDir, { recursive: true, force: true });
  }
}

main().catch((error) => { console.error(error); process.exit(1); });
