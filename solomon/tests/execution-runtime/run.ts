import assert from 'node:assert/strict';
import { initDb } from '../../server/src/storage/db.js';
import { initCommandRuntimeStorage } from '../../server/src/storage/evidence-runtime.js';
import { getDigitalTwinObject, initDigitalTwinStorage } from '../../server/src/digital_twin/digital-twin-runtime.js';
import { initRealityGraphStorage } from '../../server/src/reality_engine/reality-construction-engine.js';
import { initVerificationRuntimeStorage } from '../../server/src/verification/verification-runtime.js';
import { buildLiveWorkspaceSnapshot, initWorkspaceStreamStorage, listWorkspaceEvents } from '../../server/src/live_workspace/workspace-stream.js';
import { executeRuntimeRequest, initRuntimeOrchestratorStorage } from '../../server/src/runtime_orchestrator/runtime-orchestrator.js';
import { approveExecution, executeApprovedPlan, getExecutionGraph, initExecutionRuntimeStorage, listExecutionGraphs, rollbackExecution } from '../../server/src/execution/execution-runtime.js';
import { createExecutionGraph } from '../../server/src/execution/execution-runtime.js';

async function main(): Promise<void> {
  const tenantId = 'primary';
  initDb(); initCommandRuntimeStorage(); initDigitalTwinStorage(); initRealityGraphStorage(); initVerificationRuntimeStorage(); initWorkspaceStreamStorage(); initExecutionRuntimeStorage(); initRuntimeOrchestratorStorage();

  const result = await executeRuntimeRequest({
    tenantId,
    userId: 'operator',
    inputMode: 'voice',
    sessionId: 'execution-runtime-test',
    input: 'Repair and execute the Twin Cafe follow-up workflow only after capacity and verification approval.',
    sources: [
      { source_id: 'crm', source_type: 'crm_record', source_reference: 'crm:execution-twin', display_name: 'Twin Cafe CRM', content: 'Twin Cafe has a follow-up revenue opportunity. Owner capacity ready.' },
      { source_id: 'risk', source_type: 'note', source_reference: 'note:execution-risk', display_name: 'Twin Cafe risk note', content: 'Risk: workflow is broken. Missing information needed: exact owner calendar.' },
    ],
  });

  assert.ok(result.executionGraph, 'orchestrator should convert executable recommendations into an ExecutionGraph');
  const graph = result.executionGraph;
  assert.equal(graph?.evidence_packet_id, result.evidencePacket.conclusion_id);
  assert.equal(graph?.verification_graph_id, result.verificationGraph.verification_graph_id);
  assert.ok(graph?.plan.goal.includes('Repair and execute'));
  assert.ok(graph?.plan.expected_outcome);
  assert.ok(graph?.plan.capacity_requirements.length >= 1);
  assert.ok(graph?.plan.verification_requirements.includes('Execution result verified'));
  assert.ok(graph?.plan.approval_requirements.length >= 1);
  assert.ok(graph?.plan.rollback_plan.rollback_id);
  assert.ok(graph?.plan.success_criteria.length >= 1);
  assert.ok(graph?.plan.failure_criteria.includes('Verification fails'));
  assert.ok(graph?.plan.retry_policy.max_attempts >= 1);
  assert.ok(graph?.plan.affected_evidence.length >= 1);
  assert.ok(graph?.plan.steps.every((step) => step.rollback_available));
  assert.ok(graph?.plan.steps.every((step) => step.verification_state === 'VerificationPending'));
  assert.ok(graph?.approvals[0].state === 'pending');
  assert.ok(graph?.nodes.length >= graph!.plan.steps.length);
  assert.ok(graph?.edges.some((edge) => edge.edge_type === 'depends_on'));

  const persisted = getExecutionGraph(tenantId, graph!.execution_graph_id);
  assert.equal(persisted?.execution_graph_id, graph?.execution_graph_id);
  assert.ok(listExecutionGraphs(tenantId, result.session.session_id).some((item) => item.execution_graph_id === graph?.execution_graph_id));

  const firstTwinId = graph!.plan.affected_digital_twins[0];
  if (firstTwinId) {
    const twin = getDigitalTwinObject(tenantId, firstTwinId);
    assert.equal(twin?.metadata.execution_graph_id, graph?.execution_graph_id);
    assert.ok(twin?.metadata.execution_state);
  }

  // THIS TEST PREVIOUSLY CERTIFIED THE DEFECT. It called approveExecution with
  // approvedBy: 'operator' and no identity, and asserted the approval SUCCEEDED —
  // so a green suite was evidence that an unauthenticated caller could forge a
  // human's approval. A test that asserts a bug is correct behaviour is worse
  // than no test, because it defends the bug against being fixed.
  //
  // It now asserts the refusal first, then the legitimate path.
  assert.throws(
    () => approveExecution({ tenantId, graphId: graph!.execution_graph_id, approvedBy: 'operator', approved: true, reason: 'unauthenticated attempt' }),
    /APPROVER_NOT_AUTHENTICATED/,
    'an approval with no authenticated identity must be refused, not recorded as operator-approved',
  );

  // AND THE SECOND HALF OF THE SAME DEFECT. This orchestrator fixture produces a
  // graph the CAPACITY GATE BLOCKED (capacity_decision "defer", action state
  // "Blocked"). The old test approved it anyway and drove it all the way to
  // Verified — so every downstream assertion below was being made about a plan
  // that governance had refused. An approval that can overrule the capacity gate
  // makes that gate decorative.
  assert.equal(graph!.plan.actions[0].state, 'Blocked', 'fixture precondition: this graph is capacity-blocked');
  assert.throws(
    () => approveExecution({
      tenantId, graphId: graph!.execution_graph_id, approvedBy: 'robbie', approved: true,
      reason: 'attempt to approve past a capacity block',
      identity: { approverId: 'robbie', authMethod: 'ROOT_LOCAL' },
    }),
    /CAPACITY_BLOCKED/,
    'even a fully authenticated approver must not be able to approve past a capacity block',
  );

  // The happy path needs a plan governance did NOT block, so build one.
  const clearGraph = createExecutionGraph({
    tenantId, sessionId: graph!.session_id, requestText: 'Send the Twin Cafe follow-up note.',
    packet: result.evidencePacket,
    capacity: { decision: 'proceed', owner: 'solomon', resources_required: ['operator capacity'] } as never,
  });
  assert.ok(clearGraph, 'a proceed-capacity plan should be created');
  assert.equal(clearGraph!.plan.actions[0].state, 'PendingApproval');

  const approved = approveExecution({
    tenantId, graphId: clearGraph!.execution_graph_id, approvedBy: 'robbie', approved: true,
    reason: 'Manual pilot approval granted after capacity review.',
    // Resolved from an authenticated session in production; supplied directly
    // here. Distinct from the plan owner, so separation of duties holds.
    identity: { approverId: 'robbie', authMethod: 'ROOT_LOCAL' },
  });
  assert.equal(approved?.approvals[0].state, 'approved');
  assert.equal(approved?.plan.actions[0].state, 'Approved');
  assert.equal(approved?.approvals[0].approved_by, 'robbie', 'the recorded approver must be the verified identity, not the body string');

  const executed = executeApprovedPlan({ tenantId, graphId: clearGraph!.execution_graph_id, executedBy: 'solomon-runtime' });
  assert.equal(executed?.plan.actions[0].state, 'Verified');
  assert.ok(executed?.results.every((executionResult) => executionResult.verification_state === 'Verified'));
  assert.ok(executed?.audits[0].runtime === 'solomon-governed-execution');

  const rolledBack = rollbackExecution({ tenantId, graphId: clearGraph!.execution_graph_id, reason: 'Validate reversible execution path.' });
  assert.equal(rolledBack?.plan.actions[0].state, 'RolledBack');
  assert.equal(rolledBack?.plan.rollback_plan.state, 'RolledBack');

  const events = listWorkspaceEvents(tenantId, result.session.session_id);
  assert.ok(events.some((event) => event.event_type === 'execution_started'));
  assert.ok(events.some((event) => event.event_type === 'execution_completed'));
  const snapshot = buildLiveWorkspaceSnapshot({ tenantId, sessionId: result.session.session_id, lastWorkspaceUpdate: result.workspace });
  assert.ok(snapshot.graph_updates.some((graphUpdate) => graphUpdate.graph_type === 'ExecutionGraph' && graphUpdate.node_count >= 1));

  console.log('execution runtime validation passed');
}
main().catch((error) => { console.error(error); process.exit(1); });
