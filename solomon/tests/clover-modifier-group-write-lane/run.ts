#!/usr/bin/env tsx
// M1-3 — the governed modifier-group write op. The broader write scope: changing
// how many options a customer may pick (a group's max-selections). Like the item
// lane, almost every test here is about what it REFUSES — an unknown group, drift
// since the read, or a value the snapshot itself proves is invalid — and about the
// structured before/after diff it exposes as DATA for an evidence render.

import assert from 'node:assert/strict';
import {
  authorizeCloverModifierGroupWrite, renderModifierGroupWriteDiff, buildModifierGroupMaxSelectionsDiff,
  MAX_MODIFIER_GROUPS_PER_AUTHORIZATION,
  type CloverModifierGroupWriteOperation, type WriteAuthorization,
} from '../../server/src/connectors/clover-write-lane.js';
import type { CloverReadOnlySnapshot } from '../../server/src/connectors/clover-readonly-connector.js';

const snapshot = {
  snapshotId: 'snap1', merchantName: 'Test Kitchen', merchantIdStatus: 'CONFIGURED',
  menuReadStatus: 'READ_SUCCEEDED',
  items: [
    { label: 'Burger', itemId: 'itm_1', modifierGroups: [
      { label: 'Cheese', modifierGroupId: 'mg_1', maxSelections: 2, minSelections: 0,
        options: [{ label: 'Cheddar', optionId: 'mo_1' }, { label: 'Swiss', optionId: 'mo_2' }, { label: 'Pepper Jack', optionId: 'mo_3' }] },
      { label: 'Sides', modifierGroupId: 'mg_2', maxSelections: 4, minSelections: 2,
        options: [{ label: 'Fries' }, { label: 'Slaw' }, { label: 'Chips' }, { label: 'Salad' }] },
      // A group with NO max set (unbounded) and no options ingested — exercises the
      // null-before path and the fail-soft option-count skip.
      { label: 'Sauces', modifierGroupId: 'mg_3', minSelections: 0, options: [] },
    ] },
    { label: 'Salad', itemId: 'itm_2', modifierGroups: [] },
  ],
  rawConnectorPayloadStored: false, rawSecretsStored: false,
  writeEnabled: false, applyEnabled: false, liveCloverIngestionClaimed: false,
} as unknown as CloverReadOnlySnapshot;

const op = (over: Partial<CloverModifierGroupWriteOperation> = {}): CloverModifierGroupWriteOperation => ({
  kind: 'SET_MODIFIER_GROUP_MAX_SELECTIONS', itemId: 'itm_1', modifierGroupId: 'mg_1',
  expectedLabel: 'Cheese', expectedCurrentMaxSelections: 2, next: 3, ...over,
});
const auth = (over: Partial<WriteAuthorization> = {}): WriteAuthorization => ({
  requestedBy: 'solomon', approvedBy: 'robbie', approverAuthMethod: 'ROOT_LOCAL',
  approvedAt: '2026-08-06T00:00:00Z', diffPresented: 'Cheese: max selections 2 -> 3', ...over,
});
const ok = (over = {}) => ({ operations: [op()], authorization: auth(), snapshot, ledgerTrustworthyOverride: true, ...over });

async function main(): Promise<void> {
  let passed = 0;

  // CMGW-01: a fully valid request yields a plan WITH a rollback and a structured
  // before/after diff per change — the evidence-render feed.
  const good = authorizeCloverModifierGroupWrite(ok());
  assert.equal(good.authorized, true, `a valid request must pass: ${JSON.stringify(good)}`);
  if (good.authorized) {
    assert.deepEqual(good.plan.proposals[0], { endpoint: 'modifier_groups/mg_1', body: { maxAllowed: 3 } });
    assert.deepEqual(good.plan.rollback[0], { endpoint: 'modifier_groups/mg_1', body: { maxAllowed: 2 } });
    assert.equal(good.plan.rollback.length, 1, 'every change must carry a rollback');
    const d = good.plan.diffs[0];
    assert.deepEqual(d, { itemId: 'itm_1', modifierGroupId: 'mg_1', modifierGroupLabel: 'Cheese', field: 'maxSelections', before: 2, after: 3, percentChange: 50, optionCount: 3, minSelections: 0 });
    assert.match(good.plan.summary, /approved by robbie via ROOT_LOCAL/);
  }
  console.log('PASS CMGW-01 a valid request yields a plan with a rollback and a structured before/after diff');
  passed += 1;

  // CMGW-02: the ledger gate runs first and every authorization control is mandatory.
  assert.equal((authorizeCloverModifierGroupWrite(ok({ ledgerTrustworthyOverride: false })) as { code: string }).code, 'LEDGER_UNTRUSTWORTHY');
  assert.equal((authorizeCloverModifierGroupWrite(ok({ authorization: undefined })) as { code: string }).code, 'NO_AUTHORIZATION');
  assert.equal((authorizeCloverModifierGroupWrite(ok({ authorization: auth({ approverAuthMethod: 'NONE' }) })) as { code: string }).code, 'APPROVER_NOT_AUTHENTICATED');
  assert.equal(authorizeCloverModifierGroupWrite(ok({ authorization: auth({ requestedBy: 'Robbie', approvedBy: 'robbie' }) })).authorized, true); // self-approval proceeds via confirmation (operator policy)
  assert.equal((authorizeCloverModifierGroupWrite(ok({ authorization: auth({ diffPresented: '' }) })) as { code: string }).code, 'NO_DIFF_PRESENTED');
  console.log('PASS CMGW-02 ledger-first; missing/unauthenticated/blind-diff approvals refuse; self-approval proceeds via confirmation');
  passed += 1;

  // CMGW-03: UNKNOWN target. Neither an off-menu item nor an unknown group can be
  // addressed — the snapshot is the only source of truth.
  assert.equal((authorizeCloverModifierGroupWrite(ok({ snapshot: undefined })) as { code: string }).code, 'NO_SNAPSHOT');
  assert.equal((authorizeCloverModifierGroupWrite(ok({ operations: [op({ itemId: 'itm_nope' })] })) as { code: string }).code, 'ITEM_NOT_IN_SNAPSHOT');
  const unknownGroup = authorizeCloverModifierGroupWrite(ok({ operations: [op({ modifierGroupId: 'mg_nope' })] }));
  assert.equal((unknownGroup as { code: string }).code, 'MODIFIER_GROUP_NOT_IN_SNAPSHOT');
  console.log('PASS CMGW-03 no snapshot, off-menu item, and unknown modifier group all refuse');
  passed += 1;

  // CMGW-04: DRIFT. The merchant may have renamed the group or changed its bound
  // since the read; writing anyway silently overwrites their own edit.
  const labelDrift = authorizeCloverModifierGroupWrite(ok({ operations: [op({ expectedLabel: 'Cheese OLD' })] }));
  assert.equal((labelDrift as { code: string }).code, 'STATE_DRIFTED');
  assert.match((labelDrift as { reason: string }).reason, /may have edited it since/);
  const maxDrift = authorizeCloverModifierGroupWrite(ok({ operations: [op({ expectedCurrentMaxSelections: 1 })] }));
  assert.equal((maxDrift as { code: string }).code, 'STATE_DRIFTED');
  // An unbounded group that Solomon wrongly believes had a max of 2 is also drift.
  const unboundedDrift = authorizeCloverModifierGroupWrite(ok({ operations: [op({ modifierGroupId: 'mg_3', expectedLabel: 'Sauces', expectedCurrentMaxSelections: 2, next: 2 })] }));
  assert.equal((unboundedDrift as { code: string }).code, 'STATE_DRIFTED');
  console.log('PASS CMGW-04 label drift, max-selections drift, and unbounded-vs-expected drift all refuse');
  passed += 1;

  // CMGW-05: INVALID VALUE. A max-selections must be a whole number >= 1, must not
  // fall below the group's own minimum, and cannot exceed the options that exist.
  assert.equal((authorizeCloverModifierGroupWrite(ok({ operations: [op({ next: 0 })] })) as { code: string }).code, 'INVALID_VALUE');
  assert.equal((authorizeCloverModifierGroupWrite(ok({ operations: [op({ next: 2.5 })] })) as { code: string }).code, 'INVALID_VALUE');
  const belowMin = authorizeCloverModifierGroupWrite(ok({ operations: [op({ modifierGroupId: 'mg_2', expectedLabel: 'Sides', expectedCurrentMaxSelections: 4, next: 1 })] }));
  assert.equal((belowMin as { code: string }).code, 'INVALID_VALUE');
  assert.match((belowMin as { reason: string }).reason, /below the group's own minimum/);
  const overOptions = authorizeCloverModifierGroupWrite(ok({ operations: [op({ next: 5 })] })); // Cheese has only 3 options
  assert.equal((overOptions as { code: string }).code, 'INVALID_VALUE');
  assert.match((overOptions as { reason: string }).reason, /more options than exist/);
  console.log('PASS CMGW-05 zero/fractional, below-minimum, and over-option-count values all refuse');
  passed += 1;

  // CMGW-06: bounded blast radius. Bulk is the point, unbounded is not.
  const many = Array.from({ length: MAX_MODIFIER_GROUPS_PER_AUTHORIZATION + 1 }, () => op());
  assert.equal((authorizeCloverModifierGroupWrite(ok({ operations: many })) as { code: string }).code, 'TOO_MANY_ITEMS');
  assert.equal((authorizeCloverModifierGroupWrite(ok({ operations: [] })) as { code: string }).code, 'EMPTY_OPERATION');
  console.log(`PASS CMGW-06 more than ${MAX_MODIFIER_GROUPS_PER_AUTHORIZATION} groups, or none at all, refuses`);
  passed += 1;

  // CMGW-07: the unbounded (null-before) path authorizes and its diff reports
  // before=null with percentChange=null (a percentage would be meaningless).
  const unbounded = authorizeCloverModifierGroupWrite(ok({ operations: [op({ modifierGroupId: 'mg_3', expectedLabel: 'Sauces', expectedCurrentMaxSelections: null, next: 2 })] }));
  assert.equal(unbounded.authorized, true, `unbounded->bounded must pass: ${JSON.stringify(unbounded)}`);
  if (unbounded.authorized) {
    assert.deepEqual(unbounded.plan.rollback[0], { endpoint: 'modifier_groups/mg_3', body: { maxAllowed: null } }, 'rollback restores the prior unbounded state faithfully');
    assert.equal(unbounded.plan.diffs[0].before, null);
    assert.equal(unbounded.plan.diffs[0].percentChange, null);
    assert.equal(unbounded.plan.diffs[0].optionCount, 0);
  }
  console.log('PASS CMGW-07 an unbounded group authorizes with before=null and a null percentage');
  passed += 1;

  // CMGW-08: the approver's diff is generated from the SAME operations that run,
  // so what is approved and what happens cannot differ; it is percentage-annotated.
  const text = renderModifierGroupWriteDiff([op(), op({ modifierGroupId: 'mg_3', expectedLabel: 'Sauces', expectedCurrentMaxSelections: null, next: 2 })]);
  assert.match(text, /Cheese: max selections 2 -> 3 \(\+50%\)/);
  assert.match(text, /Sauces: max selections unset -> 2/);
  assert.match(text, /LIVE merchant menu/);
  assert.equal(renderModifierGroupWriteDiff([]), 'No changes.');
  // The structured diff builder is directly consistent with the operation.
  const built = buildModifierGroupMaxSelectionsDiff(op({ next: 1 }), { label: 'Cheese', modifierGroupId: 'mg_1', maxSelections: 2, minSelections: 0, options: [{ label: 'a' }, { label: 'b' }, { label: 'c' }] });
  assert.equal(built.before, 2);
  assert.equal(built.after, 1);
  assert.equal(built.percentChange, -50);
  console.log('PASS CMGW-08 the approver sees a percentage-annotated diff built from the operations that will run');
  passed += 1;

  console.log(`clover modifier-group write lane PASS (${passed}/8)`);
}
main().catch((e) => { console.error(e instanceof Error ? e.stack : e); process.exit(1); });
