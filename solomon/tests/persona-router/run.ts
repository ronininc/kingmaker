#!/usr/bin/env tsx
import { renderDecisionPresentation } from '../../server/src/runtime/persona-router.js';
import type { DecisionResponse } from '../../contracts/types.js';

interface Result {
  test: string;
  pass: boolean;
  detail: string;
}

const results: Result[] = [];

function check(test: string, condition: boolean, detail: string): void {
  results.push({ test, pass: condition, detail });
  console.log(`  ${condition ? 'PASS' : 'FAIL'} ${test}: ${detail}`);
}

function stable(value: unknown): string {
  return JSON.stringify(value);
}

function governedResponse(): DecisionResponse & Record<string, unknown> {
  const acceptedSources = [
    {
      rank: 1,
      title: 'AI policy source',
      url: 'https://example.gov/ai-policy',
      publisher: 'example.gov',
      retrievalTimestamp: '2026-06-28T00:00:00.000Z',
      relevanceStatus: 'DIRECT',
      authorityStatus: 'HIGH',
      freshnessStatus: 'CURRENT',
      validationStatus: 'ACCEPTED',
      extractedRelevantPassage: 'Verified passage summary.',
      confidenceImpact: 'Raises confidence; public source was accepted.',
      usedInFinalConclusion: true,
      proofId: 'proof-persona-accepted',
      sourceHash: 'a'.repeat(64),
    },
  ];
  const rejectedSources = [
    {
      rank: 1,
      title: 'AI rumor blog',
      url: 'https://seo.example/ai-rumor',
      publisher: 'seo.example',
      retrievalTimestamp: '2026-06-28T00:00:00.000Z',
      relevanceStatus: 'INSUFFICIENT',
      authorityStatus: 'LOW',
      freshnessStatus: 'CURRENT',
      validationStatus: 'REJECTED',
      rejectionReason: 'unsupported',
      extractedRelevantPassage: 'Unsupported summary.',
      confidenceImpact: 'Excluded from conclusion.',
      usedInFinalConclusion: false,
      proofId: 'proof-persona-rejected',
      sourceHash: 'b'.repeat(64),
    },
  ];

  return {
    decisionId: 'persona-proof-decision',
    timestamp: '2026-06-28T00:00:00.000Z',
    tenantId: 'persona-proof-tenant',
    userId: 'persona-proof-user',
    framework: 'persona-router-proof',
    policyStatus: 'PASSED',
    confidence: 0.82,
    confidenceDrivers: ['Validated public source was accepted; unsupported source was rejected.'],
    verdict: 'CONDITIONS',
    providerDisplayName: 'Solomon Local Runtime',
    executiveSummary: 'AI activity this month should be summarized from validated sources only.',
    answer: 'AI activity this month should be summarized from validated sources only.',
    recommendation: 'Summarize accepted sources and exclude unsupported claims.',
    nextSteps: ['Review accepted source 1.', 'Ignore rejected rumor source.'],
    keyRisks: ['AI news changes quickly.'],
    changeMindFactors: ['New validated source materially changes the evidence set.'],
    reasoningTrace: [],
    providerUsed: 'local',
    replayAvailable: false,
    auditHash: 'audit-persona-proof',
    previousHash: 'previous-persona-proof',
    certificateExports: { json: '', csv: '', pdf: '' },
    internetUsed: true,
    sourceMaterials: acceptedSources,
    acceptedSources,
    rejectedSources,
    sourceTriage: {
      schemaVersion: 'source-triage-v1',
      generatedAt: '2026-06-28T00:00:00.000Z',
      acceptedSources,
      rejectedSources,
      acceptedCount: 1,
      rejectedCount: 1,
      customerPrompt: 'Sir, I located 2 governed source candidate(s). Only these sources satisfied Solomon validation criteria.',
      summaryPlain: '1 source(s) accepted; 1 source candidate(s) rejected or unused.',
    },
    truthEnvelope: {
      schemaVersion: 'truth-envelope-v1',
      generatedAt: '2026-06-28T00:00:00.000Z',
      traceId: 'trace-persona-proof',
      sourceMode: 'GOVERNED_ONLINE',
      internetUsed: true,
      evidenceHash: 'evidence-persona-proof',
      acceptedSourceCount: 1,
      rejectedSourceCount: 1,
      confidence: 0.82,
      recommendation: 'Summarize accepted sources and exclude unsupported claims.',
      governanceState: 'PASSED',
      auditHash: 'audit-persona-proof',
      failClosed: false,
    },
    truthEnvelopeHash: 'truth-envelope-persona-proof',
    projectTwin: {
      schemaVersion: 'project-twin-v1',
      twinId: 'twin-persona-proof',
      domain: 'evaluation',
      tenantId: 'persona-proof-tenant',
      userId: 'persona-proof-user',
      sourceId: 'persona-proof-decision',
      sourceVersion: 'persona-proof-decision:2026-06-28T00:00:00.000Z',
      displayName: 'Evaluation Project Twin',
      status: 'COMPLETED',
      createdAt: '2026-06-28T00:00:00.000Z',
      updatedAt: '2026-06-28T00:00:00.000Z',
      rootNodeIds: ['governance'],
      nodes: [],
      dependencies: [],
      truthClaims: [],
      limitations: [],
      auditHash: 'audit-persona-proof',
      metadata: { schemaVersion: 'project-twin-adapter-metadata-v1' },
    },
  } as DecisionResponse & Record<string, unknown>;
}

async function main(): Promise<void> {
  console.log('\n============================================================');
  console.log('  SOLOMON PERSONA ROUTER PROOF');
  console.log('============================================================\n');

  const canonical = governedResponse();
  const professional = renderDecisionPresentation({ response: canonical, personaProfile: 'professional' });
  const rogue = renderDecisionPresentation({ response: professional, personaProfile: 'rogue' });

  check(
    'PER-01 persona profiles render different presentation text',
    professional.persona.profile === 'professional'
      && rogue.persona.profile === 'rogue'
      && professional.personaRenderedAnswer !== rogue.personaRenderedAnswer
      && professional.spokenAnswer !== rogue.spokenAnswer,
    `professional=${professional.persona.profile} rogue=${rogue.persona.profile}`,
  );
  check(
    'PER-02 canonical answer and recommendation remain invariant',
    professional.answer === rogue.answer
      && professional.recommendation === rogue.recommendation
      && professional.executiveSummary === rogue.executiveSummary
      && professional.verdict === rogue.verdict
      && professional.policyStatus === rogue.policyStatus
      && professional.confidence === rogue.confidence,
    `confidence=${professional.confidence} verdict=${professional.verdict}`,
  );
  check(
    'PER-03 evidence, source selection, and Truth Envelope remain invariant',
    stable(professional.sourceMaterials) === stable(rogue.sourceMaterials)
      && stable(professional.acceptedSources) === stable(rogue.acceptedSources)
      && stable(professional.rejectedSources) === stable(rogue.rejectedSources)
      && stable(professional.sourceTriage) === stable(rogue.sourceTriage)
      && stable(professional.truthEnvelope) === stable(rogue.truthEnvelope)
      && professional.truthEnvelopeHash === rogue.truthEnvelopeHash,
    `accepted=${professional.acceptedSources?.length ?? 0} rejected=${professional.rejectedSources?.length ?? 0}`,
  );
  check(
    'PER-04 audit and Project Twin metadata remain invariant',
    professional.auditHash === rogue.auditHash
      && professional.previousHash === rogue.previousHash
      && stable(professional.projectTwin) === stable(rogue.projectTwin)
      && professional.personaInvariantHash === rogue.personaInvariantHash,
    `invariantHash=${professional.personaInvariantHash}`,
  );
  check(
    'PER-05 canonical packet is reused and presentation-only render does not retrieve',
    professional.canonicalEvidencePacket?.schemaVersion === 'canonical-evidence-packet-v1'
      && professional.canonicalEvidencePacket?.immutableHash === rogue.canonicalEvidencePacket?.immutableHash
      && professional.presentationRender?.retrievalPerformed === false
      && rogue.presentationRender?.retrievalPerformed === false
      && professional.presentationRender?.governanceRecomputed === false
      && rogue.presentationRender?.governanceRecomputed === false,
    `canonicalHash=${professional.canonicalEvidencePacket?.immutableHash ?? 'missing'}`,
  );

  const failed = results.filter((result) => !result.pass).length;
  console.log('\n============================================================');
  console.log(`  PERSONA ROUTER: ${results.length - failed}/${results.length} PASSED | ${failed} FAILED`);
  console.log('============================================================');
  if (failed > 0) process.exit(1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});