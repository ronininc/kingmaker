// Proof of the login-turn glue: propose → confirm → (register approval) → dispatch, with
// an injected dispatch (no real browser). Proves the confirmed path registers the operator
// approval so the gate actually passes at dispatch time.
import { createResultsHarness, initMetaGovernanceTestRuntime } from '../meta-governance/setup.js';

initMetaGovernanceTestRuntime('solomon-loginturn-');

async function main(): Promise<void> {
  const vault = await import('../../server/src/storage/credentials-vault.js');
  const gate = await import('../../server/src/runtime/credential-access-gate.js');
  const turn = await import('../../server/src/runtime/credential-login-turn.js');
  const cmd = await import('../../server/src/runtime/credential-login-voice-command.js');
  const h = createResultsHarness('CREDENTIAL LOGIN TURN');
  h.start();

  vault.storeCredential({ service: 'Shopify', username: 'owner@shop.test', secret: 's1', loginUrl: 'https://shop.myshopify.com/admin' });
  gate.__resetCredentialGateForTests();
  cmd.__resetLoginVoiceCommands();

  const ID = { conversationId: 'k1', tenantId: 'primary', userId: 'operator' };
  // Dispatch stand-in that PROVES the gate now allows the action (approval registered).
  const seen: any = {};
  const dispatch = async (i: any) => {
    seen.args = i;
    gate.assertVaultActionAllowed({ tenantId: i.tenantId, userId: i.userId, service: i.service, action: 'login', actionConfirmed: i.actionConfirmed, approvalId: i.approvalId });
    return { status: 'LIVE', reason: '' };
  };

  // CLT-01 a login utterance is claimed and proposes (no execute yet)
  const p = turn.planCredentialLoginTurn({ ...ID, transcript: 'log into my Shopify', dispatch });
  h.check('CLT-01 login proposal is handled + reads back, no execute yet', p.handled && !p.execute && /say yes/i.test(p.spoken || ''), JSON.stringify(p));

  // CLT-02 "yes" is claimed, speaks immediately, and returns an execute thunk
  const c = turn.planCredentialLoginTurn({ ...ID, transcript: 'yes', dispatch });
  h.check('CLT-02 "yes" yields immediate spoken + a background execute', c.handled && typeof c.execute === 'function' && /signing into shopify/i.test(c.spoken || ''), JSON.stringify({ handled: c.handled, spoken: c.spoken }));

  // CLT-03 execute registers the approval so the gate PASSES, and dispatches with actionConfirmed
  let execErr: string | null = null;
  let execResult: any = null;
  try { execResult = await c.execute!(); } catch (e) { execErr = String(e); }
  h.check('CLT-03 execute dispatches with actionConfirmed + a valid approval (gate passes)',
    execErr === null && execResult?.status === 'LIVE' && seen.args?.actionConfirmed === true && typeof seen.args?.approvalId === 'string', `err=${execErr} args=${JSON.stringify(seen.args)}`);

  // CLT-04 a non-login utterance is NOT claimed
  const n = turn.planCredentialLoginTurn({ ...ID, transcript: 'what is our revenue today', dispatch });
  h.check('CLT-04 non-login utterance is not claimed', n.handled === false && n.spoken === null, JSON.stringify(n));

  // CLT-05 a service with no stored credential is claimed but refuses (no execute)
  const no = turn.planCredentialLoginTurn({ ...ID, transcript: 'log into Netflix', dispatch });
  h.check('CLT-05 unstored service is handled + refused, no execute', no.handled && !no.execute && /don't have a saved login/i.test(no.spoken || ''), JSON.stringify(no));

  // CLT-06 "no" after a proposal cancels
  turn.planCredentialLoginTurn({ ...ID, conversationId: 'k2', transcript: 'sign into Shopify', dispatch });
  const cancel = turn.planCredentialLoginTurn({ ...ID, conversationId: 'k2', transcript: 'no', dispatch });
  h.check('CLT-06 "no" cancels, no execute', cancel.handled && !cancel.execute && /won'?t sign into/i.test(cancel.spoken || ''), JSON.stringify(cancel));

  gate.__resetCredentialGateForTests();
  cmd.__resetLoginVoiceCommands();
  h.finish();
  process.exit(0);
}

void main();
