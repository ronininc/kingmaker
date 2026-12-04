import './isolated-data-root.js';
import assert from 'node:assert/strict';
import { initDb } from '../../server/src/storage/db.js';
import { createTenant } from '../../server/src/storage/tenants.js';
import express from '../../server/node_modules/express/index.js';
import { connectorCapabilityReadinessRouter } from '../../server/src/routes/connector-capability-readiness.js';
import {
  deriveCapabilityReadiness,
  applyStaleness,
  probeCapabilityReadiness,
  type CapabilityDescriptor,
  type ProbeOutcome,
} from '../../server/src/connectors/capability-readiness.js';

process.env.NODE_ENV = 'test';

// --- Part 1: the pure state machine, exhaustively (all 11 North Star states) --

const desc = (over: Partial<CapabilityDescriptor> = {}): CapabilityDescriptor => ({
  connectorId: 'c1',
  capabilityId: 'c1.cap',
  kind: 'read',
  lane: 'live',
  adapterVersion: 'c1@1',
  tenantId: 'tenant-a',
  ttlMs: 1000,
  ...over,
});

function unitStateMachine() {
  // 1. mock lane => DEMO_FIXTURE regardless of configuration/probe.
  assert.equal(
    deriveCapabilityReadiness({ descriptor: desc({ lane: 'mock' }), configured: true, probe: { verdict: 'ok', latencyMs: 1 } }).state,
    'DEMO_FIXTURE',
    'mock lane must be DEMO_FIXTURE even with a passing probe',
  );

  // 2. not configured => NOT_CONFIGURED.
  assert.equal(deriveCapabilityReadiness({ descriptor: desc(), configured: false }).state, 'NOT_CONFIGURED');

  // 3. configured but not probed => CONFIGURED_UNVERIFIED (never READY). THE key invariant.
  const configuredOnly = deriveCapabilityReadiness({ descriptor: desc(), configured: true });
  assert.equal(configuredOnly.state, 'CONFIGURED_UNVERIFIED', 'configuration alone must be CONFIGURED_UNVERIFIED');
  assert.notEqual(configuredOnly.state as string, 'VERIFIED_READ');
  assert.notEqual(configuredOnly.state as string, 'READY');

  // 4. verifying in flight => VERIFYING.
  assert.equal(deriveCapabilityReadiness({ descriptor: desc(), configured: true, verifying: true }).state, 'VERIFYING');

  // 5. ok read probe => VERIFIED_READ + expiry set.
  const read = deriveCapabilityReadiness({ descriptor: desc(), configured: true, probe: { verdict: 'ok', latencyMs: 5 }, now: 1000 });
  assert.equal(read.state, 'VERIFIED_READ');
  assert.ok(read.expiresAt && Date.parse(read.expiresAt) === 2000, 'expiry = now + ttl');
  assert.equal(read.correlationId.length > 0, true, 'correlation/proof id present');

  // 6. write ok but not proven => WRITE_GATED_UNPROVEN.
  assert.equal(
    deriveCapabilityReadiness({ descriptor: desc({ kind: 'write' }), configured: true, probe: { verdict: 'ok', latencyMs: 5, writeProven: false } }).state,
    'WRITE_GATED_UNPROVEN',
  );

  // 7. write ok AND proven by governed dry-run => VERIFIED_WRITE_GATED (still gated).
  const w = deriveCapabilityReadiness({ descriptor: desc({ kind: 'write' }), configured: true, probe: { verdict: 'ok', latencyMs: 5, writeProven: true } });
  assert.equal(w.state, 'VERIFIED_WRITE_GATED');
  assert.match(w.rationale, /gated/i);

  // 8. degraded / blocked / error, with dimension separation.
  const degraded = deriveCapabilityReadiness({ descriptor: desc(), configured: true, probe: { verdict: 'degraded', latencyMs: 5, dimension: 'transport', error: 'slow' } });
  assert.equal(degraded.state, 'DEGRADED');
  assert.equal(degraded.dimension, 'transport');

  const blockedScope = deriveCapabilityReadiness({ descriptor: desc(), configured: true, probe: { verdict: 'blocked', latencyMs: 5, dimension: 'scope', error: 'missing scope gmail.send' } });
  assert.equal(blockedScope.state, 'BLOCKED');
  assert.equal(blockedScope.dimension, 'scope', 'scope failure must be distinguished from auth/transport');

  const errAuth = deriveCapabilityReadiness({ descriptor: desc(), configured: true, probe: { verdict: 'error', latencyMs: 5, dimension: 'auth', error: '401 invalid token' } });
  assert.equal(errAuth.state, 'ERROR');
  assert.equal(errAuth.dimension, 'auth');
  assert.match(errAuth.error ?? '', /401/);

  // 9. TTL => STALE on read after expiry (and NOT before).
  assert.equal(applyStaleness(read, 1999).state, 'VERIFIED_READ', 'fresh within TTL');
  const stale = applyStaleness(read, 2001);
  assert.equal(stale.state, 'STALE', 'aged past TTL becomes STALE');
  assert.equal(stale.stale, true);
  // Non-verified states never go stale.
  assert.equal(applyStaleness(configuredOnly, 10 ** 12).state, 'CONFIGURED_UNVERIFIED');

  console.log('  unit state machine: all 11 states + invariants passed');
}

// --- Part 2: live probe wrapper (fail-closed on throw) -----------------------

async function unitProbeWrapper() {
  // A throwing probe must fail closed to ERROR, not crash or report ok.
  const thrown = await probeCapabilityReadiness(desc(), true, async () => {
    throw new Error('connection refused');
  });
  assert.equal(thrown.state, 'ERROR');
  assert.match(thrown.error ?? '', /connection refused/);

  // A real ok probe on a live read capability yields VERIFIED_READ.
  const ok = await probeCapabilityReadiness(desc(), true, async (): Promise<ProbeOutcome> => ({ verdict: 'ok', latencyMs: 3 }));
  assert.equal(ok.state, 'VERIFIED_READ');

  // Mock lane never runs the probe live and can never be verified.
  let probeRan = false;
  const mock = await probeCapabilityReadiness(desc({ lane: 'mock' }), true, async () => {
    probeRan = true;
    return { verdict: 'ok', latencyMs: 0 };
  });
  assert.equal(mock.state, 'DEMO_FIXTURE');
  assert.equal(probeRan, false, 'mock lane must not execute a live probe');

  console.log('  probe wrapper: fail-closed + mock-never-live passed');
}

// --- Part 3: route end-to-end -------------------------------------------------

const app = express();
initDb();
createTenant('tenant-a', 'Readiness test A');
createTenant('tenant-b', 'Readiness test B');
// Test-only authentication fixture. The requested tenant is deliberately a separate header.
app.use((req, res, next) => {
  if (req.header('x-test-session-tenant')) res.locals.authSession = { account: {
    defaultTenantId: req.header('x-test-session-tenant'), role: req.header('x-test-role') ?? 'ROOT',
  } };
  next();
});
app.use('/api/connector-capability-readiness', express.json(), connectorCapabilityReadinessRouter);
const server = app.listen(0);
const base = `http://127.0.0.1:${(server.address() as any).port}/api/connector-capability-readiness`;

async function get(p: string, tenant = 'tenant-a') {
  const res = await fetch(`${base}${p}`, { headers: { 'x-tenant-id': tenant, 'x-test-session-tenant': tenant } });
  assert.equal(res.status, 200);
  return (await res.json()) as any;
}
async function post(p: string, body: any, tenant = 'tenant-a') {
  const res = await fetch(`${base}${p}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-tenant-id': tenant, 'x-test-session-tenant': tenant },
    body: JSON.stringify(body),
  });
  assert.equal(res.status, 200);
  return (await res.json()) as any;
}

async function routeE2E() {
  await post('/test/reset', {});

  // Pre-probe truth over the wire: configured => CONFIGURED_UNVERIFIED,
  // a live connector with no sealed credential => NOT_CONFIGURED (awaiting login).
  const pre = (await get('/capabilities')).data as any[];
  const byId = Object.fromEntries(pre.map((s) => [s.capabilityId, s]));
  assert.equal(byId['local.evidence.read'].state, 'CONFIGURED_UNVERIFIED', 'route: configured is not readiness');
  // github/clover/google/stripe are REAL live connectors now, not fixtures: with
  // no credential sealed they read as NOT_CONFIGURED on the live lane — never DEMO.
  assert.equal(byId['github.read'].state, 'NOT_CONFIGURED', 'route: live github with no credential is NOT_CONFIGURED');
  assert.equal(byId['github.read'].lane, 'live', 'route: github is a live connector, not a fixture');
  assert.equal(byId['clover.menu.read'].lane, 'live', 'route: clover menu is a live connector, not a fixture');
  assert.equal(byId['saas.stripe.write'].state, 'NOT_CONFIGURED', 'route: unconfigured');

  // Probe the hermetic live read => VERIFIED_READ with a real latency + proof id.
  const readProbe = (await post('/probe', { capabilityId: 'local.evidence.read' })).data;
  assert.equal(readProbe.state, 'VERIFIED_READ');
  assert.equal(readProbe.lane, 'live');
  assert.ok(typeof readProbe.latencyMs === 'number');
  assert.ok(readProbe.correlationId && readProbe.correlationId.length > 0);

  // Probe the write capability WITHOUT a governed dry-run => WRITE_GATED_UNPROVEN.
  const writeGated = (await post('/probe', { capabilityId: 'local.evidence.write' })).data;
  assert.equal(writeGated.state, 'WRITE_GATED_UNPROVEN', 'write stays gated without a governed dry-run');
  assert.equal(writeGated.writeProven, false);

  // Probe the write capability WITH a governed dry-run => VERIFIED_WRITE_GATED.
  const writeProven = (await post('/probe', { capabilityId: 'local.evidence.write', governedDryRun: true })).data;
  assert.equal(writeProven.state, 'VERIFIED_WRITE_GATED', 'governed dry-run proves the write path — still gated');
  assert.equal(writeProven.writeProven, true);

  // A live connector probed over the wire WITHOUT a credential stays
  // NOT_CONFIGURED — configuration is not readiness, and no live probe (no
  // network call) is ever attempted without a sealed credential.
  const githubProbe = (await post('/probe', { capabilityId: 'github.read' })).data;
  assert.equal(githubProbe.state, 'NOT_CONFIGURED', 'github: no credential => NOT_CONFIGURED, no network probe attempted');

  const stripeProbe = (await post('/probe', { capabilityId: 'saas.stripe.write' })).data;
  assert.equal(stripeProbe.state, 'NOT_CONFIGURED');

  // A REAL external probe (Ollama). We do NOT assert a fixed state — that would
  // be a false positive if Ollama is down. We assert it is an HONEST outcome:
  // either genuinely VERIFIED_READ (Ollama up) or ERROR (Ollama down), never a
  // fabricated ready state, and it carries a real correlation id + latency.
  const ollama = (await post('/probe', { capabilityId: 'ollama.reasoning.read' })).data;
  assert.ok(['VERIFIED_READ', 'ERROR', 'DEGRADED'].includes(ollama.state), `honest ollama outcome, got ${ollama.state}`);
  assert.ok(ollama.correlationId.length > 0);
  console.log(`  route: real Ollama probe => ${ollama.state} (${ollama.latencyMs}ms) [honest, not asserted]`);

  // Snapshot summary reflects recorded probes and tenant isolation.
  const snap = (await get('/snapshot')).data;
  assert.ok(snap.total >= 5, `expected >=5 recorded capabilities, got ${snap.total}`);
  assert.equal(snap.liveVerified >= 2, true, 'at least the two hermetic live-verified capabilities');
  // Fixtures are never counted as live-verified.
  assert.ok(snap.snapshots.every((s: any) => !(s.lane === 'mock' && (s.state === 'VERIFIED_READ' || s.state === 'VERIFIED_WRITE_GATED'))));

  // Tenant isolation: tenant-b sees none of tenant-a's probed snapshots.
  const other = (await get('/snapshot', 'tenant-b')).data;
  assert.equal(other.total, 0, 'tenant isolation: tenant-b has no snapshots');

  console.log('  route e2e: pre-probe truth + probe transitions + isolation passed');
}

async function main() {
  unitStateMachine();
  await unitProbeWrapper();
  await routeE2E();
  assert.equal((await fetch(`${base}/capabilities`)).status, 403, 'Anonymous requests cannot inspect tenant capabilities');
  for (const selector of ['header', 'query', 'body']) {
    const response = await fetch(`${base}/probe${selector === 'query' ? '?tenantId=tenant-b' : ''}`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-test-session-tenant': 'tenant-a',
        'x-tenant-id': selector === 'header' ? 'tenant-b' : 'tenant-a' },
      body: JSON.stringify({ capabilityId: 'local.evidence.read', tenantId: selector === 'body' ? 'tenant-b' : 'tenant-a' }),
    });
    assert.equal(response.status, 403, `Cross-tenant ${selector} must be rejected even when another selector matches`);
  }
  const credential = await fetch(`${base}/credential`, { method: 'POST', headers: {
    'content-type': 'application/json', 'x-test-session-tenant': 'tenant-a', 'x-test-role': 'MEMBER',
  }, body: JSON.stringify({ capabilityId: 'github.read', operatorConfirmed: true, secret: 'ghp_' + 'X'.repeat(36) }) });
  assert.equal(credential.status, 403, 'Credential storage requires owner authority');
  console.log('  auth: anonymous, cross-tenant selectors, and non-owner credential storage rejected');
  console.log('connector-capability-readiness test passed');
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => server.close());
