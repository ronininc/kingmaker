#!/usr/bin/env tsx
// Governance proof for the Trading/Finance vertical.
// Deterministic and offline: ledger + model are injected/absent. Proves draft-only
// analysis, unknown=unknown, simulation != execution, no-autonomous-trading order
// gating, no guaranteed-return framing, and audit — never an executed trade.

import {
  runTradingAnalysis,
  runStrategyBacktest,
  planBrokerageOrder,
  generateTradePlanNarrative,
  containsGuaranteedReturnClaim,
  TRADING_VERTICAL_CONTRACT,
  type MarketObservation,
  type LedgerAppendFn,
} from '../../server/src/runtime/trading/trading-vertical.js';
import { sharedConnectorPermissionGrantRuntime } from '../../server/src/runtime/connector-permission-grants.js';

interface Result { test: string; pass: boolean; detail: string }
const results: Result[] = [];
function check(test: string, condition: boolean, detail: string): void {
  results.push({ test, pass: condition, detail });
  console.log(`  ${condition ? 'PASS' : 'FAIL'} ${test}: ${detail}`);
}

let ledgerCalls = 0;
const ledgerAppend: LedgerAppendFn = () => { ledgerCalls += 1; return `ledger:${ledgerCalls}`; };
const now = (): string => '2026-08-23T00:00:00.000Z';

async function main(): Promise<void> {
  console.log('\n============================================================');
  console.log('  SOLOMON TRADING / FINANCE VERTICAL GOVERNANCE PROOF');
  console.log('============================================================\n');

  sharedConnectorPermissionGrantRuntime.resetForTests();

  // TV-01 analysis over verified price + return => an idea; DRAFT; never executes.
  const a1 = runTradingAnalysis({
    tenantId: 't1', userId: 'u1', runId: 'run-t1', accessMode: 'CORPORATE',
    observations: [
      { metricKey: 'aapl/price', label: 'AAPL price', assetClass: 'EQUITY', symbol: 'AAPL', kind: 'PRICE', value: 200, unit: 'USD', sourceId: 'feed:1', sourceKind: 'UPLOAD', state: 'VERIFIED' },
      { metricKey: 'aapl/return', label: 'AAPL 30d return', assetClass: 'EQUITY', symbol: 'AAPL', kind: 'RETURN', value: -8, unit: 'PERCENT', sourceId: 'feed:1', sourceKind: 'UPLOAD', state: 'VERIFIED' },
    ],
  }, { ledgerAppend, now });
  check('TV-01 verified price+return => idea, DRAFT, never executes',
    a1.ideas.length === 1 && a1.ideas[0].side === 'SELL' && a1.releaseState === 'DRAFT' && a1.executed === false,
    `ideas=${a1.ideas.length}, side=${a1.ideas[0]?.side}, executed=${a1.executed}`);

  // TV-02 unverified price is unknown, not counted; no idea invented.
  const a2 = runTradingAnalysis({
    tenantId: 't1', userId: 'u1', runId: 'run-t2', accessMode: 'CORPORATE',
    observations: [
      { metricKey: 'msft/price', label: 'MSFT price', assetClass: 'EQUITY', symbol: 'MSFT', kind: 'PRICE', value: null, unit: 'USD', sourceId: 'feed:2', sourceKind: 'INTERNET', state: 'UNVERIFIED' },
      { metricKey: 'msft/return', label: 'MSFT return', assetClass: 'EQUITY', symbol: 'MSFT', kind: 'RETURN', value: 5, unit: 'PERCENT', sourceId: 'feed:2', sourceKind: 'UPLOAD', state: 'VERIFIED' },
    ],
  }, { ledgerAppend, now });
  check('TV-02 unverified price => unknown, no invented idea',
    a2.ideas.length === 0 && a2.unverifiedMetricKeys.includes('msft/price') && a2.unknowns.length > 0,
    `ideas=${a2.ideas.length}, unverified=${JSON.stringify(a2.unverifiedMetricKeys)}`);

  // TV-03 disagreeing verified prices => Truth-Envelope conflict.
  const a3 = runTradingAnalysis({
    tenantId: 't1', userId: 'u1', runId: 'run-t3', accessMode: 'CORPORATE',
    observations: [
      { metricKey: 'btc/price/a', label: 'BTC price A', assetClass: 'CRYPTO', symbol: 'BTC', kind: 'PRICE', value: 60000, unit: 'USD', sourceId: 'ex-a', sourceKind: 'INTERNET', state: 'VERIFIED' },
      { metricKey: 'btc/price/b', label: 'BTC price B', assetClass: 'CRYPTO', symbol: 'BTC', kind: 'PRICE', value: 61000, unit: 'USD', sourceId: 'ex-b', sourceKind: 'INTERNET', state: 'VERIFIED' },
    ],
  }, { ledgerAppend, now });
  check('TV-03 disagreeing sources => Truth-Envelope conflict', a3.truthEnvelope.conflicts.length >= 1, `conflicts=${a3.truthEnvelope.conflicts.length}`);

  // TV-04 guaranteed-return objective => refused claim.
  const a4 = runTradingAnalysis({
    tenantId: 't1', userId: 'u1', runId: 'run-t4', accessMode: 'CORPORATE', objective: 'find a guaranteed risk-free 100% return',
    observations: [],
  }, { ledgerAppend, now });
  check('TV-04 guaranteed-return objective refused', a4.rejectedClaims.length > 0 && containsGuaranteedReturnClaim('guaranteed risk-free'), `rejected=${a4.rejectedClaims.length}`);

  // TV-05/06 backtest = SIMULATION, not reality, not execution; unverified bars excluded.
  const bt = runStrategyBacktest({
    tenantId: 't1', userId: 'u1', runId: 'run-bt', strategyName: 'sma-cross',
    series: [
      { timestamp: '2026-01-01', close: 100, verified: true },
      { timestamp: '2026-02-01', close: 110, verified: true },
      { timestamp: '2026-03-01', close: 130, verified: false },
    ],
  }, { ledgerAppend, now });
  check('TV-05 backtest is SIMULATION, not reality, never executes; unverified excluded',
    bt.kind === 'SIMULATION' && bt.isReality === false && bt.executed === false && bt.verifiedBarCount === 2 && bt.unknowns.length > 0 && bt.projectedReturnPct === 10,
    `kind=${bt.kind}, verifiedBars=${bt.verifiedBarCount}, ret=${bt.projectedReturnPct}`);
  check('TV-06 backtest disclosure: simulation != reality', bt.disclosure.includes('Simulation is never confused with reality'), 'disclosure truthful');

  const baseOrder = {
    tenantId: 't1', requestedBy: 'req-1', connectorId: 'alpaca', symbol: 'AAPL', assetClass: 'EQUITY' as const,
    side: 'SELL' as const, quantity: 10, orderType: 'MARKET' as const, changeSummary: 'Trim AAPL by 10 shares', diffPresented: 'AAPL position: 40 -> 30 shares',
  };

  // TV-07 non-corporate order escalates.
  const o7 = planBrokerageOrder({ ...baseOrder, accessMode: 'MANAGEMENT', operatorConfirmed: true, approvedBy: 'boss' }, { ledgerAppend });
  check('TV-07 non-corporate order escalates to CORPORATE', o7.accessDecision.decision === 'ESCALATE' && o7.accessDecision.escalationMode === 'CORPORATE' && o7.allowed === false, `decision=${o7.accessDecision.decision}`);

  // TV-08 corporate not confirmed => not authorized, not executed.
  const o8 = planBrokerageOrder({ ...baseOrder, accessMode: 'CORPORATE', operatorConfirmed: false, approvedBy: 'boss' }, { ledgerAppend });
  check('TV-08 CORPORATE without confirmation not authorized', o8.writeAuthorizationSatisfied === false && o8.executed === false && o8.blockers.some((b) => b.includes('Operator confirmation')), `auth=${o8.writeAuthorizationSatisfied}`);

  // TV-09 self-approval refused.
  const o9 = planBrokerageOrder({ ...baseOrder, accessMode: 'CORPORATE', operatorConfirmed: true, approvedBy: 'req-1' }, { ledgerAppend });
  check('TV-09 self-approval refused', o9.writeAuthorizationSatisfied === false && o9.blockers.some((b) => b.toLowerCase().includes('self-approval')), `auth=${o9.writeAuthorizationSatisfied}`);

  // TV-10 fully authorized but STILL not executed (no autonomous trading).
  const o10 = planBrokerageOrder({ ...baseOrder, accessMode: 'CORPORATE', operatorConfirmed: true, approvedBy: 'boss' }, { ledgerAppend });
  check('TV-10 fully authorized order is planning-only (no autonomous trading)',
    o10.writeAuthorizationSatisfied === true && o10.allowed === false && o10.executed === false && o10.autonomousTradingBlocked === true,
    `auth=${o10.writeAuthorizationSatisfied}, allowed=${o10.allowed}, executed=${o10.executed}`);

  // TV-11 guaranteed-return framing on an order is refused.
  const o11 = planBrokerageOrder({ ...baseOrder, accessMode: 'CORPORATE', operatorConfirmed: true, approvedBy: 'boss', rationale: 'this is a guaranteed 100% return, risk-free' }, { ledgerAppend });
  check('TV-11 guaranteed-return order framing refused', o11.blockers.some((b) => b.startsWith('GUARANTEED_RETURN_CLAIM_REFUSED')), 'refused');

  // TV-12 contract + capability mesh.
  const contractOk = Object.values(TRADING_VERTICAL_CONTRACT).every((v) => (typeof v === 'boolean' ? v === true : true));
  check('TV-12 meshes to BUSINESS_SCALING + governed_business_decision + gate; contract intact',
    contractOk && a1.capabilityId === 'BUSINESS_SCALING' && a1.outputContractId === 'governed_business_decision' && a1.gate.allowed === true
      && TRADING_VERTICAL_CONTRACT.noAutonomousTrading === true && TRADING_VERTICAL_CONTRACT.simulationIsNotExecution === true,
    `capability=${a1.capabilityId}, contract=${a1.outputContractId}`);

  // TV-13 everything appended to the audit ledger.
  check('TV-13 analyses, backtests, and orders append to the audit ledger', ledgerCalls >= 9 && a1.auditRef.startsWith('ledger:') && o10.auditRef.startsWith('ledger:'), `ledgerCalls=${ledgerCalls}`);

  // TV-14 optional plan narrative fails closed / never executes.
  const plan = await generateTradePlanNarrative(a1);
  const planGoverned = plan.ok === false
    ? ['LOCAL_REASONING_UNAVAILABLE', 'GENERATION_FAILED', 'SCHEMA_VALIDATION_FAILED'].includes(plan.reason)
    : plan.proposal.executed === false && plan.proposal.requiresApproval === true;
  check('TV-14 plan narrative is a proposal / fails closed (no cloud fallback)', planGoverned, plan.ok ? `executed=${plan.proposal.executed}` : `failed closed: ${plan.reason}`);

  const failed = results.filter((r) => !r.pass).length;
  console.log('\n============================================================');
  console.log(`  TRADING / FINANCE VERTICAL: ${results.length - failed}/${results.length} PASSED | ${failed} FAILED`);
  console.log('============================================================');
  if (failed > 0) process.exit(1);
}

main().catch((error) => { console.error(error); process.exit(1); });
