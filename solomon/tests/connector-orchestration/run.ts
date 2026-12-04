import assert from 'node:assert/strict';
import express from '../../server/node_modules/express/index.js';
import { bootstrapMetaGovernanceStorage, initMetaGovernanceTestRuntime } from '../meta-governance/setup.js';
process.env.NODE_ENV = 'test';
process.env.SOLOMON_OS_TERMINAL_APPROVED = 'approved';
let server: import('node:http').Server | null = null;
let base = '';
async function get(path: string, tenant = 'tenant-a') { const res = await fetch(`${base}${path}`, { headers: { 'x-tenant-id': tenant } }); assert.equal(res.status, 200); return res.json() as Promise<any>; }
async function post(path: string, body: any, tenant = 'tenant-a') { const res = await fetch(`${base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-tenant-id': tenant }, body: JSON.stringify(body) }); assert.equal(res.status, 200); return res.json() as Promise<any>; }
async function main() {
  initMetaGovernanceTestRuntime('solomon-connector-orchestration-');
  await bootstrapMetaGovernanceStorage();
  const [{ connectorOrchestrationRouter }, { createTenant }] = await Promise.all([
    import('../../server/src/routes/connector-orchestration.js'),
    import('../../server/src/storage/tenants.js'),
  ]);
  createTenant('tenant-a', 'Connector Orchestration Tenant A');
  createTenant('tenant-b', 'Connector Orchestration Tenant B');
  const app = express();
  app.use((_req, res, next) => {
    res.locals.authSession = { account: { id: 'connector-test-operator', username: 'connector-test-operator', defaultTenantId: 'tenant-a' } };
    next();
  });
  app.use('/api/connector-orchestration', connectorOrchestrationRouter);
  server = app.listen(0);
  base = `http://127.0.0.1:${(server.address() as any).port}/api/connector-orchestration`;
  await post('/test/reset', {}, 'tenant-a');
  const adapters = (await get('/adapters')).data; for (const id of ['gmail', 'google_chat', 'sms_twilio', 'clover']) assert.ok(adapters.some((a: any) => a.adapterId === id && a.status === 'CONFIG_REQUIRED'));
  assert.ok(adapters.some((a: any) => a.adapterId === 'os_terminal' && a.configured === true && a.credentialless === true), 'the local allowlisted terminal must not require a fake external credential');
  const readiness = (await get('/readiness')).data; assert.equal(readiness.nativeVoicePrimary, true); assert.equal(readiness.nativeInternetTransports, true); assert.equal(readiness.decisionConsoleProposalRoute, '/api/connector-orchestration/proposals');
  const voicePlan = (await post('/voice-command/plan', { command: 'Hey Solomon send a Gmail update to the owner', inputMode: 'voice', owner: 'operator', resources: ['recipient confirmed'], to: 'owner@example.com', message: 'status update' })).data; assert.equal(voicePlan.inputMode, 'native_voice_primary'); assert.equal(voicePlan.adapterId, 'gmail'); assert.equal(voicePlan.nextRoute, '/api/connector-orchestration/proposals'); assert.equal(voicePlan.noChatbotBypass, true);
  const incompleteSheetPlan = (await post('/voice-command/plan', { command: 'Hey Solomon update the operations Google Sheet', inputMode: 'voice', owner: 'operator', resources: ['Google Workspace'] })).data;
  assert.equal(incompleteSheetPlan.adapterId, 'gmail'); assert.equal(incompleteSheetPlan.actionKind, 'apply'); assert.equal(incompleteSheetPlan.payload.providerServiceId, 'google_sheets'); assert.equal(incompleteSheetPlan.payload.providerActionId, 'updateValues'); assert.deepEqual(incompleteSheetPlan.capacityGate.blockers.sort(), ['missing_range', 'missing_spreadsheetId', 'missing_values']); assert.equal(incompleteSheetPlan.capacityGate.decision, 'reroute');
  const sheetPlan = (await post('/voice-command/plan', { command: 'Update the Google spreadsheet now', inputMode: 'voice', owner: 'operator', resources: ['approved target'], spreadsheetId: 'sheet-1', range: 'Ops!A1:B2', values: [['open', 3]] })).data;
  assert.equal(sheetPlan.payload.providerServiceId, 'google_sheets'); assert.equal(sheetPlan.payload.providerActionId, 'updateValues'); assert.equal(sheetPlan.capacityGate.decision, 'proceed'); assert.deepEqual(sheetPlan.payload.values, [['open', 3]]);
  const calendarPlan = (await post('/voice-command/plan', { command: 'Schedule a calendar meeting', inputMode: 'voice', owner: 'operator', resources: ['calendar'], event: { summary: 'Operations review' } })).data;
  assert.equal(calendarPlan.payload.providerServiceId, 'google_calendar'); assert.equal(calendarPlan.payload.providerActionId, 'createEvent'); assert.equal(calendarPlan.payload.calendarId, 'primary'); assert.equal(calendarPlan.capacityGate.decision, 'proceed');
  const typedPlan = (await post('/voice-command/plan', { command: 'type fallback list terminal workspace', inputMode: 'typed', owner: 'operator', resources: ['local permission'] })).data; assert.equal(typedPlan.inputMode, 'typed_fallback_same_runtime'); assert.equal(typedPlan.adapterId, 'os_terminal'); assert.equal(typedPlan.payload.commandId, 'list-workspace');
  // An unsupported channel (iMessage) must NOT fall through to gmail — it fails
  // closed with a null adapter so the UI cannot show it as READY and execute an email.
  const imessagePlan = (await post('/voice-command/plan', { command: 'send an iMessage to Sarah about the order', inputMode: 'voice', owner: 'operator', resources: ['recipient confirmed'] })).data; assert.equal(imessagePlan.adapterId, null); assert.equal(imessagePlan.actionKind, null); assert.equal(imessagePlan.unsupported, true); assert.equal(imessagePlan.reason, 'NO_SUPPORTED_ADAPTER_FOR_CHANNEL'); assert.equal(imessagePlan.capacityGate.decision, 'refuse');
  // An unrecognized request also fails closed rather than defaulting to an email send.
  const vaguePlan = (await post('/voice-command/plan', { command: 'do a backflip', inputMode: 'voice', owner: 'operator' })).data; assert.equal(vaguePlan.adapterId, null); assert.equal(vaguePlan.reason, 'NO_SUPPORTED_ADAPTER_FOR_REQUEST');
  // An explicit email request still maps to gmail.
  const emailPlan = (await post('/voice-command/plan', { command: 'send an email to the owner', inputMode: 'voice', owner: 'operator', resources: ['recipient confirmed'] })).data; assert.equal(emailPlan.adapterId, 'gmail'); assert.equal(emailPlan.actionKind, 'send');
  // Review-blocker channel coverage: explicit channels map only on explicit
  // signal, and no unknown/unsupported send defaults to Gmail.
  const textPlan = (await post('/voice-command/plan', { command: 'text Sarah that dinner is at 7', inputMode: 'voice', owner: 'operator', resources: ['recipient confirmed'] })).data; assert.equal(textPlan.adapterId, 'sms_twilio');
  const gchatPlan = (await post('/voice-command/plan', { command: 'send a google chat to the team', inputMode: 'voice', owner: 'operator', resources: ['recipient confirmed'] })).data; assert.equal(gchatPlan.adapterId, 'google_chat');
  const whatsappPlan = (await post('/voice-command/plan', { command: 'send a whatsapp message to mom', inputMode: 'voice', owner: 'operator' })).data; assert.equal(whatsappPlan.adapterId, null); assert.equal(whatsappPlan.unsupported, true);
  // "send a message to my mom" is not an email — must NOT default to gmail.
  const vagueMsg = (await post('/voice-command/plan', { command: 'send a message to my mom that says would you like to come to dinner', inputMode: 'voice', owner: 'operator' })).data; assert.notEqual(vagueMsg.adapterId, 'gmail');
  const unconfirmedCredential = await fetch(`${base}/credentials/store`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-tenant-id': 'tenant-a' }, body: JSON.stringify({ adapterId: 'google_chat', secret: 'never-store-without-confirmation', tokenRefreshReady: true }) });
  assert.equal(unconfirmedCredential.status, 400); assert.equal(((await unconfirmedCredential.json()) as any).error, 'OPERATOR_CONFIRMATION_REQUIRED');
  const webhookSecret = 'https://chat.googleapis.test/v1/spaces/proof/messages?key=proof';
  const storedChat = await post('/credentials/store', { adapterId: 'google_chat', scopes: ['chat.messages.create'], secret: webhookSecret, tokenRefreshReady: true, operatorConfirmed: true });
  assert.equal(storedChat.data.clearTextReturned, false); assert.ok(!JSON.stringify(storedChat).includes(webhookSecret));
  assert.equal((await get('/readiness')).data.adapters.find((a: any) => a.adapterId === 'google_chat').configured, true);
  const gmailCred = (await post('/credentials/register', { adapterId: 'gmail', scopes: ['gmail.send'], secretReference: 'env:TEST_GMAIL_TOKEN', tokenRefreshReady: true })).data; assert.equal(gmailCred.secretStored, false); assert.equal(gmailCred.configured, true);
  // TEST_GMAIL_TOKEN is not set in env, so the secret is unresolvable. Readiness
  // must therefore report gmail CONFIG_REQUIRED (never READY) so readiness matches
  // execution, which also returns CONFIG_REQUIRED for the unresolvable ref.
  const gmailReady = (await get('/readiness')).data.adapters.find((a: any) => a.adapterId === 'gmail'); assert.equal(gmailReady.secretResolvable, false); assert.equal(gmailReady.configured, false); assert.equal(gmailReady.status, 'CONFIG_REQUIRED'); assert.equal(gmailReady.morningGate, 'CONFIG_REQUIRED');
  const blocked = (await post('/proposals', { adapterId: 'gmail', actionKind: 'send', naturalLanguageRequest: 'send email', owner: '', resources: [], blockers: [] })).data; assert.equal(blocked.capacityDecision, 'defer');
  const blockedApprove = (await post(`/proposals/${blocked.proposalId}/approve`, { operatorConfirmed: true })).data; assert.equal(blockedApprove.state, 'BLOCKED');
  const proposal = (await post('/proposals', { adapterId: 'gmail', actionKind: 'send', naturalLanguageRequest: 'send approved email', owner: 'operator', resources: ['gmail credential', 'recipient confirmed'], blockers: [], payload: { to: 'test@example.com', subject: 'test', body: 'hello' } })).data; assert.equal(proposal.state, 'PROPOSED'); assert.equal(proposal.evidencePacketRequired, true); assert.equal(proposal.digitalTwinObjectsRequired, true);
  const approved = (await post(`/proposals/${proposal.proposalId}/approve`, { operatorConfirmed: true, approvedBy: 'forged-body-name' })).data; assert.equal(approved.state, 'APPROVED'); assert.equal(approved.approvedBy, 'connector-test-operator'); assert.equal(approved.approvalAuthMethod, 'SESSION');
  const gmailExec = (await post(`/proposals/${proposal.proposalId}/execute`, { operatorConfirmed: true })).data; assert.equal(gmailExec.state, 'CONFIG_REQUIRED'); assert.equal(gmailExec.providerTransportExecuted, false); assert.match(gmailExec.summary, /Credential secret reference/);
  process.env.TEST_GMAIL_TOKEN = 'scope-proof-token';
  await post('/credentials/register', { adapterId: 'gmail', scopes: ['https://www.googleapis.com/auth/spreadsheets.readonly'], secretReference: 'env:TEST_GMAIL_TOKEN', tokenRefreshReady: true });
  const sheetsProposal = (await post('/proposals', { adapterId: 'gmail', actionKind: 'apply', providerServiceId: 'google_sheets', providerActionId: 'updateValues', naturalLanguageRequest: 'update the approved sheet range', owner: 'operator', resources: ['spreadsheet target', 'exact proposed values'], payload: { spreadsheetId: 'sheet-1', range: 'Ops!A1:B2', values: [['a','b']], proposedDiff: { range: 'Ops!A1:B2' }, targetStateReceipt: 'sha256:prior-range' } })).data;
  await post(`/proposals/${sheetsProposal.proposalId}/approve`, { operatorConfirmed: true });
  const scopeBlocked = (await post(`/proposals/${sheetsProposal.proposalId}/execute`, { operatorConfirmed: true })).data; assert.equal(scopeBlocked.state, 'BLOCKED'); assert.equal(scopeBlocked.providerTransportExecuted, false); assert.match(scopeBlocked.summary, /exact required capability scope/);
  const osCred = (await post('/credentials/register', { adapterId: 'os_terminal', scopes: ['terminal.allowlisted'], secretReference: 'env:SOLOMON_OS_TERMINAL_APPROVED', tokenRefreshReady: true })).data; assert.equal(osCred.secretStored, false);
  // SOLOMON_OS_TERMINAL_APPROVED IS set in the test env, so this secret resolves
  // and readiness correctly reports the adapter READY for operator-confirmed proposals.
  const osReady = (await get('/readiness')).data.adapters.find((a: any) => a.adapterId === 'os_terminal'); assert.equal(osReady.secretResolvable, true); assert.equal(osReady.configured, true); assert.equal(osReady.morningGate, 'READY_FOR_OPERATOR_CONFIRMED_PROPOSALS');
  const osProposal = (await post('/proposals', { adapterId: 'os_terminal', actionKind: 'terminal_command', naturalLanguageRequest: 'show current workspace', owner: 'operator', resources: ['local machine permission'], blockers: [], payload: { commandId: 'pwd' } })).data;
  await post(`/proposals/${osProposal.proposalId}/approve`, { operatorConfirmed: true });
  const osExec = (await post(`/proposals/${osProposal.proposalId}/execute`, { operatorConfirmed: true })).data; assert.equal(osExec.state, 'EXECUTED'); assert.equal(osExec.providerTransportExecuted, true); assert.equal(osExec.output.commandId, 'pwd'); assert.ok(String(osExec.output.stdout).length > 0);
  // A completed proposal is terminal: it cannot be re-approved and replayed as
  // a duplicate external action.
  const replayApproval = await fetch(`${base}/proposals/${osProposal.proposalId}/approve`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-tenant-id': 'tenant-a' }, body: JSON.stringify({ operatorConfirmed: true }) });
  assert.equal(replayApproval.status, 400);
  assert.equal((await replayApproval.json() as any).error, 'PROPOSAL_NOT_APPROVABLE');
  const smsProposal = (await post('/proposals', { adapterId: 'sms_twilio', actionKind: 'send', naturalLanguageRequest: 'send sms', owner: 'operator', resources: ['recipient confirmed'], blockers: [] })).data; const smsApproved = (await post(`/proposals/${smsProposal.proposalId}/approve`, { operatorConfirmed: true })).data; assert.equal(smsApproved.state, 'APPROVED'); const smsExec = (await post(`/proposals/${smsProposal.proposalId}/execute`, { operatorConfirmed: true })).data; assert.equal(smsExec.state, 'CONFIG_REQUIRED'); assert.equal(smsExec.providerTransportExecuted, false);
  const otherAudits = await fetch(`${base}/audits`, { headers: { 'x-tenant-id': 'tenant-b' } }); assert.equal(otherAudits.status, 403); assert.equal((await otherAudits.json() as any).error, 'AUTHENTICATED_TENANT_MISMATCH');
  const audits = (await get('/audits')).data; assert.ok(audits.length >= 7); assert.ok(audits.every((a: any) => a.tenantId === 'tenant-a'));
  console.log('connector orchestration runtime test passed');
}
main().catch((e) => { console.error(e); process.exitCode = 1; }).finally(() => server?.close());
