import type { FlagshipBuildPackage, FlagshipExecutionResult, FlagshipQaResult } from '../../../contracts/flagship.js';

export function createQaPlan(buildPackage: FlagshipBuildPackage, execution: FlagshipExecutionResult): FlagshipQaResult {
  if (!execution.allowed) {
    return {
      state: 'REWORK',
      checks: buildPackage.qa_rules.quality_checks,
      note: 'Execution is blocked, so QA remains in readiness mode until a governed build is allowed.',
    };
  }

  return {
    state: 'PASS',
    checks: [
      ...buildPackage.qa_rules.dimensional_checks,
      ...buildPackage.qa_rules.quality_checks,
    ],
    note: 'QA plan is ready for controlled release after execution completes.',
  };
}

