#!/usr/bin/env tsx
/**
 * VISION-CONTEXT AUTH + CONCURRENCY SUITE
 *
 * POST /api/vision-context/analyze runs image normalisation + MediaPipe + a local VLM generation
 * that can hold the GPU/CPU for up to 40s. The route is mounted with optionalAuthSessionMiddleware,
 * and it USED to enter that lane on the caller-supplied `operatorRequested:true` flag alone, with no
 * authenticated identity and no concurrency bound — so a guest could open unlimited concurrent
 * generations and saturate the box (same class as the health.ts tenant-auth fix and the
 * /appforge/plan anonymous limiter).
 *
 * This suite drives the REAL route handler (pulled from the visionContextRouter stack) with a STUBBED
 * auth seam (req.solomonAuthSession, exactly what optionalAuthSessionMiddleware attaches and
 * getRequestAuthenticatedSession reads) and a STUBBED vision lane (globalThis.fetch — no real Ollama,
 * no real model). MediaPipe self-reports UNAVAILABLE with no resource root, and normalizeToJpegBase64
 * runs on a fixed tiny JPEG fixture.
 *
 *   VCA-01  guest (no session)                         => 401, never enters the lane
 *   VCA-02  authenticated, within cap                  => proceeds past the gate (200)
 *   VCA-03  authenticated, 2 concurrent / same account => 2nd is 429 (per-principal cap)
 *   VCA-04  N+1 concurrent across accounts             => the one over the global cap is 429
 *
 * GATE SENSITIVITY:
 *   - Revert the auth gate in vision-context.ts (remove `if (!session) return res.status(401)...`) and
 *     VCA-01 flips: the guest falls through to the operatorRequested/task check (403) or the lane.
 *   - Revert the concurrency gate (remove the `visionInFlight >= VISION_MAX_INFLIGHT ||
 *     principalInFlight >= VISION_MAX_INFLIGHT_PER_PRINCIPAL` 429 check) and VCA-03 + VCA-04 flip:
 *     every concurrent request enters the lane and no 429 is ever returned.
 *
 * Run: node --experimental-sqlite ./server/node_modules/tsx/dist/cli.mjs tests/vision-context-auth/run.ts
 */
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// A fixed 4x4 solid JPEG (from tests/vision-context-format) — a real, valid frame so cleanImage +
// normalizeToJpegBase64 pass and the request reaches the (stubbed) inference lane.
const JPG_B64 = '/9j/2wBDAAYEBQYFBAYGBQYHBwYIChAKCgkJChQODwwQFxQYGBcUFhYaHSUfGhsjHBYWICwgIyYnKSopGR8tMC0oMCUoKSj/2wBDAQcHBwoIChMKChMoGhYaKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCj/wAARCAAEAAQDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAL/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFAEBAAAAAAAAAAAAAAAAAAAAB//EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/AIAHQpf/2Q==';

// ── Stubbed vision lane (globalThis.fetch). Two modes: resolve immediately, or hang on a shared gate.
let hangGateResolve: (() => void) | null = null;
function resolvingFetch(responseText: string): void {
  globalThis.fetch = (async () => ({ ok: true, status: 200, json: async () => ({ response: responseText }) })) as unknown as typeof fetch;
}
function hangingFetch(): void {
  const gate = new Promise<void>((r) => { hangGateResolve = r; });
  globalThis.fetch = (async () => { await gate; return { ok: true, status: 200, json: async () => ({ response: 'NO_RELEVANT_VISUAL_CONTEXT' }) }; }) as unknown as typeof fetch;
}
function releaseHang(): void { hangGateResolve?.(); hangGateResolve = null; }

async function main(): Promise<void> {
  console.log('\n===========================================================');
  console.log('  VISION-CONTEXT AUTH + CONCURRENCY SUITE');
  console.log('===========================================================\n');

  process.env.SOLOMON_DATA_DIR = await mkdtemp(join(tmpdir(), 'solomon-vision-context-auth-'));
  const { loadEnvironment } = await import('../../server/src/config/load-env.js');
  loadEnvironment();
  const { initDb } = await import('../../server/src/storage/db.js');
  const { createTenant } = await import('../../server/src/storage/tenants.js');
  const { visionContextRouter } = await import('../../server/src/routes/vision-context.js');

  initDb();
  createTenant('tenant-vision', 'Vision Tenant');

  // ── Route-handler harness (mirrors tests/execution-tenant-binding + health-tenant-auth) ──
  function routeHandler(method: string, path: string): (req: unknown, res: unknown, next: unknown) => unknown {
    const stack = (visionContextRouter as unknown as {
      stack: Array<{ route?: { path: string; stack: Array<{ method: string; handle: (...a: unknown[]) => unknown }> } }>;
    }).stack;
    for (const layer of stack) {
      if (layer.route && layer.route.path === path) {
        const found = layer.route.stack.find((entry) => entry.method === method);
        if (found) return found.handle as (req: unknown, res: unknown, next: unknown) => unknown;
      }
    }
    throw new Error(`route handler not found: ${method.toUpperCase()} ${path}`);
  }

  interface MockRes {
    statusCode: number;
    body: any;
    done: Promise<void>;
    status: (c: number) => MockRes;
    json: (b: unknown) => MockRes;
  }
  // The /analyze wrapper is an async handler. Refusals (401/403/400/429) call res.json synchronously,
  // BEFORE the first await; the success path resolves later. `done` resolves when res.json lands.
  function call(req: Record<string, unknown>): MockRes {
    let resolveDone!: () => void;
    const res: MockRes = {
      statusCode: 0,
      body: undefined,
      done: new Promise<void>((r) => { resolveDone = r; }),
      status(code: number) { this.statusCode = code; return this; },
      // Mirror Express: res.json() without a prior res.status() responds 200. The success path uses a
      // bare `return res.json({...})`, so default the code to 200 when it was never set.
      json(payload: unknown) { if (this.statusCode === 0) this.statusCode = 200; this.body = payload; resolveDone(); return this; },
    };
    // Remote (non-loopback) IP so sovereign-local ROOT never applies; header() present for tenant-context.
    const base = {
      headers: {},
      header: (_name: string) => undefined,
      ip: '203.0.113.7',
      socket: { remoteAddress: '203.0.113.7' },
      body: {},
      params: {},
      query: {},
    };
    const out = routeHandler('post', '/analyze')({ ...base, ...req }, res, () => {});
    Promise.resolve(out).catch((e) => { res.body = { thrown: String(e) }; resolveDone(); });
    return res;
  }

  // A stubbed authenticated session, shaped exactly as optionalAuthSessionMiddleware attaches it.
  function sessionFor(accountId: string): Record<string, unknown> {
    return {
      solomonAuthSession: {
        sessionId: `sess-${accountId}`,
        sessionToken: `token-${accountId}`,
        expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
        account: { id: accountId, defaultTenantId: 'tenant-vision', role: 'MERCHANT', accountStatus: 'ACTIVE' },
      },
    };
  }
  const analyzeBody = { operatorRequested: true, task: 'What is on the desk?', imageBase64: JPG_B64 };

  let passed = 0;

  // ── VCA-01: GUEST (no session) => 401, lane never entered. ──
  resolvingFetch('a red mug');
  const guest = call({ body: { ...analyzeBody } });
  await guest.done;
  assert.equal(guest.statusCode, 401, 'a guest with no session must be refused (401)');
  assert.equal(guest.body?.state, 'AUTHENTICATED_SESSION_REQUIRED');
  assert.equal(guest.body?.ok, false);
  console.log('PASS VCA-01 guest refused (401 AUTHENTICATED_SESSION_REQUIRED); lane not entered');
  passed += 1;

  // ── VCA-02: AUTHENTICATED, within cap => proceeds past the gate to a terminal 200. ──
  resolvingFetch('a red mug on the desk');
  const authed = call({ ...sessionFor('acct-solo'), body: { ...analyzeBody } });
  await authed.done;
  assert.equal(authed.statusCode, 200, 'an authenticated caller within the cap proceeds (200)');
  assert.equal(authed.body?.ok, true);
  assert.equal(authed.body?.tenantId, 'tenant-vision', 'the readout is bound to the session tenant');
  console.log('PASS VCA-02 authenticated caller within cap proceeds (200), tenant-bound');
  passed += 1;

  // ── VCA-03: PER-PRINCIPAL cap. Two concurrent from the SAME account — the 2nd is shed with 429. ──
  hangingFetch();
  const p = 'acct-busy';
  const a = call({ ...sessionFor(p), body: { ...analyzeBody } }); // acquires the account's only slot, then hangs in fetch
  const b = call({ ...sessionFor(p), body: { ...analyzeBody } }); // same account already in-flight => 429
  await b.done;
  assert.equal(b.statusCode, 429, 'a second concurrent job for the same account must be shed (429)');
  assert.equal(b.body?.state, 'VISION_LANE_BUSY');
  releaseHang();
  await a.done; // drain the in-flight request so its slot is released
  console.log('PASS VCA-03 second concurrent job for same account is 429 (per-principal cap)');
  passed += 1;

  // ── VCA-04: GLOBAL cap. Fill every global slot with distinct accounts; one more account => 429. ──
  hangingFetch();
  const held = ['acct-g1', 'acct-g2', 'acct-g3'].map((id) => call({ ...sessionFor(id), body: { ...analyzeBody } }));
  const over = call({ ...sessionFor('acct-g4'), body: { ...analyzeBody } }); // distinct account, but the box is full
  await over.done;
  assert.equal(over.statusCode, 429, 'a request beyond the global in-flight cap must be shed (429)');
  assert.equal(over.body?.state, 'VISION_LANE_BUSY');
  releaseHang();
  await Promise.all(held.map((r) => r.done)); // drain the held requests
  console.log('PASS VCA-04 request beyond the global in-flight cap is 429');
  passed += 1;

  // ── VCA-05: TENANT BINDING (Codex 3827111214). An authenticated caller supplying a DIFFERENT tenantId in
  // the body must be refused — the analysis binds to the SESSION tenant, never a caller-supplied one, so a
  // camera frame + derived context can't be sealed/recorded under another existing tenant's session. ──
  resolvingFetch('a red mug');
  const crossTenant = call({ ...sessionFor('acct-cross'), body: { ...analyzeBody, tenantId: 'other-tenant' } });
  await crossTenant.done;
  assert.equal(crossTenant.statusCode, 403, 'a body tenantId different from the session tenant is refused (403)');
  assert.equal(crossTenant.body?.state, 'TENANT_ACCESS_DENIED');
  // And the SAME (session) tenant supplied in the body is fine — a matching value is not an attack.
  resolvingFetch('a red mug on the desk');
  const sameTenant = call({ ...sessionFor('acct-same'), body: { ...analyzeBody, tenantId: 'tenant-vision' } });
  await sameTenant.done;
  assert.equal(sameTenant.statusCode, 200, 'a body tenantId matching the session tenant proceeds (200)');
  assert.equal(sameTenant.body?.tenantId, 'tenant-vision', 'the readout stays bound to the session tenant');
  console.log('PASS VCA-05 vision analysis is bound to the session tenant (cross-tenant body refused 403)');
  passed += 1;

  console.log(`\nvision-context auth + concurrency PASS (${passed}/5)`);
  if (passed !== 5) process.exit(1);
}

main().catch((error) => { console.error(error instanceof Error ? error.stack : error); process.exit(1); });
