// Proof of the credential-login voice command: parse "log into X", ground it against the
// vault, propose→confirm, and only yield a confirmed (actionConfirmed) request on an
// explicit yes. No browser, no secret — this decides WHAT to do; the gated lane does it.
import { createResultsHarness, initMetaGovernanceTestRuntime } from '../meta-governance/setup.js';

initMetaGovernanceTestRuntime('solomon-loginvoice-');

async function main(): Promise<void> {
  const vault = await import('../../server/src/storage/credentials-vault.js');
  const cmd = await import('../../server/src/runtime/credential-login-voice-command.js');
  const h = createResultsHarness('CREDENTIAL LOGIN VOICE COMMAND');
  h.start();

  // Seed vault credentials the command can ground against.
  vault.storeCredential({ service: 'Shopify', username: 'owner@shop.test', secret: 's1', loginUrl: 'https://shop.myshopify.com/admin' });
  vault.storeCredential({ service: 'authorize.net', username: 'ops@merch.test', secret: 's2', loginUrl: 'https://account.authorize.net/' });
  cmd.__resetLoginVoiceCommands();

  // VLV-01 parse extracts the service phrase across phrasings
  h.check('VLV-01 parses "log into my Shopify"', cmd.parseLoginPhrase('log into my Shopify') === 'shopify', String(cmd.parseLoginPhrase('log into my Shopify')));
  h.check('VLV-02 parses "sign in to authorize dot net"', cmd.parseLoginPhrase('sign in to authorize dot net') === 'authorize dot net', String(cmd.parseLoginPhrase('sign in to authorize dot net')));
  h.check('VLV-03 non-login utterance parses to null', cmd.parseLoginPhrase('what is our revenue today') === null, '');

  // VLV-03b THE PRE-ROUTER HIJACK (observed on the operator's build, 2026-09-22): this lane
  // runs BEFORE the router and a match CLAIMS the turn, so every one of these must parse to
  // null or the real request never gets routed. The supercar line is the verbatim utterance
  // that produced "I don't have a saved login for source programs you find while researching
  // to help you achive my goal" instead of a render.
  const mustNotClaim: Array<[string, string]> = [
    ['supercar render with open source programs', 'make a render of a supercar and use open source programs you find while researching to help you achieve my goal'],
    ['open source mid-sentence', 'open source is important to us'],
    ['open the dashboard (a surface command)', 'open the dashboard'],
    ['open-ended prose', 'I want an open ended answer about pricing'],
    ['connect the dots (a reasoning ask)', 'connect the dots between these two reports'],
    ['connect mid-sentence', 'please connect the findings to the revenue numbers'],
    ['render ask naming a tool', 'render me an unreal engine grade supercar using blender and texture packs you find online'],
  ];
  for (const [label, utterance] of mustNotClaim) {
    const got = cmd.parseLoginPhrase(utterance);
    h.check(`VLV-03b login lane declines: ${label}`, got === null, `claimed "${String(got)}"`);
  }

  // VLV-03c real login commands still parse, including behind a wake word / courtesy prefix.
  const mustClaim: Array<[string, string, string]> = [
    ['bare imperative', 'log into clover', 'clover'],
    ['wake word prefix', 'solomon, log into clover', 'clover'],
    ['courtesy prefix', 'can you please sign in to gmail', 'gmail'],
    ['connect + preposition', 'connect to authorize dot net', 'authorize dot net'],
    ['open + preposition', 'open into shopify', 'shopify'],
  ];
  for (const [label, utterance, expected] of mustClaim) {
    const got = cmd.parseLoginPhrase(utterance);
    h.check(`VLV-03c login lane still claims: ${label}`, got === expected, `got "${String(got)}" want "${expected}"`);
  }

  // VLV-04 propose grounds against the vault + reads back the masked user
  const p1 = cmd.proposeCredentialLogin('c1', 'log into my Shopify');
  h.check('VLV-04 proposes a stored service, reading back the masked username',
    p1.status === 'PROPOSED' && p1.service === 'shopify' && /\*/.test((p1 as any).maskedUser) && /say yes/i.test((p1 as any).spoken), JSON.stringify(p1));

  // VLV-05 "authorize dot net" resolves to the stored authorize.net credential
  const p2 = cmd.proposeCredentialLogin('c2', 'connect to authorize dot net');
  h.check('VLV-05 "authorize dot net" grounds to authorize.net', p2.status === 'PROPOSED' && p2.service === 'authorize.net', JSON.stringify(p2));

  // VLV-06 a service with no stored credential is refused (never proposes a login it can't do)
  const p3 = cmd.proposeCredentialLogin('c3', 'log into Netflix');
  h.check('VLV-06 unstored service → NO_CREDENTIAL', p3.status === 'NO_CREDENTIAL' && /don't have a saved login/i.test((p3 as any).spoken), JSON.stringify(p3));

  // VLV-07 confirmation requires an explicit yes → yields actionConfirmed + a fresh approvalId
  const c1 = cmd.resolveCredentialLoginConfirmation('c1', 'yes');
  h.check('VLV-07 "yes" yields a confirmed request (actionConfirmed + approvalId)',
    c1.status === 'CONFIRMED' && c1.actionConfirmed === true && typeof c1.approvalId === 'string' && c1.service === 'shopify', JSON.stringify(c1));

  // VLV-08 the proposal is consumed once (a second yes does nothing)
  h.check('VLV-08 proposal consumed once', cmd.resolveCredentialLoginConfirmation('c1', 'yes').status === 'NONE', '');

  // VLV-09 "no" cancels, nothing confirmed
  const c2 = cmd.resolveCredentialLoginConfirmation('c2', 'no');
  h.check('VLV-09 "no" cancels the login', c2.status === 'CANCELLED', JSON.stringify(c2));

  // VLV-10 an ambiguous/neither reply leaves the proposal standing (no accidental login)
  cmd.proposeCredentialLogin('c4', 'log into Shopify');
  h.check('VLV-10 a non-yes/no reply does not confirm', cmd.resolveCredentialLoginConfirmation('c4', 'what time is it').status === 'NONE' && cmd.hasPendingLogin('c4'), '');

  // VLV-11 proposals expire (a confirmation is a reply, not a standing order)
  let t = 1_000_000;
  cmd.__setLoginVoiceClock(() => t);
  cmd.proposeCredentialLogin('c5', 'log into Shopify');
  t += 11 * 60 * 1000; // 11 minutes later
  h.check('VLV-11 a stale proposal expires', cmd.resolveCredentialLoginConfirmation('c5', 'yes').status === 'EXPIRED', '');

  cmd.__resetLoginVoiceCommands();

  // VLV-12 THE OWNER GATE ON CREDENTIAL INJECTION (contract cs-v2 mayCommitLegacy). In an enforced turn a
  // "yes" from a voice that is not the verified owner must NOT yield actionConfirmed — the vault secret is
  // injected only for the owner's verified voice or a typed confirmation — and the proposal stays standing.
  const contracts = await import('../../server/src/runtime/control-surface/contracts.js');
  const turn = await import('../../server/src/runtime/credential-login-turn.js');
  const stranger = { ...contracts.nonePrincipal('primary', 'operator', 'owner_mismatch', true), kind: 'unverified_voice' as const };
  const owner = { ...contracts.nonePrincipal('primary', 'operator', 'owner_match', true), kind: 'owner_voice' as const, decisionId: 'dec_vlv12' };
  // The owner's decision is spent through the registered verifier's replay store (fail closed without one).
  const { createPrincipalVerifier } = await import('../../server/src/runtime/control-surface/authority/principal-verifier.js');
  contracts.resetControlSurfaceForTests();
  contracts.registerControlService(contracts.CS_KEYS.principal, createPrincipalVerifier({ env: {} }));
  cmd.proposeCredentialLogin('c6', 'log into Shopify');
  const refusedYes = contracts.runWithTurnPrincipal(stranger, () => cmd.resolveCredentialLoginConfirmation('c6', 'yes'));
  h.check('VLV-12a an unverified "yes" does NOT confirm a vault sign-in', refusedYes.status !== 'CONFIRMED', JSON.stringify(refusedYes));
  h.check('VLV-12b the refusal says who may confirm', /only sign in for my owner's verified voice or a typed confirmation/i.test((refusedYes as { spoken?: string }).spoken ?? ''), JSON.stringify(refusedYes));
  h.check('VLV-12c the proposal stays standing for the owner', cmd.hasPendingLogin('c6'), '');
  const ownerYes = contracts.runWithTurnPrincipal(owner, () => cmd.resolveCredentialLoginConfirmation('c6', 'yes'));
  h.check('VLV-12d the verified owner\'s "yes" confirms', ownerYes.status === 'CONFIRMED' && (ownerYes as { actionConfirmed?: boolean }).actionConfirmed === true, JSON.stringify(ownerYes));
  // The turn glue speaks the refusal and never hands back an execute thunk.
  cmd.proposeCredentialLogin('c7', 'log into Shopify');
  const plan = contracts.runWithTurnPrincipal(stranger, () => turn.planCredentialLoginTurn({ conversationId: 'c7', transcript: 'yes', tenantId: 'primary', userId: 'operator', dispatch: async () => ({ status: 'LIVE', reason: '' }) }));
  h.check('VLV-12e the login turn refuses (handled, spoken, no execute) for an unverified yes', plan.handled === true && !plan.execute && /verified voice/i.test(plan.spoken ?? ''), JSON.stringify({ handled: plan.handled, spoken: plan.spoken, execute: typeof plan.execute }));

  // VLV-13 ONE GRAMMAR: ambient 'okay'/'sure'/'go' is not a yes to inject credentials, and a negated yes cancels.
  cmd.proposeCredentialLogin('c8', 'log into Shopify');
  const okay = cmd.resolveCredentialLoginConfirmation('c8', 'okay');
  h.check('VLV-13a "okay" does not inject credentials', okay.status === 'NONE' && cmd.hasPendingLogin('c8'), JSON.stringify(okay));
  const negatedYes = cmd.resolveCredentialLoginConfirmation('c8', "yes, but don't sign in yet");
  h.check('VLV-13b "yes, but don\'t sign in yet" cancels', negatedYes.status === 'CANCELLED', JSON.stringify(negatedYes));

  // VLV-14 ONE ATTESTED DECISION INJECTS ONCE: the owner decision that confirmed c6 cannot confirm another
  // sign-in (a second request carrying the same token); the proposal stays standing for a fresh decision.
  cmd.proposeCredentialLogin('c9', 'log into Shopify');
  const replayYes = contracts.runWithTurnPrincipal({ ...owner }, () => cmd.resolveCredentialLoginConfirmation('c9', 'yes'));
  h.check('VLV-14a a replayed owner decision does NOT inject credentials', replayYes.status === 'NEEDS_OWNER' && cmd.hasPendingLogin('c9'), JSON.stringify(replayYes));
  const freshYes = contracts.runWithTurnPrincipal({ ...owner, decisionId: 'dec_vlv14' }, () => cmd.resolveCredentialLoginConfirmation('c9', 'yes'));
  h.check('VLV-14b a fresh owner decision confirms', freshYes.status === 'CONFIRMED', JSON.stringify(freshYes));
  contracts.resetControlSurfaceForTests();
  cmd.proposeCredentialLogin('c10', 'log into Shopify');
  const noVerifier = contracts.runWithTurnPrincipal({ ...owner, decisionId: 'dec_vlv14c' }, () => cmd.resolveCredentialLoginConfirmation('c10', 'yes'));
  h.check('VLV-14c owner voice fails closed with no verifier registered', noVerifier.status === 'NEEDS_OWNER', JSON.stringify(noVerifier));

  cmd.__resetLoginVoiceCommands();
  h.finish();
  process.exit(0);
}

void main();
