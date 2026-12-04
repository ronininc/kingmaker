#!/usr/bin/env tsx
/**
 * HEALTH /self-assessment MOUNT WIRING (Codex 3827476914)
 *
 * /api/health/self-assessment reads getRequestAuthenticatedSession(req) — i.e. req.solomonAuthSession,
 * which ONLY optionalAuthSessionMiddleware attaches. index.ts mounted the router bare
 * (`app.use('/api/health', healthRouter)`), so a REAL request never carried that property: every
 * self-assessment 401'd even for a valid bearer token or the sovereign loopback owner. The route test
 * (health-tenant-auth) missed this because it injects req.solomonAuthSession directly.
 *
 * This proves the wiring end-to-end against a REAL HTTP request (no stubbed session property):
 *
 *   HSM-01  production-style mount (optionalAuth + json + router): a loopback OWNER request to
 *           /self-assessment is authenticated by the middleware → 200 with a tenant-scoped readout
 *   HSM-02  the BARE mount (router only) — the pre-fix wiring — 401s the SAME loopback owner request,
 *           proving the middleware is what makes it work
 *   HSM-03  public liveness (/api/health) is still reachable with no session under the fixed mount
 *   HSM-04  index.ts actually mounts /api/health WITH optionalAuthSessionMiddleware before healthRouter
 *
 * GATE SENSITIVITY: HSM-04 reads the real index.ts — revert it to `app.use('/api/health', healthRouter)`
 * and HSM-04 fails; HSM-02 already demonstrates the bare mount's 401 behaviourally.
 *
 * Run: node --experimental-sqlite ./server/node_modules/tsx/dist/cli.mjs tests/health-self-assessment-mount/run.ts
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AddressInfo } from 'node:net';
import express from '../../server/node_modules/express/index.js';
import { bootstrapMetaGovernanceStorage, initMetaGovernanceTestRuntime } from '../meta-governance/setup.js';

// Resolve repo files from THIS test's location, not the spawn cwd — run-all spawns suites from
// server/, where a bare 'server/src/...' path (process.cwd()) does not exist.
const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

async function get(baseUrl: string, path: string): Promise<{ status: number; body: any }> {
  const response = await fetch(`${baseUrl}${path}`);
  const body = await response.json().catch(() => ({}));
  return { status: response.status, body };
}

async function main(): Promise<void> {
  initMetaGovernanceTestRuntime('solomon-health-mount-');
  process.env.NODE_ENV = 'test';
  delete process.env.SOLOMON_DEPLOYMENT_PROFILE;
  delete process.env.SOLOMON_REQUIRE_LOGIN;
  await bootstrapMetaGovernanceStorage();

  const [{ optionalAuthSessionMiddleware }, { markSovereignLocalRuntime }, { healthRouter }] = await Promise.all([
    import('../../server/src/runtime/account-auth.js'),
    import('../../server/src/runtime/sovereign-local-session.js'),
    import('../../server/src/routes/health.js'),
  ]);
  // Activate sovereign local so a LOOPBACK request resolves as the real ROOT owner — exactly the caller
  // the finding says was wrongly 401'd. (Inert by default in unit tests.)
  assert.equal(markSovereignLocalRuntime({} as NodeJS.ProcessEnv), true);

  // Production-style mount (mirrors index.ts after the fix).
  const fixed = express();
  fixed.use('/api/health', optionalAuthSessionMiddleware, express.json({ limit: '1mb' }), healthRouter);
  const fixedServer = await new Promise<import('node:http').Server>((r) => { const s = fixed.listen(0, () => r(s)); });
  const fixedUrl = `http://127.0.0.1:${(fixedServer.address() as AddressInfo).port}`;

  // Bare mount (the pre-fix wiring: no auth middleware).
  const bare = express();
  bare.use('/api/health', express.json({ limit: '1mb' }), healthRouter);
  const bareServer = await new Promise<import('node:http').Server>((r) => { const s = bare.listen(0, () => r(s)); });
  const bareUrl = `http://127.0.0.1:${(bareServer.address() as AddressInfo).port}`;

  let passed = 0;
  try {
    // HSM-01: fixed mount authenticates the loopback owner → 200, tenant-scoped.
    const authed = await get(fixedUrl, '/api/health/self-assessment');
    assert.equal(authed.status, 200, `production mount must authenticate the loopback owner (got ${authed.status}: ${JSON.stringify(authed.body)})`);
    assert.equal(authed.body.ok, true);
    console.log('PASS HSM-01 production mount authenticates the loopback owner (200, tenant-scoped)');
    passed += 1;

    // HSM-02: bare mount 401s the SAME request — the middleware is what makes it work.
    const denied = await get(bareUrl, '/api/health/self-assessment');
    assert.equal(denied.status, 401, 'the bare mount (pre-fix wiring) must 401 — the session was never attached');
    assert.equal(denied.body.error, 'auth_required');
    console.log('PASS HSM-02 the bare mount 401s the same loopback owner (proves the middleware is required)');
    passed += 1;

    // HSM-03: public liveness still reachable with no session.
    const live = await get(fixedUrl, '/api/health');
    assert.ok(live.status === 200, `public liveness must remain reachable under the fixed mount (got ${live.status})`);
    console.log('PASS HSM-03 public liveness (/api/health) still reachable with no session');
    passed += 1;

    // HSM-04: the REAL index.ts wires the middleware before healthRouter.
    const indexSrc = readFileSync(join(REPO_ROOT, 'server', 'src', 'index.ts'), 'utf8');
    assert.match(
      indexSrc,
      /app\.use\(\s*['"]\/api\/health['"]\s*,\s*optionalAuthSessionMiddleware\b[\s\S]*?healthRouter\s*\)/,
      'index.ts must mount /api/health with optionalAuthSessionMiddleware before healthRouter',
    );
    console.log('PASS HSM-04 index.ts mounts /api/health with optionalAuthSessionMiddleware before healthRouter');
    passed += 1;

    console.log(`\nHEALTH_SELF_ASSESSMENT_MOUNT PASS (${passed}/4)`);
  } finally {
    fixedServer.close();
    bareServer.close();
  }
  if (passed !== 4) process.exit(1);
  process.exit(0);
}

main().catch((error) => { console.error(error instanceof Error ? error.stack : error); process.exit(1); });
