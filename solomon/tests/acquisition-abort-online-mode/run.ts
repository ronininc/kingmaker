#!/usr/bin/env tsx
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Regression (2026-09-26 03:34 UTC): a turn "learn how to convert a PDF to text" was aborted by its
// owning turn mid-acquisition. The outer catch in performGovernedInternetAcquisition disabled Online
// Mode on ANY thrown error, so internet-access.json flipped to internetAccessEnabled=false and every
// later lane failed closed (`Outbound channel "crm" is blocked in safe local mode`) until a manual
// re-enable. An abort/timeout/cancellation must fail THIS acquisition only; only a genuine
// transport-level unreachable error may disable.
//
// Hermetic: temp data dir, direct-acquisition mode (no Ronin gateway), and an injected
// resolver/transport — no real DNS or sockets.

const runtimeRoot = mkdtempSync(join(tmpdir(), 'solomon-acq-abort-'));
process.env.SOLOMON_RUNTIME_ROOT = runtimeRoot;
process.env.SOLOMON_DATA_DIR = join(runtimeRoot, 'data');
process.env.SOLOMON_ENV_PATH = join(runtimeRoot, '.env');
process.env.SOLOMON_SECURE_ROOT = join(runtimeRoot, 'secure');
process.env.SOLOMON_NATIVE_DIRECT_ACQUISITION = '1';
process.env.NODE_ENV = 'test';
process.env.SOLOMON_EVIDENCE_SCREENSHOTS = '0';

const PUBLIC_IP = '93.184.216.34';
const TARGET = 'https://example.com/pdf-to-text';

function persisted(): { internetAccessEnabled: boolean; reason: string } {
  const file = join(process.env.SOLOMON_DATA_DIR as string, 'runtime', 'internet-access.json');
  return JSON.parse(readFileSync(file, 'utf8'));
}
const persistedEnabled = () => persisted().internetAccessEnabled === true;

function abortError(message: string): Error {
  const error = new Error(message);
  error.name = 'AbortError';
  return error;
}

/** Mirrors undici: `TypeError: fetch failed` with the errno on `cause`. */
function transportError(code: string): Error {
  const cause = Object.assign(new Error(`connect ${code} ${PUBLIC_IP}:443`), { code });
  return new TypeError('fetch failed', { cause });
}

async function main(): Promise<void> {
  const [{ initDb }, { createTenant }, gov] = await Promise.all([
    import('../../server/src/storage/db.js'),
    import('../../server/src/storage/tenants.js'),
    import('../../server/src/runtime/internet-governance.js'),
  ]);
  initDb();
  createTenant('primary', 'Acquisition Abort Test Tenant');
  const { performGovernedInternetAcquisition, setInternetAccessEnabled, isInternetAccessEnabled, isInternetAccessExplicitlyEnabled, classifyNetworkFailureScope, probeInternetReachable } = gov;

  const publicResolver = async () => [{ address: PUBLIC_IP, family: 4 }];
  const acquire = (fetchDeps: Parameters<typeof performGovernedInternetAcquisition>[0]['fetchDeps']) =>
    performGovernedInternetAcquisition({
      url: TARGET,
      question: 'learn how to convert a PDF to text',
      operatorApproved: true,
      tenantId: 'primary',
      userId: 'acq-abort-test',
      fetchDeps,
    });

  let passed = 0;
  const check = (name: string, fn: () => void) => { fn(); passed += 1; console.log(`  PASS ${name}`); };

  // Each case that must LEAVE Online Mode on. The thrown error is exactly what the transport would
  // surface for that interruption.
  const interruptions: Array<[string, () => unknown]> = [
    ['owning-turn abort (AbortError)', () => abortError('The request was aborted by the owning turn')],
    ['DOMException AbortError', () => new DOMException('This operation was aborted', 'AbortError')],
    ['per-fetch timeout (TimeoutError)', () => new DOMException('The operation was aborted due to timeout', 'TimeoutError')],
    ['ETIMEDOUT wrapped by undici', () => transportError('ETIMEDOUT')],
    ['cancellation', () => new Error('Acquisition cancelled by operator')],
    ['abort whose cause is ECONNREFUSED (abort wins)', () => Object.assign(abortError('aborted'), { cause: transportError('ECONNREFUSED') })],
  ];

  for (const [label, makeError] of interruptions) {
    setInternetAccessEnabled({ enabled: true, actor: 'operator', reason: 'test reset' });
    const result = await acquire({
      resolver: publicResolver,
      transport: async () => { throw makeError(); },
    });
    check(`AAO ${label}: acquisition fails, Online Mode stays ON`, () => {
      assert.equal(result.ok, false);
      assert.ok(result.state.includes('INTERNET_FAILED'), `state=${result.state.join(',')}`);
      assert.equal(isInternetAccessEnabled(), true);
      assert.equal(persistedEnabled(), true, 'internet-access.json must keep internetAccessEnabled=true');
      assert.equal(result.status.internetAccessEnabled, true);
    });
  }

  // A local SSRF refusal is governance, not unreachability.
  setInternetAccessEnabled({ enabled: true, actor: 'operator', reason: 'test reset' });
  const ssrf = await acquire({ resolver: async () => [{ address: '127.0.0.1', family: 4 }], transport: async () => { throw new Error('unreachable'); } });
  check('AAO SSRF refusal: Online Mode stays ON', () => {
    assert.equal(ssrf.ok, false);
    assert.equal(persistedEnabled(), true);
  });

  // A caller-controlled purpose carrying an errno token must not turn a local refusal into "unreachable".
  setInternetAccessEnabled({ enabled: true, actor: 'operator', reason: 'test reset' });
  const injected = await performGovernedInternetAcquisition({
    url: TARGET,
    purpose: 'probe ECONNREFUSED ENOTFOUND ENETUNREACH',
    operatorApproved: true,
    tenantId: 'primary',
    userId: 'acq-abort-test',
    fetchDeps: { resolver: async () => [{ address: '127.0.0.1', family: 4 }], transport: async () => { throw new Error('unreachable'); } },
  });
  check('AAO errno token in purpose + SSRF refusal: Online Mode stays ON', () => {
    assert.equal(injected.ok, false);
    assert.equal(persistedEnabled(), true);
  });

  // Validation that started from Online Mode OFF (the /connectivity/toggle enable flow) and was
  // interrupted restores OFF — the acquisition's own eager enable must not survive a failed proof.
  setInternetAccessEnabled({ enabled: false, actor: 'operator', reason: 'test reset (off)' });
  const fromOff = await acquire({ resolver: publicResolver, transport: async () => { throw abortError('The request was aborted by the owning turn'); } });
  check('AAO abort when Online Mode started OFF: restored to OFF', () => {
    assert.equal(fromOff.ok, false);
    assert.equal(persistedEnabled(), false);
    assert.equal(persisted().reason, 'test reset (off)', 'the restored reason is the prior reason, unchanged');
  });

  // Target-only failures: the connectivity probe (default, through the same injected deps) reaches
  // the known-good hosts, so one dead/misspelled target must NOT flip Online Mode off.
  const probeOk = { status: 204, ok: true, headers: { get: () => null }, text: async () => '', url: '' } as any;
  const targetOnly: Array<[string, NonNullable<Parameters<typeof acquire>[0]>]> = [
    ['ECONNREFUSED on the target only (closed port)', {
      resolver: publicResolver,
      transport: async (req: any) => {
        if (String(req.url).startsWith(TARGET)) throw transportError('ECONNREFUSED');
        return probeOk;
      },
    }],
    ['ENOTFOUND on the target only (typo host)', {
      resolver: async (host: string) => {
        if (host === 'example.com') throw Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), { code: 'ENOTFOUND' });
        return [{ address: PUBLIC_IP, family: 4 }];
      },
      transport: async () => probeOk,
    }],
  ];
  for (const [label, deps] of targetOnly) {
    setInternetAccessEnabled({ enabled: true, actor: 'operator', reason: 'test reset' });
    const result = await acquire(deps);
    check(`AAO ${label}: probe reaches known hosts, Online Mode stays ON`, () => {
      assert.equal(result.ok, false);
      assert.equal(persistedEnabled(), true);
    });
  }

  // Probe routing: a local network-down code disables without probing; an ambiguous code defers to it.
  const probeCalls: string[] = [];
  const spyProbe = (answer: boolean, label: string) => async () => { probeCalls.push(label); return answer ? 'reachable' as const : 'unreachable' as const; };
  const withProbe = (deps: NonNullable<Parameters<typeof acquire>[0]>, probe: () => Promise<boolean>) =>
    performGovernedInternetAcquisition({
      url: TARGET, operatorApproved: true, tenantId: 'primary', userId: 'acq-abort-test', fetchDeps: deps, connectivityProbe: probe,
    });
  setInternetAccessEnabled({ enabled: true, actor: 'operator', reason: 'test reset' });
  await withProbe({ resolver: publicResolver, transport: async () => { throw transportError('ENETDOWN'); } }, spyProbe(true, 'enetdown'));
  check('AAO ENETDOWN (interface down) disables without probing', () => {
    assert.equal(persistedEnabled(), false);
    assert.equal(probeCalls.includes('enetdown'), false);
  });
  // ENETUNREACH is per-destination (e.g. no IPv6 route to an IPv6-only target) — the probe decides.
  setInternetAccessEnabled({ enabled: true, actor: 'operator', reason: 'test reset' });
  await withProbe({ resolver: publicResolver, transport: async () => { throw transportError('ENETUNREACH'); } }, spyProbe(true, 'enetunreach'));
  check('AAO ENETUNREACH + successful probe stays ON', () => {
    assert.equal(probeCalls.includes('enetunreach'), true);
    assert.equal(persistedEnabled(), true);
  });
  setInternetAccessEnabled({ enabled: true, actor: 'operator', reason: 'test reset' });
  await withProbe({ resolver: publicResolver, transport: async () => { throw transportError('EHOSTUNREACH'); } }, spyProbe(false, 'ehost-down'));
  check('AAO EHOSTUNREACH + failed probe disables', () => {
    assert.equal(probeCalls.includes('ehost-down'), true);
    assert.equal(persistedEnabled(), false);
    assert.match(persisted().reason, /network unreachable/);
  });
  setInternetAccessEnabled({ enabled: true, actor: 'operator', reason: 'test reset' });
  await withProbe({ resolver: publicResolver, transport: async () => { throw transportError('EHOSTUNREACH'); } }, spyProbe(true, 'ehost-up'));
  check('AAO EHOSTUNREACH + successful probe stays ON', () => {
    assert.equal(probeCalls.includes('ehost-up'), true);
    assert.equal(persistedEnabled(), true);
  });

  // A non-throwing failed validation (HTTP 500 from the target) that started from OFF restores OFF.
  setInternetAccessEnabled({ enabled: false, actor: 'operator', reason: 'test reset (off)' });
  const serverError = { status: 500, ok: false, headers: { get: () => 'text/html' }, text: async () => '<h1>oops</h1>', url: TARGET } as any;
  const http500 = await acquire({ resolver: publicResolver, transport: async () => serverError });
  check('AAO HTTP 500 validation when Online Mode started OFF: restored to OFF', () => {
    assert.equal(http500.ok, false);
    assert.equal(persistedEnabled(), false);
    assert.equal(http500.status.internetAccessEnabled, false);
    assert.equal(persisted().reason, 'test reset (off)', 'the restored reason is the prior reason, unchanged');
  });
  // ...and the same failure starting from ON leaves Online Mode ON.
  setInternetAccessEnabled({ enabled: true, actor: 'operator', reason: 'test reset' });
  const http500On = await acquire({ resolver: publicResolver, transport: async () => serverError });
  check('AAO HTTP 500 validation when Online Mode started ON: stays ON', () => {
    assert.equal(http500On.ok, false);
    assert.equal(persistedEnabled(), true);
  });

  // ── Serialized enable validations ─────────────────────────────────────────────────────────────
  const okPage = { status: 200, ok: true, headers: { get: () => 'text/html' }, text: async () => '<p>Use pdftotext to convert a PDF to text.</p>', url: TARGET } as any;
  const gated = () => { let open: () => void = () => undefined; const gate = new Promise<void>((r) => { open = r; }); return { gate, open: () => open() }; };
  const tick = () => new Promise((r) => setTimeout(r, 30));
  const probeOkOrFail = (outcome: 'ok' | 'fail') => outcome === 'ok' ? okPage : serverError;

  // Two acquisitions from OFF: B waits for A (its fetch does not start until A has settled), then
  // re-reads the state. Every completion outcome ends in the state the LAST settled proof implies.
  for (const [aOut, bOut, expected] of [
    ['fail', 'fail', false], ['fail', 'ok', true], ['ok', 'fail', true], ['ok', 'ok', true],
  ] as const) {
    setInternetAccessEnabled({ enabled: false, actor: 'operator', reason: 'test reset (off)' });
    const a = gated();
    const order: string[] = [];
    const pa = acquire({ resolver: publicResolver, transport: async () => { order.push('A-fetch'); await a.gate; order.push('A-done'); return probeOkOrFail(aOut); } });
    await tick();
    const pb = acquire({ resolver: publicResolver, transport: async () => { order.push('B-fetch'); return probeOkOrFail(bOut); } });
    await tick();
    const bStartedEarly = order.includes('B-fetch');
    a.open();
    const [ra, rb] = await Promise.all([pa, pb]);
    check(`AAO serialized A=${aOut} B=${bOut}: B waits for A, ends ${expected ? 'ON' : 'OFF'}`, () => {
      assert.equal(bStartedEarly, false, 'B must not fetch while A holds the enable lock');
      assert.deepEqual(order, ['A-fetch', 'A-done', 'B-fetch']);
      assert.equal(ra.ok, aOut === 'ok');
      assert.equal(rb.ok, bOut === 'ok');
      assert.equal(persistedEnabled(), expected);
      if (!expected) {
        assert.equal(persisted().reason, 'test reset (off)', 'restored exactly, reason unchanged');
        assert.equal((persisted() as any).updatedBy, 'operator', 'restored exactly, updatedBy unchanged');
      }
      // A result that validated always sees Online Mode ON in its returned status.
      if (rb.ok) assert.equal(rb.status.internetAccessEnabled, true);
    });
  }

  // An operator write during a validation is newer truth: neither A's success nor its rollback touches it.
  for (const aOut of ['ok', 'fail'] as const) {
    setInternetAccessEnabled({ enabled: false, actor: 'operator', reason: 'test reset (off)' });
    const a = gated();
    const pa = acquire({ resolver: publicResolver, transport: async () => { await a.gate; return probeOkOrFail(aOut); } });
    await tick();
    setInternetAccessEnabled({ enabled: false, actor: 'operator', reason: 'operator turned it off' });
    a.open(); await pa;
    check(`AAO operator OFF during a validation (A=${aOut}): the operator's state stands`, () => {
      assert.equal(persistedEnabled(), false);
      assert.equal(persisted().reason, 'operator turned it off');
    });
  }

  // With Online Mode already ON and nothing pending, acquisitions run concurrently (no lock).
  setInternetAccessEnabled({ enabled: true, actor: 'operator', reason: 'test reset' });
  {
    const a = gated();
    let bFetched = false;
    const pa = acquire({ resolver: publicResolver, transport: async () => { await a.gate; return okPage; } });
    await tick();
    const pb = acquire({ resolver: publicResolver, transport: async () => { bFetched = true; return okPage; } });
    await pb;
    check('AAO ON with nothing pending: acquisitions are not serialized', () => assert.equal(bFetched, true));
    a.open(); await pa;
  }

  // A lock holder that rejects releases the lock; the next validation still runs.
  setInternetAccessEnabled({ enabled: false, actor: 'operator', reason: 'test reset (off)' });
  {
    const rejecting = performGovernedInternetAcquisition({ url: TARGET, operatorApproved: true, userId: 'acq-abort-test' } as any)
      .then(() => 'resolved', () => 'rejected');
    const next = acquire({ resolver: publicResolver, transport: async () => okPage });
    const [r1, r2] = await Promise.all([rejecting, next]);
    check('AAO a rejected lock holder releases the enable lock', () => {
      assert.equal(r1, 'rejected');
      assert.equal(r2.ok, true);
      assert.equal(persistedEnabled(), true);
    });
  }

  // Stale diagnosis: X starts with Online Mode ON; the operator turns it OFF and validation V begins;
  // X then reports ENETDOWN (stale) and V validates -> V's newer proof stands: ends ON.
  setInternetAccessEnabled({ enabled: true, actor: 'operator', reason: 'test reset' });
  {
    const x = gated(); const v = gated();
    const px = acquire({ resolver: publicResolver, transport: async () => { await x.gate; throw transportError('ENETDOWN'); } });
    await tick();
    setInternetAccessEnabled({ enabled: false, actor: 'operator', reason: 'operator turned it off' });
    const pv = acquire({ resolver: publicResolver, transport: async () => { await v.gate; return okPage; } });
    await tick();
    x.open(); await px;
    const stillProvisionalOn = persistedEnabled();
    v.open(); const rv = await pv;
    check('AAO stale network-down never overwrites a newer validation', () => {
      assert.equal(stillProvisionalOn, true, 'the stale diagnosis did not overwrite V\'s provisional enable');
      assert.equal(rv.ok, true, `V should validate: ${rv.error ?? ''}`);
      assert.equal(persistedEnabled(), true);
    });
  }
  // ...nor a later operator write.
  setInternetAccessEnabled({ enabled: true, actor: 'operator', reason: 'test reset' });
  {
    const x = gated();
    const px = acquire({ resolver: publicResolver, transport: async () => { await x.gate; throw transportError('ENETDOWN'); } });
    await tick();
    setInternetAccessEnabled({ enabled: true, actor: 'operator', reason: 'operator confirmed ON' });
    x.open(); await px;
    check('AAO stale network-down never overwrites a later operator write', () => {
      assert.equal(persistedEnabled(), true);
      assert.equal(persisted().reason, 'operator confirmed ON');
    });
  }
  // A network-down during the validation itself still turns Online Mode OFF (the diagnosis is current).
  setInternetAccessEnabled({ enabled: false, actor: 'operator', reason: 'test reset (off)' });
  await acquire({ resolver: publicResolver, transport: async () => { throw transportError('ENETDOWN'); } });
  check('AAO network-down during a validation from OFF: OFF with the diagnosis', () => {
    assert.equal(persistedEnabled(), false);
    assert.match(persisted().reason, /network unreachable/);
  });

  // An enable validation from OFF never probes: the rollback restores OFF whatever the probe says.
  setInternetAccessEnabled({ enabled: false, actor: 'operator', reason: 'test reset (off)' });
  {
    const probed: number[] = [];
    await performGovernedInternetAcquisition({
      url: TARGET, operatorApproved: true, tenantId: 'primary', userId: 'acq-abort-test',
      fetchDeps: { resolver: publicResolver, transport: async () => { throw transportError('EAI_AGAIN'); } },
      connectivityProbe: async (budgetMs: number) => { probed.push(budgetMs); return 'unreachable' as const; },
    });
    check('AAO OFF start: ambiguous failure skips the probe and restores OFF', () => {
      assert.equal(probed.length, 0);
      assert.equal(persistedEnabled(), false);
      assert.equal(persisted().reason, 'test reset (off)');
    });
  }

  // A single validated acquisition from OFF finalizes (no provisional marker), so a later failure
  // restores to that proven ON rather than to the old OFF.
  setInternetAccessEnabled({ enabled: false, actor: 'operator', reason: 'test reset (off)' });
  await acquire({ resolver: publicResolver, transport: async () => okPage });
  await acquire({ resolver: publicResolver, transport: async () => serverError });
  check('AAO validated enable is final: a later failure keeps it ON', () => {
    assert.equal(persistedEnabled(), true);
  });

  // A runner that REJECTS after its provisional enable (here: the failure handler throws) is still
  // settled: the provisional marker is gone and the prior state is restored before the error propagates.
  setInternetAccessEnabled({ enabled: true, actor: 'operator', reason: 'test reset' });
  let rejected: unknown = null;
  try {
    await performGovernedInternetAcquisition({
      url: TARGET, operatorApproved: true, tenantId: 'primary', userId: 'acq-abort-test',
      fetchDeps: { resolver: publicResolver, transport: async () => { throw transportError('ECONNREFUSED'); } },
      connectivityProbe: (() => { throw new Error('ledger write failed'); }) as any,
    });
  } catch (error) { rejected = error; }
  check('AAO runner rejection is settled before propagating', () => {
    assert.match(String((rejected as Error)?.message), /ledger write failed/);
    assert.equal((persisted() as any).provisionalBaseline, undefined, 'no provisional marker left behind');
    assert.equal((persisted() as any).updatedBy, 'operator');
    assert.equal(persisted().reason, 'test reset');
  });

  // Repeated failures never grow the persisted reason (the failure goes to the audit trail only).
  setInternetAccessEnabled({ enabled: true, actor: 'operator', reason: 'steady reason' });
  for (let i = 0; i < 5; i += 1) await acquire({ resolver: publicResolver, transport: async () => serverError });
  check('AAO repeated failures leave the persisted reason unchanged', () => {
    assert.equal(persisted().reason, 'steady reason');
  });

  // Default-on metadata: a failed acquisition must not leave the acquisition actor stamped on the
  // state, or isInternetAccessExplicitlyEnabled() flips true and posture opens to STANDARD unproven.
  setInternetAccessEnabled({ enabled: true, actor: 'default', reason: 'default-on (test)' });
  assert.equal(isInternetAccessExplicitlyEnabled(), false);
  await acquire({ resolver: publicResolver, transport: async () => { throw abortError('The request was aborted by the owning turn'); } });
  check('AAO default-on state keeps updatedBy=default after a failed acquisition', () => {
    assert.equal(persistedEnabled(), true);
    assert.equal((persisted() as any).updatedBy, 'default');
    assert.equal(isInternetAccessExplicitlyEnabled(), false);
  });

  // Budget: the probe runs inside the acquisition's global budget, and is skipped when too little is left.
  const budgets: number[] = [];
  setInternetAccessEnabled({ enabled: true, actor: 'operator', reason: 'test reset' });
  await performGovernedInternetAcquisition({
    url: TARGET, operatorApproved: true, tenantId: 'primary', userId: 'acq-abort-test', globalTimeoutMs: 3000,
    fetchDeps: { resolver: publicResolver, transport: async () => { throw transportError('ECONNREFUSED'); } },
    connectivityProbe: async (budgetMs: number) => { budgets.push(budgetMs); return 'reachable' as const; },
  });
  check('AAO probe receives no more than the remaining acquisition budget', () => {
    assert.equal(budgets.length, 1);
    assert.ok(budgets[0] <= 3000 && budgets[0] > 0, `budget=${budgets[0]}`);
  });
  budgets.length = 0;
  setInternetAccessEnabled({ enabled: true, actor: 'operator', reason: 'test reset' });
  const lateStart = Date.now();
  await performGovernedInternetAcquisition({
    url: TARGET, operatorApproved: true, tenantId: 'primary', userId: 'acq-abort-test', globalTimeoutMs: 3000,
    fetchDeps: { resolver: publicResolver, transport: async () => { await new Promise((r) => setTimeout(r, 2800)); throw transportError('ECONNREFUSED'); } },
    connectivityProbe: async (budgetMs: number) => { budgets.push(budgetMs); return 'unreachable' as const; },
  });
  const lateMs = Date.now() - lateStart;
  check('AAO failure at the end of the budget: probe skipped, inconclusive, Online Mode stays ON', () => {
    assert.equal(budgets.length, 0);
    assert.equal(persistedEnabled(), true);
    assert.ok(lateMs < 3600, `acquisition took ${lateMs}ms on a 3000ms budget`);
  });
  process.env.SOLOMON_CONNECTIVITY_PROBE_URLS = 'https://probe-a.example/,https://probe-b.example/';
  const seqStart = Date.now();
  const seqResult = await probeInternetReachable({ resolver: () => new Promise(() => undefined), transport: async () => probeOk }, 3000, 300);
  const seqMs = Date.now() - seqStart;
  delete process.env.SOLOMON_CONNECTIVITY_PROBE_URLS;
  check('AAO probe total budget bounds the whole endpoint sequence', () => {
    assert.equal(seqResult, 'inconclusive', 'timeouts prove nothing about the network');
    assert.ok(seqMs < 900, `two endpoints took ${seqMs}ms on a 300ms total budget`);
  });

  // A stalled first endpoint cannot starve the second: the budget is split across untried endpoints.
  process.env.SOLOMON_CONNECTIVITY_PROBE_URLS = 'https://stalled.example/,https://alive.example/';
  const splitResult = await probeInternetReachable({
    resolver: (host: string) => host === 'stalled.example' ? new Promise(() => undefined) : Promise.resolve([{ address: PUBLIC_IP, family: 4 }]),
    transport: async () => probeOk,
  }, 3000, 1000);
  delete process.env.SOLOMON_CONNECTIVITY_PROBE_URLS;
  check('AAO probe budget split: stalled first endpoint, reachable second -> reachable', () => {
    assert.equal(splitResult, 'reachable');
  });

  // Only structured reachability failures on EVERY endpoint are conclusive.
  process.env.SOLOMON_CONNECTIVITY_PROBE_URLS = 'https://probe-a.example/,https://probe-b.example/';
  const tlsRejected = await probeInternetReachable({
    resolver: publicResolver,
    transport: async () => { throw new TypeError('fetch failed', { cause: Object.assign(new Error('self-signed certificate in certificate chain'), { code: 'SELF_SIGNED_CERT_IN_CHAIN' }) }); },
  }, 3000, 3000);
  const ssrfRejected = await probeInternetReachable({ resolver: async () => [{ address: '10.0.0.1', family: 4 }], transport: async () => probeOk }, 3000, 3000);
  const mixed = await probeInternetReachable({
    resolver: async (host: string) => { if (host === 'probe-a.example') throw Object.assign(new Error('getaddrinfo ENOTFOUND'), { code: 'ENOTFOUND' }); return [{ address: PUBLIC_IP, family: 4 }]; },
    transport: async () => { throw new TypeError('fetch failed', { cause: Object.assign(new Error('cert'), { code: 'CERT_HAS_EXPIRED' }) }); },
  }, 3000, 3000);
  const allDown = await probeInternetReachable({
    resolver: async () => { throw Object.assign(new Error('getaddrinfo ENOTFOUND'), { code: 'ENOTFOUND' }); },
    transport: async () => probeOk,
  }, 3000, 3000);
  delete process.env.SOLOMON_CONNECTIVITY_PROBE_URLS;
  check('AAO probe outcome: TLS/proxy rejection on every endpoint is inconclusive', () => assert.equal(tlsRejected, 'inconclusive'));
  check('AAO probe outcome: SSRF/policy rejection is inconclusive', () => assert.equal(ssrfRejected, 'inconclusive'));
  check('AAO probe outcome: one DNS failure + one TLS failure is inconclusive', () => assert.equal(mixed, 'inconclusive'));
  check('AAO probe outcome: DNS failure on every endpoint is unreachable', () => assert.equal(allDown, 'unreachable'));

  // End to end: target refused, and the default probe hits a TLS-inspecting proxy -> Online Mode stays ON.
  setInternetAccessEnabled({ enabled: true, actor: 'operator', reason: 'test reset' });
  await acquire({
    resolver: publicResolver,
    transport: async (req: any) => {
      if (String(req.url).startsWith(TARGET)) throw transportError('ECONNREFUSED');
      throw new TypeError('fetch failed', { cause: Object.assign(new Error('unable to verify the first certificate'), { code: 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' }) });
    },
  });
  check('AAO refused target + inconclusive probe (TLS proxy): Online Mode stays ON', () => assert.equal(persistedEnabled(), true));

  // The probe's deadline bounds DNS resolution too: a resolver that never answers cannot hang it.
  setInternetAccessEnabled({ enabled: true, actor: 'operator', reason: 'test reset' });
  process.env.SOLOMON_CONNECTIVITY_PROBE_URLS = 'https://probe-a.example/,https://probe-b.example/';
  const probeStart = Date.now();
  const stalled = await probeInternetReachable({ resolver: () => new Promise(() => undefined), transport: async () => probeOk }, 200);
  const probeMs = Date.now() - probeStart;
  delete process.env.SOLOMON_CONNECTIVITY_PROBE_URLS;
  check('AAO probe deadline covers a stalled DNS lookup', () => {
    assert.equal(stalled, 'inconclusive', 'a stalled lookup is a timeout, not proof of an outage');
    assert.ok(probeMs < 1500, `probe took ${probeMs}ms for two 200ms endpoints`);
  });

  // Genuine unreachability still disables — every host fails, so the default probe fails too.
  const unreachable: Array<[string, NonNullable<Parameters<typeof acquire>[0]>]> = [
    ['ECONNREFUSED at transport', { resolver: publicResolver, transport: async () => { throw transportError('ECONNREFUSED'); } }],
    ['ENETUNREACH at transport', { resolver: publicResolver, transport: async () => { throw transportError('ENETUNREACH'); } }],
    ['ENOTFOUND at DNS', {
      resolver: async (host: string) => { throw Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), { code: 'ENOTFOUND' }); },
      transport: async () => { throw new Error('transport must not be reached'); },
    }],
  ];
  for (const [label, deps] of unreachable) {
    setInternetAccessEnabled({ enabled: true, actor: 'operator', reason: 'test reset' });
    const result = await acquire(deps);
    check(`AAO ${label}: Online Mode is disabled`, () => {
      assert.equal(result.ok, false);
      assert.equal(isInternetAccessEnabled(), false);
      assert.equal(persistedEnabled(), false);
      assert.equal(result.status.internetAccessEnabled, false);
      assert.match(persisted().reason, /network unreachable/);
    });
  }

  // Classifier unit cases (edge shapes not worth a full acquisition).
  check('AAO classifier edges', () => {
    assert.equal(classifyNetworkFailureScope(null), 'none');
    assert.equal(classifyNetworkFailureScope('boom'), 'none');
    // Scope comes from structured codes only, never from message text.
    assert.equal(classifyNetworkFailureScope('getaddrinfo EAI_AGAIN example.com'), 'none');
    assert.equal(classifyNetworkFailureScope(Object.assign(new Error('getaddrinfo EAI_AGAIN example.com'), { code: 'EAI_AGAIN' })), 'target_or_network');
    assert.equal(classifyNetworkFailureScope(transportError('ENETDOWN')), 'local_network_down');
    assert.equal(classifyNetworkFailureScope(transportError('ECONNREFUSED')), 'target_or_network');
    assert.equal(classifyNetworkFailureScope(new Error('FAIL_CLOSED: host not in allowlist')), 'none');
    // Interruption comes from name/code only: a purpose with "timeout"/"cancel" in the wrapper message
    // must not mask a real reachability code on the cause.
    assert.equal(classifyNetworkFailureScope(new Error('FAIL_CLOSED: timeout cancel probe could not resolve "x"', { cause: Object.assign(new Error('dns'), { code: 'EAI_AGAIN' }) })), 'target_or_network');
    assert.equal(classifyNetworkFailureScope(transportError('ENETUNREACH')), 'target_or_network');
    const cyclic: any = new Error('fetch failed'); cyclic.cause = cyclic;
    assert.equal(classifyNetworkFailureScope(cyclic), 'none');
  });

  console.log(`\nacquisition-abort-online-mode: ${passed} passed`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
