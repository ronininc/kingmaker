#!/usr/bin/env tsx
// Finding apps:entitlement-gate — the natively-extracted app products (appforge → ZIP,
// leadengine → CSV) are PAID standalone products. The /api/apps router is mounted with
// optionalAuthSessionMiddleware (guests welcome for inventory + plan), so the two artifact
// PRODUCERS must carry their own gate: an unauthenticated guest, or an authenticated caller
// on the FREE runtime tier, must be REJECTED without receiving the artifact; only an entitled
// caller (a resolved account session on the FULL building tier) may proceed.
//
// The real appsRouter is mounted here. The auth seam is stubbed exactly the way the real mount
// populates it: optionalAuthSessionMiddleware sets req.solomonAuthSession when (and only when) a
// real session — or the sovereign-local owner — is resolved, and getRequestAuthenticatedSession
// reads that field. The stub sets it only when the test opts in, reproducing guest vs. entitled.
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import express from '../../server/node_modules/express/index.js';

async function main(): Promise<void> {
  process.env.NODE_ENV = 'test';
  const { appsRouter } = await import('../../server/src/routes/apps.js');

  const app = express();
  // Stubbed auth seam: mirror optionalAuthSessionMiddleware — populate req.solomonAuthSession
  // ONLY when the test presents the entitled marker, leaving guests with no session (as the
  // real optional-auth mount does for an anonymous caller).
  app.use('/api/apps', (req, _res, next) => {
    if (req.headers['x-test-session'] === 'entitled') {
      (req as any).solomonAuthSession = { account: { id: 'acct-test', role: 'OPERATOR' } };
    }
    next();
  }, express.json({ limit: '2mb' }), appsRouter);

  const server = await new Promise<import('node:http').Server>((resolve) => {
    const listening = app.listen(0, () => resolve(listening));
  });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/apps`;
  const post = (path: string, body: unknown, entitled: boolean) =>
    fetch(`${base}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(entitled ? { 'x-test-session': 'entitled' } : {}) },
      body: JSON.stringify(body),
    });

  const priorTier = process.env.SOLOMON_RUNTIME_TIER;
  try {
    // ── 1) GUEST is rejected at the gate (401) and gets NO artifact ──────────────
    delete process.env.SOLOMON_RUNTIME_TIER; // FULL runtime: prove auth, not tier, blocks the guest
    const guestBuild = await post('/appforge/build', { prompt: 'a todo app' }, false);
    assert.equal(guestBuild.status, 401);
    const guestBuildBody = await guestBuild.json() as any;
    assert.equal(guestBuildBody.error, 'auth_required');
    assert.equal(guestBuildBody.zipBase64, undefined, 'guest must not receive the ZIP artifact');

    const guestRun = await post('/leadengine/run', { yourBusiness: 'A', target: 'B', area: 'Phoenix, AZ' }, false);
    assert.equal(guestRun.status, 401);
    const guestRunBody = await guestRun.json() as any;
    assert.equal(guestRunBody.error, 'auth_required');
    assert.equal(guestRunBody.csvBase64, undefined, 'guest must not receive the CSV artifact');
    console.log('PASS APE-01 unauthenticated guest is rejected (401) with no ZIP/CSV artifact');

    // ── 2) AUTHENTICATED but FREE tier is rejected at the paid-capability gate (402) ──
    process.env.SOLOMON_RUNTIME_TIER = 'free';
    const freeBuild = await post('/appforge/build', { prompt: 'a todo app' }, true);
    assert.equal(freeBuild.status, 402);
    const freeBuildBody = await freeBuild.json() as any;
    assert.equal(freeBuildBody.error, 'PAID_CAPABILITY');
    assert.equal(freeBuildBody.zipBase64, undefined, 'free-tier caller must not receive the ZIP artifact');

    const freeRun = await post('/leadengine/run', { yourBusiness: 'A', target: 'B', area: 'Phoenix, AZ' }, true);
    assert.equal(freeRun.status, 402);
    assert.equal((await freeRun.json() as any).csvBase64, undefined, 'free-tier caller must not receive the CSV artifact');
    console.log('PASS APE-02 authenticated FREE-tier caller is rejected (402) with no ZIP/CSV artifact');

    // ── 3) ENTITLED (session + FULL tier) PROCEEDS past the gate into the handler ──
    // Empty body reaches the handler's own validation (400) — proving both gates passed and
    // control entered the producer — WITHOUT executing the heavy build/pipeline.
    delete process.env.SOLOMON_RUNTIME_TIER; // FULL runtime
    const entitledBuild = await post('/appforge/build', {}, true);
    assert.equal(entitledBuild.status, 400, 'entitled request must pass the gate and reach the handler');
    assert.equal((await entitledBuild.json() as any).error, 'prompt is required');

    const entitledRun = await post('/leadengine/run', {}, true);
    assert.equal(entitledRun.status, 400, 'entitled request must pass the gate and reach the handler');
    assert.equal((await entitledRun.json() as any).error, 'yourBusiness, target, and area are required');
    console.log('PASS APE-03 entitled caller (session + FULL tier) passes the gate into the producer');

    console.log('apps entitlement gate PASS (3/3)');
  } finally {
    if (priorTier === undefined) delete process.env.SOLOMON_RUNTIME_TIER;
    else process.env.SOLOMON_RUNTIME_TIER = priorTier;
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
}

main().catch((error) => { console.error(error); process.exit(1); });
