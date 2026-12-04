import assert from 'node:assert/strict';
import { initDb } from '../../server/src/storage/db.js';
import { initCommandRuntimeStorage } from '../../server/src/storage/evidence-runtime.js';
import { initDigitalTwinStorage, getDigitalTwinObject } from '../../server/src/digital_twin/digital-twin-runtime.js';
import { initWorkspaceStreamStorage, listWorkspaceEvents } from '../../server/src/live_workspace/workspace-stream.js';
import { buildOperationsIntelligence } from '../../server/src/operations_intelligence/operations-suite.js';
import { buildTemporalIntelligence, replayTemporalHistory, searchTemporalIntelligence } from '../../server/src/temporal_intelligence/temporal-suite.js';
import type { ConnectorResource } from '../../server/src/connectors/connector-model.js';

function resource(resource_id: string, resource_type: string, display_name: string, content: string, date: string): ConnectorResource {
  return { resource_id, connector_id: resource_id.startsWith('gh') ? 'github_readonly' : 'google_workspace_readonly', tenant_id: 'primary', resource_type, display_name, source_reference: `fixture://${resource_id}`, content, metadata: { date }, discovered_at: date, updated_at: date };
}

// Fixture dates are relative to the wall clock because the executive
// temporal brief buckets changes by daysAgo(now) — frozen dates silently
// age out of the "changed this week" window and the test starts failing on
// a calendar boundary instead of a code change.
function daysAgoIso(days: number, hoursOffset = 0): string {
  return new Date(Date.now() - days * 86_400_000 + hoursOffset * 3_600_000).toISOString();
}

async function main(): Promise<void> {
  const tenantId = 'primary';
  const sessionId = 'temporal-intelligence-smoke';
  initDb(); initCommandRuntimeStorage(); initDigitalTwinStorage(); initWorkspaceStreamStorage();
  const resources = [
    resource('mail_1', 'gmail_thread', 'Twin Cafe launch commitment', 'Twin Cafe will review Launch project proposal by Friday. $900 revenue opportunity. Need approval.', daysAgoIso(6)),
    resource('cal_1', 'calendar_event', 'Twin Cafe launch meeting', 'Meeting scheduled for Twin Cafe Launch project. Waiting on customer approval.', daysAgoIso(5)),
    resource('drive_1', 'google_doc', 'Twin Cafe decision note', 'Decision: proceed after approval. Risk: capacity owner missing.', daysAgoIso(4)),
    resource('gh_issue_1', 'github_issue', 'Twin Cafe repair blocked', 'FIXME repair is blocked by capacity owner for Twin Cafe Launch project.', daysAgoIso(3)),
    resource('gh_pr_1', 'github_pull_request', 'Twin Cafe docs update', 'Launch project documentation updated for Twin Cafe.', daysAgoIso(3, 1))
  ];
  const operationsIndex = buildOperationsIntelligence({ tenantId, resources, sessionId, evidencePacketIds: ['evidence_temporal'], verificationGraphId: 'verification_temporal' });
  const temporal = buildTemporalIntelligence({ tenantId, operationsIndex, sessionId });
  assert.ok(temporal.histories.length >= 1);
  assert.ok(temporal.histories.every((history) => history.changes.some((change) => change.change_kind === 'creation')));
  assert.ok(temporal.change_graph.nodes.length >= temporal.histories.length);
  assert.ok(temporal.evidence_timeline.nodes.length >= 1);
  assert.ok(temporal.decision_timeline.nodes.length >= 1);
  assert.ok(temporal.trends.some((trend) => trend.trend_type === 'risk'));
  assert.ok(temporal.trends.some((trend) => trend.trend_type === 'revenue'));
  assert.ok(temporal.forecasts.some((forecast) => forecast.advisory_only && forecast.evidence.length >= 1));
  assert.ok(temporal.executive_temporal_brief.changed_this_week.length >= 1);
  assert.ok(temporal.executive_temporal_brief.revenue_movement >= 900);
  assert.ok(temporal.executive_temporal_brief.forecasted_bottlenecks.length >= 1);
  assert.ok(replayTemporalHistory(temporal).length === temporal.replay_events.length);
  assert.ok(searchTemporalIntelligence(temporal, 'capacity').length >= 1);
  assert.ok(temporal.histories.every((history) => getDigitalTwinObject(tenantId, history.history_twin_id)));
  assert.ok(listWorkspaceEvents(tenantId, sessionId).some((event) => event.runtime_stage === 'temporal_intelligence_indexed'));
  console.log('temporal intelligence validation passed');
}
main().catch((error) => { console.error(error); process.exit(1); });
