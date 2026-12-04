import type { FlagshipAuthorityGate, FlagshipBuildIntent, FlagshipCostResult, FlagshipValidationResult } from '../../../contracts/flagship.js';

export function buildAuthorityGate(
  intent: FlagshipBuildIntent,
  validation: FlagshipValidationResult,
  cost: FlagshipCostResult,
): FlagshipAuthorityGate {
  const approvalReason = validation.state === 'BLOCKED'
    ? 'The build is blocked and cannot move forward.'
    : cost.varianceTrigger
      ? 'Cost changed enough to require review and re-approval.'
      : intent.authorityDecision === 'YES'
        ? 'Authority approved this governed plan.'
        : intent.authorityDecision === 'REVISE'
          ? 'Authority asked for a revised plan before execution.'
          : intent.authorityDecision === 'DETAILS'
            ? 'Authority asked for more detail before execution.'
            : 'Authority approval has not been granted yet.';

  const approved = validation.state !== 'BLOCKED' && !cost.varianceTrigger && intent.authorityDecision === 'YES';

  return {
    adultSummary: `Estimated total cost is $${cost.totalUsd.toFixed(2)} with a ${(cost.contingencyRate * 100).toFixed(0)}% contingency buffer. Validation is ${validation.state}.`,
    thirdGradeSummary: approved
      ? 'This plan looks safe enough to move forward under control.'
      : 'This plan is not allowed to build yet. It still needs checks or approval.',
    risks: [
      ...validation.warnings,
      ...(cost.varianceTrigger && cost.varianceReason ? [cost.varianceReason] : []),
      ...(validation.blockedReasons.length > 0 ? validation.blockedReasons : []),
    ],
    budgetVsEstimate: intent.maxBudget !== undefined
      ? `Budget target: $${intent.maxBudget.toFixed(2)}. Current estimate: $${cost.totalUsd.toFixed(2)}.`
      : `No budget cap was declared. Current estimate: $${cost.totalUsd.toFixed(2)}.`,
    fabricateVsSourceSplit: {
      fabricatePercent: 62,
      sourcePercent: 38,
    },
    options: ['YES', 'NO', 'REVISE', 'DETAILS'],
    approved,
    approvalReason,
  };
}

