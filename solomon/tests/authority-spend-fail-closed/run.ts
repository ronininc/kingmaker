/**
 * FIX 0.1 proof — authority-engine autonomous-spend fails CLOSED.
 *
 * Locked autonomy doctrine: every SPEND / AUTONOMOUS_BUDGET evaluation MUST require
 * explicit approval (voice-manual) until the hard-coded accuracy gate opens. A spend
 * grant ALONE must never confer autonomous budget authority (spendAllowed:true) and
 * must never ALLOW without approval — the building agent never enables autonomous money.
 *
 * Gate-sensitivity: with the pre-fix logic (`spendAllowed = hasSpendGrant(...)`), a
 * spend-class action with a grant and no approval yields spendAllowed:true and, when the
 * connector carries no approvalRequired/externalAction flag, decision:'ALLOW'. Both
 * assertions below then fail. Reverting the fix flips this proof from pass to fail.
 */
import { evaluateAuthority, type AuthorityGrant } from '../../server/src/mobile-backend/authority-engine.ts';
import type { ConnectorActionSpec } from '../../server/src/mobile-backend/connector-registry.ts';

const tenantId = 'tenant-0';
const userId = 'user-0';

function spendAction(authorityRequired: 'SPEND' | 'AUTONOMOUS_BUDGET'): ConnectorActionSpec {
  return {
    nodeId: 'node-spend',
    connectorKind: 'shopify',
    actionLabel: 'Autonomous purchase of dropship inventory',
    status: 'READY',
    authorityRequired,
    // Deliberately NOT approval-gated at the connector level: this is exactly the path
    // that previously fell straight through to ALLOW on a grant alone.
    approvalRequired: false,
    externalAction: false,
    capability: {
      kind: 'shopify',
      displayName: 'Shopify',
      availability: 'AVAILABLE',
      canRead: true,
      canStage: true,
      canExecute: true,
      requiresApproval: false,
      envKeys: [],
      manualFallback: 'Prepare the order for manual placement.',
    },
    payloadShape: { amountCents: 'number' },
    truthfulState: 'Connector available.',
  };
}

function grantOnly(level: 'SPEND' | 'AUTONOMOUS_BUDGET'): AuthorityGrant[] {
  return [{ tenantId, userId, level, scope: 'Spend grant present, but no per-action approval.' }];
}

const failures: string[] = [];

for (const level of ['SPEND', 'AUTONOMOUS_BUDGET'] as const) {
  // Grant present, NO approval — a grant alone.
  const grantAlone = evaluateAuthority({
    action: spendAction(level),
    tenantId,
    userId,
    grants: grantOnly(level),
    approved: false,
  });

  if (grantAlone.spendAllowed === true) {
    failures.push(`[${level}] grant-alone returned spendAllowed:true (fail-OPEN autonomous spend)`);
  }
  if (grantAlone.decision !== 'REQUIRE_APPROVAL') {
    failures.push(`[${level}] grant-alone decision was '${grantAlone.decision}', expected 'REQUIRE_APPROVAL'`);
  }
  if (grantAlone.approvalRequired !== true) {
    failures.push(`[${level}] grant-alone approvalRequired was ${grantAlone.approvalRequired}, expected true`);
  }

  // Sanity/positive control: explicit per-action approval on top of the grant is what
  // authorizes spend. If this does NOT hold, the assertions above could pass vacuously.
  const approved = evaluateAuthority({
    action: spendAction(level),
    tenantId,
    userId,
    grants: grantOnly(level),
    approved: true,
  });
  if (!(approved.spendAllowed === true && approved.decision === 'ALLOW')) {
    failures.push(
      `[${level}] approved spend did not authorize (spendAllowed=${approved.spendAllowed}, decision=${approved.decision}); ` +
        'proof would otherwise pass vacuously',
    );
  }
}

if (failures.length > 0) {
  console.error('FAIL: authority-engine autonomous-spend is not fail-closed');
  for (const f of failures) console.error('  - ' + f);
  process.exit(1);
}

console.log('PASS: spend/autonomous-budget on a grant alone => REQUIRE_APPROVAL, spendAllowed:false (fails closed)');
console.log('PASS: explicit per-action approval is required and sufficient to authorize spend');
