import assert from 'node:assert/strict';
import { initDb } from '../../server/src/storage/db.js';
import { initCommandRuntimeStorage } from '../../server/src/storage/evidence-runtime.js';
import { initDigitalTwinStorage } from '../../server/src/digital_twin/digital-twin-runtime.js';
import { initRealityGraphStorage } from '../../server/src/reality_engine/reality-construction-engine.js';
import { executeRuntimeRequest, initRuntimeOrchestratorStorage } from '../../server/src/runtime_orchestrator/runtime-orchestrator.js';
import { initVerificationRuntimeStorage } from '../../server/src/verification/verification-runtime.js';
import { buildLiveWorkspaceSnapshot, buildWorkspaceTimeline, initWorkspaceStreamStorage, listWorkspaceEvents, subscribeWorkspaceEvents } from '../../server/src/live_workspace/workspace-stream.js';

async function main(): Promise<void> {
  const tenantId = 'primary';
  initDb(); initCommandRuntimeStorage(); initDigitalTwinStorage(); initRealityGraphStorage(); initVerificationRuntimeStorage(); initWorkspaceStreamStorage(); initRuntimeOrchestratorStorage();
  const streamed: string[] = [];
  const sessionId = 'live-workspace-test';
  const unsubscribe = subscribeWorkspaceEvents(tenantId, sessionId, (event) => streamed.push(event.event_type));
  const result = await executeRuntimeRequest({
    tenantId,
    userId: 'operator',
    inputMode: 'voice',
    sessionId,
    input: 'Repair blocked Twin Cafe workflow, verify evidence, and narrate the highlighted anchor.',
    sources: [
      { source_id: 'crm', source_type: 'crm_record', source_reference: 'crm:twin-live', display_name: 'Twin Cafe CRM', content: 'Twin Cafe has a $900 revenue opportunity. Owner capacity ready.' },
      { source_id: 'risk', source_type: 'note', source_reference: 'note:twin-risk', display_name: 'Twin Cafe risk', content: 'Risk: owner capacity is blocked this week. Missing information needed: schedule.' },
    ],
  });
  unsubscribe();
  const events = listWorkspaceEvents(tenantId, result.session.session_id);
  assert.deepEqual(listWorkspaceEvents(tenantId, result.session.session_id, Number.NaN), events);
  assert.deepEqual(listWorkspaceEvents(tenantId, result.session.session_id, Number.POSITIVE_INFINITY), events);
  assert.deepEqual(listWorkspaceEvents(tenantId, result.session.session_id, 1.9), listWorkspaceEvents(tenantId, result.session.session_id, 1));
  assert.ok(events.length >= result.trace.events.length, 'every runtime event should project into workspace events');
  assert.ok(events.some((event) => event.event_type === 'retrieval_started'));
  assert.ok(events.some((event) => event.event_type === 'twin_created'));
  assert.ok(events.some((event) => event.event_type === 'anchor_highlighted'));
  assert.ok(events.some((event) => event.event_type === 'capacity_started'));
  assert.ok(events.some((event) => event.event_type === 'repair_completed'));
  assert.ok(events.some((event) => event.event_type === 'runtime_completed'));
  assert.ok(streamed.includes('runtime_stage_changed') || streamed.includes('retrieval_started'));
  const timeline = buildWorkspaceTimeline(tenantId, result.session.session_id);
  assert.equal(timeline.length, events.length);
  assert.ok(timeline.every((event) => event.offset_ms >= 0));
  const snapshot = buildLiveWorkspaceSnapshot({ tenantId, sessionId: result.session.session_id, lastWorkspaceUpdate: result.workspace });
  assert.equal(snapshot.session_id, result.session.session_id);
  assert.ok(snapshot.timeline.length >= 1);
  assert.ok(snapshot.graph_updates.some((graph) => graph.graph_type === 'RealityGraph'));
  assert.ok(snapshot.graph_updates.some((graph) => graph.graph_type === 'VerificationGraph'));
  assert.ok(snapshot.active_stage);
  assert.ok(result.liveWorkspace.events.length >= 1);
  console.log('live workspace runtime validation passed');
}
main().catch((error) => { console.error(error); process.exit(1); });
