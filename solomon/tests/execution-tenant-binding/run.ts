#!/usr/bin/env tsx
// EXECUTION TENANT BINDING — the identity is authenticated, the TENANT is not.
//
// The execution routes bind approved_by / executed_by to the authenticated
// session (FIX 0.S4b closed the forged-approver hole), but they take the TENANT
// they act on from resolveTenant(), which reads the attacker-controllable
// x-tenant-id header. Nothing checked that the authenticated identity is actually
// authorized for that tenant. So a real, logged-in identity from tenant A could
// be recorded as the APPROVER or EXECUTOR on tenant B's plan simply by sending
// `x-tenant-id: tenant-b` — a genuine attribution stamped onto another tenant's
// governed record, which then propagates into that tenant's digital twin.
//
// This drives the REAL route handlers (pulled from the executionRouter stack)
// with REAL session tokens minted from the account store.
//
// GATE SENSITIVITY: the refusals below (403 TENANT_ACCESS_DENIED on a cross-tenant
// approve and a cross-tenant execute) exist ONLY because of the
// tenantAuthorizationDenial() gate added to execution.ts. Delete that gate and the
// cross-tenant calls fall through to approveExecutionGraph / executeApprovedPlan,
// return 200, and record tenant A's identity on tenant B's plan — flipping every
// `assert.equal(res.statusCode, 403)` from pass to fail.

import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

async function main(): Promise<void> {
  // Isolated, empty data dir so bootstrap is required and no local DB is touched.
  process.env.SOLOMON_DATA_DIR = await mkdtemp(join(tmpdir(), 'solomon-exec-tenant-binding-'));

  const { loadEnvironment } = await import('../../server/src/config/load-env.js');
  loadEnvironment();

  const { initDb } = await import('../../server/src/storage/db.js');
  const { createTenant } = await import('../../server/src/storage/tenants.js');
  const {
    createBootstrapRootAccount,
    createManagedAccount,
    loginWithCredentials,
    PRIMARY_OWNER_EMAIL,
  } = await import('../../server/src/storage/auth-accounts.js');
  const { initWorkspaceStreamStorage } = await import('../../server/src/live_workspace/workspace-stream.js');
  const {
    createExecutionGraph,
    approveExecution,
    getExecutionGraph,
    initExecutionRuntimeStorage,
  } = await import('../../server/src/execution/execution-runtime.js');
  const { executionRouter } = await import('../../server/src/routes/execution.js');
  type EvidencePacket = import('../../server/src/evidence_engine/evidence-model.js').EvidencePacket;

  initDb();
  initWorkspaceStreamStorage();
  initExecutionRuntimeStorage();

  // Two real tenants.
  createTenant('tenant-a', 'Tenant A');
  createTenant('tenant-b', 'Tenant B');

  // A ROOT actor (needed to mint managed accounts) and a NON-privileged MERCHANT
  // whose home tenant is tenant-a. A merchant is the exact identity the boundary
  // protects: authenticated, but not an operator entitled to run every tenant.
  const rootSession = createBootstrapRootAccount({
    username: 'root-owner',
    email: PRIMARY_OWNER_EMAIL || 'root-owner@solomon.local',
    password: 'Root-Owner-9!x',
  });
  createManagedAccount({
    actorAccountId: rootSession.account.id,
    username: 'merchant-a',
    email: 'merchant-a@tenant-a.example',
    password: 'Merchant-Aa9!x',
    role: 'MERCHANT',
    defaultTenantId: 'tenant-a',
  });
  const merchantSession = loginWithCredentials('merchant-a', 'Merchant-Aa9!x');
  assert.equal(merchantSession.account.defaultTenantId, 'tenant-a');
  assert.equal(merchantSession.account.role, 'MERCHANT');

  // A minimal evidence packet is enough to mint a PendingApproval, capacity-clear
  // ExecutionGraph. Owner comes from capacity.owner, so it is deliberately NOT the
  // merchant — separation of duties must not be what refuses the cross-tenant call.
  const packetFor = (conclusionId: string, action: string): EvidencePacket => ({
    conclusion_id: conclusionId,
    recommended_actions: [action],
    supporting_evidence: [],
    conflicting_evidence: [],
    related_entities: [],
    related_digital_twins: [],
    success_criteria: [],
    verification_dependencies: [],
  } as unknown as EvidencePacket);

  const clearCapacity = (owner: string) =>
    ({ decision: 'proceed', owner, resources_required: ['operator capacity'] } as never);

  const graphB = createExecutionGraph({
    tenantId: 'tenant-b', sessionId: 'sess-b-approve',
    requestText: 'Send the tenant-B follow-up note.',
    packet: packetFor('concl-b-approve', 'Send the tenant-B follow-up note.'),
    capacity: clearCapacity('requester-b'),
  });
  assert.ok(graphB, 'a proceed-capacity plan under tenant-b should be created');
  assert.equal(graphB!.plan.actions[0].state, 'PendingApproval');

  const graphA = createExecutionGraph({
    tenantId: 'tenant-a', sessionId: 'sess-a-approve',
    requestText: 'Send the tenant-A follow-up note.',
    packet: packetFor('concl-a-approve', 'Send the tenant-A follow-up note.'),
    capacity: clearCapacity('requester-a'),
  });
  assert.ok(graphA, 'a proceed-capacity plan under tenant-a should be created');

  const graphBExec = createExecutionGraph({
    tenantId: 'tenant-b', sessionId: 'sess-b-execute',
    requestText: 'Execute the tenant-B follow-up note.',
    packet: packetFor('concl-b-execute', 'Execute the tenant-B follow-up note.'),
    capacity: clearCapacity('requester-b'),
  });
  assert.ok(graphBExec, 'a proceed-capacity plan under tenant-b (for execute) should be created');

  // ── Route-handler harness ──────────────────────────────────────────────────
  function routeHandler(method: string, path: string): (req: unknown, res: unknown, next: unknown) => unknown {
    const stack = (executionRouter as unknown as { stack: Array<{ route?: { path: string; stack: Array<{ method: string; handle: (...a: unknown[]) => unknown }> } }> }).stack;
    for (const layer of stack) {
      if (layer.route && layer.route.path === path) {
        const found = layer.route.stack.find((entry) => entry.method === method);
        if (found) return found.handle as (req: unknown, res: unknown, next: unknown) => unknown;
      }
    }
    throw new Error(`route handler not found: ${method.toUpperCase()} ${path}`);
  }

  interface MockRes { statusCode: number; body: any; status: (c: number) => MockRes; json: (b: unknown) => MockRes }
  function call(method: string, path: string, req: Record<string, unknown>): MockRes {
    const res: MockRes = {
      statusCode: 0, body: undefined,
      status(code: number) { this.statusCode = code; return this; },
      json(payload: unknown) { this.body = payload; return this; },
    };
    // A remote (non-loopback) IP so the sovereign-local ROOT path never applies —
    // the ONLY identity here is whatever the bearer token resolves to.
    const base = { headers: {}, ip: '203.0.113.7', socket: { remoteAddress: '203.0.113.7' }, body: {}, params: {}, query: {} };
    routeHandler(method, path)({ ...base, ...req }, res, () => {});
    return res;
  }

  const merchantBearer = { authorization: `Bearer ${merchantSession.sessionToken}` };
  let passed = 0;

  // ETB-01: CROSS-TENANT APPROVE IS REFUSED. tenant-a merchant, x-tenant-id: tenant-b.
  const crossApprove = call('post', '/graphs/:graphId/approve', {
    headers: { ...merchantBearer, 'x-tenant-id': 'tenant-b' },
    body: { approved: true, reason: 'cross-tenant approval attempt' },
    params: { graphId: graphB!.execution_graph_id },
  });
  assert.equal(crossApprove.statusCode, 403, 'a tenant-a identity approving a tenant-b plan must be refused (403)');
  assert.equal(crossApprove.body?.error, 'TENANT_ACCESS_DENIED');
  assert.match(String(crossApprove.body?.message ?? ''), /not authorized to act on tenant "tenant-b"/);
  const bAfterCross = getExecutionGraph('tenant-b', graphB!.execution_graph_id);
  assert.equal(bAfterCross?.approvals[0].state, 'pending', 'the tenant-b plan must remain unapproved — no forged approver recorded');
  assert.notEqual(bAfterCross?.plan.actions[0].state, 'Approved');
  console.log('PASS ETB-01 cross-tenant approve refused (403); tenant-b plan stays pending, no forged approver');
  passed += 1;

  // ETB-02: SAME-TENANT APPROVE PROCEEDS. tenant-a merchant, x-tenant-id: tenant-a.
  const sameApprove = call('post', '/graphs/:graphId/approve', {
    headers: { ...merchantBearer, 'x-tenant-id': 'tenant-a' },
    body: { approved: true, reason: 'same-tenant approval' },
    params: { graphId: graphA!.execution_graph_id },
  });
  assert.equal(sameApprove.statusCode, 200, 'a tenant-a identity approving its OWN tenant-a plan must proceed');
  const aAfterSame = getExecutionGraph('tenant-a', graphA!.execution_graph_id);
  assert.equal(aAfterSame?.approvals[0].state, 'approved');
  assert.equal(aAfterSame?.approvals[0].approved_by, 'merchant-a', 'the recorded approver is the authenticated same-tenant identity');
  console.log('PASS ETB-02 same-tenant approve proceeds (200); approver recorded as the real identity');
  passed += 1;

  // ETB-03: CROSS-TENANT EXECUTE IS REFUSED. First legitimately approve the
  // tenant-b plan with a tenant-b operator identity, so that WITHOUT the fix the
  // cross-tenant execute would drive it to Verified and stamp executed_by with the
  // tenant-a merchant. WITH the fix it is refused before executeApprovedPlan runs.
  approveExecution({
    tenantId: 'tenant-b', graphId: graphBExec!.execution_graph_id, approvedBy: 'operator-b', approved: true,
    reason: 'legitimate tenant-b approval', identity: { approverId: 'operator-b', authMethod: 'ROOT_LOCAL' },
  });
  const bExecApproved = getExecutionGraph('tenant-b', graphBExec!.execution_graph_id);
  assert.equal(bExecApproved?.plan.actions[0].state, 'Approved', 'fixture precondition: tenant-b plan is approved and executable');

  const crossExecute = call('post', '/graphs/:graphId/execute', {
    headers: { ...merchantBearer, 'x-tenant-id': 'tenant-b' },
    body: {},
    params: { graphId: graphBExec!.execution_graph_id },
  });
  assert.equal(crossExecute.statusCode, 403, 'a tenant-a identity executing a tenant-b plan must be refused (403)');
  assert.equal(crossExecute.body?.error, 'TENANT_ACCESS_DENIED');
  const bAfterExec = getExecutionGraph('tenant-b', graphBExec!.execution_graph_id);
  assert.equal(bAfterExec?.plan.actions[0].state, 'Approved', 'the tenant-b plan must NOT have executed');
  assert.equal(bAfterExec?.audits.length, 0, 'no execution audit / forged executor may be recorded on a refused cross-tenant execute');
  console.log('PASS ETB-03 cross-tenant execute refused (403); tenant-b plan not executed, no forged executor');
  passed += 1;

  console.log(`execution tenant binding PASS (${passed}/3)`);
}

main().catch((error) => { console.error(error instanceof Error ? error.stack : error); process.exit(1); });
