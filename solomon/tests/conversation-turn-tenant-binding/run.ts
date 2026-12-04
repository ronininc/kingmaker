#!/usr/bin/env tsx
/**
 * CONVERSATION /turn TENANT BINDING (Codex 3827697474)
 *
 * POST /api/conversation/turn registers and publishes turn-feed events under a tenant. It USED to
 * derive that tenant with requireTenantIdFromRequest({ includeBody: true }), which accepts a
 * caller-supplied body.tenantId. So an authenticated caller could set body.tenantId to ANOTHER
 * existing tenant and this turn would registerTurnConversation()/publishTurnEvent() under the
 * VICTIM tenant — attacker-controlled engine activity delivered to the victim's tenant-wide SSE
 * feed, and conversation ownership claimed there.
 *
 * The fix binds the whole turn to SERVER authority: requireBoundTenantIdFromRequest pins to the
 * session's defaultTenantId (guest → 'primary') and refuses any differing body/query/header tenant
 * with 403 TENANT_ACCESS_DENIED. The refusal is synchronous, at the very top of the handler —
 * BEFORE any turn execution or feed registration — so this proof drives the real route handler
 * (pulled from the conversationRouter stack) with a stubbed auth seam and never runs a live turn.
 *
 *   CTB-01  authenticated (session tenant A), body.tenantId = B (another tenant)  => 403, no turn
 *   CTB-02  guest (no session), body.tenantId = B (≠ guest 'primary')             => 403, no turn
 *   CTB-03  authenticated (session tenant A), body.tenantId = A (matches)         => passes the gate
 *
 * GATE SENSITIVITY: revert the handler to requireTenantIdFromRequest({ includeBody: true }) and
 * CTB-01 + CTB-02 flip — the body tenant is accepted and the handler proceeds past the gate.
 *
 * Run: node --experimental-sqlite ./server/node_modules/tsx/dist/cli.mjs tests/conversation-turn-tenant-binding/run.ts
 */
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

async function main(): Promise<void> {
  process.env.SOLOMON_DATA_DIR = await mkdtemp(join(tmpdir(), 'solomon-turn-tenant-'));
  const { loadEnvironment } = await import('../../server/src/config/load-env.js');
  loadEnvironment();
  const { initDb } = await import('../../server/src/storage/db.js');
  const { createTenant } = await import('../../server/src/storage/tenants.js');
  const { conversationRouter } = await import('../../server/src/routes/conversation.js');

  initDb();
  createTenant('tenant-a', 'Tenant A');
  createTenant('tenant-b', 'Tenant B');
  createTenant('primary', 'Primary');

  function routeHandler(method: string, path: string): (req: unknown, res: unknown, next: unknown) => unknown {
    const stack = (conversationRouter as unknown as {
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
    locals: Record<string, unknown>;
    status: (c: number) => MockRes;
    json: (b: unknown) => MockRes;
  }
  // The refusal path calls res.json synchronously (before the first await). `done` resolves when
  // res.json lands. A test that reaches the live turn instead would leave `done` pending — which
  // is itself a failure signal (the gate did not refuse).
  function call(req: Record<string, unknown>, locals: Record<string, unknown>): MockRes {
    let resolveDone!: () => void;
    const res: MockRes = {
      statusCode: 0,
      body: undefined,
      locals,
      done: new Promise<void>((r) => { resolveDone = r; }),
      status(code: number) { this.statusCode = code; return this; },
      json(payload: unknown) { if (this.statusCode === 0) this.statusCode = 200; this.body = payload; resolveDone(); return this; },
    };
    const base = {
      headers: {},
      header: (_name: string) => undefined,
      ip: '203.0.113.7',
      socket: { remoteAddress: '203.0.113.7' },
      body: {},
      params: {},
      query: {},
    };
    const out = routeHandler('post', '/turn')({ ...base, ...req }, res, () => {});
    Promise.resolve(out).catch((e) => { res.body = { thrown: String(e) }; resolveDone(); });
    return res;
  }

  const authed = (accountTenant: string) => ({ authSession: { account: { id: `acct-${accountTenant}`, defaultTenantId: accountTenant, role: 'MERCHANT', accountStatus: 'ACTIVE' } } });
  const turnBody = { userText: 'do the thing', mode: 'text', requestId: 'ctb-1' };
  let passed = 0;

  // ── CTB-01: authenticated tenant A, body claims tenant B → 403, turn never runs. ──
  const cross = call({ body: { ...turnBody, tenantId: 'tenant-b' } }, authed('tenant-a'));
  await cross.done;
  assert.equal(cross.statusCode, 403, 'an authenticated caller claiming another tenant in the body is refused (403)');
  assert.equal(cross.body?.error, 'TENANT_ACCESS_DENIED');
  console.log('PASS CTB-01 authenticated cross-tenant body → 403, turn/feed never registered under the victim');
  passed += 1;

  // ── CTB-02: guest (no session) claims a non-'primary' tenant → 403. ──
  const guestCross = call({ body: { ...turnBody, tenantId: 'tenant-b' } }, {});
  await guestCross.done;
  assert.equal(guestCross.statusCode, 403, 'a guest claiming a non-primary tenant is refused (403)');
  assert.equal(guestCross.body?.error, 'TENANT_ACCESS_DENIED');
  console.log('PASS CTB-02 guest claiming a non-primary tenant → 403');
  passed += 1;

  // ── CTB-03: authenticated tenant A, body tenant A (matches) → passes the binding gate. Because a
  // matching value is not an attack, the handler proceeds PAST the tenant gate into the live turn;
  // in this stubbed harness that lane has no DB-backed runtime, so it does not resolve `done`. We
  // only need to prove it is NOT refused with 403 — poll briefly and assert the gate did not fire. ──
  const match = call({ body: { ...turnBody, tenantId: 'tenant-a' } }, authed('tenant-a'));
  const settled = await Promise.race([
    match.done.then(() => 'settled'),
    new Promise((r) => setTimeout(() => r('pending'), 150)),
  ]);
  assert.ok(
    settled === 'pending' || match.statusCode !== 403,
    'a body tenant matching the session tenant must NOT be refused at the binding gate',
  );
  console.log('PASS CTB-03 a matching body tenant passes the binding gate (no 403)');
  passed += 1;

  console.log(`\nCONVERSATION_TURN_TENANT_BINDING PASS (${passed}/3)`);
  if (passed !== 3) process.exit(1);
  process.exit(0);
}

main().catch((error) => { console.error(error instanceof Error ? error.stack : error); process.exit(1); });
