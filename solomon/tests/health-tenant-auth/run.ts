#!/usr/bin/env tsx
/**
 * HEALTH SELF-ASSESSMENT TENANT-AUTH SUITE
 *
 * The /api/health self-assessment route enumerates a tenant's connectors, unavailable
 * capabilities, provider/model posture and failure rationales (via summarizeCapabilityReadiness()).
 * It USED to trust a caller-supplied tenantId with no auth at all — a guest could read any
 * tenant's diagnostics by sending `?tenantId=victim`, and even an anonymous caller with no
 * tenantId got the primary tenant's full readout.
 *
 * This suite drives the REAL route handler (pulled from the healthRouter stack) with a STUBBED
 * auth seam: the authenticated session is what optionalAuthSessionMiddleware would have attached
 * to the request (req.solomonAuthSession), which getRequestAuthenticatedSession() reads. Two
 * tenants are seeded with distinguishable, non-live-verified capabilities so the readout is
 * attributable.
 *
 *   HTA-01  guest (no session) + caller-supplied tenantId  => 401, NO victim capability leaks
 *   HTA-02  guest (no session), no tenantId at all         => 401 (fail-closed, no primary readout)
 *   HTA-03  authenticated session                          => 200, ONLY its OWN tenant's readout
 *   HTA-04  authenticated session + foreign tenantId       => 403, NO victim capability leaks
 *
 * GATE SENSITIVITY: revert the fix — replace the session-derived tenant + guards in
 * respondSelfAssessment (health.ts) with the old
 *   `const tenantId = typeof req.query.tenantId === 'string' ? req.query.tenantId : undefined;`
 * and `buildSelfAssessment({ tenantId, desktop })` — and HTA-01/HTA-02 flip (guest gets 200 with
 * a tenant readout) and HTA-04 flips (the foreign tenantId is honored, leaking victim.secret.*).
 *
 * Run: node --experimental-sqlite ./server/node_modules/tsx/dist/cli.mjs tests/health-tenant-auth/run.ts
 */
import assert from 'node:assert/strict';
import { initDb } from '../../server/src/storage/db.js';
import { healthRouter } from '../../server/src/routes/health.js';
import {
  deriveCapabilityReadiness,
  recordCapabilityReadiness,
  resetCapabilityReadinessStore,
} from '../../server/src/connectors/capability-readiness.js';

const VICTIM_TENANT = 'tenant-victim';
const OWN_TENANT = 'tenant-own';
const VICTIM_CAP = 'victim.secret.capability';
const OWN_CAP = 'own.diagnostic.capability';

// Seed one distinguishable, non-live-verified (NOT_CONFIGURED) capability per tenant. It surfaces
// as a self-assessment weakness with id `capabilities:<capabilityId>`, so the tenant a readout was
// computed for is directly observable in the response body.
function seedCapability(tenantId: string, capabilityId: string): void {
  recordCapabilityReadiness(
    deriveCapabilityReadiness({
      descriptor: {
        connectorId: `${tenantId}-connector`,
        capabilityId,
        kind: 'read',
        lane: 'live',
        adapterVersion: 'test',
        tenantId,
        ttlMs: 60_000,
      },
      configured: false,
    }),
  );
}

// ── Route-handler harness (mirrors tests/execution-tenant-binding/run.ts) ────────────────────
function routeHandler(method: string, path: string): (req: unknown, res: unknown, next: unknown) => unknown {
  const stack = (healthRouter as unknown as {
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

// The route wrapper is `(req, res) => { void respondSelfAssessment(req, res); }` — it returns void
// and completes asynchronously. `done` resolves when res.json() lands so the caller can await it.
async function call(req: Record<string, unknown>): Promise<MockRes> {
  let resolveDone!: () => void;
  const res: MockRes = {
    statusCode: 0,
    body: undefined,
    done: new Promise<void>((r) => { resolveDone = r; }),
    status(code: number) { this.statusCode = code; return this; },
    json(payload: unknown) { this.body = payload; resolveDone(); return this; },
  };
  const base = { headers: {}, ip: '203.0.113.7', socket: { remoteAddress: '203.0.113.7' }, body: {}, params: {}, query: {} };
  routeHandler('get', '/self-assessment')({ ...base, ...req }, res, () => {});
  await res.done;
  return res;
}

// A stubbed authenticated session, shaped exactly as optionalAuthSessionMiddleware attaches it.
function sessionFor(tenantId: string): Record<string, unknown> {
  return {
    solomonAuthSession: {
      sessionId: `sess-${tenantId}`,
      sessionToken: `token-${tenantId}`,
      expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
      account: { id: `acct-${tenantId}`, defaultTenantId: tenantId, role: 'MERCHANT', accountStatus: 'ACTIVE' },
    },
  };
}

function capabilityIds(body: any): string[] {
  const weaknesses = Array.isArray(body?.data?.weaknesses) ? body.data.weaknesses : [];
  return weaknesses.map((w: { id?: string }) => String(w?.id ?? ''));
}

function serialized(body: unknown): string {
  return JSON.stringify(body ?? {});
}

async function main(): Promise<void> {
  console.log('\n===========================================================');
  console.log('  HEALTH SELF-ASSESSMENT TENANT-AUTH SUITE');
  console.log('===========================================================\n');
  // Keep the other self-assessment layers off the network so the run is fast + hermetic.
  process.env.SOLOMON_SEARXNG_PORT = '';
  process.env.SOLOMON_TAVILY_API_KEY = '';
  initDb();
  resetCapabilityReadinessStore();
  seedCapability(VICTIM_TENANT, VICTIM_CAP);
  seedCapability(OWN_TENANT, OWN_CAP);

  let passed = 0;

  // ── HTA-01: GUEST + caller-supplied tenantId => refused, no victim leak. ──
  const guestSupplied = await call({ query: { tenantId: VICTIM_TENANT } });
  assert.equal(guestSupplied.statusCode, 401, 'a guest supplying a tenantId must be refused (401)');
  assert.equal(guestSupplied.body?.ok, false);
  assert.equal(guestSupplied.body?.data, undefined, 'no tenant readout may accompany the refusal');
  assert.ok(
    !serialized(guestSupplied.body).includes(VICTIM_CAP),
    'the refusal must not leak any victim capability-readiness detail',
  );
  console.log('PASS HTA-01 guest + caller-supplied tenantId refused (401); no victim readout');
  passed += 1;

  // ── HTA-02: GUEST, no tenantId => still fail-closed (no default/primary readout). ──
  const guestBare = await call({});
  assert.equal(guestBare.statusCode, 401, 'a guest with no tenantId must still be refused — no default tenant readout');
  assert.equal(guestBare.body?.data, undefined);
  console.log('PASS HTA-02 guest with no tenantId refused (401); no default readout');
  passed += 1;

  // ── HTA-03: AUTHENTICATED => 200 with ONLY its own tenant's readout. ──
  const authed = await call(sessionFor(OWN_TENANT));
  assert.equal(authed.statusCode, 200, 'an authenticated caller receives its own self-assessment (200)');
  assert.equal(authed.body?.ok, true);
  const ownIds = capabilityIds(authed.body);
  assert.ok(
    ownIds.includes(`capabilities:${OWN_CAP}`),
    `the authenticated readout must include its OWN tenant capability (got: ${ownIds.join(', ')})`,
  );
  assert.ok(
    !ownIds.includes(`capabilities:${VICTIM_CAP}`) && !serialized(authed.body).includes(VICTIM_CAP),
    'the authenticated readout must NOT include the other tenant capability',
  );
  console.log('PASS HTA-03 authenticated caller gets ONLY its own tenant readout (200)');
  passed += 1;

  // ── HTA-04: AUTHENTICATED + foreign tenantId => refused, no victim leak. ──
  const crossTenant = await call({ ...sessionFor(OWN_TENANT), query: { tenantId: VICTIM_TENANT } });
  assert.equal(crossTenant.statusCode, 403, 'an authenticated caller requesting a foreign tenant must be refused (403)');
  assert.equal(crossTenant.body?.error, 'TENANT_ACCESS_DENIED');
  assert.ok(
    !serialized(crossTenant.body).includes(VICTIM_CAP),
    'the cross-tenant refusal must not leak any victim capability-readiness detail',
  );
  console.log('PASS HTA-04 authenticated + foreign tenantId refused (403); no victim readout');
  passed += 1;

  console.log(`\nhealth self-assessment tenant-auth PASS (${passed}/4)`);
}

main().catch((error) => { console.error(error instanceof Error ? error.stack : error); process.exit(1); });
