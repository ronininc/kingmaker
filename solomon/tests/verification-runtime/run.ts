import assert from 'node:assert/strict';
import { initDb } from '../../server/src/storage/db.js';
import { initCommandRuntimeStorage, getEvidencePacketById } from '../../server/src/storage/evidence-runtime.js';
import { initDigitalTwinStorage, getDigitalTwinObject, renderDigitalTwinSnapshot } from '../../server/src/digital_twin/digital-twin-runtime.js';
import { initRealityGraphStorage } from '../../server/src/reality_engine/reality-construction-engine.js';
import { initRuntimeOrchestratorStorage, executeRuntimeRequest } from '../../server/src/runtime_orchestrator/runtime-orchestrator.js';
import { getVerificationGraph, getVerificationGraphForRealityGraph, initVerificationRuntimeStorage, narrationPrefixForState } from '../../server/src/verification/verification-runtime.js';
import { renderEvidenceDashboardState } from '../../server/src/evidence_dashboard/evidence-dashboard.js';

async function main(): Promise<void> {
  const tenantId = 'primary';
  initDb(); initCommandRuntimeStorage(); initDigitalTwinStorage(); initRealityGraphStorage(); initVerificationRuntimeStorage(); initRuntimeOrchestratorStorage();
  const result = await executeRuntimeRequest({
    tenantId,
    userId: 'operator',
    inputMode: 'voice',
    input: 'Verify Twin Cafe revenue opportunity and capacity risk before action.',
    sources: [
      { source_id: 'a', source_type: 'crm_record', source_reference: 'crm:a', display_name: 'CRM A', content: 'Twin Cafe has a $900 revenue opportunity. Owner capacity ready.' },
      { source_id: 'b', source_type: 'document', source_reference: 'doc:b', display_name: 'Doc B', content: 'Twin Cafe has a $900 revenue opportunity. Owner capacity ready.' },
      { source_id: 'c', source_type: 'note', source_reference: 'note:c', display_name: 'Risk note', content: 'Risk: owner capacity is blocked this week. Missing information needed: install schedule.' },
    ],
  });
  assert.ok(result.verificationGraph.verification_graph_id);
  assert.equal(result.verificationGraph.nodes.length, result.realityGraph.observations.length);
  assert.ok(result.verificationGraph.nodes.every((node) => node.primary_state));
  assert.ok(result.verificationGraph.edges.some((edge) => edge.edge_type === 'confirmed_by' || edge.edge_type === 'contradicts'));
  assert.ok(result.verificationGraph.failures.length >= 1);
  assert.ok(getVerificationGraph(tenantId, result.verificationGraph.verification_graph_id));
  assert.equal(getVerificationGraphForRealityGraph(tenantId, result.realityGraph.graph_id)?.verification_graph_id, result.verificationGraph.verification_graph_id);
  assert.equal(result.evidencePacket.verification_graph_id, result.verificationGraph.verification_graph_id);
  assert.ok(typeof result.evidencePacket.verification_confidence === 'number');
  assert.equal(result.evidencePacket.confidence_score, result.evidencePacket.verification_confidence);
  assert.ok((result.evidencePacket.verified_claims ?? []).length + (result.evidencePacket.hypotheses ?? []).length + (result.evidencePacket.contradicted_claims ?? []).length >= 1);
  assert.ok((result.evidencePacket.verification_failures ?? []).length >= 1);
  const packet = getEvidencePacketById(tenantId, result.evidencePacket.conclusion_id);
  assert.equal(packet?.verification_graph_id, result.verificationGraph.verification_graph_id);
  const dashboard = renderEvidenceDashboardState(result.evidencePacket);
  assert.ok(dashboard.lanes.some((lane) => lane.id === 'verification'));
  const firstNode = result.verificationGraph.nodes[0]!;
  const twin = getDigitalTwinObject(tenantId, firstNode.twin_id);
  assert.ok(twin?.metadata.verification_state);
  assert.ok(Array.isArray(twin?.metadata.verification_history));
  assert.ok(renderDigitalTwinSnapshot(tenantId, firstNode.twin_id, firstNode.anchor_id)?.surrogate_html.includes(firstNode.primary_state));
  assert.match(result.narrationSegments[0]?.text ?? '', /I verified|I observed|This is contradicted|I could not verify|This remains a hypothesis|I calculated/);
  assert.equal(narrationPrefixForState('Contradicted'), 'This is contradicted by');
  console.log('operational verification runtime validation passed');
}
main().catch((error) => { console.error(error); process.exit(1); });
