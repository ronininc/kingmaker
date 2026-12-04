#!/usr/bin/env tsx
// IDENTITY / SESSION HARDENING — turn identity and personality tier are derived from the
// ROOT session attached upstream by optionalAuthSessionMiddleware, NEVER from the request
// body. The old gate read `body.userId === 'guest-customer' ? public_channel : private_operator`,
// so any body that omitted that field or sent any other string was served as private_operator:
// a forged label lifted its own tier and unclamped the personality layer.
//
// This suite pins the fix two ways:
//   • Through the REAL optionalAuthSessionMiddleware → resolveTurnIdentity chain the routes use.
//   • Through the REAL /api/conversation/turn route, asserting the tier that the response carries.
//
// Invariants proven:
//   1. A loopback turn with body userId:'guest-customer' is processed as private_operator
//      (the sovereign loopback owner resolves to a ROOT session; the body label is ignored).
//   2. A forged body userId cannot change the tier — with no session it stays public_channel.
//   3. Public-SaaS fallback is still guest: no sovereign session → public_channel.
//   4. The turn's TENANT is bound to server authority, not the body: a body naming a different
//      existing tenant than the caller's own (session tenant, or the fixed guest tenant) is
//      rejected 403 TENANT_ACCESS_DENIED — so a spoofed body.tenantId can no longer run a whole
//      turn as another tenant (poisoning its ledger, decisions, and live feed).

import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import express from '../../server/node_modules/express/index.js';
import { bootstrapMetaGovernanceStorage, initMetaGovernanceTestRuntime } from '../meta-governance/setup.js';

async function post(baseUrl: string, path: string, body: unknown): Promise<{ status: number; body: any }> {
  const response = await fetch(`${baseUrl}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body ?? {}),
  });
  const parsed = await response.json().catch(() => ({}));
  return { status: response.status, body: parsed };
}

async function main(): Promise<void> {
  initMetaGovernanceTestRuntime('solomon-identity-session-hardening-');
  process.env.NODE_ENV = 'test';
  // Start clean for the two profile flags the sovereign fence reads.
  delete process.env.SOLOMON_DEPLOYMENT_PROFILE;
  delete process.env.SOLOMON_REQUIRE_LOGIN;
  await bootstrapMetaGovernanceStorage();

  const [
    accountAuth,
    turnIdentity,
    sovereign,
    authAccounts,
    conversation,
    evidenceRuntime,
    digitalTwin,
    workspaceStream,
    tenants,
  ] = await Promise.all([
    import('../../server/src/runtime/account-auth.js'),
    import('../../server/src/runtime/turn-identity.js'),
    import('../../server/src/runtime/sovereign-local-session.js'),
    import('../../server/src/storage/auth-accounts.js'),
    import('../../server/src/routes/conversation.js'),
    import('../../server/src/storage/evidence-runtime.js'),
    import('../../server/src/digital_twin/digital-twin-runtime.js'),
    import('../../server/src/live_workspace/workspace-stream.js'),
    import('../../server/src/storage/tenants.js'),
  ]);

  const { optionalAuthSessionMiddleware } = accountAuth;
  const { resolveTurnIdentity } = turnIdentity;
  const { markSovereignLocalRuntime, sovereignLocalRuntimeActive } = sovereign;
  const { getOwnerSovereignSession } = authAccounts;
  const { conversationRouter } = conversation;
  const { createTenant } = tenants;
  // A SECOND real tenant the caller does NOT own — the spoof target. It must EXIST, so the
  // rejection proves "not your tenant" (server authority), not merely "unknown tenant".
  try { createTenant('rival-tenant', 'Rival Tenant', 'standard'); } catch { /* already present */ }

  // Storages the governed conversation turn touches (mirrors live-governed-trace setup).
  evidenceRuntime.initCommandRuntimeStorage();
  digitalTwin.initDigitalTwinStorage();
  workspaceStream.initWorkspaceStreamStorage();

  const app = express();
  app.use(express.json({ limit: '2mb' }));
  // Probe: the EXACT tier-authority chain the real routes use — optionalAuthSessionMiddleware
  // attaches (or does not attach) the session, then resolveTurnIdentity reads it. The body
  // userId is echoed only to prove it never reaches the tier decision.
  app.post('/probe', optionalAuthSessionMiddleware, (req, res) => {
    const identity = resolveTurnIdentity(req);
    res.json({ ok: true, bodyUserId: (req.body ?? {}).userId ?? null, ...identity });
  });
  app.use('/api/conversation', optionalAuthSessionMiddleware, conversationRouter);

  const server = await new Promise<import('node:http').Server>((resolve) => {
    const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
  });
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  let passed = 0;
  const ok = (name: string, condition: boolean, detail = '') => {
    assert.ok(condition, `${name} ${detail}`);
    passed += 1;
    console.log(`  PASS ${name}`);
  };

  console.log('\n=== IDENTITY / SESSION HARDENING ===\n');

  try {
    // ── SOVEREIGN LOOPBACK ACTIVE (the owner's own local box) ──────────────────
    assert.equal(markSovereignLocalRuntime({} as NodeJS.ProcessEnv), true);
    assert.equal(sovereignLocalRuntimeActive(), true);
    const owner = getOwnerSovereignSession();
    assert.ok(owner, 'sovereign owner session must provision on a fresh box');
    assert.equal(owner!.account.role, 'ROOT');

    // ISH-01: guest body over loopback is resolved as the ROOT operator — private_operator,
    // and the identity LABEL is the account id, not the 'guest-customer' body value.
    const guestOnLoopback = await post(baseUrl, '/probe', { userId: 'guest-customer' });
    ok('ISH-01 loopback guest-body probe → private_operator (session is tier authority)',
      guestOnLoopback.status === 200
      && guestOnLoopback.body.personalityContext === 'private_operator'
      && guestOnLoopback.body.sessionAuthoritative === true
      && guestOnLoopback.body.accountId === owner!.account.id,
      JSON.stringify(guestOnLoopback.body));

    // ISH-02: a FORGED body userId over the same loopback session is ignored entirely — the
    // tier is still the session's and the resolved identity is still the ROOT account id.
    const forgedOnLoopback = await post(baseUrl, '/probe', { userId: 'operator-admin-9000' });
    ok('ISH-02 loopback forged-body probe → tier unchanged, identity is the session account id',
      forgedOnLoopback.body.personalityContext === 'private_operator'
      && forgedOnLoopback.body.accountId === owner!.account.id
      && forgedOnLoopback.body.accountId !== 'operator-admin-9000',
      JSON.stringify(forgedOnLoopback.body));

    // ISH-03: the REAL /api/conversation/turn route — a loopback turn with body
    // userId:'guest-customer' is processed as private_operator (concrete tier in the response).
    const loopbackTurn = await post(baseUrl, '/api/conversation/turn', {
      tenantId: 'primary', userId: 'guest-customer', userText: 'what time is it?', requestId: 'ish-turn-loopback',
    });
    ok('ISH-03 REAL /turn loopback guest-body → responseContext private_operator',
      loopbackTurn.status === 200
      && loopbackTurn.body?.data?.personalityPresentation?.responseContext === 'private_operator',
      JSON.stringify(loopbackTurn.body?.data?.personalityPresentation ?? loopbackTurn.body));

    // ISH-07: the REAL /turn route binds its tenant to SERVER authority, not the body. A body
    // that names a DIFFERENT existing tenant than the loopback owner's ('primary') is rejected
    // with 403 TENANT_ACCESS_DENIED — the caller cannot run a turn as another tenant by spoofing
    // body.tenantId (which would otherwise poison that tenant's ledger, decisions, and feed).
    const spoofOnLoopback = await post(baseUrl, '/api/conversation/turn', {
      tenantId: 'rival-tenant', userText: 'what time is it?', requestId: 'ish-turn-spoof-loopback',
    });
    ok('ISH-07 REAL /turn loopback body-tenant spoof → 403 TENANT_ACCESS_DENIED (server-bound, not body)',
      spoofOnLoopback.status === 403 && spoofOnLoopback.body?.error === 'TENANT_ACCESS_DENIED',
      JSON.stringify({ status: spoofOnLoopback.status, body: spoofOnLoopback.body }));

    // ── PUBLIC-SAAS (hosted): no sovereign session, the fix is inert, guest fallback stands ──
    markSovereignLocalRuntime({ SOLOMON_DEPLOYMENT_PROFILE: 'public-saas' } as NodeJS.ProcessEnv);
    assert.equal(sovereignLocalRuntimeActive(), false);

    // ISH-04: a forged body userId with NO session can NOT lift the tier — stays public_channel,
    // and no identity is fabricated (accountId null, body label carried by the caller only).
    const forgedNoSession = await post(baseUrl, '/probe', { userId: 'operator-admin-9000' });
    ok('ISH-04 public-saas forged-body probe → public_channel (forged body cannot change tier)',
      forgedNoSession.body.personalityContext === 'public_channel'
      && forgedNoSession.body.sessionAuthoritative === false
      && forgedNoSession.body.accountId === null,
      JSON.stringify(forgedNoSession.body));

    // ISH-05: the guest fallback is preserved — a guest body with no session is public_channel.
    const guestNoSession = await post(baseUrl, '/probe', { userId: 'guest-customer' });
    ok('ISH-05 public-saas guest-body probe → public_channel (fallback still guest)',
      guestNoSession.body.personalityContext === 'public_channel'
      && guestNoSession.body.accountId === null,
      JSON.stringify(guestNoSession.body));

    // ISH-06: the REAL /api/conversation/turn route under public-saas — a FORGED body userId
    // is served as public_channel, proving the tier bypass is closed at the live route too.
    const forgedTurn = await post(baseUrl, '/api/conversation/turn', {
      tenantId: 'primary', userId: 'operator-admin-9000', userText: 'what time is it?', requestId: 'ish-turn-forged',
    });
    ok('ISH-06 REAL /turn public-saas forged-body → responseContext public_channel',
      forgedTurn.status === 200
      && forgedTurn.body?.data?.personalityPresentation?.responseContext === 'public_channel',
      JSON.stringify(forgedTurn.body?.data?.personalityPresentation ?? forgedTurn.body));

    // ISH-08: under public-saas with NO sovereign session, the tenant binds to the fixed guest
    // tenant ('primary'). A body naming a DIFFERENT existing tenant is still rejected 403 — a
    // guest cannot select another tenant via the body either.
    const spoofNoSession = await post(baseUrl, '/api/conversation/turn', {
      tenantId: 'rival-tenant', userText: 'what time is it?', requestId: 'ish-turn-spoof-guest',
    });
    ok('ISH-08 REAL /turn public-saas body-tenant spoof → 403 TENANT_ACCESS_DENIED (guest cannot select a tenant)',
      spoofNoSession.status === 403 && spoofNoSession.body?.error === 'TENANT_ACCESS_DENIED',
      JSON.stringify({ status: spoofNoSession.status, body: spoofNoSession.body }));
  } finally {
    // Leave the process fence OFF so nothing downstream inherits an active sovereign state.
    markSovereignLocalRuntime({ SOLOMON_DEPLOYMENT_PROFILE: 'public-saas' } as NodeJS.ProcessEnv);
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  console.log(`\n=== IDENTITY / SESSION HARDENING: ${passed}/8 passed ===\n`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.stack ?? error.message : 'identity session hardening failed');
  process.exit(1);
});
