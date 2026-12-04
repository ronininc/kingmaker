import assert from 'node:assert/strict';
import { buildGoogleWorkspaceEvidenceBridgeProof } from '../../server/src/connectors/google-workspace-evidence-bridge.js';
import { createConfiguration } from '../../server/src/connectors/connector-sdk.js';

async function main(): Promise<void> {
  const config = createConfiguration({
    connector_id: 'google_workspace_readonly',
    tenant_id: 'primary',
    auth_type: 'None',
    settings: { workspace: { tenant_name: 'Bridge Proof Workspace', inbox: [{ id: 'thr_bridge', subject: 'Bridge proof follow-up', from: 'owner@example.com', date: '2026-07-04', messages: [{ id: 'msg_bridge', body: 'Follow up by Friday. Risk: install date missing. $900 revenue opportunity.' }] }], drive_files: [{ id: 'doc_bridge', name: 'Bridge Plan', mime_type: 'application/vnd.google-apps.document', content: 'Bridge proof plan without storing raw Google content by default.' }], sheets: [{ id: 'sheet_bridge', name: 'Bridge Pipeline', worksheets: [{ name: 'Pipeline', rows: [{ merchant: 'Twin Cafe', status: 'follow-up' }] }] }] } }
  });
  const proof = await buildGoogleWorkspaceEvidenceBridgeProof({ query: 'Twin Cafe follow up risk', config });
  assert.equal(proof.connector_id, 'google_workspace_readonly');
  assert.equal(proof.live_google_ingestion, false);
  assert.equal(proof.raw_content_stored_by_default, false);
  assert.equal(proof.controlled_validation_ready, false);
  assert.ok(proof.resources_observed >= 3);
  assert.ok(proof.evidence_packet.supporting_evidence.length >= 1);
  assert.ok(proof.evidence_packet.highlighted_anchors.length >= 1);
  assert.ok(proof.evidence_packet.governed_policies.includes('no_google_writes'));
  assert.ok(proof.evidence_packet.missing_information.some((item) => /Live Google OAuth/i.test(item)));
  assert.ok(proof.guardrails.includes('read_only_connector_reused'));
  assert.ok(proof.relationship_graph.nodes.length === proof.resources_observed);
  console.log('google workspace evidence connector bridge proof passed');
}

main().catch((error) => { console.error(error); process.exit(1); });
