import './isolated-data-root.js';
import { strict as assert } from 'node:assert';
import { groundedPacketFromEnsemble } from '../../server/src/providers/grounded-ensemble-packet.js';
import {
  validateGroundedResponsePacket,
  buildGovernedSequence,
} from '../../server/src/runtime_orchestrator/grounded-response-packet.js';
import type { DivergenceInfo, ProviderReasoningResult } from '../../contracts/types.js';

// Perception firewall proof: the operator sees ONLY Solomon's reconciled, attributed synthesis —
// never a raw frontier string. The ensemble result becomes a fail-closed evidence graph (claim +
// attributed sources + governance proof + visible divergence), render-before-speak intact.

function reconciled(overrides: Partial<ProviderReasoningResult> = {}, divergence?: DivergenceInfo): ProviderReasoningResult {
  return {
    framework: 'astrophysics',
    confidence: 0.86,
    confidenceDrivers: ['two independent brains agreed'],
    verdict: 'APPROVED',
    providerDisplayName: 'Anthropic Runtime + OpenAI Runtime',
    executiveSummary: 'Both brains converge: the Chandrasekhar limit is ~1.4 solar masses; Solomon confirms against the primary derivation.',
    nextSteps: ['cite the source'],
    keyRisks: [],
    changeMindFactors: [],
    reasoningTrace: [{ step: 'reconcile', reasoning: 'agreement', confidence: 0.86 }],
    rawModel: 'claude-haiku-4-5 + gpt',
    ...(divergence ? { divergenceInfo: divergence } : {}),
    ...overrides,
  };
}

const CONTRIBUTORS = [
  { label: 'Anthropic Runtime', inspected: true, clean: true },
  { label: 'OpenAI Runtime', inspected: true, clean: true },
];

function main(): void {
  // ── A. Consensus: valid evidence graph, attribution present, only synthesis spoken ─────────────
  const consensus = groundedPacketFromEnsemble({
    sessionId: 'sess-1', tenantId: 'primary', traceId: 'tr-1',
    result: reconciled({}, { outcome: 'CONSENSUS_HIGH', providerCount: 2, alignmentLabel: 'ALIGNED', escalationTriggered: false, summary: 'Aligned.' }),
    contributors: CONTRIBUTORS,
  });
  const v = validateGroundedResponsePacket(consensus);
  assert.ok(v.valid, `consensus packet must validate fail-closed: ${v.errors.join('; ')}`);

  const allNodes = consensus.renderPlan.flatMap((c) => c.nodes);
  const claimNodes = allNodes.filter((n) => n.kind === 'claim');
  const sourceNodes = allNodes.filter((n) => n.kind === 'source');
  const proofNodes = allNodes.filter((n) => n.kind === 'proof');
  assert.equal(claimNodes.length, 1, 'exactly one synthesized claim node (the only surfaced answer)');
  assert.equal(claimNodes[0].accessibleText, reconciled().executiveSummary, 'the claim IS Solomon\'s reconciled synthesis');
  assert.equal(sourceNodes.length, 2, 'one attributed source node per contributing brain');
  assert.equal(proofNodes.length, 1, 'a governance proof-gate node is present');
  // Perception firewall: every source is attribution-only ("Advisory source ..."), never raw content.
  assert.ok(sourceNodes.every((n) => n.accessibleText.startsWith('Advisory source')), 'source nodes carry attribution, not raw frontier content');
  // Only the synthesis is spoken.
  assert.equal(consensus.narrationPlan.length, 1, 'one narration cue');
  assert.equal(consensus.narrationPlan[0].text, reconciled().executiveSummary, 'narration speaks ONLY the reconciled synthesis');
  console.log('  FIREWALL  only the synthesized claim is surfaced; brains appear as attributed sources, not raw content');

  // ── B. Render-before-speak holds ───────────────────────────────────────────────────────────────
  const seq = buildGovernedSequence(consensus);
  const firstSpeak = seq.findIndex((s) => s.type === 'speak');
  const firstCommit = seq.findIndex((s) => s.type === 'render_commit');
  assert.ok(firstCommit >= 0 && firstCommit < firstSpeak, 'the evidence render commits BEFORE the synthesis is spoken');
  console.log('  ORDERED   render-before-speak: evidence commits before narration');

  // ── C. Disagreement is made visible as a contradiction node ────────────────────────────────────
  const disagree = groundedPacketFromEnsemble({
    sessionId: 'sess-2', tenantId: 'primary',
    result: reconciled({ verdict: 'ESCALATED', confidence: 0.5 }, { outcome: 'DISAGREEMENT', providerCount: 2, alignmentLabel: 'DIVERGENT', escalationTriggered: true, summary: 'Provider disagreement detected. Conservative verdict applied.' }),
    contributors: CONTRIBUTORS,
  });
  assert.ok(validateGroundedResponsePacket(disagree).valid, 'the disagreement packet still validates');
  const contradictions = disagree.renderPlan.flatMap((c) => c.nodes).filter((n) => n.kind === 'contradiction');
  assert.equal(contradictions.length, 1, 'divergence surfaces as a visible contradiction node');
  console.log('  VISIBLE   provider disagreement is surfaced as a contradiction node, not hidden');

  // ── D. A flagged (drift) brain is quarantined-and-labeled, never silently trusted ──────────────
  const flagged = groundedPacketFromEnsemble({
    sessionId: 'sess-3', tenantId: 'primary',
    result: reconciled(),
    contributors: [
      { label: 'Anthropic Runtime', inspected: true, clean: true },
      { label: 'OpenAI Runtime', inspected: true, clean: false },
    ],
  });
  assert.ok(validateGroundedResponsePacket(flagged).valid, 'the flagged-contributor packet still validates');
  const flaggedSource = flagged.renderPlan.flatMap((c) => c.nodes).find((n) => n.kind === 'source' && /FLAGGED/.test(n.accessibleText));
  assert.ok(flaggedSource, 'a drift-flagged brain is marked quarantined in its source node');
  console.log('  QUARANTINED a drift-flagged brain is labeled quarantined in the evidence, not silently trusted');

  console.log('frontier perception-firewall proof passed: reconciled ensemble → fail-closed evidence graph; only the synthesis is surfaced (brains = attributed sources); render-before-speak; divergence visible; flagged brains quarantined.');
}

try { main(); process.exit(0); } catch (error) { console.error(error); process.exit(1); }
