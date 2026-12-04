#!/usr/bin/env tsx
/**
 * SEPARATION-OF-DUTIES (CONDITION #7) SUITE — proceed-via-confirmation model
 *
 * Operator policy (chosen 2026-08-14): single-operator self-approval PROCEEDS on explicit
 * confirmation + hash-chained ledger + release gate, and is RECORDED as self-approved (no SoD
 * claim). Two DISTINCT authenticated principals => SoD satisfied. A blank/whitespace initiating
 * principal is normalized to ABSENT at write time and BLOCKED by capacity — closing the
 * whitespace-owner self-approval bypass the adversarial review found. The cosmetic-SoD literal
 * (`requestedBy:'solomon-voice'`) is gone; the write threads the REAL initiating principal.
 *
 * Grounded in SOLOMON_HERMES_PERMISSION_ARCHITECTURE.md §4.2.
 *
 * Run: cd server && npm run test:sod-requester-approver
 */
import assert from 'node:assert';
import { join } from 'node:path';
import { ConnectorOrchestrationRuntime } from '../../server/src/runtime/connector-orchestration-runtime.js';
import { authorizeVoiceMerchantWrite, buildVoiceMerchantWriteRequest } from '../../server/src/runtime/merchant-write-voice-command.js';
import { parseCloverItemsToSnapshot } from '../../server/src/connectors/clover-snapshot-runtime.js';
import type { CloverWriteOperation } from '../../server/src/connectors/clover-write-lane.js';

interface R { test: string; pass: boolean; detail: string; }
const results: R[] = [];
function check(test: string, condition: boolean, detail: string): void {
  results.push({ test, pass: condition, detail });
  console.log(`  ${condition ? '✓' : '✗'} ${test}: ${detail}`);
}

const STORE = join(process.env.SCRATCHPAD_DIR || '/tmp', `sod-store-${process.pid}-${Date.now()}.json`);

function newProposal(runtime: ConnectorOrchestrationRuntime, owner: string | undefined) {
  return runtime.createProposal({
    tenantId: 'primary', adapterId: 'http_read', actionKind: 'read',
    naturalLanguageRequest: 'read the records feed', owner,
    resources: ['credential', 'target'], blockers: [],
    payload: { url: 'https://api.example.com/records' },
  });
}

async function main(): Promise<void> {
  console.log('\n═══════════════════════════════════════════════════════════');
  console.log('  SEPARATION-OF-DUTIES (CONDITION #7) SUITE');
  console.log('═══════════════════════════════════════════════════════════\n');

  const runtime = new ConnectorOrchestrationRuntime(STORE);
  runtime.resetForTests();

  // ── SOD-01: DISTINCT provisioned principals — requester != approver — APPROVES (SoD satisfied).
  {
    const proposal = newProposal(runtime, 'principal-requester');
    const approved = runtime.approveProposal({
      tenantId: 'primary', proposalId: proposal.proposalId, operatorConfirmed: true,
      approvedBy: 'principal-approver', approvalAuthMethod: 'SESSION',
    });
    check('SOD-01 distinct principals approve', approved.state === 'APPROVED', `state=${approved.state} owner=${approved.owner} approvedBy=${approved.approvedBy}`);
  }

  // ── SOD-02: SAME principal both sides — PROCEEDS on confirmation (self-approved), NOT refused.
  {
    const proposal = newProposal(runtime, 'solomon-operator');
    let threw = false; let state = '';
    try {
      const out = runtime.approveProposal({
        tenantId: 'primary', proposalId: proposal.proposalId, operatorConfirmed: true,
        approvedBy: 'solomon-operator', approvalAuthMethod: 'ROOT_LOCAL',
      });
      state = out.state;
    } catch (error) { threw = true; state = (error as Error).message; }
    check('SOD-02 single-operator self-approval PROCEEDS (not refused)', !threw && state === 'APPROVED', threw ? `threw ${state}` : `state=${state}`);
  }

  // ── SOD-02c: THE CLOSED EXPLOIT — a whitespace owner is normalized to absent and BLOCKED by
  //             capacity; it can no longer reach APPROVED while skipping the SoD comparison.
  {
    const proposal = newProposal(runtime, ' '); // single space — the adversarial bypass input
    const out = runtime.approveProposal({
      tenantId: 'primary', proposalId: proposal.proposalId, operatorConfirmed: true,
      approvedBy: 'operator', approvalAuthMethod: 'ROOT_LOCAL',
    });
    check('SOD-02c whitespace owner is BLOCKED, never silently APPROVED (bypass closed)', out.state === 'BLOCKED', `state=${out.state}`);
  }

  // ── SOD-03: case/whitespace-insensitive identity match — same principal → self-approved proceeds.
  {
    const proposal = newProposal(runtime, 'Robbie ');
    const out = runtime.approveProposal({
      tenantId: 'primary', proposalId: proposal.proposalId, operatorConfirmed: true,
      approvedBy: 'robbie', approvalAuthMethod: 'ROOT_LOCAL',
    });
    check('SOD-03 "Robbie " and "robbie" are the same identity → self-approved proceeds', out.state === 'APPROVED', `state=${out.state}`);
  }

  // ── SOD-04: null owner has no authenticated requester — not APPROVED (capacity 'defer' → BLOCKED),
  //            and the SoD comparison does not manufacture an identity or throw.
  {
    const proposal = newProposal(runtime, undefined);
    let threw = false; let state = '';
    try {
      const out = runtime.approveProposal({
        tenantId: 'primary', proposalId: proposal.proposalId, operatorConfirmed: true,
        approvedBy: 'principal-approver', approvalAuthMethod: 'SESSION',
      });
      state = out.state;
    } catch (error) { threw = true; state = (error as Error).message; }
    check('SOD-04 null requester is not APPROVED and does not throw', !threw && state !== 'APPROVED', `state=${state}`);
  }

  // ── Write-lane threading: the voice front carries the REAL initiating principal. ──
  const snapshot = parseCloverItemsToSnapshot(
    { elements: [{ id: 'CL1', name: 'Cold Brew', price: 500, hidden: false }] },
    { merchantId: 'M1', merchantName: 'Test Cafe' },
  );
  const renameOp: CloverWriteOperation = {
    kind: 'SET_ITEM_NAME', itemId: 'CL1', expectedLabel: 'Cold Brew', expectedCurrent: 'Cold Brew', next: 'Cold Brew Deluxe',
  };

  // ── SOD-05: distinct requester (threaded) vs approver — write authorizes (SoD satisfied).
  {
    const result = authorizeVoiceMerchantWrite([renameOp], snapshot, { approverId: 'operator-approver', authMethod: 'ROOT_LOCAL' }, 'solomon-agent-principal');
    check('SOD-05 distinct requester/approver authorizes the write', result.authorized === true, result.authorized ? 'authorized' : `refused ${(result as { code: string }).code}`);
  }

  // ── SOD-06: SAME principal threaded (single operator) — PROCEEDS, recorded as self-approved.
  {
    const result = authorizeVoiceMerchantWrite([renameOp], snapshot, { approverId: 'local-owner', authMethod: 'ROOT_LOCAL' }, 'local-owner');
    check('SOD-06 single-operator write PROCEEDS via confirmation (self-approved, not refused)', result.authorized === true, result.authorized ? 'authorized' : `refused ${(result as { code: string }).code}`);
    if (result.authorized) {
      check('SOD-06b the write records self-approval (SoD not claimed)', /self-approved/i.test(result.plan.summary), result.plan.summary.slice(0, 120));
    }
  }

  // ── SOD-07: no literal fallback — an empty initiating principal is refused, not substituted.
  {
    let threw = false; let message = '';
    try {
      buildVoiceMerchantWriteRequest([renameOp], snapshot, { approverId: 'operator-approver', authMethod: 'ROOT_LOCAL' }, '   ');
    } catch (error) { threw = true; message = (error as Error).message; }
    check('SOD-07 empty initiating principal fails closed (no literal fallback)', threw && /AUTHENTICATED_INITIATING_PRINCIPAL_REQUIRED/.test(message), message || 'did not throw');
  }

  runtime.resetForTests();

  const passed = results.filter((r) => r.pass).length;
  const failed = results.length - passed;
  console.log(`\n${failed === 0 ? '✓' : '✗'} ${passed}/${results.length} checks passed\n`);
  if (failed > 0) process.exit(1);
}

main().catch((e) => { console.error(e); process.exit(1); });
