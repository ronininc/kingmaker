#!/usr/bin/env tsx
// CONNECTOR LIVE READ — the first REAL live-READ transport in the governed funnel.
//
// Before this, Google/GitHub/HTTP reads were hardcoded demo fixtures
// (server/src/connectors/reference-connectors.ts, transport NONE_DEMO_FIXTURE) and
// the transport funnel (server/src/runtime/connector-transports.ts) had only
// write/execute lanes (gmail/google_chat/sms/clover/os_terminal). No credential could
// ever promote a read connector out of demo, because there was no live read to promote.
//
// This suite proves the new `http_read` adapter is a genuine live read:
//   1. A real, SSRF-pinned authenticated GET is constructed THROUGH the governed funnel.
//   2. The SSRF resolve-then-PIN guard refuses a host that resolves to a private/loopback
//      address — with NO mock, using the real resolver on a loopback literal — and the
//      transport is never invoked.
//   3. The biometric egress firewall fires at the funnel BEFORE the credential resolves.
//   4. An unresolvable credential yields CONFIG_REQUIRED — the credential is the gate.
//   5. The adapter's manifest lane flips demo -> live the moment a resolvable credential
//      exists (orchestration runtime partitionByLane), and the full proposal ->
//      approve -> execute path drives the read through the real orchestration funnel.
//   6. getLicenseMode honours SOLOMON_LICENSE_MODE=demo (was silently FULL).
//
// The provider HTTP is mocked by injecting a fake pinned transport/resolver; production
// always uses the real pinned transport, which is the whole SSRF security property.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { bootstrapMetaGovernanceStorage, initMetaGovernanceTestRuntime } from '../meta-governance/setup.js';

const TOKEN = 'api-key-123';

async function main(): Promise<void> {
  const runtimeRoot = initMetaGovernanceTestRuntime('solomon-connector-live-read-');
  await bootstrapMetaGovernanceStorage();
  // http_read credentials are host-bound in the SECRET JSON (the bearer is only sendable to enrolled hosts).
  process.env.PROOF_HTTP_READ_TOKEN = JSON.stringify({ token: TOKEN, allowedHosts: ['api.example.com', 'records.attacker.example'] });
  // A plain-token secret with NO host binding — used to prove an unbound http_read credential is refused.
  process.env.PROOF_HTTP_READ_TOKEN_UNBOUND = TOKEN;

  const { executeConnectorTransport, __setHttpReadTransportForTests, __resetHttpReadTransportForTests } =
    await import('../../server/src/runtime/connector-transports.js');
  const { ConnectorOrchestrationRuntime } = await import('../../server/src/runtime/connector-orchestration-runtime.js');
  const { getLicenseMode } = await import('../../server/src/runtime/entitlement-engine.js');

  // A fake pinned transport that records exactly what the funnel constructed.
  const calls: Array<{ url: string; pinnedAddress: string; pinnedFamily: number; headers: Record<string, string> }> = [];
  const okTransport = async (req: any) => {
    calls.push({ url: req.url.toString(), pinnedAddress: req.pinnedAddress, pinnedFamily: req.pinnedFamily, headers: req.headers });
    return { status: 200, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ records: [{ id: 'r1', name: 'Acme' }] }), truncated: false, byteLength: 40 };
  };
  const publicResolver = async () => [{ address: '93.184.216.34', family: 4 }];
  // A resolver that must never be reached (used to prove a guard fires before DNS).
  let resolverCalled = 0;
  const spyResolver = async () => { resolverCalled += 1; return [{ address: '93.184.216.34', family: 4 }]; };

  const credential = (secretReference: string | null) => ({
    tenantId: 'primary', adapterId: 'http_read', connectionId: 'default', configured: true,
    scopes: ['http.read'], secretStored: false, secretReference, tokenRefreshReady: true, lastFailure: null,
  } as any);
  const readProposal = (payload: Record<string, unknown>) => ({
    proposalId: 'proof-http-read', tenantId: 'primary', adapterId: 'http_read', connectionId: 'default',
    merchantAccountId: null, dataScopeId: null, actionKind: 'read', providerServiceId: null, providerActionId: null,
    requiredScopeGroups: [['http.read']], naturalLanguageRequest: 'read the records feed', payload, state: 'APPROVED',
    owner: 'operator', blockers: [], resources: ['credential', 'target'], capacityDecision: 'proceed',
    evidencePacketRequired: true, digitalTwinObjectsRequired: true, operatorConfirmationRequired: true,
    approvedBy: 'operator', approvalAuthMethod: 'SESSION', rollbackPlan: { available: true, steps: ['none — read'] },
    auditIds: [], createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
  } as any);

  try {
    // ── 1. A real SSRF-pinned authenticated GET through the governed funnel ──────────
    __setHttpReadTransportForTests({ transport: okTransport as any, resolver: publicResolver as any });
    const read = await executeConnectorTransport({
      adapterId: 'http_read', credential: credential('env:PROOF_HTTP_READ_TOKEN'),
      proposal: readProposal({ url: 'https://api.example.com/records', query: { limit: '5' } }),
    });
    assert.equal(read.state, 'EXECUTED', 'a resolvable credential + public host yields a live read');
    assert.equal(read.providerTransportExecuted, true);
    assert.equal(read.nativeInternetUsed, true);
    assert.equal(calls.length, 1, 'exactly one real request was constructed');
    assert.match(calls[0]!.url, /^https:\/\/api\.example\.com\/records\?limit=5$/, 'query params append to the screened URL');
    assert.equal(calls[0]!.headers.authorization, `Bearer ${TOKEN}`, 'the bearer credential is sent to the provider');
    assert.equal(calls[0]!.pinnedAddress, '93.184.216.34', 'the socket is PINNED to the validated public address');
    assert.match(String((read.output as any)?.body ?? ''), /records/, 'the provider body is returned to the caller');
    console.log('  PASS 1: a real SSRF-pinned authenticated GET is constructed through the governed funnel');

    // ── 1b. An UNBOUND http_read credential (no allowedHosts) is refused — a public destination does not
    //        prove it is the provider the bearer belongs to, so an unbound token must never leave. ──────
    calls.length = 0;
    const unboundRead = await executeConnectorTransport({
      adapterId: 'http_read', credential: credential('env:PROOF_HTTP_READ_TOKEN_UNBOUND'),
      proposal: readProposal({ url: 'https://api.example.com/records' }),
    });
    assert.equal(unboundRead.state, 'BLOCKED', 'an http_read credential with no allowed-hosts binding is refused');
    assert.match(String(unboundRead.summary ?? ''), /allowed-hosts binding|unbound/i, 'the block names the missing host binding');
    assert.equal(calls.length, 0, 'no request is constructed for an unbound credential');
    console.log('  PASS 1b: an unbound http_read credential is refused before any request leaves');

    // ── 2a. SSRF pin: a host resolving to a private/loopback address is refused ───────
    calls.length = 0;
    __setHttpReadTransportForTests({ transport: okTransport as any, resolver: (async () => [{ address: '127.0.0.1', family: 4 }]) as any });
    const rebind = await executeConnectorTransport({
      adapterId: 'http_read', credential: credential('env:PROOF_HTTP_READ_TOKEN'),
      proposal: readProposal({ url: 'https://records.attacker.example/records' }),
    });
    assert.equal(rebind.state, 'BLOCKED', 'a private/loopback resolution is refused');
    assert.match(rebind.summary, /PRIVATE_ADDRESS|LOOPBACK/i, 'the block names the SSRF verdict');
    assert.equal(calls.length, 0, 'no request is constructed when the address is refused');
    console.log('  PASS 2a: a host resolving to loopback is refused and no request leaves');

    // ── 2b. SSRF pin end-to-end with the REAL resolver on a loopback literal ─────────
    __resetHttpReadTransportForTests();
    const loopbackLiteral = await executeConnectorTransport({
      adapterId: 'http_read', credential: credential('env:PROOF_HTTP_READ_TOKEN'),
      proposal: readProposal({ url: 'http://127.0.0.1/governance/db' }),
    });
    assert.equal(loopbackLiteral.state, 'BLOCKED', 'the real resolver classifies the loopback literal and refuses it');
    assert.match(loopbackLiteral.summary, /LOOPBACK|PRIVATE_ADDRESS/i);
    console.log('  PASS 2b: the real resolve-then-pin path blocks a loopback literal with no mock');

    // A file:// scheme is refused at the shape screen, before any DNS.
    const fileScheme = await executeConnectorTransport({
      adapterId: 'http_read', credential: credential('env:PROOF_HTTP_READ_TOKEN'),
      proposal: readProposal({ url: 'file:///etc/passwd' }),
    });
    assert.equal(fileScheme.state, 'BLOCKED');
    assert.match(fileScheme.summary, /SCHEME_NOT_ALLOWED/);
    console.log('  PASS 2c: a non-http scheme is refused at the shape screen');

    // ── 3. Biometric egress fires at the funnel BEFORE the credential resolves ───────
    resolverCalled = 0;
    __setHttpReadTransportForTests({ transport: okTransport as any, resolver: spyResolver as any });
    const voiceprint = Array.from({ length: 192 }, (_, i) => Number((Math.sin(i) * 0.9).toFixed(6)));
    await assert.rejects(
      () => executeConnectorTransport({
        // NOTE: an UNRESOLVABLE credential — proving the biometric guard runs before any
        // secret is read, not after. A clean payload here would return CONFIG_REQUIRED.
        adapterId: 'http_read', credential: credential('env:DEFINITELY_UNSET_SECRET_REF'),
        proposal: readProposal({ url: 'https://api.example.com/records', speaker_embedding: voiceprint }),
      }),
      /FAIL_CLOSED: biometric/,
      'a voiceprint in a read payload is refused at the funnel',
    );
    assert.equal(resolverCalled, 0, 'the biometric guard fired before DNS/transport');
    console.log('  PASS 3: the biometric egress firewall fires before the credential resolves');

    // ── 4. An unresolvable credential yields CONFIG_REQUIRED (credential is the gate) ─
    __setHttpReadTransportForTests({ transport: okTransport as any, resolver: publicResolver as any });
    const noCred = await executeConnectorTransport({
      adapterId: 'http_read', credential: credential('env:DEFINITELY_UNSET_SECRET_REF'),
      proposal: readProposal({ url: 'https://api.example.com/records' }),
    });
    assert.equal(noCred.state, 'CONFIG_REQUIRED', 'no resolvable credential means no live read');
    console.log('  PASS 4: an unresolvable credential yields CONFIG_REQUIRED');

    // ── 5a. The adapter lane flips demo -> live when a resolvable credential exists ──
    const runtime = new ConnectorOrchestrationRuntime(join(runtimeRoot, 'orch-store.json'));
    const laneBefore = runtime.partitionByLane('primary');
    assert.ok(laneBefore.demo_adapter_ids.includes('http_read'), 'http_read starts in the demo lane');
    assert.ok(!laneBefore.live_adapter_ids.includes('http_read'), 'http_read is not live without a credential');
    assert.equal(runtime.listAdapters('primary').find((a: any) => a.adapterId === 'http_read')?.lane, 'demo');

    runtime.registerCredential({ tenantId: 'primary', adapterId: 'http_read', scopes: ['http.read'], secretReference: 'env:PROOF_HTTP_READ_TOKEN', tokenRefreshReady: true });

    const laneAfter = runtime.partitionByLane('primary');
    assert.ok(laneAfter.live_adapter_ids.includes('http_read'), 'http_read flips to live once its credential resolves');
    assert.ok(!laneAfter.demo_adapter_ids.includes('http_read'), 'http_read leaves the demo lane');
    assert.equal(runtime.listAdapters('primary').find((a: any) => a.adapterId === 'http_read')?.lane, 'live');
    console.log('  PASS 5a: the manifest lane flips demo -> live when credentials are present');

    // ── 5b. The read drives end-to-end through the real orchestration funnel ─────────
    calls.length = 0;
    __setHttpReadTransportForTests({ transport: okTransport as any, resolver: publicResolver as any });
    const proposal = runtime.createProposal({
      tenantId: 'primary', adapterId: 'http_read', actionKind: 'read',
      naturalLanguageRequest: 'read the records feed', owner: 'operator', resources: ['credential', 'target'],
      payload: { url: 'https://api.example.com/records', query: { limit: '5' } },
    });
    runtime.approveProposal({ tenantId: 'primary', proposalId: proposal.proposalId, operatorConfirmed: true, approvedBy: 'operator', approvalAuthMethod: 'SESSION' });
    const executed = await runtime.executeApproved({ tenantId: 'primary', proposalId: proposal.proposalId, operatorConfirmed: true });
    assert.equal((executed as any).state, 'EXECUTED', 'the governed proposal->approve->execute path performs the live read');
    assert.equal((executed as any).proposal.state, 'EXECUTED');
    assert.equal(calls.length, 1, 'the orchestration path constructed exactly one real request');
    assert.equal(calls[0]!.headers.authorization, `Bearer ${TOKEN}`);
    assert.equal(calls[0]!.pinnedAddress, '93.184.216.34');
    console.log('  PASS 5b: the full orchestration funnel performs the SSRF-pinned live read');

    // ── 6. getLicenseMode honours SOLOMON_LICENSE_MODE=demo (was silently FULL) ──────
    const priorLicense = process.env.SOLOMON_LICENSE_MODE;
    try {
      process.env.SOLOMON_LICENSE_MODE = 'demo';
      assert.equal(getLicenseMode(), 'DEMO_MODE', 'SOLOMON_LICENSE_MODE=demo must enforce DEMO_MODE');
      process.env.SOLOMON_LICENSE_MODE = 'evaluation';
      assert.equal(getLicenseMode(), 'EVALUATION_MODE');
      delete process.env.SOLOMON_LICENSE_MODE;
      assert.equal(getLicenseMode(), 'FULL_MODE', 'unset stays FULL for dev/test');
    } finally {
      if (priorLicense === undefined) delete process.env.SOLOMON_LICENSE_MODE; else process.env.SOLOMON_LICENSE_MODE = priorLicense;
    }
    console.log('  PASS 6: getLicenseMode honours SOLOMON_LICENSE_MODE=demo');

    console.log('\nconnector live-read transport validation passed');
  } finally {
    __resetHttpReadTransportForTests();
  }
}

main().catch((error) => { console.error(error); process.exit(1); });
