import assert from 'node:assert/strict';
import { initDb } from '../../server/src/storage/db.js';
import { initCommandRuntimeStorage } from '../../server/src/storage/evidence-runtime.js';
import { initDigitalTwinStorage, getDigitalTwinObject } from '../../server/src/digital_twin/digital-twin-runtime.js';
import { constructReality, getRealityGraph, initRealityGraphStorage } from '../../server/src/reality_engine/reality-construction-engine.js';
import { renderEvidenceDashboardState } from '../../server/src/evidence_dashboard/evidence-dashboard.js';

const tenantId = 'primary';
initDb(); initCommandRuntimeStorage(); initDigitalTwinStorage(); initRealityGraphStorage();
assert.throws(() => constructReality({ tenantId, question: 'raw bypass?', sources: [] }), /REALITY_CONSTRUCTION_REQUIRED/);
const result = constructReality({
  tenantId,
  question: 'Should we act on Twin Cafe outreach?',
  sources: [
    { source_id: 's1', source_type: 'document', source_reference: 'doc:origin-a', display_name: 'Origin A', content: 'Twin Cafe has a $900 revenue opportunity. Capacity owner needed.' },
    { source_id: 's2', source_type: 'document', source_reference: 'doc:mirror-a', display_name: 'Mirror A', content: 'Twin Cafe has a $900 revenue opportunity. Capacity owner needed.' },
    { source_id: 's3', source_type: 'document', source_reference: 'doc:risk', display_name: 'Risk', content: 'Risk: installer capacity is blocked this week.' },
    { source_id: 's4', source_type: 'document', source_reference: 'https://missing.example', display_name: 'Missing source', retrieval_status: 'failed', failure_reason: 'network timeout', fallback_sources: [{ source_id: 's4b', source_type: 'document', source_reference: 'cache:missing', display_name: 'Cached equivalent', content: 'Missing information needed: updated installer schedule.' }] },
  ],
});
assert.ok(result.graph.graph_id);
assert.ok(result.graph.observations.length >= 4);
assert.ok(result.graph.origin_groups.length >= 1);
assert.ok(result.graph.conflicts.length >= 1);
assert.ok(result.graph.unknowns.length >= 1);
assert.ok(result.evidencePacket.reality_graph_id === result.graph.graph_id);
assert.ok((result.evidencePacket.observation_ids ?? []).length >= 1);
assert.ok((result.evidencePacket.origin_group_ids ?? []).length >= 1);
assert.ok(result.evidencePacket.related_digital_twins.every((twinId) => getDigitalTwinObject(tenantId, twinId)));
const failed = constructReality({ tenantId, question: 'Failed retrieval visible?', sources: [{ source_id: 'fail', source_type: 'web_article', source_reference: 'https://down.example', display_name: 'Down', retrieval_status: 'failed', failure_reason: '404' }] });
assert.ok(failed.evidencePacket.unavailable_twins.length >= 1);
assert.ok(failed.evidencePacket.retrieval_failures?.includes('https://down.example'));
const reloaded = getRealityGraph(tenantId, result.graph.graph_id);
assert.equal(reloaded?.graph_id, result.graph.graph_id);
const dashboard = renderEvidenceDashboardState(result.evidencePacket);
assert.ok(dashboard.lanes.some((lane) => lane.id === 'reality_construction'));
console.log('reality construction validation passed');
