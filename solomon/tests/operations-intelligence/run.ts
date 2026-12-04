import assert from 'node:assert/strict';
import { bootstrapMetaGovernanceStorage, initMetaGovernanceTestRuntime } from '../meta-governance/setup.js';

async function main(): Promise<void> {
  initMetaGovernanceTestRuntime('solomon-operations-intelligence-');
  await bootstrapMetaGovernanceStorage();
  const { initCommandRuntimeStorage } = await import('../../server/src/storage/evidence-runtime.js');
  const { initDigitalTwinStorage, getDigitalTwinObject } = await import('../../server/src/digital_twin/digital-twin-runtime.js');
  const { initWorkspaceStreamStorage, listWorkspaceEvents } = await import('../../server/src/live_workspace/workspace-stream.js');
  const {
    initConnectorRuntimeStorage, configureConnector, discoverConnectorResources,
    executeConnectorOperation, installReferenceConnectors,
  } = await import('../../server/src/connectors/connector-runtime.js');
  const { initPolicyRuntimeStorage, assignRole } = await import('../../server/src/policy/policy-runtime.js');
  const { buildExecutiveOperationsCenter, buildOperationsIntelligence, searchOperations } = await import('../../server/src/operations_intelligence/operations-suite.js');
  const tenantId = 'primary';
  const sessionId = 'operations-intelligence-smoke';
  initCommandRuntimeStorage(); initDigitalTwinStorage(); initWorkspaceStreamStorage(); initConnectorRuntimeStorage(); initPolicyRuntimeStorage(); installReferenceConnectors(); assignRole({ tenantId, userId: 'operator', role: 'Owner' });
  configureConnector({ tenantId, connectorId: 'google_workspace_readonly', settings: { workspace: { tenant_name: 'Ops Workspace', inbox: [{ id: 'thr_tc', subject: 'Twin Cafe proposal commitment', from: 'owner@twincafe.example', to: ['ops@example.com'], date: '2026-07-04', labels: ['INBOX','IMPORTANT'], messages: [{ id: 'msg_tc', unread: true, important: true, body: 'Twin Cafe committed to review the Launch project proposal by Friday. $900 revenue opportunity. Risk: waiting on customer approval. Need approval before install.' }] }], drive_files: [{ id: 'doc_tc', name: 'Twin Cafe Launch Plan', mime_type: 'application/vnd.google-apps.document', content: 'Decision: proceed after approval. Repair risk remains blocked until capacity owner assigned.' }], sheets: [{ id: 'sheet_rev', name: 'Revenue Pipeline', worksheets: [{ name: 'Pipeline', rows: [{ merchant: 'Twin Cafe', project: 'Launch project', revenue: 900, status: 'waiting on customer' }] }] }], calendar_events: [{ id: 'evt_tc', title: 'Twin Cafe Launch Meeting', starts_at: '2026-07-05T15:00:00Z', ends_at: '2026-07-05T15:30:00Z', attendees: ['owner@twincafe.example'] }], contacts: [{ id: 'person_tc', name: 'Twin Cafe Owner', emails: ['owner@twincafe.example'], organization: 'Twin Cafe', notes: 'Customer approver for Launch project.' }] } } });
  configureConnector({ tenantId, connectorId: 'github_readonly', settings: { repository: { owner: 'acme', repo: 'launch-project', default_branch: 'main', files: [{ path: 'README.md', content: '# Launch project\nTwin Cafe deployment documentation.' }, { path: 'src/repair.ts', content: '// FIXME: repair workflow blocked by capacity.\nexport function repairLaunch() { return true; }' }], issues: [{ number: 9, title: 'Twin Cafe install repair blocked', body: 'Repair for Twin Cafe Launch project is blocked by capacity owner.' }], pull_requests: [{ number: 11, title: 'Update Twin Cafe deployment docs', body: 'Documents Launch project status.' }] } } });
  const workspaceResources = await discoverConnectorResources(tenantId, 'google_workspace_readonly', sessionId);
  const githubResources = await discoverConnectorResources(tenantId, 'github_readonly', sessionId);
  const repairResource = githubResources.find((resource) => resource.display_name === 'src/repair.ts');
  assert.ok(repairResource?.digital_twin_id);
  const repairTwin = getDigitalTwinObject(tenantId, repairResource.digital_twin_id!);
  const fixmeAnchor = repairTwin?.evidence_anchors.find((anchor) => anchor.code_symbol === 'FIXME');
  const commentAnchor = repairTwin?.evidence_anchors.find((anchor) => anchor.code_symbol === 'comment');
  assert.ok(fixmeAnchor && commentAnchor);
  assert.notEqual(fixmeAnchor.anchor_id, commentAnchor.anchor_id);
  const treeResource = githubResources.find((resource) => resource.resource_type === 'tree');
  assert.ok(treeResource?.digital_twin_id);
  const treeTwin = getDigitalTwinObject(tenantId, treeResource.digital_twin_id!);
  assert.ok(treeTwin);
  assert.equal(new Set(treeTwin.evidence_anchors.map((anchor) => anchor.anchor_id)).size, treeTwin.evidence_anchors.length);
  const index = buildOperationsIntelligence({ tenantId, resources: [...workspaceResources, ...githubResources], sessionId, evidencePacketIds: ['evidence_packet_ops'], verificationGraphId: 'verification_graph_ops' });
  assert.ok(index.operational_objects.some((object) => object.entity_type === 'Merchant' && /Twin Cafe/i.test(object.display_name)));
  assert.ok(index.operational_objects.some((object) => object.entity_type === 'Project' || /Launch/i.test(object.display_name)));
  assert.ok(Object.values(index.timelines).some((timeline) => timeline.some((event) => event.event_type === 'Email')));
  assert.ok(Object.values(index.timelines).some((timeline) => timeline.some((event) => event.event_type === 'Meeting')));
  assert.ok(Object.values(index.timelines).some((timeline) => timeline.some((event) => event.event_type === 'Issue' || event.event_type === 'PullRequest')));
  assert.ok(index.relationships.length >= 1);
  assert.ok(index.commitments.some((commitment) => /Friday|approval|committed/i.test(commitment.description)));
  assert.ok(index.decisions.some((decision) => /proceed/i.test(decision.reason)));
  assert.ok(index.risks.some((risk) => ['Revenue', 'Repair', 'Capacity', 'Operational'].includes(risk.risk_type)));
  assert.ok(index.revenue_events.some((event) => event.amount === 900));
  assert.ok(index.merchant_twins.length >= 1);
  assert.ok(index.project_twins.length >= 1);
  assert.ok(index.merchant_twins.every((twinId) => getDigitalTwinObject(tenantId, twinId)));
  assert.ok(index.project_twins.every((twinId) => getDigitalTwinObject(tenantId, twinId)));
  assert.ok(searchOperations(index, 'Twin Cafe').length >= 1);
  assert.ok(searchOperations(index, 'approval').some((result) => result.timeline.length >= 1));
  const center = buildExecutiveOperationsCenter(index);
  assert.ok(center.most_important_merchants.length >= 1);
  assert.ok(center.revenue_at_risk >= 900);
  assert.ok(center.upcoming_deadlines.length >= 1);
  assert.ok(center.open_repairs.length >= 1);
  assert.ok(center.evidence_backed_priorities.length >= 1);
  const denied = await executeConnectorOperation({ tenantId, userId: 'operator', connectorId: 'google_workspace_readonly', operationId: 'google_workspace_readonly_modify_contacts', approvalState: 'approved', sessionId });
  assert.equal(denied.policy.decision, 'Deny');
  assert.equal(denied.result.status, 'blocked');
  assert.ok(listWorkspaceEvents(tenantId, sessionId).some((event) => event.runtime_stage === 'operations_intelligence_indexed'));
  console.log('cross-domain operations intelligence validation passed');
}
main().catch((error) => { console.error(error); process.exit(1); });
