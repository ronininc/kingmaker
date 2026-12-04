import assert from 'node:assert/strict';
import {
  executeConnectorTransport,
  connectorBreakerOpen,
  connectorBreakerCooldownRemaining,
  __resetConnectorTransportBreakers,
  __setConnectorTransportTimeoutForTests,
} from '../../server/src/runtime/connector-transports.js';

process.env.NODE_ENV = 'test';

// ── Proof: the governed-write connector funnel is BOUNDED (timeout) and BROKEN
// (circuit breaker) — two additive resilience bounds. It never sends a real
// network request; globalThis.fetch is stubbed per case and every assertion is
// deterministic.
//
// Design invariants proven here:
//   1. A hung/black-holed provider is ABORTED after the timeout and fails CLOSED
//      (never hangs the caller, never claims a write landed).
//   2. Repeated transport-level failures trip the breaker, which then SHORT-CIRCUITS
//      further writes WITHOUT touching the provider (fetch is not called).
//   3. Only THROWN/timed-out transport errors count; the breaker opens fail-closed.
//   4. The breaker auto-closes after its cooldown window (half-open trial).
//   5. A governance BLOCKED refusal is NOT a breaker failure and passes through.

const originalFetch = globalThis.fetch;
let fetchCalls = 0;

// A webhook-path google_chat proposal: no providerServiceId/providerActionId, so it
// takes the simple postJson webhook branch (which flows through the bounded timedFetch).
const chatCredential = { tenantId: 'primary', adapterId: 'google_chat', connectionId: 'default', configured: true, scopes: ['chat.messages.create'], secretStored: false, secretReference: 'env:PROOF_RESILIENCE_CHAT', tokenRefreshReady: true, lastFailure: null } as any;
process.env.PROOF_RESILIENCE_CHAT = 'https://chat.googleapis.com/proof/webhook';

const chatProposal = (tenantId = 'primary') => ({
  proposalId: 'proof-resilience', tenantId, adapterId: 'google_chat', connectionId: 'default',
  merchantAccountId: null, dataScopeId: null, actionKind: 'send', providerServiceId: '', providerActionId: '',
  requiredScopeGroups: [], naturalLanguageRequest: 'prove resilience', payload: { text: 'hello' },
  state: 'APPROVED', owner: 'owner', blockers: [], resources: ['credential', 'target'], capacityDecision: 'proceed',
  evidencePacketRequired: true, digitalTwinObjectsRequired: true, operatorConfirmationRequired: true,
  approvedBy: 'owner', approvalAuthMethod: 'SESSION', rollbackPlan: { available: true, steps: ['restore'] },
  auditIds: [], createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
} as any);

function stubHangingFetch(): void {
  // Honors the AbortSignal the way a real fetch does: rejects when the timeout fires.
  // AbortSignal.timeout() uses an UNREF'd timer; a real fetch keeps a ref'd socket
  // alive until it settles, so the stub holds a ref'd keep-alive timer (cleared on
  // settle) — otherwise the event loop would drain before the abort ever fired.
  globalThis.fetch = ((_url: any, init: any) => {
    fetchCalls += 1;
    return new Promise((_resolve, reject) => {
      const keepAlive = setTimeout(() => {}, 10_000); // ref'd: outlives the (shorter) abort bound
      const settleReject = () => { clearTimeout(keepAlive); reject(new DOMException('The operation was aborted', 'TimeoutError')); };
      const signal: AbortSignal | undefined = init?.signal;
      if (signal) {
        if (signal.aborted) { settleReject(); return; }
        signal.addEventListener('abort', settleReject, { once: true });
      }
      // no natural resolution — only the abort settles it (simulates a black-holed provider)
    });
  }) as any;
}
function stubSuccessFetch(): void {
  globalThis.fetch = (async () => { fetchCalls += 1; return new Response('{"ok":true}', { status: 200 }); }) as any;
}

async function timeoutBoundFailsClosed() {
  __resetConnectorTransportBreakers();
  __setConnectorTransportTimeoutForTests(60); // shorten the bound so the proof is fast
  stubHangingFetch();
  fetchCalls = 0;
  const started = Date.now();
  const result = await executeConnectorTransport({ adapterId: 'google_chat', credential: chatCredential, proposal: chatProposal() });
  const elapsed = Date.now() - started;
  assert.equal(fetchCalls, 1, 'the provider was actually invoked once');
  assert.equal(result.state, 'FAILED', 'a hung provider must fail CLOSED, never EXECUTED');
  assert.equal(result.providerTransportExecuted, false, 'nothing was claimed as executed');
  assert.ok(elapsed < 3_000, `caller must not hang; settled in ${elapsed}ms (bound 60ms)`);
  console.log(`  PASS CTR-01 hung provider aborts + fails closed in ${elapsed}ms (bound 60ms)`);
}

async function breakerTripsAndShortCircuits() {
  __resetConnectorTransportBreakers();
  __setConnectorTransportTimeoutForTests(40);
  stubHangingFetch();
  fetchCalls = 0;
  // 5 consecutive transport timeouts (threshold) trip the breaker.
  for (let i = 1; i <= 5; i += 1) {
    const r = await executeConnectorTransport({ adapterId: 'google_chat', credential: chatCredential, proposal: chatProposal() });
    assert.equal(r.state, 'FAILED', `timeout ${i} fails closed`);
  }
  assert.equal(fetchCalls, 5, 'the provider was hit exactly 5 times while the breaker was closed');
  assert.equal(connectorBreakerOpen('primary', 'google_chat'), true, 'the breaker is OPEN after 5 transport failures');

  // The 6th write must SHORT-CIRCUIT — the provider is not touched at all.
  const callsBefore = fetchCalls;
  const shorted = await executeConnectorTransport({ adapterId: 'google_chat', credential: chatCredential, proposal: chatProposal() });
  assert.equal(fetchCalls, callsBefore, 'an open breaker must NOT touch the provider');
  assert.equal(shorted.state, 'FAILED', 'the short-circuited write fails closed');
  assert.equal((shorted.output as any)?.breakerOpen, true, 'the result is flagged as breaker-open');
  assert.ok(connectorBreakerCooldownRemaining('primary', 'google_chat') > 0, 'a cooldown is counting down');
  console.log(`  PASS CTR-02 breaker trips after 5 failures and short-circuits the 6th without touching the provider`);
}

async function breakerAutoClosesAfterCooldown() {
  __resetConnectorTransportBreakers();
  __setConnectorTransportTimeoutForTests(40);
  stubHangingFetch();
  for (let i = 1; i <= 5; i += 1) {
    await executeConnectorTransport({ adapterId: 'google_chat', credential: chatCredential, proposal: chatProposal() });
  }
  const now = Date.now();
  assert.equal(connectorBreakerOpen('primary', 'google_chat', now), true, 'open right now');
  // Far past the cooldown window, the breaker allows a half-open trial (auto-closes).
  assert.equal(connectorBreakerOpen('primary', 'google_chat', now + 60_000), false, 'auto-closed after the cooldown window');
  console.log(`  PASS CTR-03 breaker auto-closes after its cooldown window (half-open trial)`);
}

async function successResetsAndBlockedIsNeutral() {
  // A SUCCESS resets the failure counter: 4 timeouts (below threshold) + 1 success,
  // then 4 more timeouts must still NOT open the breaker (the counter was cleared).
  __resetConnectorTransportBreakers();
  __setConnectorTransportTimeoutForTests(40);
  stubHangingFetch();
  for (let i = 1; i <= 4; i += 1) await executeConnectorTransport({ adapterId: 'google_chat', credential: chatCredential, proposal: chatProposal() });
  assert.equal(connectorBreakerOpen('primary', 'google_chat'), false, '4 failures stay below the threshold');
  stubSuccessFetch();
  const ok = await executeConnectorTransport({ adapterId: 'google_chat', credential: chatCredential, proposal: chatProposal() });
  assert.equal(ok.state, 'EXECUTED', 'the success executed');
  stubHangingFetch();
  for (let i = 1; i <= 4; i += 1) await executeConnectorTransport({ adapterId: 'google_chat', credential: chatCredential, proposal: chatProposal() });
  assert.equal(connectorBreakerOpen('primary', 'google_chat'), false, 'a success reset the counter — 4 more failures still do not trip');
  console.log(`  PASS CTR-04 an EXECUTED write resets the failure counter`);
}

async function governanceBlockedIsNotABreakerFailure() {
  // A BLOCKED governance refusal (Clover verbatim endpoint/body) is a correct outcome,
  // not a transport failure: it must NOT count toward the breaker even repeated many times.
  __resetConnectorTransportBreakers();
  stubSuccessFetch(); // never reached — the write is refused before any fetch
  fetchCalls = 0;
  const cloverCred = { tenantId: 'primary', adapterId: 'clover', connectionId: 'default', configured: true, scopes: ['merchant.write'], secretStored: false, secretReference: 'env:PROOF_RESILIENCE_CLOVER', tokenRefreshReady: true, lastFailure: null } as any;
  process.env.PROOF_RESILIENCE_CLOVER = JSON.stringify({ token: 't', merchantId: 'm', environment: 'sandbox' });
  const ungoverned = (): any => ({ ...chatProposal(), adapterId: 'clover', providerServiceId: 'clover', providerActionId: 'applyMenu', actionKind: 'apply', payload: { endpoint: 'items', body: { price: 999 } } });
  for (let i = 1; i <= 8; i += 1) {
    const r = await executeConnectorTransport({ adapterId: 'clover', credential: cloverCred, proposal: ungoverned() });
    assert.equal(r.state, 'BLOCKED', `governance refusal ${i} is BLOCKED, not FAILED`);
  }
  assert.equal(connectorBreakerOpen('primary', 'clover'), false, 'governance BLOCKED refusals never trip the breaker');
  console.log(`  PASS CTR-05 governance BLOCKED refusals are neutral to the breaker`);
}

async function main() {
  try {
    await timeoutBoundFailsClosed();
    await breakerTripsAndShortCircuits();
    await breakerAutoClosesAfterCooldown();
    await successResetsAndBlockedIsNeutral();
    await governanceBlockedIsNotABreakerFailure();
  } finally {
    globalThis.fetch = originalFetch;
    __setConnectorTransportTimeoutForTests(null);
    __resetConnectorTransportBreakers();
  }
  console.log('connector-transport-resilience PASS (5/5): timeout + circuit breaker on governed writes, fail-closed');
}

main().catch((error) => { console.error(error); process.exit(1); });
