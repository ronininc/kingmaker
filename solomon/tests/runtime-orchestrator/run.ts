import assert from 'node:assert/strict';
import { initDb } from '../../server/src/storage/db.js';
import { initCommandRuntimeStorage, getEvidencePacketById } from '../../server/src/storage/evidence-runtime.js';
import { initDigitalTwinStorage } from '../../server/src/digital_twin/digital-twin-runtime.js';
import { getRealityGraph, initRealityGraphStorage } from '../../server/src/reality_engine/reality-construction-engine.js';
import { executeRuntimeRequest, getRuntimeSession, initRuntimeOrchestratorStorage, listRuntimeEvents, listRuntimeSessions, listRuntimeWorkspaceUpdates } from '../../server/src/runtime_orchestrator/runtime-orchestrator.js';
import type { RuntimeStage } from '../../server/src/runtime_orchestrator/runtime-model.js';

async function main(): Promise<void> {
const tenantId = 'primary';
initDb(); initCommandRuntimeStorage(); initDigitalTwinStorage(); initRealityGraphStorage(); initRuntimeOrchestratorStorage();

function hasStage(stages: RuntimeStage[], stage: RuntimeStage): void { assert.ok(stages.includes(stage), `missing runtime stage ${stage}`); }

const voice = await executeRuntimeRequest({
  tenantId,
  userId: 'operator',
  inputMode: 'voice',
  input: 'Repair the broken Twin Cafe follow-up workflow and generate outreach only if capacity allows.',
  conversationId: 'runtime-orchestrator-voice',
  simulateTtsFailure: true,
  sources: [
    { source_id: 'crm', source_type: 'crm_record', source_reference: 'crm:twin-cafe', display_name: 'Twin Cafe CRM', content: 'Twin Cafe has follow-up revenue opportunity. Risk: owner capacity is blocked.' },
    { source_id: 'down', source_type: 'web_article', source_reference: 'https://down.example/twin', display_name: 'Unavailable source', retrieval_status: 'failed', failure_reason: 'network timeout', fallback_sources: [{ source_id: 'cache', source_type: 'document', source_reference: 'cache:twin', display_name: 'Cached Twin note', content: 'Missing information needed: current owner schedule.' }] },
  ],
});

const stages = voice.trace.events.map((event) => event.stage);
for (const stage of ['session_started','input_received','intent_classified','retrieval_scheduled','retrieval_started','retrieval_retrying','retrieval_fallback_started','retrieval_failed_visible','reality_construction_started','twin_created','anchors_created','observations_extracted','reality_graph_updated','evidence_packet_created','capacity_gate_started','capacity_gate_completed','repair_plan_created','workspace_updated','narration_started','narration_anchor_highlighted','session_recovered','narration_completed','request_completed'] as RuntimeStage[]) hasStage(stages, stage);

assert.ok(voice.realityGraph.graph_id);
assert.ok(voice.evidencePacket.reality_graph_id === voice.realityGraph.graph_id);
assert.ok((voice.evidencePacket.retrieval_failures ?? []).includes('https://down.example/twin'));
assert.ok(voice.realityGraph.related_twin_ids.length >= 2);
assert.ok(voice.evidencePacket.highlighted_anchors.length >= 1);
assert.ok(voice.capacityDecision);
assert.notEqual(voice.capacityDecision?.decision, 'proceed');
assert.ok(voice.repairItem?.repair_item_id);
assert.ok(voice.narrationSegments.some((segment) => segment.anchor_id));
assert.equal(getRuntimeSession(tenantId, voice.session.session_id)?.session_id, voice.session.session_id);
assert.ok(listRuntimeSessions(tenantId).some((session) => session.session_id === voice.session.session_id));
assert.ok(listRuntimeEvents(tenantId, voice.session.session_id).some((event) => event.stage === 'narration_anchor_highlighted'));
assert.ok(listRuntimeWorkspaceUpdates(tenantId, voice.session.session_id).some((update) => update.retrieval_failures.includes('https://down.example/twin')));
assert.ok(getEvidencePacketById(tenantId, voice.evidencePacket.conclusion_id));
assert.ok(getRealityGraph(tenantId, voice.realityGraph.graph_id));

const chat = await executeRuntimeRequest({ tenantId, userId: 'operator', inputMode: 'chat', input: 'What does Twin Cafe source evidence support?', conversationId: 'runtime-orchestrator-chat' });
const chatStages = chat.trace.events.map((event) => event.stage);
hasStage(chatStages, 'reality_construction_started');
hasStage(chatStages, 'evidence_packet_created');
hasStage(chatStages, 'workspace_updated');
hasStage(chatStages, 'request_completed');
assert.ok(chat.evidencePacket.reality_graph_id, 'chat fallback must still use Reality Construction before evidence');
assert.ok(chat.workspace.evidence_packet_id === chat.evidencePacket.conclusion_id);

console.log('runtime orchestrator validation passed');
}
main().catch((error) => { console.error(error); process.exit(1); });
