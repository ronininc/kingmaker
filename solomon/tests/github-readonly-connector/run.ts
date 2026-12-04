import assert from 'node:assert/strict';
import { initDb } from '../../server/src/storage/db.js';
import { initCommandRuntimeStorage } from '../../server/src/storage/evidence-runtime.js';
import { getDigitalTwinObject, initDigitalTwinStorage, renderDigitalTwinSnapshot } from '../../server/src/digital_twin/digital-twin-runtime.js';
import { initWorkspaceStreamStorage, listWorkspaceEvents } from '../../server/src/live_workspace/workspace-stream.js';
import { initPolicyRuntimeStorage, assignRole, listPolicyAudits } from '../../server/src/policy/policy-runtime.js';
import { configureConnector, discoverConnectorResources, executeConnectorOperation, initConnectorRuntimeStorage, installReferenceConnectors, listConnectorAudits, listConnectorHealth, listConnectorManifests } from '../../server/src/connectors/connector-runtime.js';
import { buildEngineeringExecutiveBrief } from '../../server/src/connectors/github-readonly-connector.js';
import { constructReality, initRealityGraphStorage } from '../../server/src/reality_engine/reality-construction-engine.js';
import { createVerificationGraph, initVerificationRuntimeStorage } from '../../server/src/verification/verification-runtime.js';

async function main(): Promise<void> {
  const tenantId = 'primary';
  const sessionId = 'github-readonly-smoke';
  initDb(); initCommandRuntimeStorage(); initDigitalTwinStorage(); initWorkspaceStreamStorage(); initConnectorRuntimeStorage(); initPolicyRuntimeStorage(); initRealityGraphStorage(); initVerificationRuntimeStorage();
  assignRole({ tenantId, userId: 'engineering-owner', role: 'Owner' });
  const manifests = installReferenceConnectors();
  const githubManifest = manifests.find((manifest) => manifest.id === 'github_readonly');
  assert.ok(githubManifest, 'GitHub read-only connector should register');
  assert.deepEqual(githubManifest.capabilities.sort(), ['Observe','Read','Search','Verify'].sort());
  assert.ok(listConnectorManifests().some((manifest) => manifest.id === 'github_readonly'));

  configureConnector({ tenantId, connectorId: 'github_readonly', auth_type: 'BearerToken', credential_ref: 'tenant-secret-ref', settings: { repository: {
    owner: 'acme', repo: 'payments-runtime', default_branch: 'main', description: 'Payments runtime fixture for governed engineering intelligence.', branches: ['main','release/1.0'], tags: ['v1.0.0'],
    commits: [{ sha: 'abc1234', message: 'Add payment runtime', author: 'Ada', committed_at: '2026-07-01T00:00:00.000Z' }],
    files: [
      { path: 'README.md', language: 'markdown', content: '# Payments Runtime\n\nRead-only repository fixture.\n\n## API\n\n- GET /health checks runtime status.\n- POST /payments remains documented for observation only.' },
      { path: 'src/payments.ts', language: 'typescript', modified_at: '2026-07-02T00:00:00.000Z', content: "import { db } from './db';\n\nexport const FEATURE_PAYMENTS_RUNTIME = true;\n\n// TODO: verify charge retry policy with production data.\nexport function createPayment(amount: number) {\n  const sql = 'SELECT * FROM payments';\n  return db.query(sql, [amount]);\n}\n" },
      { path: 'src/security.ts', language: 'typescript', content: "// FIXME: deprecated token path should be removed.\nexport class TokenVerifier {\n  verify(token: string) {\n    return token.length > 10;\n  }\n}\n" },
      { path: 'docs/CHANGELOG.md', language: 'markdown', content: '# Changelog\n\n## 1.0.0\n\n- BREAKING CHANGE: payment retries changed.' },
    ],
    issues: [{ number: 42, title: 'Investigate payment retry TODO', body: 'The TODO in src/payments.ts needs verification before release.', labels: ['risk'] }],
    pull_requests: [{ number: 77, title: 'Document payment runtime', body: 'Adds README API notes.', state: 'open', base: 'main', head: 'docs/payments' }],
    releases: [{ tag_name: 'v1.0.0', name: 'Payments Runtime v1', body: 'First launch fixture.' }], discussions: [{ id: 'D_1', title: 'Launch-readiness discussion metadata' }]
  } } });

  const resources = await discoverConnectorResources(tenantId, 'github_readonly', sessionId);
  assert.ok(resources.some((resource) => resource.resource_type === 'repository'));
  assert.ok(resources.some((resource) => resource.resource_type === 'branch'));
  assert.ok(resources.some((resource) => resource.resource_type === 'commit'));
  assert.ok(resources.some((resource) => resource.resource_type === 'tree'));
  assert.ok(resources.some((resource) => resource.resource_type === 'directory'));
  assert.ok(resources.some((resource) => resource.resource_type === 'file' && resource.display_name === 'src/payments.ts'));
  assert.ok(resources.some((resource) => resource.resource_type === 'readme'));
  assert.ok(resources.some((resource) => resource.resource_type === 'issue'));
  assert.ok(resources.some((resource) => resource.resource_type === 'pull_request'));
  assert.ok(resources.every((resource) => resource.digital_twin_id), 'Every GitHub resource should map to a DigitalTwinObject');

  const paymentFile = resources.find((resource) => resource.display_name === 'src/payments.ts')!;
  const paymentTwin = getDigitalTwinObject(tenantId, paymentFile.digital_twin_id!);
  assert.equal(paymentTwin?.object_type, 'code_file');
  assert.ok(paymentTwin?.evidence_anchors.some((anchor) => anchor.code_symbol === 'createPayment'));
  assert.ok(paymentTwin?.evidence_anchors.some((anchor) => anchor.code_symbol === 'TODO'));
  assert.ok(paymentTwin?.evidence_anchors.some((anchor) => anchor.code_symbol === 'import'));
  assert.ok(renderDigitalTwinSnapshot(tenantId, paymentTwin!.twin_id, paymentTwin!.evidence_anchors[0].anchor_id)?.surrogate_html.includes('data-highlighted="true"'));

  const readmeTwin = getDigitalTwinObject(tenantId, resources.find((resource) => resource.resource_type === 'readme')!.digital_twin_id!);
  assert.ok(readmeTwin?.evidence_anchors.some((anchor) => anchor.region_type === 'heading' && anchor.text_span?.includes('Payments Runtime')));

  const reality = constructReality({ tenantId, question: 'What engineering risks exist in the GitHub repository?', sources: resources.slice(0, 12).map((resource) => ({ source_id: resource.resource_id, source_type: `github_${resource.resource_type}`, source_reference: resource.source_reference, display_name: resource.display_name, content: resource.content, object_type: resource.resource_type === 'file' ? 'code_file' : 'document', perception_diagnostics: { adapter_used: 'github_readonly', final_status: 'retrieval_succeeded' } })) });
  assert.ok(reality.graph.observations.length > 0);
  assert.ok(reality.evidencePacket.reality_graph_id === reality.graph.graph_id);
  const verification = createVerificationGraph({ tenantId, realityGraph: reality.graph });
  assert.ok(verification.nodes.every((node) => node.primary_state));
  assert.ok(verification.summary.includes('observation'));

  const brief = buildEngineeringExecutiveBrief(resources);
  assert.equal(brief.repository, 'acme/payments-runtime');
  assert.ok(brief.todo_count >= 1);
  assert.ok(brief.fixme_count >= 1);
  assert.ok(brief.security_observations.length >= 1);
  assert.ok(brief.related_digital_twins.length >= resources.length);

  const denied = await executeConnectorOperation({ tenantId, userId: 'engineering-owner', connectorId: 'github_readonly', operationId: 'github_commit', resourceId: paymentFile.resource_id, approvalState: 'approved', parameters: { message: 'not allowed' }, sessionId });
  assert.equal(denied.policy.decision, 'Deny');
  assert.equal(denied.result.status, 'blocked');
  assert.match(denied.policy.reason, /Policy Denied/);
  assert.ok(listPolicyAudits(tenantId).some((audit) => audit.connector_id === 'github_readonly' && audit.decision === 'Deny'));
  assert.ok(listConnectorAudits(tenantId).some((audit) => audit.connector_id === 'github_readonly' && audit.result === 'blocked'));

  const health = listConnectorHealth(tenantId).find((item) => item.connector_id === 'github_readonly');
  assert.ok(health?.diagnostics.some((item) => item.includes('files indexed')));
  assert.ok(health?.diagnostics.some((item) => item.includes('anchors indexed')));
  const events = listWorkspaceEvents(tenantId, sessionId);
  assert.ok(events.some((event) => event.event_type === 'source_discovered' && event.payload.connector_id === 'github_readonly'));
  assert.ok(events.some((event) => event.payload.digital_twin_ids));

  console.log('github read-only engineering intelligence connector validation passed');
}
main().catch((error) => { console.error(error); process.exit(1); });
