#!/usr/bin/env tsx
// The mobile-backend ExecutionGraph (execution-graph.ts) stages nodes that require
// approval before any external connector action runs (approvalRequired /
// externalAction), but dispatchExecutionNode/dispatchExecutionGraph previously
// read `approved` straight off the caller's request with no check on WHO
// approved it. Any caller — including the exact same requester who staged the
// node — could flip a NEEDS_APPROVAL node straight to EXECUTED by sending
// `approved: true` (or listing the node id in `approvedNodeIds`). That is
// self-approval: the requester is also the approver, so separation of duties
// does not exist.
//
// This proves a self-approval attempt is now REJECTED (the node stays gated,
// requiring approval, never dispatched) and that a genuinely external approver
// — a distinct identity from the requester — is required before the same node
// can execute.

import assert from 'node:assert/strict';
import { dispatchExecutionNode, dispatchExecutionGraph } from '../../server/src/mobile-backend/execution-dispatcher.js';
import { defaultOwnerAuthority } from '../../server/src/mobile-backend/authority-engine.js';
import type { ExecutionGraphNode } from '../../server/src/mobile-backend/execution-graph.js';

function crmNode(overrides: Partial<ExecutionGraphNode> = {}): ExecutionGraphNode {
  return {
    id: 'node-crm-1',
    planId: 'plan-1',
    label: 'Update CRM record with confirmed contact',
    description: 'External-action CRM update requiring approval before it runs.',
    connectorKind: 'crm', // AVAILABLE + canExecute in the registry, no env keys needed — deterministic in tests
    authorityRequired: 'BUILD', // granted by defaultOwnerAuthority
    status: 'NEEDS_APPROVAL',
    dependsOn: [],
    externalAction: true,
    approvalRequired: true,
    proofRequired: true,
    ...overrides,
  };
}

async function main(): Promise<void> {
  let passed = 0;
  const tenantId = 'tenant-a';
  const requester = 'requester-alice';
  const grants = defaultOwnerAuthority(tenantId, requester);
  const node = crmNode();

  console.log('\n=== EXECUTION GRAPH: EXTERNAL APPROVAL REQUIRED (NO SELF-APPROVAL) ===\n');
  const ok = (name: string, condition: boolean, detail: string) => {
    assert.ok(condition, `${name} ${detail}`);
    passed += 1;
    console.log(`  PASS ${name}: ${detail}`);
  };

  // 1) THE EXPLOIT: the requester marks their own node approved with no approver identity at all.
  const noApprover = dispatchExecutionNode({
    node, tenantId, userId: requester, approved: true, authorityGrants: grants, mode: 'EXECUTE_AFTER_APPROVAL',
  });
  ok(
    'EGX-01 approved:true with no approvedBy identity is rejected as unapproved',
    noApprover.status === 'NEEDS_APPROVAL' && noApprover.approved === false && noApprover.authority.decision === 'REQUIRE_APPROVAL',
    `status=${noApprover.status} approved=${noApprover.approved} decision=${noApprover.authority.decision}`,
  );

  // 2) THE SAME EXPLOIT, explicit: the requester names THEMSELVES as the approver.
  const selfApproved = dispatchExecutionNode({
    node, tenantId, userId: requester, approved: true, approvedBy: requester, authorityGrants: grants, mode: 'EXECUTE_AFTER_APPROVAL',
  });
  ok(
    'EGX-02 approvedBy equal to the requester is REJECTED — self-approval does not execute',
    selfApproved.status === 'NEEDS_APPROVAL' && selfApproved.approved === false && selfApproved.authority.externalActionAllowed === false,
    `status=${selfApproved.status} approved=${selfApproved.approved} externalActionAllowed=${selfApproved.authority.externalActionAllowed}`,
  );

  // 3) Case-insensitive: the same identity spelled differently must not defeat the check.
  const selfApprovedCased = dispatchExecutionNode({
    node, tenantId, userId: requester, approved: true, approvedBy: 'Requester-Alice', authorityGrants: grants, mode: 'EXECUTE_AFTER_APPROVAL',
  });
  ok(
    'EGX-03 self-approval is rejected case-insensitively',
    selfApprovedCased.status === 'NEEDS_APPROVAL' && selfApprovedCased.approved === false,
    `status=${selfApprovedCased.status} approved=${selfApprovedCased.approved}`,
  );

  // 4) THE FIX WORKS: a genuinely external approver — a different identity — is required and honored.
  const externallyApproved = dispatchExecutionNode({
    node, tenantId, userId: requester, approved: true, approvedBy: 'external-approver-bob', authorityGrants: grants, mode: 'EXECUTE_AFTER_APPROVAL',
  });
  ok(
    'EGX-04 an external approver distinct from the requester is honored and the node executes',
    externallyApproved.status === 'EXECUTED' && externallyApproved.approved === true && externallyApproved.authority.decision === 'ALLOW',
    `status=${externallyApproved.status} approved=${externallyApproved.approved} decision=${externallyApproved.authority.decision}`,
  );

  // 5) The SAME closure holds through dispatchExecutionGraph (the batch entry point routes.ts calls).
  const graphSelfApproved = dispatchExecutionGraph({
    nodes: [node], tenantId, userId: requester, approvedNodeIds: [node.id], approvedBy: requester,
    authorityGrants: grants, mode: 'EXECUTE_AFTER_APPROVAL',
  });
  ok(
    'EGX-05 dispatchExecutionGraph rejects a self-approved node the same way',
    graphSelfApproved[0].status === 'NEEDS_APPROVAL' && graphSelfApproved[0].approved === false,
    `status=${graphSelfApproved[0].status} approved=${graphSelfApproved[0].approved}`,
  );
  const graphExternallyApproved = dispatchExecutionGraph({
    nodes: [node], tenantId, userId: requester, approvedNodeIds: [node.id], approvedBy: 'external-approver-bob',
    authorityGrants: grants, mode: 'EXECUTE_AFTER_APPROVAL',
  });
  ok(
    'EGX-06 dispatchExecutionGraph executes once a distinct external approver is supplied',
    graphExternallyApproved[0].status === 'EXECUTED' && graphExternallyApproved[0].approved === true,
    `status=${graphExternallyApproved[0].status} approved=${graphExternallyApproved[0].approved}`,
  );

  // 6) A node that never required policy approval still reaches EXECUTED once dispatched
  // with a real approver on the record — the gate does not regress ordinary dispatch.
  const openNode = crmNode({ id: 'node-crm-open', approvalRequired: false, externalAction: false, status: 'READY' });
  const openResult = dispatchExecutionNode({
    node: openNode, tenantId, userId: requester, approved: true, approvedBy: 'external-approver-bob', authorityGrants: grants, mode: 'EXECUTE_AFTER_APPROVAL',
  });
  ok(
    'EGX-07 a node that never required policy approval still executes normally with a real approver',
    openResult.status === 'EXECUTED' && openResult.authority.approvalRequired === false,
    `status=${openResult.status} approvalRequired=${openResult.authority.approvalRequired}`,
  );

  console.log(`\n=== EXECUTION GRAPH EXTERNAL APPROVAL: ${passed}/${passed} passed ===\n`);
}

main().catch((e) => { console.error(e); process.exit(1); });
