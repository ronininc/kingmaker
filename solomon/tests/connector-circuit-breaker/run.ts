import assert from 'node:assert/strict';
import {
  probeCapabilityReadiness,
  getConnectorBreaker,
  connectorBreakerRetryCount,
  resetConnectorBreakers,
  DEFAULT_PROBE_TIMEOUT_MS,
  type CapabilityDescriptor,
  type ProbeOutcome,
} from '../../server/src/connectors/capability-readiness.js';
import { createHealth } from '../../server/src/connectors/connector-sdk.js';

process.env.NODE_ENV = 'test';

const desc = (over: Partial<CapabilityDescriptor> = {}): CapabilityDescriptor => ({
  connectorId: 'breaker-conn',
  capabilityId: 'breaker-conn.read',
  kind: 'read',
  lane: 'live',
  adapterVersion: 'breaker@1',
  tenantId: 'tenant-a',
  ttlMs: 1000,
  ...over,
});

// A hung probe: a promise that (within the test) never resolves before the
// timeout envelope fires. Uses a real timer far beyond the envelope so nothing
// leaks if the race works; unref so it never keeps the process alive.
function hungProbe(): Promise<ProbeOutcome> {
  return new Promise<ProbeOutcome>((resolve) => {
    const t = setTimeout(() => resolve({ verdict: 'ok', latencyMs: 999_999 }), 60_000);
    if (typeof (t as any).unref === 'function') (t as any).unref();
  });
}

async function timeoutEnvelope() {
  resetConnectorBreakers();
  // A hung probe must resolve as UNVERIFIED (ERROR) inside the envelope, NEVER
  // as ready/verified, and NEVER hang the caller.
  const start = Date.now();
  const snap = await probeCapabilityReadiness(desc(), true, hungProbe, { timeoutMs: 60 });
  const elapsed = Date.now() - start;
  assert.equal(snap.state, 'ERROR', 'a hung probe must be ERROR (UNVERIFIED), never ready');
  assert.match(snap.error ?? '', /timed out/i);
  assert.ok(elapsed < 5_000, `caller must not hang; settled in ${elapsed}ms`);
  // The honest opposite of an all-clear: it is not any live-verified state.
  assert.notEqual(snap.state as string, 'VERIFIED_READ');
  assert.ok(DEFAULT_PROBE_TIMEOUT_MS > 0, 'a default timeout envelope exists');
  console.log(`  timeout envelope: hung probe => ERROR in ${elapsed}ms (envelope 60ms)`);
}

async function breakerTrips() {
  resetConnectorBreakers();
  const failing = async (): Promise<ProbeOutcome> => { throw new Error('connection refused'); };
  const threshold = 3;
  // First (threshold - 1) failures accumulate but do NOT trip.
  for (let i = 1; i < threshold; i += 1) {
    const s = await probeCapabilityReadiness(desc(), true, failing, { breakerThreshold: threshold });
    assert.equal(s.state, 'ERROR', `failure ${i} is ERROR`);
    const b = getConnectorBreaker('tenant-a', 'breaker-conn');
    assert.equal(b?.consecutiveFailures, i);
    assert.equal(b?.tripped, false, `breaker must not trip before ${threshold} failures`);
  }
  // The Nth failure trips the breaker.
  const tripping = await probeCapabilityReadiness(desc(), true, failing, { breakerThreshold: threshold });
  assert.equal(tripping.state, 'ERROR');
  const tripped = getConnectorBreaker('tenant-a', 'breaker-conn');
  assert.equal(tripped?.tripped, true, `breaker trips after ${threshold} consecutive failures`);
  assert.equal(tripped?.consecutiveFailures, threshold);

  // While OPEN, the probe is quarantined: it short-circuits to ERROR WITHOUT
  // running the probe function at all (no network hammering).
  let probeRan = false;
  const quarantined = await probeCapabilityReadiness(
    desc(),
    true,
    async () => { probeRan = true; return { verdict: 'ok', latencyMs: 1 }; },
    { breakerThreshold: threshold, breakerCooldownMs: 30_000 },
  );
  assert.equal(quarantined.state, 'ERROR', 'a tripped connector is surfaced UNVERIFIED, never ready');
  assert.equal(probeRan, false, 'a quarantined connector is NOT probed while the breaker is open');
  assert.match(quarantined.error ?? '', /quarantined by circuit breaker/i);
  console.log(`  breaker: trips after ${threshold} failures and quarantines without probing`);
}

async function breakerRecovers() {
  resetConnectorBreakers();
  const failing = async (): Promise<ProbeOutcome> => { throw new Error('boom'); };
  const now = { t: 1_000 };
  const clock = () => now.t;
  for (let i = 0; i < 3; i += 1) {
    await probeCapabilityReadiness(desc(), true, failing, { breakerThreshold: 3, now: clock });
  }
  assert.equal(getConnectorBreaker('tenant-a', 'breaker-conn')?.tripped, true);
  // After the cooldown elapses, a half-open trial probe is allowed; a clean OK
  // closes the breaker and resets retry_count.
  now.t = 1_000 + 31_000;
  let probeRan = false;
  const healed = await probeCapabilityReadiness(
    desc(),
    true,
    async () => { probeRan = true; return { verdict: 'ok', latencyMs: 2 }; },
    { breakerThreshold: 3, breakerCooldownMs: 30_000, now: clock },
  );
  assert.equal(probeRan, true, 'a half-open trial probe runs once the cooldown elapses');
  assert.equal(healed.state, 'VERIFIED_READ', 'a recovered connector verifies honestly');
  const closed = getConnectorBreaker('tenant-a', 'breaker-conn');
  assert.equal(closed?.tripped, false, 'a successful trial closes the breaker');
  assert.equal(closed?.consecutiveFailures, 0);
  console.log('  breaker: half-open trial after cooldown closes on success');
}

function retryCountWiredToHealth() {
  resetConnectorBreakers();
  // Health with no explicit retry_count reflects the breaker's failure count.
  assert.equal(connectorBreakerRetryCount('tenant-a', 'breaker-conn'), 0);
  const clean = createHealth({ connector_id: 'breaker-conn', tenant_id: 'tenant-a', version: 'v1', lane: 'live', transport: 'LIVE_REMOTE' });
  assert.equal(clean.retry_count, 0, 'no failures => retry_count 0');
  // A demo lane never accrues a retry count.
  const demo = createHealth({ connector_id: 'demo-conn', tenant_id: 'tenant-a', version: 'v1', lane: 'demo', transport: 'NONE_DEMO_FIXTURE' });
  assert.equal(demo.retry_count, 0, 'demo lane has no transport, so no retry count');
  console.log('  retry_count: ConnectorHealth is wired to the breaker failure count');
}

async function retryCountReflectsFailures() {
  resetConnectorBreakers();
  const failing = async (): Promise<ProbeOutcome> => { throw new Error('down'); };
  await probeCapabilityReadiness(desc(), true, failing, { breakerThreshold: 5 });
  await probeCapabilityReadiness(desc(), true, failing, { breakerThreshold: 5 });
  assert.equal(connectorBreakerRetryCount('tenant-a', 'breaker-conn'), 2);
  const health = createHealth({ connector_id: 'breaker-conn', tenant_id: 'tenant-a', version: 'v1', lane: 'live', transport: 'LIVE_REMOTE' });
  assert.equal(health.retry_count, 2, 'health retry_count reflects two consecutive probe failures');
  console.log('  retry_count: two failures surface as retry_count=2 on health');
}

async function main() {
  await timeoutEnvelope();
  await breakerTrips();
  await breakerRecovers();
  retryCountWiredToHealth();
  await retryCountReflectsFailures();
  console.log('connector-circuit-breaker test passed');
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
