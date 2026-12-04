import assert from 'node:assert/strict';
import { initDb } from '../../server/src/storage/db.js';
import { initWorkspaceStreamStorage, buildLiveWorkspaceSnapshot, listWorkspaceEvents } from '../../server/src/live_workspace/workspace-stream.js';
import { initConnectorRuntimeStorage, installReferenceConnectors, executeConnectorOperation } from '../../server/src/connectors/connector-runtime.js';
import { assignRole, createDefaultPolicies, evaluatePolicy, initPolicyRuntimeStorage, listPolicies, listPolicyAudits, listPolicyEvaluations, listRoleAssignments, permissionSetForRole, requiredPermissions } from '../../server/src/policy/policy-runtime.js';

async function main(): Promise<void> {
  const tenantId = 'primary';
  initDb(); initWorkspaceStreamStorage(); initConnectorRuntimeStorage(); initPolicyRuntimeStorage(); installReferenceConnectors(); createDefaultPolicies(tenantId);

  const observer = assignRole({ tenantId, userId: 'viewer', role: 'Observer' });
  const operator = assignRole({ tenantId, userId: 'operator', role: 'Operator' });
  const owner = assignRole({ tenantId, userId: 'owner', role: 'Owner' });
  assert.equal(observer.role, 'Observer');
  assert.equal(operator.role, 'Operator');
  assert.equal(owner.role, 'Owner');
  assert.ok(listRoleAssignments(tenantId, 'operator').some((assignment) => assignment.role === 'Operator'));
  assert.ok(permissionSetForRole('Operator').permissions.includes('Execute'));
  assert.ok(listPolicies(tenantId).some((policy) => policy.active));

  assignRole({ tenantId, userId: 'expired-owner', role: 'Owner', expiresAt: '2020-01-01T00:00:00.000Z' });
  assignRole({ tenantId, userId: 'invalid-expiry-owner', role: 'Owner', expiresAt: 'not-a-date' });
  const expiredRole = evaluatePolicy({ tenantId, userId: 'expired-owner', connectorId: 'filesystem', operation: 'filesystem_execute', requestedPermissions: ['Execute'], approvalState: 'approved', verificationState: 'Verified', attributes: { rollback_available: true } });
  const invalidExpiryRole = evaluatePolicy({ tenantId, userId: 'invalid-expiry-owner', connectorId: 'filesystem', operation: 'filesystem_execute', requestedPermissions: ['Execute'], approvalState: 'approved', verificationState: 'Verified', attributes: { rollback_available: true } });
  assert.equal(expiredRole.decision, 'Deny');
  assert.ok(expiredRole.missing_permissions.includes('Execute'));
  assert.equal(invalidExpiryRole.decision, 'Deny');
  assert.ok(invalidExpiryRole.missing_permissions.includes('Execute'));

  const denied = evaluatePolicy({ tenantId, userId: 'viewer', connectorId: 'filesystem', operation: 'filesystem_execute', requestedPermissions: ['Execute'], approvalState: 'approved', verificationState: 'Verified', attributes: { rollback_available: true } });
  assert.equal(denied.decision, 'Deny');
  assert.ok(denied.missing_permissions.includes('Execute'));

  const moderate = evaluatePolicy({ tenantId, userId: 'operator', connectorId: 'filesystem', operation: 'filesystem_execute', requestedPermissions: requiredPermissions('filesystem_execute'), approvalState: 'pending', verificationState: 'Verified', capacityDecision: 'proceed', attributes: { rollback_available: true, customer_impact: true } });
  assert.equal(moderate.decision, 'AllowWithApproval');
  assert.equal(moderate.risk.risk_level, 'Moderate');
  assert.ok(moderate.approval_requirements.length >= 1);

  const restricted = evaluatePolicy({ tenantId, userId: 'operator', connectorId: 'filesystem', operation: 'filesystem_execute', requestedPermissions: ['Execute'], approvalState: 'approved', verificationState: 'Verified', capacityDecision: 'proceed', attributes: { rollback_available: true, customer_impact: true } });
  assert.equal(restricted.decision, 'AllowWithRestrictions');

  const deferred = evaluatePolicy({ tenantId, userId: 'operator', connectorId: 'filesystem', operation: 'filesystem_execute', requestedPermissions: ['Execute'], approvalState: 'approved', verificationState: 'Verified', capacityDecision: 'defer', attributes: { rollback_available: true, customer_impact: true } });
  assert.equal(deferred.decision, 'Defer');

  const blockedConnector = await executeConnectorOperation({ tenantId, userId: 'viewer', connectorId: 'filesystem', operationId: 'filesystem_execute', approvalState: 'approved', sessionId: 'policy-runtime-test', verificationState: 'Verified', capacityDecision: 'proceed' });
  assert.equal(blockedConnector.result.status, 'blocked');
  assert.equal(blockedConnector.policy.decision, 'Deny');

  const allowedConnector = await executeConnectorOperation({ tenantId, userId: 'operator', connectorId: 'filesystem', operationId: 'filesystem_execute', approvalState: 'approved', sessionId: 'policy-runtime-test', verificationState: 'Verified', capacityDecision: 'proceed', parameters: { rollback_available: true, customer_impact: true } });
  // Policy allows it, and then nothing runs: `filesystem` is a reference connector
  // with no execute implementation. The policy decision is what this suite proves —
  // asserting 'ok' here asserted a completed operation that never happened.
  assert.equal(allowedConnector.policy.decision, 'AllowWithRestrictions');
  assert.equal(allowedConnector.result.status, 'demo_no_transport');
  assert.equal(allowedConnector.result.performed_work, false);

  assert.ok(listPolicyEvaluations(tenantId).length >= 5);
  assert.ok(listPolicyAudits(tenantId).some((audit) => audit.connector_id === 'filesystem'));
  const events = listWorkspaceEvents(tenantId, 'policy-runtime');
  assert.ok(events.some((event) => event.runtime_stage === 'policy_evaluated'));
  const snapshot = buildLiveWorkspaceSnapshot({ tenantId, sessionId: 'policy-runtime' });
  assert.ok(snapshot.policy_decisions.some((decision) => decision.decision === 'Deny'));

  console.log('policy runtime validation passed');
}
main().catch((error) => { console.error(error); process.exit(1); });
