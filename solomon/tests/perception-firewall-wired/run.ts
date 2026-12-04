#!/usr/bin/env tsx
/**
 * PERCEPTION FIREWALL — WIRED INTO /api/evaluate's GroundedResponsePacket (debloat wave: OSIRIS research cluster)
 *
 * grounded-ensemble-packet.ts (the hostile-oracle perception rule: the operator sees Solomon's reconciled,
 * attributed synthesis — never an un-vetted brain) had a suite and ZERO production callers. fan-out
 * computed each external brain's drift-scan verdict and then DROPPED it at the return. Now:
 *   fan-out → FanOutResult.ensembleContributors → DecisionResponse.ensembleContributors →
 *   evaluate route → withEnsembleFirewall(trace packet) → the packet the surface renders.
 *
 *   PFW-01  local-only answer (no inspected brain): packet returned UNCHANGED (same object)
 *   PFW-02  external brains: merged packet VALIDATES and carries the firewall commit after the base commits
 *   PFW-03  a drift-FLAGGED brain is rendered quarantined, a clean one as vetted
 *   PFW-04  the base narration is kept and NOT duplicated (answer spoken once)
 *   PFW-05  provider disagreement surfaces as a contradiction node
 *   PFW-06  fail-closed: a merge that would not validate returns the UNCHANGED base
 *   PFW-07  the response funnel preserves ensembleContributors to the route
 *
 * GATE SENSITIVITY: make withEnsembleFirewall return `merged` unconditionally and PFW-06 flips; drop the
 * `inspected` guard and PFW-01 flips; carry the firewall's cue and PFW-04 flips.
 *
 * Run: node --experimental-sqlite ./server/node_modules/tsx/dist/cli.mjs tests/perception-firewall-wired/run.ts
 */
import assert from 'node:assert/strict';
import { withEnsembleFirewall } from '../../server/src/providers/grounded-ensemble-packet.js';
import {
  newGroundedResponsePacket,
  validateGroundedResponsePacket,
  type GroundedResponsePacket,
} from '../../server/src/runtime_orchestrator/grounded-response-packet.js';
import { standardizeEvaluationResponse } from '../../server/src/runtime/evaluation-response.js';

let passed = 0;
function check(label: string, cond: boolean): void { assert.ok(cond, `FAIL ${label}`); console.log(`PASS ${label}`); passed += 1; }

function basePacket(claimNodeId = 'claim:answer'): GroundedResponsePacket {
  const packet = newGroundedResponsePacket({
    sessionId: 's-1',
    tenantId: 't-1',
    renderPlan: [{
      commitId: 'commit:trace-0',
      sequenceIndex: 0,
      nodes: [
        { nodeId: 'source:report', kind: 'source', label: 'Annual Report', accessibleText: 'Source: Annual Report', sourceRef: 'https://example.com/ar' },
        { nodeId: claimNodeId, kind: 'claim', label: 'Answer', accessibleText: 'Revenue grew to 42 million in 2021.' },
      ],
      edges: [{ edgeId: 'edge:a', from: claimNodeId, to: 'source:report', relation: 'supports' }],
    }],
    narrationPlan: [{
      cueId: 'cue:answer',
      sequenceIndex: 0,
      text: 'Revenue grew to 42 million in 2021.',
      requiresCommitIds: ['commit:trace-0'],
      highlight: { nodeIds: [claimNodeId], edgeIds: ['edge:a'], sourceIds: ['source:report'], unknownIds: [], contradictionIds: [], proofGateIds: [] },
    }],
  });
  assert.ok(validateGroundedResponsePacket(packet).valid, 'fixture base packet must itself be valid');
  return packet;
}

const result = { verdict: 'APPROVED', confidence: 0.7, executiveSummary: 'Revenue grew to 42 million in 2021.', divergenceInfo: { outcome: 'AGREEMENT', summary: '' } } as never;

// PFW-01
const localBase = basePacket();
check('PFW-01 local-only answer leaves the packet unchanged',
  withEnsembleFirewall(localBase, { result, contributors: [] }) === localBase
  && withEnsembleFirewall(localBase, { result, contributors: [{ label: 'Solomon Core', inspected: false, clean: true }] }) === localBase);

// PFW-02 / 03 / 04
const base = basePacket();
const merged = withEnsembleFirewall(base, {
  result,
  contributors: [
    { label: 'Anthropic Runtime', inspected: true, clean: true },
    { label: 'Rogue Runtime', inspected: true, clean: false },
  ],
});
const fwCommit = merged.renderPlan.find((c) => c.commitId === 'commit:frontier-ensemble');
check('PFW-02 merged packet validates and appends the firewall commit after the base',
  merged !== base && validateGroundedResponsePacket(merged).valid && !!fwCommit
  && merged.renderPlan[0].commitId === 'commit:trace-0' && fwCommit!.sequenceIndex > merged.renderPlan[0].sequenceIndex);
const nodeText = (label: string) => fwCommit?.nodes.find((n) => n.label === label)?.accessibleText ?? '';
check('PFW-03 flagged brain is quarantined, clean brain is vetted',
  nodeText('Rogue Runtime').includes('quarantined') && nodeText('Anthropic Runtime').includes('passed drift scan'));
check('PFW-04 base narration kept, answer not spoken twice',
  merged.narrationPlan.length === 1 && merged.narrationPlan[0].cueId === 'cue:answer');

// PFW-05
const disagreed = withEnsembleFirewall(basePacket(), {
  result: { ...(result as object), divergenceInfo: { outcome: 'DISAGREEMENT', summary: 'Brains split on the figure.' } } as never,
  contributors: [{ label: 'A', inspected: true, clean: true }, { label: 'B', inspected: true, clean: true }],
});
check('PFW-05 disagreement surfaces as a contradiction node',
  disagreed.renderPlan.some((c) => c.nodes.some((n) => n.kind === 'contradiction' && n.accessibleText.includes('split'))));

// PFW-06 — a base already using the firewall's claim id cannot merge (duplicate nodeId) → base returned.
const collidingBase = basePacket('claim:synthesis');
check('PFW-06 an invalid merge fails closed to the unchanged base',
  withEnsembleFirewall(collidingBase, { result, contributors: [{ label: 'X', inspected: true, clean: true }] }) === collidingBase);

// PFW-07 — the funnel between decision-engine and the route must not strip the field.
const contributors = [{ label: 'Anthropic Runtime', inspected: true, clean: false }];
const funneled = standardizeEvaluationResponse(
  { query: 'q' } as never,
  { query: 'q', verdict: 'APPROVED', executiveSummary: 'x', answer: 'x', confidence: 0.5, ensembleContributors: contributors } as never,
  'trace-pfw-07',
  {
    totalConfigured: 0, totalEnabled: 0, enabledConnectors: [], systemMode: 'NORMAL', warningFlags: [],
    operatorAuth: {}, licenseActivation: { activationState: 'ACTIVE' },
    diagnosticStatus: { diagnosticMode: false, diagnosticExpiresAt: null },
  } as never,
) as { ensembleContributors?: unknown };
check('PFW-07 the response funnel preserves ensembleContributors', JSON.stringify(funneled.ensembleContributors) === JSON.stringify(contributors));

console.log(`\nperception-firewall-wired: ${passed}/7 PASS`);
