import assert from 'node:assert/strict';
import { initDb } from '../../server/src/storage/db.js';
import { initCommandRuntimeStorage, getEvidencePacketById } from '../../server/src/storage/evidence-runtime.js';
import { initDigitalTwinStorage, getDigitalTwinObject } from '../../server/src/digital_twin/digital-twin-runtime.js';
import { initWorkspaceStreamStorage, listWorkspaceEvents } from '../../server/src/live_workspace/workspace-stream.js';
import { executeRuntimeRequest } from '../../server/src/runtime_orchestrator/runtime-orchestrator.js';

async function main(): Promise<void> {
  const tenantId = 'primary';
  const sessionId = 'active-evidence-smoke';
  initDb(); initCommandRuntimeStorage(); initDigitalTwinStorage(); initWorkspaceStreamStorage();
  const result = await executeRuntimeRequest({ tenantId, userId: 'operator', inputMode: 'chat', sessionId, input: 'Assess Twin Cafe launch risk and identify what evidence is still missing before any follow-up.', sources: [
    { source_id: 'contract_missing', source_type: 'document', source_reference: 'fixture://contract-missing', display_name: 'Current contract', retrieval_status: 'failed', failure_reason: 'fixture unavailable' },
    { source_id: 'meeting_notes', source_type: 'document', source_reference: 'fixture://meeting-notes', display_name: 'Twin Cafe meeting notes', content: 'Twin Cafe launch is waiting on approval. Capacity owner is missing. Need invoice confirmation.' }
  ] });
  const packet = result.evidencePacket;
  assert.ok(typeof packet.uncertainty_score === 'number' && packet.uncertainty_score > 0);
  assert.ok(packet.confidence_interval && packet.confidence_interval.upper >= packet.confidence_interval.lower);
  assert.ok(typeof packet.knowledge_completeness === 'number');
  assert.ok(typeof packet.verification_completeness === 'number');
  assert.ok((packet.evidence_gaps ?? []).length >= 1);
  assert.ok((packet.information_gain_candidates ?? []).length >= 1);
  assert.ok(packet.retrieval_plan && packet.retrieval_plan.ordered_actions.length >= 1);
  assert.ok(packet.retrieval_plan?.stop_criteria.includes('remaining gain below threshold'));
  assert.ok((packet.twin_evidence_contributions ?? []).length >= 1);
  assert.ok(packet.executive_uncertainty_summary?.recommended_next_retrieval);
  const persisted = getEvidencePacketById(tenantId, packet.conclusion_id);
  assert.ok(persisted?.uncertainty_score === packet.uncertainty_score);
  const contribution = packet.twin_evidence_contributions?.[0];
  if (contribution) assert.ok(getDigitalTwinObject(tenantId, contribution.twin_id)?.metadata.active_evidence_acquisition);
  assert.ok(listWorkspaceEvents(tenantId, sessionId).some((event) => event.runtime_stage === 'active_evidence_acquisition_planned'));
  console.log('active evidence acquisition validation passed');
}
main().catch((error) => { console.error(error); process.exit(1); });
