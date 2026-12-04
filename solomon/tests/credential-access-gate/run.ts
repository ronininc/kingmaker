// Proof of the credential-access gate: the operator's governance model, fail-closed.
// Per-action vocal confirmation is ALWAYS required; persistent access needs approval +
// determinism proof; otherwise a fresh single-use approval is consumed per action.
import { createResultsHarness, initMetaGovernanceTestRuntime } from '../meta-governance/setup.js';

initMetaGovernanceTestRuntime('solomon-credgate-');

async function main(): Promise<void> {
  const gate = await import('../../server/src/runtime/credential-access-gate.js');
  const h = createResultsHarness('CREDENTIAL ACCESS GATE');
  h.start();

  const base = { tenantId: 'primary', userId: 'operator', service: 'openai', action: 'login' };
  const threw = (fn: () => unknown, needle: string): boolean => { try { fn(); return false; } catch (e) { return new RegExp(needle).test(String(e)); } };

  gate.__resetCredentialGateForTests();

  // CAG-01 no vocal confirmation ⇒ refused, even with a fresh approval present
  gate.registerOneTimeApproval({ tenantId: 'primary', userId: 'operator', approvalId: 'a1' });
  h.check('CAG-01 unconfirmed action is refused (vocal yes always required)',
    threw(() => gate.assertVaultActionAllowed({ ...base, actionConfirmed: false, approvalId: 'a1' }), 'CONFIRMATION_REQUIRED'), '');

  // CAG-02 confirmed but no grant + no approval ⇒ refused
  h.check('CAG-02 confirmed but no access + no approval is refused',
    threw(() => gate.assertVaultActionAllowed({ ...base, actionConfirmed: true }), 'APPROVAL_REQUIRED'), '');

  // CAG-03 single-use approval + confirmation ⇒ allowed once (per-use), then consumed
  gate.registerOneTimeApproval({ tenantId: 'primary', userId: 'operator', approvalId: 'a2' });
  const d3 = gate.assertVaultActionAllowed({ ...base, actionConfirmed: true, approvalId: 'a2' });
  h.check('CAG-03 single-use approval + confirm allows one action (PER_USE)', d3.allowed && d3.mode === 'PER_USE', d3.mode);
  h.check('CAG-04 the single-use approval is consumed (cannot be reused)',
    threw(() => gate.assertVaultActionAllowed({ ...base, actionConfirmed: true, approvalId: 'a2' }), 'APPROVAL_REQUIRED'), '');

  // CAG-05 grant WITHOUT determinism proof ⇒ still per-use (persistent not active)
  gate.grantVaultAccess({ tenantId: 'primary', userId: 'operator', approvalId: 'grant-1', authMethod: 'VOCAL' });
  h.check('CAG-05 grant alone (proof unmet) does NOT give persistent access',
    gate.isPersistentAccessActive('primary', 'operator') === false
    && threw(() => gate.assertVaultActionAllowed({ ...base, actionConfirmed: true }), 'APPROVAL_REQUIRED'), '');

  // CAG-06 grant + determinism proof ⇒ PERSISTENT: confirmation alone suffices, repeatedly
  gate.setVaultAuthorityProofResolver(() => true);
  h.check('CAG-06 persistent access active once approved + proof satisfied', gate.isPersistentAccessActive('primary', 'operator') === true, '');
  const d6a = gate.assertVaultActionAllowed({ ...base, actionConfirmed: true });
  const d6b = gate.assertVaultActionAllowed({ ...base, action: 'read-orders', actionConfirmed: true });
  h.check('CAG-07 persistent access allows confirmed actions with no per-use approval', d6a.mode === 'PERSISTENT' && d6b.mode === 'PERSISTENT', `${d6a.mode}/${d6b.mode}`);
  h.check('CAG-08 persistent access STILL refuses an unconfirmed action', threw(() => gate.assertVaultActionAllowed({ ...base, actionConfirmed: false }), 'CONFIRMATION_REQUIRED'), '');

  // CAG-09 revoke ⇒ back to requiring approval even with proof satisfied
  gate.revokeVaultAccess({ tenantId: 'primary', userId: 'operator', reason: 'test' });
  h.check('CAG-09 revoke drops persistent access',
    gate.isPersistentAccessActive('primary', 'operator') === false
    && threw(() => gate.assertVaultActionAllowed({ ...base, actionConfirmed: true }), 'APPROVAL_REQUIRED'), '');

  h.finish();
  process.exit(0);
}

void main();
