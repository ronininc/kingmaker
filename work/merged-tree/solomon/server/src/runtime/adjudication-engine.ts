import type { DecisionRequest, ProviderReasoningResult, ReasoningTrace, Verdict } from '../../../contracts/types.js';
import { logger } from '../utils/logging.js';
import type { PerplexityRetrievalPayload } from '../providers/perplexity/client.js';

export interface AdjudicationSummary {
  applied: true;
  sourceWeightScore: number;
  contradictionCount: number;
  retrievalConfidence: number | null;
  warnings: string[];
  summaryPlain: string;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, Number(value.toFixed(4))));
}

function worstVerdict(current: Verdict): Verdict {
  if (current === 'APPROVED') return 'CONDITIONS';
  if (current === 'CONDITIONS') return 'ESCALATED';
  return current;
}

export function adjudicateGovernedReasoning(
  request: DecisionRequest,
  aiResult: ProviderReasoningResult,
  retrieval: PerplexityRetrievalPayload | null,
): { result: ProviderReasoningResult; adjudication: AdjudicationSummary } {
  if (!retrieval) {
    return {
      result: aiResult,
      adjudication: {
        applied: true,
        sourceWeightScore: 0,
        contradictionCount: 0,
        retrievalConfidence: null,
        warnings: [],
        summaryPlain: 'No subordinate retrieval evidence was used during adjudication.',
      },
    };
  }

  const sourceWeightScore = clamp(
    retrieval.sources.reduce((sum, source) => sum + source.weight, 0) / Math.max(1, retrieval.sources.length),
    0,
    1,
  );
  if (!Number.isFinite(sourceWeightScore)) {
    throw new Error('FAIL_CLOSED: Adjudication could not score retrieval source weights deterministically');
  }

  const contradictionCount = retrieval.contradictions.length;
  const warnings: string[] = [];
  const trace: ReasoningTrace[] = [...aiResult.reasoningTrace];
  let confidence = aiResult.confidence;
  let verdict = aiResult.verdict;
  let executiveSummary = aiResult.executiveSummary;
  const confidenceDrivers = [...aiResult.confidenceDrivers];
  const keyRisks = [...aiResult.keyRisks];

  if (retrieval.confidence < 0.45) {
    confidence = Math.min(confidence, 0.62);
    warnings.push('External retrieval confidence stayed low, so Solomon capped decision confidence.');
    confidenceDrivers.push('External retrieval confidence remained below 45%, so adjudication capped confidence.');
  }

  if (sourceWeightScore < 0.35) {
    confidence = Math.min(confidence, 0.68);
    warnings.push('External sources were weak or thin, so Solomon reduced certainty.');
    confidenceDrivers.push('Low-weight external sources reduced certainty during adjudication.');
  }

  if (contradictionCount > 0) {
    confidence = clamp(confidence - Math.min(0.25, contradictionCount * 0.08), 0.2, 0.99);
    verdict = worstVerdict(verdict);
    warnings.push('External retrieval found conflicting evidence, so Solomon tightened the verdict.');
    keyRisks.push(...retrieval.contradictions.map((item) => `External contradiction: ${item}`));
  }

  const sourceDomains = retrieval.sources.map((source) => source.domain).join(', ');
  trace.push({
    step: 'Adjudication - External Retrieval',
    reasoning: [
      `Solomon adjudicated subordinate retrieval for "${request.query}".`,
      `Retrieval confidence ${(retrieval.confidence * 100).toFixed(0)}%.`,
      `Average source weight ${(sourceWeightScore * 100).toFixed(0)}%.`,
      contradictionCount > 0 ? `${contradictionCount} contradiction signal(s) were found.` : 'No contradiction signals were found.',
      sourceDomains ? `Source domains: ${sourceDomains}.` : 'No external source domains were retained.',
    ].join(' '),
    confidence,
  });

  if (retrieval.summary.trim()) {
    executiveSummary = `${aiResult.executiveSummary}\n\n[Retrieval context] ${retrieval.summary}`;
  }

  logger.audit('adjudication', 'Governed adjudication applied', {
    contradictionCount,
    sourceWeightScore,
    retrievalConfidence: retrieval.confidence,
    verdictBefore: aiResult.verdict,
    verdictAfter: verdict,
  });

  return {
    result: {
      ...aiResult,
      confidence,
      verdict,
      executiveSummary,
      confidenceDrivers: [...new Set(confidenceDrivers)],
      keyRisks: [...new Set(keyRisks)],
      reasoningTrace: trace,
      changeMindFactors: [
        ...aiResult.changeMindFactors,
        ...(retrieval.uncertaintyStatement ? [`External retrieval uncertainty: ${retrieval.uncertaintyStatement}`] : []),
      ],
    },
    adjudication: {
      applied: true,
      sourceWeightScore,
      contradictionCount,
      retrievalConfidence: retrieval.confidence,
      warnings,
      summaryPlain: warnings.length > 0
        ? warnings.join(' ')
        : 'External retrieval aligned with Solomon’s governed reasoning.',
    },
  };
}


