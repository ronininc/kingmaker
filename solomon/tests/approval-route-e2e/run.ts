#!/usr/bin/env tsx
// THE ROUTE, END TO END, WITH A REAL SESSION TOKEN.
//
// Every prior test on this gate called decideApproval or the runtime directly.
// Those cannot catch a wiring fault between the HTTP request and the identity —
// and there was one: resolveApprovalIdentity read session.userId/accountId/email,
// none of which exist on AuthenticatedSession. It type-checked, and it failed
// CLOSED, so nothing unsafe could happen — but nothing at all could happen. The
// gate was permanently shut while looking like correct governance.
//
// FAIL-CLOSED HIDES ITS OWN DEFECTS. A gate that refuses everything and a gate
// that works look identical from outside. Only a real token tells them apart.

import assert from 'node:assert/strict';
import { loadEnvironment } from '../../server/src/config/load-env.js';
loadEnvironment();
import { initDb } from '../../server/src/storage/db.js';
import { getOwnerSovereignSession } from '../../server/src/storage/auth-accounts.js';
import { resolveApprovalIdentity, identityFromSession } from '../../server/src/runtime/approval-identity.js';

const req = (over: Record<string, unknown> = {}) => ({
  headers: {}, ip: '203.0.113.9', socket: { remoteAddress: '203.0.113.9' }, body: {}, params: {}, ...over,
} as never);

async function main(): Promise<void> {
  await initDb();
  let passed = 0;

  // ARE-01: a REAL session, minted from the account store, resolves to a REAL
  // identity. This is the assertion that would have caught the wiring fault.
  const owner = getOwnerSovereignSession();
  assert.ok(owner, 'the sovereign owner session should exist on a local box');
  assert.ok(owner!.sessionToken, 'a real session carries a token');
  const identity = identityFromSession(owner, 'SESSION');
  assert.ok(identity, 'a real session MUST resolve to an identity — the previous version returned null for every session, which failed closed and looked like governance');
  assert.ok(identity!.approverId.length > 0);
  assert.ok(!/^undefined$|^null$/.test(identity!.approverId), 'the approver must not be a stringified undefined');
  console.log(`PASS ARE-01 a real session resolves to a real approver: "${identity!.approverId}"`);
  passed += 1;

  // ARE-02: THE ROUTE PATH, with the token on an Authorization header exactly as
  // a client sends it.
  const viaHeader = resolveApprovalIdentity(req({ headers: { authorization: `Bearer ${owner!.sessionToken}` } }));
  assert.ok(viaHeader, 'a bearer token on a remote request must resolve');
  assert.equal(viaHeader!.authMethod, 'SESSION');
  assert.equal(viaHeader!.approverId, identity!.approverId);
  console.log('PASS ARE-02 the route resolves an identity from a real Bearer token');
  passed += 1;

  // ARE-03: and from the cookie the desktop shell actually uses.
  const viaCookie = resolveApprovalIdentity(req({ headers: { cookie: `solomon_session=${owner!.sessionToken}; other=x` } }));
  assert.ok(viaCookie, 'the desktop shell sends the session on a cookie, not a header');
  assert.equal(viaCookie!.approverId, identity!.approverId);
  console.log('PASS ARE-03 the desktop cookie path resolves the same identity');
  passed += 1;

  // ARE-04: a garbage or absent token resolves to NOTHING on a remote request —
  // no default, no 'operator'.
  assert.equal(resolveApprovalIdentity(req()), null, 'no credential must yield no identity');
  assert.equal(resolveApprovalIdentity(req({ headers: { authorization: 'Bearer not-a-real-token' } })), null);
  assert.equal(resolveApprovalIdentity(req({ headers: { authorization: 'Bearer ' } })), null);
  // The body must never be a source of identity — that was the original defect.
  assert.equal(resolveApprovalIdentity(req({ body: { approvedBy: 'operator' } })), null,
    'a name in the request body must never become an approver');
  console.log('PASS ARE-04 no token, a bad token, or a name in the body all yield NO identity');
  passed += 1;

  // ARE-05: sovereign local. On loopback the owner is admitted as ROOT without a
  // login — deliberate and already fenced — but it is a REAL account identity,
  // not a default string, and it is offered ONLY to loopback.
  const local = resolveApprovalIdentity(req({ ip: '127.0.0.1', socket: { remoteAddress: '127.0.0.1' } }));
  assert.ok(local, 'the owner on a loopback box should resolve without a login');
  assert.equal(local!.authMethod, 'ROOT_LOCAL');
  assert.equal(local!.approverId, identity!.approverId, 'and it must be the SAME real account, not a synthetic one');
  assert.equal(resolveApprovalIdentity(req({ ip: '198.51.100.4', socket: { remoteAddress: '198.51.100.4' } })), null,
    'a remote caller must NOT receive the sovereign-local identity');
  console.log('PASS ARE-05 loopback resolves the real owner account; a remote caller does not');
  passed += 1;

  // ARE-06: a suspended account is not an approver, whatever its session says —
  // the session may predate the suspension.
  const suspended = identityFromSession(
    { ...owner!, account: { ...owner!.account, accountStatus: 'SUSPENDED' } } as never, 'SESSION');
  assert.equal(suspended, null);
  const nameless = identityFromSession(
    { ...owner!, account: { ...owner!.account, username: '', email: '', id: '' } } as never, 'SESSION');
  assert.equal(nameless, null, 'an account with no readable identity is not an approver');
  console.log('PASS ARE-06 a suspended or nameless account cannot approve, even with a valid session');
  passed += 1;

  console.log(`approval route e2e PASS (${passed}/6)`);
}
main().catch((e) => { console.error(e instanceof Error ? e.stack : e); process.exit(1); });
