#!/usr/bin/env tsx
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { mkdirSync, writeFileSync } from 'node:fs';
import type { RuntimeExecutionTrace, RuntimeSession } from '../../server/src/runtime_orchestrator/runtime-model.js';
import { initMetaGovernanceTestRuntime, bootstrapMetaGovernanceStorage } from '../meta-governance/setup.js';

async function main(): Promise<void> {
  initMetaGovernanceTestRuntime('solomon-control-plane-storage-governance-');
  await bootstrapMetaGovernanceStorage();
  const storageModule = await import('../../server/src/storage/db.js');
  const evidence = await import('../../server/src/storage/evidence-runtime.js');
  const evidenceEngine = await import('../../server/src/evidence_engine/evidence-engine.js');
  const twins = await import('../../server/src/digital_twin/digital-twin-runtime.js');
  const workspace = await import('../../server/src/live_workspace/workspace-stream.js');
  const execution = await import('../../server/src/execution/execution-runtime.js');
  const policy = await import('../../server/src/policy/policy-runtime.js');
  const orchestrator = await import('../../server/src/runtime_orchestrator/runtime-orchestrator.js');
  const storage = storageModule.getGovernanceStorage();

  evidence.initCommandRuntimeStorage();
  twins.initDigitalTwinStorage();
  workspace.initWorkspaceStreamStorage();
  execution.initExecutionRuntimeStorage();
  policy.initPolicyRuntimeStorage();
  orchestrator.initRuntimeOrchestratorStorage();
  evidence.initCommandRuntimeStorage();
  execution.initExecutionRuntimeStorage();
  policy.initPolicyRuntimeStorage();
  orchestrator.initRuntimeOrchestratorStorage();
  const initializationEvents = storage.read('controlPlaneProof.initializations', (database) => database.prepare(`
    SELECT operation, COUNT(*) AS count FROM governed_mutation_events
    WHERE operation IN ('evidenceRuntime.initialize', 'commandRuntime.initialize', 'executionRuntime.initialize', 'policyRuntime.initialize', 'runtimeOrchestrator.initialize')
    GROUP BY operation ORDER BY operation
  `).all()) as Array<{ operation: string; count: number }>;
  assert.deepEqual(initializationEvents.map((event) => [event.operation, Number(event.count)]), [
    ['commandRuntime.initialize', 1],
    ['evidenceRuntime.initialize', 1],
    ['executionRuntime.initialize', 1],
    ['policyRuntime.initialize', 1],
    ['runtimeOrchestrator.initialize', 1],
  ]);
  console.log('PASS CPSG-01 control-plane schemas initialize through governance exactly once per runtime instance');

  const evidenceTenant = 'control-plane-evidence';
  const secretEvidence = 'private-merchant-evidence-never-enters-governance-payload';
  const packet = evidenceEngine.createEvidencePacket({
    userQuestion: 'What is supported?',
    finalConclusion: 'The bounded source supports the conclusion.',
    evidence: [{ evidence_id: 'control-plane-evidence-record', source_type: 'test', source_title: 'Bounded source', source_uri_or_reference: 'test://control-plane', excerpt_or_summary: secretEvidence, relevance_score: 0.9, supports_or_conflicts: 'supports', freshness: 'current', reliability: 0.9, entity_links: [], timestamp: new Date().toISOString() }],
  });
  evidence.persistEvidencePacket({ tenantId: evidenceTenant, packet, conversationId: 'control-plane-conversation', sessionId: 'control-plane-session' });
  const packetAudit = storage.read('controlPlaneProof.packetAudit', (database) => database.prepare(`SELECT payloadJson FROM governed_mutation_events WHERE tenantId = ? AND operation = 'evidenceRuntime.persistPacket' ORDER BY sequence DESC LIMIT 1`).get(evidenceTenant)) as { payloadJson: string } | undefined;
  assert.ok(packetAudit);
  assert.equal(packetAudit.payloadJson.includes(secretEvidence), false);
  assert.equal(evidence.getEvidencePacketById(evidenceTenant, packet.conclusion_id)?.conclusion_id, packet.conclusion_id);
  assert.throws(() => evidence.persistEvidencePacket({ tenantId: 'control-plane-evidence-collision', packet: { ...packet, final_conclusion: 'must not replace tenant owner' } }), /TENANT_ENTITY_ID_COLLISION/);
  const retainedPacketOwner = storage.read('controlPlaneProof.retainedPacketOwner', (database) => database.prepare(`SELECT tenantId FROM evidence_packets WHERE id = ?`).get(packet.conclusion_id)) as { tenantId: string };
  assert.equal(retainedPacketOwner.tenantId, evidenceTenant);

  const evidenceRollbackTenant = 'control-plane-evidence-rollback';
  const rollbackPacket = evidenceEngine.createEvidencePacket({ userQuestion: 'Rollback?', finalConclusion: 'Must roll back.', evidence: [{ evidence_id: 'control-plane-rollback-record', source_type: 'test', source_title: 'Rollback source', source_uri_or_reference: 'test://rollback', excerpt_or_summary: 'force record failure', relevance_score: 0.8, supports_or_conflicts: 'supports', freshness: 'current', reliability: 0.8, entity_links: [], timestamp: new Date().toISOString() }] });
  storage.write('controlPlaneProof.installEvidenceRollbackTrigger', (database) => database.exec(`CREATE TRIGGER control_plane_evidence_rollback BEFORE INSERT ON evidence_records WHEN NEW.tenantId = '${evidenceRollbackTenant}' BEGIN SELECT RAISE(ABORT, 'forced evidence record failure'); END;`));
  try {
    assert.throws(() => evidence.persistEvidencePacket({ tenantId: evidenceRollbackTenant, packet: rollbackPacket }), /FAIL_CLOSED: Governed mutation "evidenceRuntime\.persistPacket" failed/);
  } finally {
    storage.write('controlPlaneProof.removeEvidenceRollbackTrigger', (database) => database.exec('DROP TRIGGER IF EXISTS control_plane_evidence_rollback'));
  }
  const evidenceRollbackRows = storage.read('controlPlaneProof.evidenceRollbackRows', (database) => ({
    packets: Number((database.prepare('SELECT COUNT(*) AS count FROM evidence_packets WHERE tenantId = ?').get(evidenceRollbackTenant) as { count: number }).count),
    records: Number((database.prepare('SELECT COUNT(*) AS count FROM evidence_records WHERE tenantId = ?').get(evidenceRollbackTenant) as { count: number }).count),
    receipts: Number((database.prepare("SELECT COUNT(*) AS count FROM governed_mutation_events WHERE tenantId = ? AND operation = 'evidenceRuntime.persistPacket'").get(evidenceRollbackTenant) as { count: number }).count),
  }));
  assert.deepEqual(evidenceRollbackRows, { packets: 0, records: 0, receipts: 0 });
  console.log('PASS CPSG-02 evidence packets reject tenant-ID takeover and atomically roll back parent, records, and receipt');

  const policyTenant = 'control-plane-policy';
  policy.createDefaultPolicies(policyTenant);
  policy.assignRole({ tenantId: policyTenant, userId: 'operator', role: 'Operator' });
  const privateOperationName = 'merchant-private-operation-name';
  const allowedEvaluation = policy.evaluatePolicy({ tenantId: policyTenant, userId: 'operator', connectorId: 'filesystem', operation: privateOperationName, requestedPermissions: ['Read'], verificationState: 'Verified', attributes: { rollback_available: true } });
  assert.equal(policy.listPolicyEvaluations(policyTenant).some((item) => item.evaluation_id === allowedEvaluation.evaluation_id), true);
  assert.equal(policy.listPolicyAudits(policyTenant).some((item) => item.evaluation_id === allowedEvaluation.evaluation_id), true);
  const policyReceipt = storage.read('controlPlaneProof.policyReceipt', (database) => database.prepare(`SELECT payloadJson FROM governed_mutation_events WHERE tenantId = ? AND operation = 'policyRuntime.persistEvaluation' ORDER BY sequence DESC LIMIT 1`).get(policyTenant)) as { payloadJson: string } | undefined;
  assert.ok(policyReceipt);
  assert.equal(policyReceipt.payloadJson.includes(privateOperationName), false);
  const policyRollbackTenant = 'control-plane-policy-rollback';
  policy.createDefaultPolicies(policyRollbackTenant);
  policy.assignRole({ tenantId: policyRollbackTenant, userId: 'operator', role: 'Operator' });
  let rolledBackPolicyEvents = 0;
  const unsubscribePolicy = workspace.subscribeWorkspaceEvents(policyRollbackTenant, 'policy-runtime', () => { rolledBackPolicyEvents += 1; });
  storage.write('controlPlaneProof.installPolicyRollbackTrigger', (database) => database.exec(`CREATE TRIGGER control_plane_policy_rollback BEFORE INSERT ON policy_audits WHEN NEW.tenantId = '${policyRollbackTenant}' BEGIN SELECT RAISE(ABORT, 'forced policy audit failure'); END;`));
  try {
    assert.throws(() => policy.evaluatePolicy({ tenantId: policyRollbackTenant, userId: 'operator', connectorId: 'filesystem', operation: 'bounded_read', requestedPermissions: ['Read'], verificationState: 'Verified' }), /FAIL_CLOSED: Governed mutation "policyRuntime\.persistEvaluation" failed/);
  } finally {
    unsubscribePolicy();
    storage.write('controlPlaneProof.removePolicyRollbackTrigger', (database) => database.exec('DROP TRIGGER IF EXISTS control_plane_policy_rollback'));
  }
  const policyRollbackRows = storage.read('controlPlaneProof.policyRollbackRows', (database) => ({
    evaluations: Number((database.prepare('SELECT COUNT(*) AS count FROM policy_evaluations WHERE tenantId = ?').get(policyRollbackTenant) as { count: number }).count),
    audits: Number((database.prepare('SELECT COUNT(*) AS count FROM policy_audits WHERE tenantId = ?').get(policyRollbackTenant) as { count: number }).count),
    receipts: Number((database.prepare("SELECT COUNT(*) AS count FROM governed_mutation_events WHERE tenantId = ? AND operation = 'policyRuntime.persistEvaluation'").get(policyRollbackTenant) as { count: number }).count),
  }));
  assert.deepEqual(policyRollbackRows, { evaluations: 0, audits: 0, receipts: 0 });
  assert.equal(rolledBackPolicyEvents, 0);
  console.log('PASS CPSG-03 policy evaluation and audit are atomic, and failed persistence emits no workspace decision');

  const executionTenant = 'control-plane-execution';
  const executionTwin = twins.createDigitalTwinObject({ tenantId: executionTenant, objectType: 'document', displayName: 'Execution target', sourceType: 'test', sourceReference: 'test://execution-target', content: 'A bounded execution target.' });
  twins.persistDigitalTwinObject(executionTwin);
  const executionPacket = evidenceEngine.createEvidencePacket({ userQuestion: 'Execute?', finalConclusion: 'Execute only after approval.', actions: ['Execute bounded verification'], evidence: [{ evidence_id: 'control-plane-execution-evidence', source_type: 'test', source_title: 'Execution evidence', source_uri_or_reference: 'test://execution-evidence', excerpt_or_summary: 'Execution is bounded.', relevance_score: 0.9, supports_or_conflicts: 'supports', freshness: 'current', reliability: 0.9, entity_links: [], timestamp: new Date().toISOString(), twin_id: executionTwin.twin_id, anchor_id: executionTwin.evidence_anchors[0]?.anchor_id }] });
  const executionGraph = execution.createExecutionGraph({ tenantId: executionTenant, sessionId: 'control-plane-execution-session', requestText: 'Execute the bounded verification', packet: executionPacket });
  assert.ok(executionGraph);
  execution.approveExecution({
    tenantId: executionTenant,
    graphId: executionGraph.execution_graph_id,
    approvedBy: 'control-plane-approver',
    approved: true,
    identity: { approverId: 'control-plane-approver', authMethod: 'ROOT_LOCAL' },
  });
  const persistReceiptsBefore = storage.read('controlPlaneProof.executionReceiptsBefore', (database) => Number((database.prepare("SELECT COUNT(*) AS count FROM governed_mutation_events WHERE tenantId = ? AND operation = 'executionRuntime.persistGraph'").get(executionTenant) as { count: number }).count));
  assert.equal(twins.getDigitalTwinObject(executionTenant, executionTwin.twin_id)?.metadata.execution_state, 'Approved');
  storage.write('controlPlaneProof.installExecutionRollbackTrigger', (database) => database.exec(`CREATE TRIGGER control_plane_execution_rollback BEFORE INSERT ON execution_audits WHEN NEW.tenantId = '${executionTenant}' BEGIN SELECT RAISE(ABORT, 'forced execution audit failure'); END;`));
  try {
    assert.throws(() => execution.executeApprovedPlan({ tenantId: executionTenant, graphId: executionGraph.execution_graph_id, executedBy: 'bounded-runtime' }), /FAIL_CLOSED: Governed mutation "executionRuntime\.persistGraph" failed/);
  } finally {
    storage.write('controlPlaneProof.removeExecutionRollbackTrigger', (database) => database.exec('DROP TRIGGER IF EXISTS control_plane_execution_rollback'));
  }
  const persistReceiptsAfter = storage.read('controlPlaneProof.executionReceiptsAfter', (database) => Number((database.prepare("SELECT COUNT(*) AS count FROM governed_mutation_events WHERE tenantId = ? AND operation = 'executionRuntime.persistGraph'").get(executionTenant) as { count: number }).count));
  assert.equal(persistReceiptsAfter, persistReceiptsBefore);
  assert.equal(execution.getExecutionGraph(executionTenant, executionGraph.execution_graph_id)?.plan.actions[0].state, 'Approved');
  assert.equal(twins.getDigitalTwinObject(executionTenant, executionTwin.twin_id)?.metadata.execution_state, 'Approved');
  assert.equal(storage.read('controlPlaneProof.executionAudits', (database) => Number((database.prepare('SELECT COUNT(*) AS count FROM execution_audits WHERE tenantId = ?').get(executionTenant) as { count: number }).count)), 0);
  assert.throws(() => execution.persistExecutionGraph({ ...executionGraph, tenant_id: 'control-plane-execution-collision' }), /TENANT_ENTITY_ID_COLLISION/);
  assert.equal(execution.getExecutionGraph(executionTenant, executionGraph.execution_graph_id)?.tenant_id, executionTenant);
  console.log('PASS CPSG-04 execution graph, audit, governance receipt, and twin overlay roll back as one tenant-owned transaction');

  const checkpointTenant = 'control-plane-checkpoint';
  const checkpointSession: RuntimeSession = { session_id: 'control-plane-checkpoint-session', tenant_id: checkpointTenant, user_id: 'operator', conversation_id: 'control-plane-checkpoint-conversation', current_stage: 'request_completed', created_at: new Date().toISOString(), updated_at: new Date().toISOString() };
  const checkpointTrace: RuntimeExecutionTrace = { trace_id: 'control-plane-checkpoint-trace', session_id: checkpointSession.session_id, request: { tenantId: checkpointTenant, userId: 'operator', input: 'private runtime input excluded from receipt', inputMode: 'chat', sessionId: checkpointSession.session_id }, events: [{ event_id: 'control-plane-checkpoint-event', session_id: checkpointSession.session_id, stage: 'request_completed', message: 'Completed.', timestamp: new Date().toISOString() }], workspace_updates: [], narration_segments: [], digital_twin_ids: [], anchor_ids: [], created_at: new Date().toISOString(), updated_at: new Date().toISOString() };
  orchestrator.persistRuntimeCheckpoint(checkpointSession, checkpointTrace);
  const checkpointAudit = storage.read('controlPlaneProof.checkpointAudit', (database) => database.prepare(`SELECT payloadJson FROM governed_mutation_events WHERE tenantId = ? AND operation = 'runtimeOrchestrator.persistCheckpoint' ORDER BY sequence DESC LIMIT 1`).get(checkpointTenant)) as { payloadJson: string } | undefined;
  assert.ok(checkpointAudit);
  assert.equal(checkpointAudit.payloadJson.includes(checkpointTrace.request.input), false);
  assert.throws(() => orchestrator.persistRuntimeTrace('control-plane-trace-authority-mismatch', checkpointTrace), /Runtime trace authority does not match its tenant or session/);
  const collisionTrace: RuntimeExecutionTrace = { ...checkpointTrace, trace_id: 'control-plane-checkpoint-collision-trace', request: { ...checkpointTrace.request, tenantId: 'control-plane-checkpoint-collision' }, events: [] };
  assert.throws(() => orchestrator.persistRuntimeCheckpoint({ ...checkpointSession, tenant_id: 'control-plane-checkpoint-collision' }, collisionTrace), /TENANT_ENTITY_ID_COLLISION/);
  assert.equal(orchestrator.getRuntimeSession(checkpointTenant, checkpointSession.session_id)?.tenant_id, checkpointTenant);

  const checkpointRollbackTenant = 'control-plane-checkpoint-rollback';
  const rollbackSession: RuntimeSession = { ...checkpointSession, session_id: 'control-plane-checkpoint-rollback-session', tenant_id: checkpointRollbackTenant };
  const rollbackTrace: RuntimeExecutionTrace = { ...checkpointTrace, trace_id: 'control-plane-checkpoint-rollback-trace', session_id: rollbackSession.session_id, request: { ...checkpointTrace.request, tenantId: checkpointRollbackTenant, sessionId: rollbackSession.session_id }, events: [{ ...checkpointTrace.events[0], event_id: 'control-plane-checkpoint-rollback-event', session_id: rollbackSession.session_id }] };
  storage.write('controlPlaneProof.installCheckpointRollbackTrigger', (database) => database.exec(`CREATE TRIGGER control_plane_checkpoint_rollback BEFORE INSERT ON runtime_events WHEN NEW.tenantId = '${checkpointRollbackTenant}' BEGIN SELECT RAISE(ABORT, 'forced runtime event failure'); END;`));
  try {
    assert.throws(() => orchestrator.persistRuntimeCheckpoint(rollbackSession, rollbackTrace), /FAIL_CLOSED: Governed mutation "runtimeOrchestrator\.persistCheckpoint" failed/);
  } finally {
    storage.write('controlPlaneProof.removeCheckpointRollbackTrigger', (database) => database.exec('DROP TRIGGER IF EXISTS control_plane_checkpoint_rollback'));
  }
  const checkpointRollbackRows = storage.read('controlPlaneProof.checkpointRollbackRows', (database) => ({
    sessions: Number((database.prepare('SELECT COUNT(*) AS count FROM runtime_sessions WHERE tenantId = ?').get(checkpointRollbackTenant) as { count: number }).count),
    events: Number((database.prepare('SELECT COUNT(*) AS count FROM runtime_events WHERE tenantId = ?').get(checkpointRollbackTenant) as { count: number }).count),
    traces: Number((database.prepare('SELECT COUNT(*) AS count FROM runtime_execution_traces WHERE tenantId = ?').get(checkpointRollbackTenant) as { count: number }).count),
    receipts: Number((database.prepare("SELECT COUNT(*) AS count FROM governed_mutation_events WHERE tenantId = ? AND operation = 'runtimeOrchestrator.persistCheckpoint'").get(checkpointRollbackTenant) as { count: number }).count),
  }));
  assert.deepEqual(checkpointRollbackRows, { sessions: 0, events: 0, traces: 0, receipts: 0 });
  console.log('PASS CPSG-05 runtime session and trace checkpoint reject tenant takeover and roll back together without raw-input receipts');

  for (const tenantId of [evidenceTenant, policyTenant, executionTenant, checkpointTenant]) assert.equal(storageModule.verifyAuditChain(tenantId).valid, true);
  const scan = spawnSync(process.execPath, ['scripts/solomon-storage-governance-scan.mjs'], { cwd: process.cwd(), encoding: 'utf8' });
  assert.equal(scan.status, 0, scan.stderr);
  const scanReport = JSON.parse(scan.stdout) as { unauthorizedDirectMutationFiles: string[] };
  const controlPlaneSlice = ['server/src/execution/execution-runtime.ts', 'server/src/policy/policy-runtime.ts', 'server/src/runtime_orchestrator/runtime-orchestrator.ts', 'server/src/storage/evidence-runtime.ts'];
  assert.equal(controlPlaneSlice.some((file) => scanReport.unauthorizedDirectMutationFiles.includes(file)), false);
  assert.ok(scanReport.unauthorizedDirectMutationFiles.length <= 9);
  console.log(`PASS CPSG-06 control-plane storage slice has zero unauthorized mutation paths and total storage debt is reduced to ${scanReport.unauthorizedDirectMutationFiles.length}`);

  const proofPath = join(process.cwd(), '.test-runtime', 'proofs', 'control-plane-storage-governance-proof.json');
  mkdirSync(dirname(proofPath), { recursive: true });
  writeFileSync(proofPath, `${JSON.stringify({ status: 'CONTROL_PLANE_STORAGE_GOVERNANCE_PASS', passed: 6, controlPlaneSliceUnauthorizedMutationFiles: [], remainingUnauthorizedDirectMutationFiles: scanReport.unauthorizedDirectMutationFiles, remainingUnauthorizedDirectMutationFileCount: scanReport.unauthorizedDirectMutationFiles.length, crossTenantIdTakeoverRejected: true, evidencePacketAtomicRollbackVerified: true, policyEvaluationAuditAtomicRollbackVerified: true, executionTwinOverlayAtomicRollbackVerified: true, runtimeCheckpointAtomicRollbackVerified: true }, null, 2)}\n`, 'utf8');
  console.log(JSON.stringify({ status: 'CONTROL_PLANE_STORAGE_GOVERNANCE_PASS', passed: 6, remaining: scanReport.unauthorizedDirectMutationFiles.length }));
}

main().catch((error) => { console.error(error); process.exit(1); });
