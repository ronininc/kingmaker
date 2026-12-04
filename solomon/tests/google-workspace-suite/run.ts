import assert from 'node:assert/strict';
import { bootstrapMetaGovernanceStorage, initMetaGovernanceTestRuntime } from '../meta-governance/setup.js';

async function main(): Promise<void> {
  initMetaGovernanceTestRuntime('solomon-google-workspace-suite-');
  await bootstrapMetaGovernanceStorage();
  const { initCommandRuntimeStorage } = await import('../../server/src/storage/evidence-runtime.js');
  const { initDigitalTwinStorage, getDigitalTwinObject } = await import('../../server/src/digital_twin/digital-twin-runtime.js');
  const { initWorkspaceStreamStorage, listWorkspaceEvents } = await import('../../server/src/live_workspace/workspace-stream.js');
  const { initRealityGraphStorage, constructReality } = await import('../../server/src/reality_engine/reality-construction-engine.js');
  const { initVerificationRuntimeStorage, createVerificationGraph } = await import('../../server/src/verification/verification-runtime.js');
  const { assignRole, initPolicyRuntimeStorage, listPolicyAudits } = await import('../../server/src/policy/policy-runtime.js');
  const {
    configureConnector, discoverConnectorResources, executeConnectorOperation, initConnectorRuntimeStorage,
    installReferenceConnectors, listConnectorAudits, listConnectorHealth, listConnectorManifests,
  } = await import('../../server/src/connectors/connector-runtime.js');
  const { buildExecutiveOperationsBrief, buildWorkspaceRelationshipGraph, searchGoogleWorkspace } = await import('../../server/src/connectors/google-workspace-readonly-connector.js');
  const tenantId = 'primary';
  const sessionId = 'google-workspace-suite-smoke';
  initCommandRuntimeStorage(); initDigitalTwinStorage(); initWorkspaceStreamStorage(); initRealityGraphStorage(); initVerificationRuntimeStorage(); initPolicyRuntimeStorage(); initConnectorRuntimeStorage(); assignRole({ tenantId, userId: 'workspace-owner', role: 'Owner' });
  const manifests = installReferenceConnectors();
  const manifest = manifests.find((item) => item.id === 'google_workspace_readonly');
  assert.ok(manifest);
  assert.deepEqual(manifest.capabilities.sort(), ['Observe','Read','Search','Verify'].sort());
  assert.ok(listConnectorManifests().some((item) => item.id === 'google_workspace_readonly'));

  configureConnector({ tenantId, connectorId: 'google_workspace_readonly', auth_type: 'OAuth2', credential_ref: 'tenant-google-oauth-ref', settings: { workspace: {
    tenant_name: 'Acme Workspace',
    inbox: [{ id: 'thr_ops_1', subject: 'Twin Cafe launch commitment', from: 'owner@twincafe.example', to: ['ops@acme.example'], date: '2026-07-04', labels: ['INBOX','IMPORTANT','STARRED'], messages: [{ id: 'msg_ops_1', unread: true, starred: true, important: true, body: 'Please follow up with Twin Cafe by Friday. We committed to send the proposal. $900 revenue opportunity. Risk: missing install date. Schedule a meeting.', attachments: [{ name: 'proposal.pdf', mime_type: 'application/pdf', size: 1024 }] }] }],
    drive_files: [{ id: 'doc_plan', name: 'Twin Cafe Plan', mime_type: 'application/vnd.google-apps.document', owner: 'ops@acme.example', content: '# Twin Cafe Plan\nReview merchant commitment and proposal before Friday.', permissions: ['ops@acme.example:owner'], version: '3' }, { id: 'slide_review', name: 'Launch Review', mime_type: 'application/vnd.google-apps.presentation', owner: 'exec@acme.example', content: 'Slides for operational review.' }],
    sheets: [{ id: 'sheet_pipeline', name: 'Merchant Pipeline', worksheets: [{ name: 'Pipeline', rows: [{ merchant: 'Twin Cafe', project: 'Launch', revenue: 900, status: 'follow-up' }, { merchant: 'North Bakery', project: 'Repair', revenue: 400, status: 'blocked' }], formulas: { C3: '=SUM(C1:C2)' } }] }],
    calendar_events: [{ id: 'evt_review', title: 'Twin Cafe Review', starts_at: '2026-07-04T15:00:00Z', ends_at: '2026-07-04T15:30:00Z', attendees: ['ops@acme.example','owner@twincafe.example'], location: 'Meet', conference_link: 'https://meet.google.com/acme' }],
    contacts: [{ id: 'person_owner', name: 'Twin Cafe Owner', emails: ['owner@twincafe.example'], phones: ['+15550100'], organization: 'Twin Cafe', notes: 'Merchant decision maker. Linked to Launch project.', relationships: ['Twin Cafe'] }]
  } } });

  const resources = await discoverConnectorResources(tenantId, 'google_workspace_readonly', sessionId);
  assert.ok(resources.some((r) => r.resource_type === 'gmail_thread'));
  assert.ok(resources.some((r) => r.resource_type === 'gmail_message'));
  assert.ok(resources.some((r) => r.resource_type === 'google_doc'));
  assert.ok(resources.some((r) => r.resource_type === 'google_sheet'));
  assert.ok(resources.some((r) => r.resource_type === 'google_worksheet'));
  assert.ok(resources.some((r) => r.resource_type === 'calendar_event'));
  assert.ok(resources.some((r) => r.resource_type === 'google_contact'));
  assert.ok(resources.every((r) => r.digital_twin_id));

  const thread = resources.find((r) => r.resource_type === 'gmail_thread')!;
  const threadTwin = getDigitalTwinObject(tenantId, thread.digital_twin_id!);
  assert.equal(threadTwin?.object_type, 'email');
  assert.ok(threadTwin?.evidence_anchors.some((anchor) => anchor.region_type === 'email_thread'));
  assert.ok((thread.metadata.operational_signals as string[]).some((signal) => /Follow-up/i.test(signal)));
  const sheetTwin = getDigitalTwinObject(tenantId, resources.find((r) => r.resource_type === 'google_sheet')!.digital_twin_id!);
  assert.ok(sheetTwin?.evidence_anchors.some((anchor) => anchor.region_type === 'table_cell' && anchor.column_name === 'merchant'));
  const contactTwin = getDigitalTwinObject(tenantId, resources.find((r) => r.resource_type === 'google_contact')!.digital_twin_id!);
  assert.equal(contactTwin?.object_type, 'crm_record');

  assert.ok(searchGoogleWorkspace(resources, 'Twin Cafe').length >= 4);
  assert.ok(searchGoogleWorkspace(resources, 'proposal.pdf').length >= 1);
  const relationshipGraph = buildWorkspaceRelationshipGraph(resources);
  assert.ok(relationshipGraph.nodes.length === resources.length);

  const reality = constructReality({ tenantId, question: 'Summarize Google Workspace operational commitments and risks.', sources: resources.map((resource) => ({ source_id: resource.resource_id, source_type: `google_${resource.resource_type}`, source_reference: resource.source_reference, display_name: resource.display_name, content: resource.content, object_type: resource.resource_type === 'gmail_thread' ? 'email' : resource.resource_type.includes('sheet') ? 'spreadsheet' : resource.resource_type === 'google_contact' ? 'crm_record' : 'document', perception_diagnostics: { adapter_used: 'google_workspace_readonly', source_reference: resource.source_reference, retrieval_attempts: 1, redirects: [], parser_used: 'google_workspace_fixture_v1', extraction_method: 'read_only_connector_resource', extraction_confidence: 0.8, anchors_created: 0, warnings: [], failures: [], fallback_attempts: [], final_status: 'retrieval_succeeded' } })) });
  const verification = createVerificationGraph({ tenantId, realityGraph: reality.graph });
  assert.ok(reality.evidencePacket.reality_graph_id === reality.graph.graph_id);
  assert.ok(verification.nodes.every((node) => node.primary_state));

  const brief = buildExecutiveOperationsBrief(resources, { reality_graph_id: reality.graph.graph_id, verification_graph_id: verification.verification_graph_id });
  assert.ok(brief.todays_meetings.includes('Twin Cafe Review'));
  assert.ok(brief.open_follow_ups.length >= 1);
  assert.ok(brief.unread_critical_email.includes('Twin Cafe launch commitment'));
  assert.ok(brief.revenue_opportunities.length >= 1);
  assert.ok(brief.operational_risks.length >= 1);
  assert.ok(brief.related_digital_twins.length === resources.length);
  assert.ok(brief.reality_graph_id && brief.verification_graph_id);

  const denied = await executeConnectorOperation({ tenantId, userId: 'workspace-owner', connectorId: 'google_workspace_readonly', operationId: 'google_workspace_readonly_send_email', resourceId: thread.resource_id, approvalState: 'approved', sessionId, parameters: { to: 'owner@twincafe.example' } });
  assert.equal(denied.policy.decision, 'Deny');
  assert.equal(denied.result.status, 'blocked');
  assert.ok(listPolicyAudits(tenantId).some((audit) => audit.connector_id === 'google_workspace_readonly' && audit.decision === 'Deny'));
  assert.ok(listConnectorAudits(tenantId).some((audit) => audit.connector_id === 'google_workspace_readonly' && audit.result === 'blocked'));
  assert.ok(listConnectorHealth(tenantId).some((health) => health.connector_id === 'google_workspace_readonly' && health.diagnostics.some((line) => line.includes('mail resources'))));
  assert.ok(listWorkspaceEvents(tenantId, sessionId).some((event) => event.payload.connector_id === 'google_workspace_readonly'));

  console.log('google workspace domain intelligence suite validation passed');
}
main().catch((error) => { console.error(error); process.exit(1); });
