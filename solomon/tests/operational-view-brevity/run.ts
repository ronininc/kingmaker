import assert from 'node:assert/strict';

// The operator's rule: the SPOKEN line stays terse — one line of what's running and
// what needs them. The full per-part rundown must NOT be fired to the front as a
// spoken wall; it lives in parts[] for the evidence boxes / backend. This locks the
// default at BRIEF, with FULL as an explicit opt-in.
async function main() {
  const { buildOperationalView, narrate } = await import('../../server/src/runtime/operational-view.js');

  const view = await buildOperationalView({
    domain: 'dropshipping',
    now: () => '2026-08-08T00:00:00.000Z',
    probes: [
      { id: 'store', label: 'Storefront', probe: () => ({ id: 'store', label: 'Storefront', state: 'LIVE', detail: 'Published and serving.', explanation: 'The storefront is live and taking orders, which is the revenue path.' }) },
      { id: 'pay', label: 'Payments', probe: () => ({ id: 'pay', label: 'Payments', state: 'READY', detail: 'Test mode.', explanation: 'Payments are wired in test mode; real charges need the live key.' }) },
      { id: 'supplier', label: 'Supplier link', probe: () => ({ id: 'supplier', label: 'Supplier link', state: 'CONFIG_REQUIRED', detail: 'Not connected.', explanation: 'No supplier is connected, so orders cannot be fulfilled automatically.', unlock: 'Connect a supplier account.' }) },
    ],
  });

  // ── DEFAULT spoken is the terse line — NOT the per-part wall. ──
  assert.doesNotMatch(view.spoken, /Here is your/, 'default spoken is not the FULL rundown preamble');
  assert.doesNotMatch(view.spoken, /moving parts/, 'default spoken omits the per-part walk');
  assert.doesNotMatch(view.spoken, /The storefront is live and taking orders/, 'a part explanation is NOT spoken by default');
  assert.match(view.spoken, /2 of 3 parts running/, 'terse line states the running count');
  assert.match(view.spoken, /supplier link/i, 'terse line names what needs the operator');
  assert.ok(view.spoken.length < 200, `terse line stays short (was ${view.spoken.length} chars)`);

  // ── The full detail is STILL present in parts[] (backend / evidence boxes). ──
  const supplier = view.parts.find((p) => p.id === 'supplier');
  assert.match(supplier?.explanation ?? '', /cannot be fulfilled automatically/, 'the full explanation is retained in parts[] for the backend');

  // ── FULL is reachable on explicit opt-in — the walk-through, item for item. ──
  const full = narrate(view, 'FULL');
  assert.match(full, /Here is your dropshipping/, 'FULL opt-in produces the full walk-through');
  assert.match(full, /The storefront is live and taking orders/, 'FULL speaks each part explanation');

  console.log('operational-view brevity: all checks PASS');
}

main().catch((error) => { console.error(error); process.exit(1); });
