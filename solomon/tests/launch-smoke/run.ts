import assert from 'node:assert/strict';
import { initDb } from '../../server/src/storage/db.js';
import { initCommandRuntimeStorage, getEvidencePacketById, listOperationalObjects, persistOperationalObjects } from '../../server/src/storage/evidence-runtime.js';
import { initDigitalTwinStorage } from '../../server/src/digital_twin/digital-twin-runtime.js';
import { initRealityGraphStorage } from '../../server/src/reality_engine/reality-construction-engine.js';
import { initVerificationRuntimeStorage } from '../../server/src/verification/verification-runtime.js';
import { buildLiveWorkspaceSnapshot, initWorkspaceStreamStorage } from '../../server/src/live_workspace/workspace-stream.js';
import { initExecutionRuntimeStorage } from '../../server/src/execution/execution-runtime.js';
import { initConnectorRuntimeStorage, installReferenceConnectors, executeConnectorOperation, listConnectorAudits } from '../../server/src/connectors/connector-runtime.js';
import { initPolicyRuntimeStorage, assignRole, listPolicyAudits, listPolicyEvaluations } from '../../server/src/policy/policy-runtime.js';
import { executeRuntimeRequest, initRuntimeOrchestratorStorage } from '../../server/src/runtime_orchestrator/runtime-orchestrator.js';
import { buildExecutiveOperationsBriefFromStorage } from '../../server/src/executive_brief/executive-brief.js';

async function main(): Promise<void> {
  const tenantId = 'primary';
  initDb(); initCommandRuntimeStorage(); initDigitalTwinStorage(); initRealityGraphStorage(); initVerificationRuntimeStorage(); initWorkspaceStreamStorage(); initExecutionRuntimeStorage(); initConnectorRuntimeStorage(); installReferenceConnectors(); initPolicyRuntimeStorage(); initRuntimeOrchestratorStorage();
  assignRole({ tenantId, userId: 'operator', role: 'Operator' });
  persistOperationalObjects(tenantId, [{ entity_id: 'launch_merchant_twin_cafe', entity_type: 'Merchant', display_name: 'Twin Cafe', source_reference: 'launch-smoke:seed', related_entities: [], last_updated: new Date().toISOString(), operational_status: 'active', confidence: 0.9, notes: 'Launch smoke merchant with follow-up revenue opportunity and blocked owner calendar.', retrieval_keywords: ['twin', 'cafe', 'follow-up', 'revenue'] }]);
  assert.ok(listOperationalObjects(tenantId, { limit: 10 }).some((object) => object.entity_id === 'launch_merchant_twin_cafe'));

  const voice = await executeRuntimeRequest({ tenantId, userId: 'operator', inputMode: 'voice', sessionId: 'launch-smoke-voice', input: 'Voice launch smoke: repair and execute Twin Cafe follow-up workflow after verification, policy, and capacity checks.', sources: [{ source_id: 'merchant', source_type: 'crm_record', source_reference: 'launch-smoke:voice', display_name: 'Twin Cafe CRM', content: 'Twin Cafe has revenue opportunity. Risk: owner calendar is blocked. Missing information needed: confirmed owner availability.' }, { source_id: 'failed', source_type: 'web_article', source_reference: 'https://launch.invalid/source', display_name: 'Unavailable launch source', retrieval_status: 'failed', failure_reason: 'simulated launch retrieval failure', fallback_sources: [{ source_id: 'fallback', source_type: 'note', source_reference: 'launch-smoke:fallback', display_name: 'Fallback note', content: 'Fallback observation confirms launch retrieval failure is visible.' }] }] });
  const chat = await executeRuntimeRequest({ tenantId, userId: 'operator', inputMode: 'chat', sessionId: 'launch-smoke-chat', input: 'Chat launch smoke: summarize Twin Cafe evidence and missing information.', sources: [{ source_id: 'chat', source_type: 'note', source_reference: 'launch-smoke:chat', display_name: 'Chat note', content: 'Twin Cafe follow-up remains a revenue opportunity.' }] });

  for (const result of [voice, chat]) {
    assert.ok(result.realityGraph.graph_id);
    assert.ok(result.verificationGraph.verification_graph_id);
    assert.ok(result.evidencePacket.reality_graph_id);
    assert.ok(result.evidencePacket.verification_graph_id);
    assert.ok(result.evidencePacket.related_digital_twins.length >= 1);
    assert.ok(result.evidencePacket.highlighted_anchors.length >= 1);
    assert.ok(getEvidencePacketById(tenantId, result.evidencePacket.conclusion_id));
  }
  assert.ok(voice.capacityDecision, 'action recommendation must pass CapacityGate');
  assert.ok(voice.repairItem, 'repair-style request must create repair item');
  assert.ok(voice.executionGraph, 'action-style request must create ExecutionGraph');
  assert.ok(voice.evidencePacket.retrieval_failures?.includes('https://launch.invalid/source'), 'failed retrieval must remain visible');

  const denied = await executeConnectorOperation({ tenantId, userId: 'viewer', connectorId: 'filesystem', operationId: 'filesystem_execute', approvalState: 'approved', executionGraphId: voice.executionGraph!.execution_graph_id, sessionId: 'launch-smoke-voice', verificationState: 'Verified', capacityDecision: 'proceed' });
  assert.equal(denied.result.status, 'blocked');
  assert.equal(denied.policy.decision, 'Deny');

  const approved = await executeConnectorOperation({ tenantId, userId: 'operator', connectorId: 'filesystem', operationId: 'filesystem_execute', approvalState: 'approved', executionGraphId: voice.executionGraph!.execution_graph_id, sessionId: 'launch-smoke-voice', verificationState: 'Verified', capacityDecision: 'proceed', parameters: { rollback_available: true, customer_impact: true } });
  // The policy allow is what this smoke covers. `filesystem` is a reference connector
  // with no execute implementation, so the operation itself performs no work — it must
  // not report 'ok', which would read as a completed governed action.
  assert.equal(approved.policy.decision, 'AllowWithRestrictions');
  assert.equal(approved.result.status, 'demo_no_transport');
  assert.equal(approved.result.performed_work, false);

  const snapshot = buildLiveWorkspaceSnapshot({ tenantId, sessionId: 'launch-smoke-voice', lastWorkspaceUpdate: voice.workspace });
  assert.ok(snapshot.events.length >= 1);
  assert.ok(snapshot.graph_updates.some((graph) => graph.graph_type === 'ExecutionGraph'));
  const brief = buildExecutiveOperationsBriefFromStorage(tenantId);
  assert.ok(brief.evidence_packets.length >= 1);
  assert.ok(listPolicyEvaluations(tenantId).length >= 2);
  assert.ok(listPolicyAudits(tenantId).length >= 2);
  assert.ok(listConnectorAudits(tenantId).length >= 2);
  console.log('launch smoke validation passed');
}
main().catch((error) => { console.error(error); process.exit(1); });
