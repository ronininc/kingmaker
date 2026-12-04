import assert from 'node:assert/strict';
import { initDb } from '../../server/src/storage/db.js';
import { initCommandRuntimeStorage } from '../../server/src/storage/evidence-runtime.js';
import { initDigitalTwinStorage } from '../../server/src/digital_twin/digital-twin-runtime.js';
import { initRealityGraphStorage } from '../../server/src/reality_engine/reality-construction-engine.js';
import { initVerificationRuntimeStorage } from '../../server/src/verification/verification-runtime.js';
import { initWorkspaceStreamStorage } from '../../server/src/live_workspace/workspace-stream.js';
import { initExecutionRuntimeStorage } from '../../server/src/execution/execution-runtime.js';
import { initConnectorRuntimeStorage, installReferenceConnectors, executeConnectorOperation } from '../../server/src/connectors/connector-runtime.js';
import { initPolicyRuntimeStorage, assignRole } from '../../server/src/policy/policy-runtime.js';
import { executeRuntimeRequest, initRuntimeOrchestratorStorage } from '../../server/src/runtime_orchestrator/runtime-orchestrator.js';

async function main(): Promise<void> {
  const tenantId = 'primary';
  initDb(); initCommandRuntimeStorage(); initDigitalTwinStorage(); initRealityGraphStorage(); initVerificationRuntimeStorage(); initWorkspaceStreamStorage(); initExecutionRuntimeStorage(); initConnectorRuntimeStorage(); installReferenceConnectors(); initPolicyRuntimeStorage(); initRuntimeOrchestratorStorage();
  assignRole({ tenantId, userId: 'operator', role: 'Operator' });

  const voice = await executeRuntimeRequest({ tenantId, userId: 'operator', inputMode: 'voice', sessionId: 'route-hardening-voice', input: 'Voice request: repair the Twin Cafe workflow and narrate the evidence.', sources: [{ source_id: 'note', source_type: 'note', source_reference: 'launch:voice', display_name: 'Voice source', content: 'Risk: workflow is broken. Missing information needed: owner calendar.' }] });
  assert.ok(voice.trace.events.some((event) => event.stage === 'reality_construction_started'));
  assert.ok(voice.trace.events.some((event) => event.stage === 'evidence_packet_created'));
  assert.ok(voice.verificationGraph.verification_graph_id);
  assert.ok(voice.evidencePacket.reality_graph_id);

  const chat = await executeRuntimeRequest({ tenantId, userId: 'operator', inputMode: 'chat', sessionId: 'route-hardening-chat', input: 'Chat fallback: what evidence supports Twin Cafe follow up?', sources: [{ source_id: 'crm', source_type: 'crm_record', source_reference: 'launch:chat', display_name: 'Chat source', content: 'Twin Cafe has a follow-up revenue opportunity.' }] });
  assert.ok(chat.trace.events.some((event) => event.stage === 'reality_construction_started'));
  assert.ok(chat.trace.events.some((event) => event.stage === 'evidence_packet_created'));
  assert.ok(chat.verificationGraph.verification_graph_id);

  const blocked = await executeConnectorOperation({ tenantId, userId: 'viewer', connectorId: 'filesystem', operationId: 'filesystem_execute', approvalState: 'approved', sessionId: 'route-hardening-policy', verificationState: 'Verified', capacityDecision: 'proceed' });
  assert.equal(blocked.result.status, 'blocked');
  assert.equal(blocked.policy.decision, 'Deny');

  console.log('launch route hardening validation passed');
}
main().catch((error) => { console.error(error); process.exit(1); });
