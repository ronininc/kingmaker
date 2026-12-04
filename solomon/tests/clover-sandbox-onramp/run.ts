#!/usr/bin/env tsx
// CLOVER SANDBOX ON-RAMP — headless proof of the first real Clover write, safely.
//
// Proves, with a mocked sandbox endpoint, that runCloverSandboxOnramp:
//   1. RESOLVES sandbox and fires ONE governed SET_ITEM_PRICE, VERIFIES it landed,
//      then REVERTS it — a net-zero round-trip through the real transport + the real
//      governed write lane (authorizeCloverWrite), not a mock of them.
//   2. REFUSES, touching the network zero times, when: there is no credential, the
//      credential resolves to PRODUCTION, the confirm env is unset (dry run), or the
//      baseUrl is an unrecognized host.
//
// The mock APPLIES each POST to an in-memory store, so "verify" reads back the real
// marker and "revert" reads back the real original — the proof is a true round-trip,
// not a rubber stamp.

import assert from 'node:assert/strict';
import { bootstrapMetaGovernanceStorage, initMetaGovernanceTestRuntime } from '../meta-governance/setup.js';

const SECRET_ENV = 'SOLOMON_CLOVER_SANDBOX';
const CONFIRM_ENV = 'SOLOMON_CLOVER_SANDBOX_CONFIRM';

async function main() {
  initMetaGovernanceTestRuntime('solomon-clover-onramp-');
  await bootstrapMetaGovernanceStorage();
  const { runCloverSandboxOnramp } = await import('../../server/src/runtime/clover-sandbox-onramp.js');

  const requests: Array<{ url: string; method: string; body: string }> = [];
  let items = [{ id: 'itm_coffee', name: 'House Coffee', price: 300, hidden: false }];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: unknown, init?: { method?: string; body?: unknown }) => {
    const url = String(input);
    const method = String(init?.method ?? 'GET');
    const body = String(init?.body ?? '');
    requests.push({ url, method, body });
    if (method === 'GET' && /\/items$/.test(url)) {
      return new Response(JSON.stringify({ elements: items }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    const match = url.match(/\/items\/([^/?]+)$/);
    if (method === 'POST' && match) {
      const patch = (() => { try { return JSON.parse(body || '{}'); } catch { return {}; } })() as { price?: number };
      const target = items.find((i) => i.id === match[1]);
      if (target && typeof patch.price === 'number') target.price = patch.price;
      return new Response(JSON.stringify({ id: match[1] }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof globalThis.fetch;

  const setSecret = (value: Record<string, unknown> | null) => {
    if (value) process.env[SECRET_ENV] = JSON.stringify(value);
    else delete process.env[SECRET_ENV];
  };
  const run = () => runCloverSandboxOnramp({ secretEnvKey: SECRET_ENV, confirmEnvKey: CONFIRM_ENV, tenantId: 'primary', approverId: 'owner' });

  try {
    // ── REFUSAL 1: no credential → refuse, zero network. ──────────────────────
    setSecret(null);
    delete process.env[CONFIRM_ENV];
    let before = requests.length;
    let res = await run();
    assert.equal(res.refused, true, 'no-credential must refuse');
    assert.match(res.reason ?? '', /no clover sandbox credential/i);
    assert.equal(requests.length, before, 'no-credential must not touch the network');

    // ── REFUSAL 2: production credential → refuse, zero network. ───────────────
    setSecret({ token: 'prod-token', merchantId: 'MERCH_PROD', environment: 'production' });
    process.env[CONFIRM_ENV] = 'FIRE_SANDBOX_WRITE';
    before = requests.length;
    res = await run();
    assert.equal(res.refused, true, 'production must refuse');
    assert.match(res.reason ?? '', /production/i);
    assert.equal(requests.length, before, 'production must not touch the network');

    // ── REFUSAL 3: unrecognized host → refuse, zero network. ───────────────────
    setSecret({ token: 'x', merchantId: 'M', baseUrl: 'https://evil.example.com' });
    before = requests.length;
    res = await run();
    assert.equal(res.refused, true, 'unrecognized host must refuse');
    assert.equal(requests.length, before, 'unrecognized host must not touch the network');

    // ── REFUSAL 4: sandbox but NOT confirmed → dry run, zero network. ──────────
    setSecret({ token: 'sbx', merchantId: 'MERCH_SANDBOX', environment: 'sandbox' });
    delete process.env[CONFIRM_ENV];
    before = requests.length;
    res = await run();
    assert.equal(res.refused, true, 'unconfirmed must be a dry run');
    assert.equal(res.environment, 'sandbox');
    assert.match(res.reason ?? '', /dry run/i);
    assert.equal(requests.length, before, 'dry run must not touch the network');

    // ── HAPPY PATH: sandbox + confirmed → real round-trip, net-zero. ──────────
    setSecret({ token: 'sbx', merchantId: 'MERCH_SANDBOX', environment: 'sandbox' });
    process.env[CONFIRM_ENV] = 'FIRE_SANDBOX_WRITE';
    const postsBefore = requests.filter((r) => r.method === 'POST').length;
    res = await run();
    assert.equal(res.refused, false, 'confirmed sandbox must not refuse');
    assert.equal(res.ok, true, `round-trip must succeed: ${JSON.stringify(res)}`);
    assert.equal(res.environment, 'sandbox');
    assert.equal(res.itemId, 'itm_coffee');
    assert.equal(res.originalCents, 300);
    assert.equal(res.markerCents, 301);
    assert.equal(res.verifiedCents, 301, 'the marker write must actually land');
    assert.equal(res.revertedCents, 300, 'the revert must restore the original');
    assert.equal(res.netChangeCents, 0, 'the round-trip must be net-zero');
    // Exactly two writes hit Clover: the marker and its revert.
    const postsAfter = requests.filter((r) => r.method === 'POST').length;
    assert.equal(postsAfter - postsBefore, 2, 'exactly two governed writes (marker + revert)');
    // The store the mock actually holds is back to the original.
    assert.equal(items[0].price, 300, 'sandbox item left exactly as found');
    // A marker POST for +1 cent and a revert POST back to 300 both hit the wire.
    const cents = requests.filter((r) => r.method === 'POST').map((r) => JSON.parse(r.body).price);
    assert.deepEqual(cents, [301, 300], 'marker then revert, in order');

    console.log(`clover sandbox on-ramp PASS (round-trip net-zero + 4 fail-closed refusals; ${requests.length} mocked provider requests)`);
  } finally {
    globalThis.fetch = originalFetch;
  }
}

main().catch((error) => { console.error(error); process.exit(1); });
