// COMMS RELEASE BINDING (WP1 retrofit, governance-control finding #13).
//
// At the base (6ff40366) "send the acks" POSTed {operatorConfirmed:true} and releaseQueuedAcks sent EVERY
// ACK_QUEUED event — iMessage, WhatsApp, groups — with userId:'operator' as a literal, not bound to what the
// operator heard, from any caller that could assert the boolean. Now:
//   CRB-01 the literal 'operator' approver is gone from the release lane;
//   CRB-02 the legacy {operatorConfirmed:true} release answers 409 use_release_proposal when enforced, and keeps
//          its legacy behaviour when not;
//   CRB-03 POST /api/comms/acks/release-proposal computes {count, masked recipients, manifestHash} and proposes
//          through the broker (origin 'comms-release'; YELLOW, RED for 5+ recipients or any group thread);
//   CRB-04 the queue changing between proposal and confirm → NOTHING is sent ('The queue changed…');
//   CRB-05 an exact manifest match releases exactly the manifest's events, approver = the confirming principal;
//   CRB-06 an unverified confirm → NEEDS_OWNER, nothing sent;
//   CRB-07 SOLOMON_DEVICE_SEND_ENABLED is still required.
// Hermetic: the per-event transport is a spy at the OS boundary (no osascript, no browser).

import { readFileSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createResultsHarness, initMetaGovernanceTestRuntime, bootstrapMetaGovernanceStorage } from '../meta-governance/setup.js';

initMetaGovernanceTestRuntime('comms-release-binding-');
process.env.NODE_ENV = 'test';
const NONCE = 'cd'.repeat(32);
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

async function main(): Promise<void> {
  await bootstrapMetaGovernanceStorage();
  const h = createResultsHarness('COMMS RELEASE BINDING');
  h.start();

  // ── CRB-01 static: the literal approver is gone ──
  const src = readFileSync(join(root, 'server/src/runtime/comms-autopilot.ts'), 'utf8');
  const literal = src.match(/userId\s*:\s*['"]operator['"]/g) ?? [];
  h.check("CRB-01 the release lane no longer records the literal 'operator' approver", literal.length === 0, `${literal.length} literal(s)`);

  const { default: express } = await import('../../server/node_modules/express/index.js') as unknown as { default: any };
  const contracts = await import('../../server/src/runtime/control-surface/contracts.js');
  const ledger = await import('../../server/src/runtime/comms-ledger.js');
  const autopilot = await import('../../server/src/runtime/comms-autopilot.js') as Record<string, any>;
  const { commsRouter } = await import('../../server/src/routes/comms.js');

  const app = express();
  app.use(express.json());
  app.use((_req: any, res: any, next: any) => { res.locals.authSession = { sessionId: 's', sessionToken: 't', expiresAt: '2099-01-01T00:00:00.000Z', account: { id: 'acct-owner', role: 'ROOT', defaultTenantId: 'primary' } }; next(); });
  app.use('/api/comms', commsRouter);
  const server = await new Promise<any>((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  const base = `http://127.0.0.1:${server.address().port}/api/comms`;
  const post = async (path: string, body: unknown, headers: Record<string, string> = {}) => {
    const r = await fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
    let json: any = null; try { json = await r.json(); } catch { json = null; }
    return { status: r.status, body: json };
  };

  try {
    // ── CRB-02 legacy release ──
    delete process.env.SOLOMON_DESKTOP_CONTROL_NONCE; delete process.env.SOLOMON_VOICE_ATTESTATION_KEY; delete process.env.SOLOMON_CS_ENFORCE;
    const legacyOff = await post('/acks/release', { operatorConfirmed: true });
    h.check('CRB-02 unenforced (headless) legacy release keeps its legacy behaviour', legacyOff.status === 200, `status ${legacyOff.status}`);
    process.env.SOLOMON_DESKTOP_CONTROL_NONCE = NONCE;
    const legacyOn = await post('/acks/release', { operatorConfirmed: true }, { 'x-solomon-desktop-nonce': NONCE });
    h.check('CRB-02 enforced legacy release → 409 use_release_proposal', legacyOn.status === 409 && legacyOn.body?.error === 'use_release_proposal', `status ${legacyOn.status} ${JSON.stringify(legacyOn.body).slice(0, 120)}`);
    h.check('CRB-02b the 409 names the proposal fallback so a client can move to it (WP8 wires the app button)', legacyOn.body?.data?.fallback?.propose?.path === '/api/comms/acks/release-proposal' && /\/api\/control\/proposals\/.+\/confirm/.test(String(legacyOn.body?.data?.fallback?.confirm?.path ?? '')), JSON.stringify(legacyOn.body?.data ?? null).slice(0, 160));

    if (typeof autopilot.__setAckReleaseTransportForTests !== 'function') {
      h.check('CRB-03 release-proposal route + manifest binding exist', false, 'no /acks/release-proposal and no manifest binding at this revision');
    } else {
      const { registerAuthoritySpine } = await import('../../server/src/runtime/control-surface/authority/register.js');
      contracts.resetControlSurfaceForTests();
      const spine = registerAuthoritySpine({ startTimers: false });
      const sent: Array<{ eventId: string; approver: string }> = [];
      autopilot.__setAckReleaseTransportForTests(async (event: { id: string }, ctx: { approverUserId: string }) => {
        sent.push({ eventId: event.id, approver: ctx.approverUserId });
        return { outcome: 'SENT', detail: 'spy transport: verified landed' };
      });
      process.env.SOLOMON_DEVICE_SEND_ENABLED = 'true';
      const T = 'primary';
      const e1 = ledger.appendCommsEvent({ tenantId: T, channel: 'imessage', direction: 'IN', contactHandle: '+16025551212', contactLabel: 'Maria Lopez', threadKey: '+16025551212', summary: 'open sunday?', state: 'ACK_QUEUED', ackDraft: 'Got it — will reply shortly.' });
      const e2 = ledger.appendCommsEvent({ tenantId: T, channel: 'imessage', direction: 'IN', contactHandle: 'vito@example.com', contactLabel: 'Vito', threadKey: 'vito@example.com', summary: 'order?', state: 'ACK_QUEUED', ackDraft: 'Thanks, on it.' });

      // ── CRB-03 proposal with a manifest ──
      const prop = await post('/acks/release-proposal', { conversationId: 'conv-acks' }, { 'x-solomon-desktop-nonce': NONCE });
      const manifest = prop.body?.data?.manifest;
      const proposal = prop.body?.data?.proposal;
      h.check('CRB-03 release-proposal → 202 PROPOSED via origin comms-release', prop.status === 202 && proposal?.origin === 'comms-release' && proposal?.status === 'PENDING', `status ${prop.status} ${JSON.stringify(prop.body).slice(0, 200)}`);
      h.check('CRB-03 manifest = {count, masked recipients, manifestHash}', manifest?.count === 2 && /^[0-9a-f]{64}$/.test(String(manifest?.manifestHash)) && Array.isArray(manifest?.recipients) && manifest.recipients.length === 2, JSON.stringify(manifest));
      h.check('CRB-03 recipients are masked (no raw handle)', !JSON.stringify(manifest?.recipients ?? []).includes('6025551212') && !JSON.stringify(manifest?.recipients ?? []).includes('vito@example.com'), JSON.stringify(manifest?.recipients));
      h.check('CRB-03 two 1:1 recipients → YELLOW', proposal?.riskTier === 'YELLOW', proposal?.riskTier);
      h.check('CRB-03 nothing sent at proposal time', sent.length === 0, `sent ${sent.length}`);

      // ── CRB-06 an unverified confirm ──
      const stranger = { ...contracts.nonePrincipal(T, 'acct-owner', 'owner_mismatch', true), kind: 'unverified_voice' as const };
      const sy = await spine.broker.resolveReply({ tenantId: T, userId: 'acct-owner', conversationId: 'conv-acks', utterance: 'yes, send it', principal: stranger });
      h.check('CRB-06 an unverified "yes, send it" → NEEDS_OWNER, nothing sent', sy.outcome === 'NEEDS_OWNER' && sent.length === 0, `outcome ${sy.outcome}`);

      // ── CRB-04 the queue changes between proposal and confirm ──
      const e3 = ledger.appendCommsEvent({ tenantId: T, channel: 'imessage', direction: 'IN', contactHandle: '+15205550000', threadKey: '+15205550000', summary: 'hello', state: 'ACK_QUEUED', ackDraft: 'Hi — back soon.' });
      const operator = { ...contracts.nonePrincipal(T, 'acct-owner', 'desktop_nonce', true), kind: 'operator_typed' as const };
      const changed = await spine.broker.confirmById({ tenantId: T, proposalId: proposal.proposalId, principal: operator });
      h.check('CRB-04 queue changed → nothing sent', sent.length === 0, `sent ${sent.length}`);
      h.check("CRB-04 …and it says so ('The queue changed since you approved it; nothing was sent.')", changed.continuation?.status === 'FAILED' && /queue changed since you approved it; nothing was sent/i.test(changed.spoken), `${changed.outcome} ${changed.continuation?.status} ${changed.spoken}`);
      h.check('CRB-04 the proposal is recorded FAILED', changed.proposal?.status === 'FAILED', String(changed.proposal?.status));
      ledger.updateCommsEventState(T, e3.id, 'ACK_FAILED'); // take the late arrival out of the queue again

      // ── CRB-05 exact match releases exactly the manifest, approver = the confirming principal ──
      const prop2 = await post('/acks/release-proposal', { conversationId: 'conv-acks' }, { 'x-solomon-desktop-nonce': NONCE });
      const ok = await spine.broker.confirmById({ tenantId: T, proposalId: prop2.body?.data?.proposal?.proposalId, principal: operator });
      const ids = sent.map((s) => s.eventId).sort();
      h.check('CRB-05 matched manifest → exactly the manifest events are released', ok.outcome === 'CONFIRMED' && ok.continuation?.status === 'EXECUTED' && JSON.stringify(ids) === JSON.stringify([e1.id, e2.id].sort()), `${ok.outcome} ${ok.continuation?.status} ${JSON.stringify(ids)}`);
      h.check('CRB-05 the approver is the confirming principal (not a literal)', sent.length === 2 && sent.every((s) => s.approver === 'acct-owner'), JSON.stringify(sent.map((s) => s.approver)));
      h.check('CRB-05 released events flip to ACK_SENT', ledger.listCommsEventsByState(T, 'ACK_QUEUED').length === 0, `${ledger.listCommsEventsByState(T, 'ACK_QUEUED').length} still queued`);

      // ── CRB-03b 5+ recipients or a group thread → RED with a challenge ──
      for (let i = 0; i < 5; i += 1) ledger.appendCommsEvent({ tenantId: T, channel: 'imessage', direction: 'IN', contactHandle: `+1520555010${i}`, threadKey: `+1520555010${i}`, summary: 'hi', state: 'ACK_QUEUED', ackDraft: 'Back soon.' });
      const bulk = await post('/acks/release-proposal', { conversationId: 'conv-bulk' }, { 'x-solomon-desktop-nonce': NONCE });
      h.check('CRB-03b 5+ recipients → RED with a challenge', bulk.status === 202 && bulk.body?.data?.proposal?.riskTier === 'RED' && typeof bulk.body?.data?.proposal?.challenge === 'string', JSON.stringify(bulk.body?.data?.proposal ?? bulk.body).slice(0, 160));
      await spine.broker.cancel({ tenantId: T, proposalId: bulk.body?.data?.proposal?.proposalId, principal: operator });
      for (const e of ledger.listCommsEventsByState(T, 'ACK_QUEUED')) ledger.updateCommsEventState(T, e.id, 'ACK_FAILED');
      ledger.appendCommsEvent({ tenantId: T, channel: 'whatsapp', direction: 'IN', contactHandle: '52999', threadKey: 'group:Family', summary: 'hola', state: 'ACK_QUEUED', ackDraft: 'Recibido.' });
      const group = await post('/acks/release-proposal', { conversationId: 'conv-group' }, { 'x-solomon-desktop-nonce': NONCE });
      h.check('CRB-03b any group thread → RED', group.status === 202 && group.body?.data?.proposal?.riskTier === 'RED', String(group.body?.data?.proposal?.riskTier));

      // ── CRB-07 the send switch is still required ──
      process.env.SOLOMON_DEVICE_SEND_ENABLED = 'false';
      const off = await post('/acks/release-proposal', { conversationId: 'conv-off' }, { 'x-solomon-desktop-nonce': NONCE });
      h.check('CRB-07 SOLOMON_DEVICE_SEND_ENABLED off → the proposal is refused (409), nothing proposed', off.status === 409 && off.body?.error === 'device_send_disabled', `status ${off.status}`);
      // …and a proposal confirmed after the switch went off still sends nothing.
      process.env.SOLOMON_DEVICE_SEND_ENABLED = 'true';
      const late = await post('/acks/release-proposal', { conversationId: 'conv-late' }, { 'x-solomon-desktop-nonce': NONCE });
      process.env.SOLOMON_DEVICE_SEND_ENABLED = 'false';
      const sentBefore = sent.length;
      const lateConfirm = await spine.broker.confirmById({ tenantId: T, proposalId: late.body?.data?.proposal?.proposalId, principal: operator, typedChallenge: late.body?.data?.proposal?.challenge ?? undefined });
      h.check('CRB-07 switch turned off before confirm → nothing sent', sent.length === sentBefore && /switched off/i.test(lateConfirm.spoken), `${lateConfirm.outcome} ${lateConfirm.spoken.slice(0, 120)}`);

      autopilot.__setAckReleaseTransportForTests(null);
      spine.stop();
    }
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }
  h.finish();
  process.exit(0);
}

main().catch((e) => { console.error(e); process.exit(1); });
