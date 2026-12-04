// Live read + write-scope refusal proof. Uses an explicitly supplied environment;
// never logs credentials or writes a customer record.
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { resolveRoninCrmConfig, resolveRoninCrm, policedCaller } from '../server/src/runtime/ronin-crm-mcp.js';
import { inferWorkflowRoute } from '../server/src/runtime/governed-voice-workflow.js';
import { planRoute } from '../server/src/runtime/route-dispatch.js';

async function main() {
  const config = resolveRoninCrmConfig();
  assert.ok(config, 'CRM credential must be configured');
  const tenant = process.env.RONIN_CRM_TENANT || 'primary';
  const crm = resolveRoninCrm(tenant);
  assert.ok(crm, 'tenant must match credential configuration');
  const situation = await crm.situationReport();
  const leads = await crm.listLeads({ limit: 3 });
  const transcript = "how's my pipeline?";
  assert.equal(inferWorkflowRoute(transcript, 'UNKNOWN'), 'crm');
  const answer = await planRoute('crm', { tenantId: tenant, userId: 'robbie', conversationId: 'live-read-proof-20261002', transcript });
  assert.equal(answer.kind, 'ANSWER');
  assert.ok(answer.kind === 'ANSWER' && /Ronin Inc CRM/.test(answer.spoken));
  const refusal = await policedCaller(config).callTool('add_note', { contact_id: 'nonexistent-live-proof', body: 'This request must be refused by the read-only token.' });
  assert.ok(refusal.isError, 'read-only token must refuse writes');
  const refusalText = JSON.stringify(refusal.result);
  assert.match(refusalText, /read-only|missing crm:write/i);
  const receipt = {
    checkedAt: new Date().toISOString(), endpoint: config.serverUrl,
    credentialScope: 'crm:read', tenant,
    contactCounts: situation.contacts_by_status,
    leadsRead: leads.length, transcriptRoutedToCrm: true,
    groundedAnswer: answer.kind === 'ANSWER' ? answer.spoken : null,
    liveWriteScopeRefusal: true,
    limitation: 'No microphone, spoken audio, app startup, live write or outbound communication was tested.',
  };
  const output = process.env.RONIN_CRM_PROOF_RECEIPT;
  if (output) writeFileSync(output, JSON.stringify(receipt, null, 2) + '\n', { mode: 0o600 });
  console.log('LIVE_RONIN_CRM_READ_PASS: situation, leads, real transcript dispatch, read-only write refusal.');
}
main().catch(() => { console.error('LIVE_RONIN_CRM_READ_FAIL: inspect runtime configuration and endpoint; credentials withheld.'); process.exitCode = 1; });
