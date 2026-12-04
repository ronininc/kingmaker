import type {
  DivergenceInfo,
  DivergenceOutcome,
  ProviderReasoningResult,
  ReasoningTrace,
  Verdict,
} from '../../../contracts/types.js';
import type { ProviderRunResult } from './contracts.js';
import { logger } from '../utils/logging.js';

type ReasoningRunResult = ProviderRunResult & { result: ProviderReasoningResult };

export type SynthesisOutcome =
  | 'CONSENSUS_HIGH'
  | 'CONSENSUS_LOW'
  | 'DISAGREEMENT'
  | 'SINGLE_PROVIDER'
  | 'FALLBACK_LOCAL';

const VERDICT_ORDER: Verdict[] = ['APPROVED', 'CONDITIONS', 'ESCALATED', 'BLOCKED'];

function conservativeVerdict(verdicts: Verdict[]): Verdict {
  return [...verdicts].sort((a, b) => VERDICT_ORDER.indexOf(b) - VERDICT_ORDER.indexOf(a))[0];
}

function prefixTrace(trace: ReasoningTrace[], prefix: string): ReasoningTrace[] {
  return trace.map((item) => ({ ...item, step: `[${prefix}] ${item.step}` }));
}

function verdictBreakdown(results: ReasoningRunResult[]): string {
  const counts = new Map<Verdict, number>();
  for (const result of results) {
    counts.set(result.result.verdict, (counts.get(result.result.verdict) ?? 0) + 1);
  }
  return [...counts.entries()]
    .sort((a, b) => VERDICT_ORDER.indexOf(a[0]) - VERDICT_ORDER.indexOf(b[0]))
    .map(([verdict, count]) => `${verdict} x${count}`)
    .join(', ');
}

function buildDivergenceInfo(
  outcome: SynthesisOutcome,
  providerCount: number,
  confidenceGap?: number,
  verdictSummary?: string,
): DivergenceInfo {
  const outcomeToAlignment: Record<SynthesisOutcome, DivergenceInfo['alignmentLabel']> = {
    CONSENSUS_HIGH: 'ALIGNED',
    CONSENSUS_LOW: 'RECONCILED',
    DISAGREEMENT: 'DIVERGENT',
    SINGLE_PROVIDER: 'SINGLE',
    FALLBACK_LOCAL: 'LOCAL',
  };

  const summaries: Record<SynthesisOutcome, string> = {
    CONSENSUS_HIGH: `Providers aligned with tight confidence spread${confidenceGap !== undefined ? ` (${(confidenceGap * 100).toFixed(1)}%)` : ''}.`,
    CONSENSUS_LOW: `Providers aligned on verdict but confidence spread remained elevated${confidenceGap !== undefined ? ` (${(confidenceGap * 100).toFixed(1)}%)` : ''}.`,
    DISAGREEMENT: `Provider disagreement detected${verdictSummary ? `: ${verdictSummary}` : ''}. Conservative verdict applied.`,
    SINGLE_PROVIDER: 'Only one provider returned a result. No consensus comparison was possible.',
    FALLBACK_LOCAL: 'All configured providers failed. Local deterministic fallback executed.',
  };

  return {
    outcome: outcome as DivergenceOutcome,
    providerCount,
    ...(confidenceGap !== undefined ? { confidenceGap } : {}),
    alignmentLabel: outcomeToAlignment[outcome],
    escalationTriggered: outcome === 'DISAGREEMENT' || outcome === 'CONSENSUS_LOW' || outcome === 'SINGLE_PROVIDER',
    summary: summaries[outcome],
  };
}

function mergeSharedFields(
  selected: ReasoningRunResult,
  results: ReasoningRunResult[],
  confidence: number,
  verdict: Verdict,
  divergenceInfo: DivergenceInfo,
  reasoningTrace: ReasoningTrace[],
  executiveSummary: string,
): ProviderReasoningResult {
  return {
    framework: selected.result.framework,
    confidence,
    confidenceDrivers: [...new Set(results.flatMap((result) => result.result.confidenceDrivers))],
    verdict,
    providerDisplayName: results.map((result) => result.connectorLabel).join(' + '),
    executiveSummary,
    nextSteps: [...new Set(results.flatMap((result) => result.result.nextSteps))],
    keyRisks: [...new Set(results.flatMap((result) => result.result.keyRisks))],
    changeMindFactors: [...new Set(results.flatMap((result) => result.result.changeMindFactors))],
    reasoningTrace,
    rawModel: results.map((result) => result.result.rawModel).join(' + '),
    divergenceInfo,
    webSearchUsed: results.some((result) => result.result.webSearchUsed),
    webSearchQueries: [...new Set(results.flatMap((result) => result.result.webSearchQueries ?? []))],
    crmDataInjected: results.some((result) => result.result.crmDataInjected),
    crmSources: [...new Set(results.flatMap((result) => result.result.crmSources ?? []))],
  };
}

export function synthesize(
  successfulResults: ReasoningRunResult[],
  localFallback: ReasoningRunResult,
): ProviderReasoningResult {
  if (successfulResults.length === 0) {
    logger.warn('synthesis', 'No provider results succeeded - using local fallback');
    return {
      ...localFallback.result,
      divergenceInfo: buildDivergenceInfo('FALLBACK_LOCAL', 0),
      reasoningTrace: [
        ...localFallback.result.reasoningTrace,
        {
          step: 'Synthesis - Fallback',
          reasoning: 'All configured provider connectors failed. Solomon Core produced the final decision deterministically.',
          confidence: localFallback.result.confidence,
        },
      ],
    };
  }

  if (successfulResults.length === 1) {
    const single = successfulResults[0];
    return {
      ...single.result,
      divergenceInfo: buildDivergenceInfo('SINGLE_PROVIDER', 1),
      reasoningTrace: [
        ...prefixTrace(single.result.reasoningTrace, single.connectorLabel),
        {
          step: 'Synthesis - Single Provider',
          reasoning: `Only ${single.connectorLabel} returned a result. No multi-provider consensus analysis was available.`,
          confidence: single.result.confidence,
        },
      ],
    };
  }

  const confidences = successfulResults.map((result) => result.result.confidence);
  const maxConfidence = Math.max(...confidences);
  const minConfidence = Math.min(...confidences);
  const confidenceGap = maxConfidence - minConfidence;
  const verdicts = successfulResults.map((result) => result.result.verdict);
  const allSameVerdict = verdicts.every((verdict) => verdict === verdicts[0]);

  if (allSameVerdict) {
    const outcome: SynthesisOutcome = confidenceGap <= 0.15 ? 'CONSENSUS_HIGH' : 'CONSENSUS_LOW';
    const confidence = outcome === 'CONSENSUS_HIGH'
      ? confidences.reduce((sum, value) => sum + value, 0) / successfulResults.length
      : minConfidence;
    const reasoningTrace: ReasoningTrace[] = [
      ...successfulResults.flatMap((result) => prefixTrace(result.result.reasoningTrace, result.connectorLabel)),
      {
        step: `Synthesis - ${outcome}`,
        reasoning: `All ${successfulResults.length} providers agreed on ${verdicts[0]}. Confidence spread ${(
          confidenceGap * 100
        ).toFixed(1)}%. ${outcome === 'CONSENSUS_HIGH' ? 'Average confidence applied.' : 'Minimum confidence applied due to wide spread.'}`,
        confidence,
      },
    ];

    const executiveSummary = successfulResults
      .map((result) => `[${result.connectorLabel}] ${result.result.executiveSummary}`)
      .join('\n\n');

    return mergeSharedFields(
      successfulResults[0],
      successfulResults,
      confidence,
      verdicts[0],
      buildDivergenceInfo(outcome, successfulResults.length, confidenceGap),
      reasoningTrace,
      executiveSummary,
    );
  }

  const chosenVerdict = conservativeVerdict(verdicts);
  const conservativeResults = successfulResults.filter((result) => result.result.verdict === chosenVerdict);
  const selected = [...conservativeResults].sort(
    (a, b) => a.result.confidence - b.result.confidence || a.connectorId.localeCompare(b.connectorId),
  )[0];
  const confidence = Math.max(0, minConfidence - 0.10);
  const breakdown = verdictBreakdown(successfulResults);

  logger.warn('synthesis', `Provider disagreement detected: ${breakdown}`);

  const reasoningTrace: ReasoningTrace[] = [
    ...prefixTrace(selected.result.reasoningTrace, selected.connectorLabel),
    {
      step: 'Synthesis - Disagreement',
      reasoning: `Providers diverged (${breakdown}). Conservative verdict ${chosenVerdict} selected with a 10-point confidence penalty.`,
      confidence,
    },
  ];

  const executiveSummary =
    `[DISAGREEMENT] ${breakdown}. Conservative verdict (${chosenVerdict}) applied.\n\n` +
    `[${selected.connectorLabel}] ${selected.result.executiveSummary}`;

  return mergeSharedFields(
    selected,
    successfulResults,
    confidence,
    chosenVerdict,
    buildDivergenceInfo('DISAGREEMENT', successfulResults.length, confidenceGap, breakdown),
    reasoningTrace,
    executiveSummary,
  );
}

