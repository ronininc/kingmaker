import assert from 'node:assert/strict';
import express from '../../server/node_modules/express/index.js';
import { localDeviceFallbackOrchestrationRouter } from '../../server/src/routes/local-device-fallback-orchestration.js';
import { requestedChannelIsUnsupported, matchDemoContact } from '../../server/src/runtime/local-device-fallback-orchestration.js';

process.env.NODE_ENV = 'test';

// Inject a role into res.locals.authSession so the router's requireRoles(['ROOT'])
// gate can be exercised without the full auth stack.
function appForRole(role: string) {
  const app = express();
  app.use((_req: any, res: any, next: any) => { res.locals.authSession = { account: { id: 'a1', username: 'op', role } }; next(); });
  app.use('/api/ldf', localDeviceFallbackOrchestrationRouter);
  return app;
}
const rootServer = appForRole('ROOT').listen(0);
const memberServer = appForRole('MEMBER').listen(0);
const rootBase = `http://127.0.0.1:${(rootServer.address() as any).port}/api/ldf`;
const memberBase = `http://127.0.0.1:${(memberServer.address() as any).port}/api/ldf`;

async function parse(res: any) { const t = await res.text(); try { return JSON.parse(t); } catch { return { ok: false, raw: t.slice(0, 60) }; } }
async function post(base: string, path: string, body: any) {
  const res = await fetch(`${base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { status: res.status, body: (await parse(res)) as any };
}
async function get(base: string, path: string) {
  const res = await fetch(`${base}${path}`);
  return { status: res.status, body: (await parse(res)) as any };
}

async function main() {
  await post(rootBase, '/test/reset', {});

  // ── pure helpers ──
  assert.equal(requestedChannelIsUnsupported('send an iMessage to Sarah'), true);
  assert.equal(requestedChannelIsUnsupported('send a WhatsApp message'), true);
  assert.equal(requestedChannelIsUnsupported('send an email'), false);
  assert.equal(matchDemoContact('my mom').state, 'CONTACT_MATCH_CONFIRMED');
  assert.equal(matchDemoContact('mom and dad').state, 'CONTACT_MATCH_AMBIGUOUS');
  assert.equal(matchDemoContact('nobody-here').state, 'CONTACT_MATCH_REQUIRED');

  // ── discover: unsupported iMessage fails closed as that connector, then offers
  //    approved local-device alternatives. NEVER routed to Gmail automatically. ──
  const discover = await post(rootBase, '/discover', { requestedChannel: 'iMessage', requestedRecipientText: 'my mom', requestedMessageText: 'Would you like to come to dinner?' });
  assert.equal(discover.body.data.requestedChannelState, 'UNSUPPORTED_CHANNEL');
  assert.equal(discover.body.data.connectorFailClosed, true);
  assert.equal(discover.body.data.fallbackState, 'LOCAL_DEVICE_FALLBACK_AVAILABLE');
  assert.equal(discover.body.data.contactMatch.state, 'CONTACT_MATCH_CONFIRMED');
  assert.equal(discover.body.data.contactMatch.matches[0], 'Mom');
  const candidates = discover.body.data.candidates as any[];
  assert.ok(candidates.length > 0);
  // Every candidate is an AVAILABLE governed option — none auto-selected/sent.
  assert.ok(candidates.every((c) => c.readinessState === 'LOCAL_DEVICE_FALLBACK_AVAILABLE' && c.noSilentSend === true));
  // Instagram + Mail candidates exist and are proposal-only (no proven adapter).
  const instagram = candidates.find((c) => c.appId === 'instagram');
  const mail = candidates.find((c) => c.appId === 'apple_mail');
  assert.ok(instagram && instagram.adapterProven === false);
  assert.ok(mail && mail.capability === 'draft_create' && mail.adapterProven === false);

  // ── discover a SUPPORTED channel fails closed (use the connector path) ──
  const supported = await post(rootBase, '/discover', { requestedChannel: 'send an email' });
  assert.equal(supported.body.ok, false);

  // ── no silent recipient substitution: proposal without a recipient fails ──
  const noRecipient = await post(rootBase, '/proposals', { candidateId: instagram.candidateId, appId: 'instagram', recipient: '', messageBody: 'hi' });
  assert.equal(noRecipient.body.ok, false);

  // ── app not allowlisted fails closed ──
  const badApp = await post(rootBase, '/proposals', { candidateId: 'x', appId: 'tiktok', recipient: 'Mom', messageBody: 'hi' });
  assert.equal(badApp.body.ok, false);

  // ── Instagram candidate is proposal-only: propose → approve → execute stays
  //    proposal-only, nothing sent (no proven adapter). ──
  const proposal = await post(rootBase, '/proposals', { candidateId: instagram.candidateId, appId: 'instagram', recipient: 'Mom', messageBody: 'Would you like to come to dinner?' });
  assert.equal(proposal.status, 201);
  assert.equal(proposal.body.data.status, 'LOCAL_DEVICE_FALLBACK_PROPOSED');
  assert.equal(proposal.body.data.adapterProven, false);
  const proposalId = proposal.body.data.proposalId;

  // execution before approval is blocked (requires confirmation)
  const earlyExec = await post(rootBase, `/proposals/${proposalId}/execute`, { operatorConfirmed: true });
  assert.equal(earlyExec.body.data.state, 'BLOCKED');
  assert.equal(earlyExec.body.data.sent, false);

  // approval requires explicit channel approval
  const badApprove = await post(rootBase, `/proposals/${proposalId}/approve`, { operatorApprovedChannel: false });
  assert.equal(badApprove.body.ok, false);

  const approve = await post(rootBase, `/proposals/${proposalId}/approve`, { operatorApprovedChannel: true });
  assert.equal(approve.body.data.status, 'LOCAL_DEVICE_FALLBACK_REQUIRES_CONFIRMATION');

  // execute requires confirmation; with confirmation it stays proposal-only
  const noConfirm = await post(rootBase, `/proposals/${proposalId}/execute`, { operatorConfirmed: false });
  assert.equal(noConfirm.body.data.state, 'BLOCKED');
  const exec = await post(rootBase, `/proposals/${proposalId}/execute`, { operatorConfirmed: true });
  assert.equal(exec.body.data.sent, false);
  assert.equal(exec.body.data.noBackgroundSend, true);
  assert.equal(exec.body.data.state, 'LOCAL_DEVICE_FALLBACK_UNAVAILABLE');

  // ── audit required ──
  const audits = await get(rootBase, '/audits');
  assert.ok(audits.body.data.length > 0);
  assert.ok(audits.body.data.every((a: any) => a.messageStored === false));

  // ── readiness: allowlisted apps only; all proposal-only in demo ──
  const readiness = await get(rootBase, '/readiness');
  assert.equal(readiness.body.data.allowlistedAppsOnly, true);
  assert.equal(readiness.body.data.noBackgroundSend, true);
  assert.ok(readiness.body.data.allowlistedApps.every((a: any) => a.executionMode === 'PROPOSAL_ONLY'));

  // ── route ROOT gate: a non-ROOT session cannot reach the send path ──
  const memberProposal = await post(memberBase, '/proposals', { candidateId: 'x', appId: 'instagram', recipient: 'Mom', messageBody: 'hi' });
  assert.ok(memberProposal.status >= 400, `non-ROOT must be blocked from proposals, got ${memberProposal.status}`);

  console.log('local device fallback orchestration test passed');
}

main().catch((e) => { console.error(e); process.exitCode = 1; }).finally(() => { rootServer.close(); memberServer.close(); });
