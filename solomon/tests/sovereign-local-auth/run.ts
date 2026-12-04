#!/usr/bin/env tsx
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import express from '../../server/node_modules/express/index.js';
import { bootstrapMetaGovernanceStorage, initMetaGovernanceTestRuntime } from '../meta-governance/setup.js';

async function get(baseUrl: string, path: string, headers: Record<string, string> = {}): Promise<{ status: number; body: any }> {
  const response = await fetch(`${baseUrl}${path}`, { headers });
  const body = await response.json().catch(() => ({}));
  return { status: response.status, body };
}

async function main(): Promise<void> {
  initMetaGovernanceTestRuntime('solomon-sovereign-local-auth-');
  process.env.NODE_ENV = 'test';
  // Start from a clean env for the two profile flags this suite toggles.
  delete process.env.SOLOMON_DEPLOYMENT_PROFILE;
  delete process.env.SOLOMON_REQUIRE_LOGIN;
  await bootstrapMetaGovernanceStorage();

  const [
    { authSessionMiddleware, requireRoles, getAuthenticatedSession },
    { markSovereignLocalRuntime, sovereignLocalRuntimeActive, resolveSovereignLocalSession },
    { getOwnerSovereignSession },
  ] = await Promise.all([
    import('../../server/src/runtime/account-auth.js'),
    import('../../server/src/runtime/sovereign-local-session.js'),
    import('../../server/src/storage/auth-accounts.js'),
  ]);

  const app = express();
  app.get('/protected', authSessionMiddleware, requireRoles(['ROOT']), (_req, res) => {
    const session = getAuthenticatedSession(res);
    res.json({ ok: true, role: session.account.role, accountId: session.account.id, status: session.account.accountStatus });
  });
  const server = await new Promise<import('node:http').Server>((resolve) => {
    const listening = app.listen(0, () => resolve(listening));
  });
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  let passed = 0;
  try {
    // SLA-01: fence default — sovereign is inert until the real runtime marks it, so
    // every unit test (this route included) keeps the enforced 401 wall.
    assert.equal(sovereignLocalRuntimeActive(), false);
    const denied = await get(baseUrl, '/protected');
    assert.equal(denied.status, 401);
    assert.equal(denied.body.error, 'auth_required');
    console.log('PASS SLA-01 sovereign is inert by default — the ROOT wall still returns 401 for unit tests');
    passed += 1;

    // SLA-02: sovereign owner session is a REAL ROOT account (auto-provisioned on a
    // fresh box), so governance downstream still has a concrete ACTIVE ROOT identity.
    assert.equal(markSovereignLocalRuntime({} as NodeJS.ProcessEnv), true);
    const ownerSession = getOwnerSovereignSession();
    assert.ok(ownerSession, 'owner sovereign session must exist once marked');
    assert.equal(ownerSession!.account.role, 'ROOT');
    assert.equal(ownerSession!.account.accountStatus, 'ACTIVE');
    assert.ok(ownerSession!.account.id.length > 0);
    console.log('PASS SLA-02 marked local runtime yields a real ACTIVE ROOT owner session (governance identity intact)');
    passed += 1;

    // SLA-03: with the runtime marked, the loopback owner passes the ROOT wall with NO
    // token — the password gate is gone but the route still ran through the same
    // authSessionMiddleware + requireRoles(['ROOT']) governance path.
    const admitted = await get(baseUrl, '/protected');
    assert.equal(admitted.status, 200);
    assert.equal(admitted.body.role, 'ROOT');
    assert.equal(admitted.body.status, 'ACTIVE');
    assert.equal(admitted.body.accountId, ownerSession!.account.id);
    console.log('PASS SLA-03 marked loopback owner is admitted as ROOT with no login token');
    passed += 1;

    // SLA-04: public-saas fence — a hosted profile must NEVER get the passwordless path.
    markSovereignLocalRuntime({ SOLOMON_DEPLOYMENT_PROFILE: 'public-saas' } as NodeJS.ProcessEnv);
    assert.equal(sovereignLocalRuntimeActive(), false);
    const saasDenied = await get(baseUrl, '/protected');
    assert.equal(saasDenied.status, 401);
    console.log('PASS SLA-04 public-saas profile keeps the full credential wall (401, no sovereign bypass)');
    passed += 1;

    // SLA-05: explicit local opt-back-in — SOLOMON_REQUIRE_LOGIN=1 restores the wall.
    markSovereignLocalRuntime({ SOLOMON_REQUIRE_LOGIN: '1' } as NodeJS.ProcessEnv);
    assert.equal(sovereignLocalRuntimeActive(), false);
    const requireLoginDenied = await get(baseUrl, '/protected');
    assert.equal(requireLoginDenied.status, 401);
    console.log('PASS SLA-05 SOLOMON_REQUIRE_LOGIN=1 restores the password wall locally');
    passed += 1;

    // SLA-06: loopback fence — even when active, a non-loopback peer is never admitted.
    markSovereignLocalRuntime({} as NodeJS.ProcessEnv);
    const remotePeer = { socket: { remoteAddress: '203.0.113.5' } } as unknown as import('express').Request;
    assert.equal(resolveSovereignLocalSession(remotePeer), null);
    const loopbackPeer = { socket: { remoteAddress: '127.0.0.1' } } as unknown as import('express').Request;
    assert.ok(resolveSovereignLocalSession(loopbackPeer));
    console.log('PASS SLA-06 sovereign admits only loopback peers, never a routable remote address');
    passed += 1;
  } finally {
    // Leave the process fence OFF so nothing downstream inherits an active state.
    markSovereignLocalRuntime({ SOLOMON_DEPLOYMENT_PROFILE: 'public-saas' } as NodeJS.ProcessEnv);
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  console.log(`sovereign local auth PASS (${passed}/6)`);
}

main().catch((error) => { console.error(error instanceof Error ? error.message : 'sovereign local auth failed'); process.exit(1); });
