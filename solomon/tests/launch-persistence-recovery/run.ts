import assert from 'node:assert/strict';
import { initDb } from '../../server/src/storage/db.js';
import { initCommandRuntimeStorage, getEvidencePacketById } from '../../server/src/storage/evidence-runtime.js';
import { initDigitalTwinStorage, getDigitalTwinObject } from '../../server/src/digital_twin/digital-twin-runtime.js';
import { initRealityGraphStorage, getRealityGraph } from '../../server/src/reality_engine/reality-construction-engine.js';
import { initVerificationRuntimeStorage, getVerificationGraph } from '../../server/src/verification/verification-runtime.js';
import { initWorkspaceStreamStorage, buildLiveWorkspaceSnapshot } from '../../server/src/live_workspace/workspace-stream.js';
import { initExecutionRuntimeStorage, getExecutionGraph } from '../../server/src/execution/execution-runtime.js';
import { initConnectorRuntimeStorage, installReferenceConnectors, executeConnectorOperation, listConnectorAudits } from '../../server/src/connectors/connector-runtime.js';
import { initPolicyRuntimeStorage, assignRole, listPolicyAudits } from '../../server/src/policy/policy-runtime.js';
import { executeRuntimeRequest, getRuntimeSession, initRuntimeOrchestratorStorage } from '../../server/src/runtime_orchestrator/runtime-orchestrator.js';

async function main(): Promise<void> {
  const tenantId = 'primary';
  const sessionId = 'launch-persistence-recovery';
  initDb(); initCommandRuntimeStorage(); initDigitalTwinStorage(); initRealityGraphStorage(); initVerificationRuntimeStorage(); initWorkspaceStreamStorage(); initExecutionRuntimeStorage(); initConnectorRuntimeStorage(); installReferenceConnectors(); initPolicyRuntimeStorage(); initRuntimeOrchestratorStorage(); assignRole({ tenantId, userId: 'operator', role: 'Operator' });
  const result = await executeRuntimeRequest({ tenantId, userId: 'operator', inputMode: 'voice', sessionId, input: 'Repair and execute Twin Cafe launch follow-up after verification and capacity checks.', sources: [{ source_id: 'crm', source_type: 'crm_record', source_reference: 'launch:persistence', display_name: 'Launch persistence source', content: 'Twin Cafe follow-up has revenue opportunity. Risk: owner capacity is blocked. Missing information needed: owner calendar.' }] });
  assert.ok(result.executionGraph);
  await executeConnectorOperation({ tenantId, userId: 'operator', connectorId: 'filesystem', operationId: 'filesystem_execute', executionGraphId: result.executionGraph!.execution_graph_id, approvalState: 'approved', verificationState: 'Verified', capacityDecision: 'proceed', sessionId, parameters: { rollback_available: true, customer_impact: true } });

  initCommandRuntimeStorage(); initDigitalTwinStorage(); initRealityGraphStorage(); initVerificationRuntimeStorage(); initWorkspaceStreamStorage(); initExecutionRuntimeStorage(); initConnectorRuntimeStorage(); initPolicyRuntimeStorage(); initRuntimeOrchestratorStorage();
  assert.equal(getRuntimeSession(tenantId, sessionId)?.session_id, sessionId);
  assert.ok(getEvidencePacketById(tenantId, result.evidencePacket.conclusion_id));
  assert.ok(getRealityGraph(tenantId, result.realityGraph.graph_id));
  assert.ok(getVerificationGraph(tenantId, result.verificationGraph.verification_graph_id));
  assert.ok(getDigitalTwinObject(tenantId, result.realityGraph.related_twin_ids[0]));
  assert.ok(getExecutionGraph(tenantId, result.executionGraph!.execution_graph_id));
  assert.ok(listConnectorAudits(tenantId).length >= 1);
  assert.ok(listPolicyAudits(tenantId).length >= 1);
  const snapshot = buildLiveWorkspaceSnapshot({ tenantId, sessionId, lastWorkspaceUpdate: result.workspace });
  assert.ok(snapshot.events.length >= 1);
  assert.ok(snapshot.graph_updates.some((graph) => graph.graph_type === 'RealityGraph'));
  console.log('launch persistence recovery validation passed');
}
main().catch((error) => { console.error(error); process.exit(1); });
