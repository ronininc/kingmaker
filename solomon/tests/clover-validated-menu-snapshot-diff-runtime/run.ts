import assert from 'node:assert/strict';
import express from '../../server/node_modules/express/index.js';
import { merchantOpsRouter } from '../../server/src/routes/merchant-ops.js';
import { buildDonatitaCloverSnapshotFixture } from '../../server/src/connectors/clover-menu-snapshot-diff.js';

async function post(base: string, path: string, body: unknown): Promise<any> {
  const response = await fetch(`${base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const json = await response.json();
  return { status: response.status, body: json };
}

async function main(): Promise<void> {
  const app = express();
  app.use(express.json());
  app.use('/api/merchant-ops', merchantOpsRouter);
  const server = app.listen(0);
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const base = `http://127.0.0.1:${address.port}`;
  try {
    const noSnapshot = await post(base, '/api/merchant-ops/clover/validate-target', { merchantName: 'Donatita', targetItemLabel: 'chilaquiles', targetModifierGroupLabel: 'proteins', googleEvidenceBundle: { merchant: 'Donatita' } });
    assert.equal(noSnapshot.body.data.validatedTarget.validationStatus, 'NEEDS_CONNECTOR_SNAPSHOT');
    assert.equal(noSnapshot.body.data.validatedTarget.fabricatedTargetIds, false);
    assert.equal(noSnapshot.body.data.applyEnabled, false);
    assert.equal(noSnapshot.body.data.googleEvidenceValidatedCloverState, false);

    const fixtureTarget = await post(base, '/api/merchant-ops/clover/validate-target', { fixtureMode: true, targetItemLabel: 'chilaquiles', targetModifierGroupLabel: 'proteins' });
    const target = fixtureTarget.body.data.validatedTarget;
    assert.equal(target.targetItemMatchStatus, 'FOUND_EXACT');
    assert.equal(target.targetModifierGroupMatchStatus, 'FOUND_EXACT');
    assert.ok(['VALIDATED_AGAINST_FIXTURE_STATE', 'VALIDATED_AGAINST_CONNECTOR_STATE'].includes(target.validationStatus));
    assert.equal(target.fixtureMode, true);
    assert.equal(target.liveCloverIngestionClaimed, false);
    assert.equal(target.rawConnectorPayloadStored, false);
    assert.equal(target.applyEnabled, false);
    assert.ok(target.targetItemId.startsWith('fixture-clover-'));
    assert.ok(target.targetModifierGroupId.startsWith('fixture-clover-'));

    const diffResponse = await post(base, '/api/merchant-ops/clover/validated-dry-run-diff', { fixtureMode: true, targetItemLabel: 'chilaquiles', targetModifierGroupLabel: 'proteins' });
    const diff = diffResponse.body.data.dryRunDiff;
    assert.equal(diff.operation, 'UPDATE_MODIFIER_GROUP_MAX_SELECTIONS');
    assert.equal(diff.proposedState.maxSelections, 3);
    assert.equal(diff.proposedState.customizableAnyOptions, true);
    assert.equal(diff.currentState.maxSelections, 1);
    assert.match(diff.rollbackPlan.summary, /previous maxSelections=1/);
    assert.equal(diff.executionAllowed, false);
    assert.equal(diff.confirmationRequired, true);
    assert.equal(diff.auditRequired, true);
    assert.equal(diff.applyEnabled, false);

    const ambiguousSnapshot = buildDonatitaCloverSnapshotFixture();
    ambiguousSnapshot.items.push({ ...ambiguousSnapshot.items[0], itemId: 'fixture-clover-item-chilaquiles-duplicate' });
    const ambiguous = await post(base, '/api/merchant-ops/clover/validate-target', { snapshot: ambiguousSnapshot, targetItemLabel: 'chilaquiles', targetModifierGroupLabel: 'proteins' });
    assert.equal(ambiguous.body.data.validatedTarget.validationStatus, 'AMBIGUOUS_TARGET');
    assert.equal(ambiguous.body.data.applyEnabled, false);

    const googleOnly = await post(base, '/api/merchant-ops/clover/dry-run', { googleEvidenceBundle: { merchant: 'Donatita', targetItemLabel: 'chilaquiles', targetModifierGroupLabel: 'proteins' } });
    assert.equal(googleOnly.body.data.googleEvidenceValidatedCloverState, false);
    assert.equal(googleOnly.body.data.cloverSnapshotValidationStatus, 'NEEDS_CONNECTOR_SNAPSHOT');

    const apply = await post(base, '/api/merchant-ops/clover/apply', { dryRunDiff: diff });
    assert.equal(apply.status, 409);
    assert.notEqual(apply.body.data?.status, 'EXECUTION_SUCCEEDED');
    assert.equal(apply.body.data.applyEnabled, false);
    console.log('clover validated menu snapshot diff runtime passed');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

main().catch((error) => { console.error(error); process.exit(1); });
