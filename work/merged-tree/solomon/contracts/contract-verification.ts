// Solomon — Contract Verification Contracts
// Defines deterministic validation output for governance, orb registry, membership, and adapter contracts.

export type ContractVerificationSeverity = 'INFO' | 'WARNING' | 'ERROR' | 'CRITICAL';

export type ContractVerificationStatus = 'PASS' | 'FAIL';

export type ContractVerificationCategory =
  | 'GOVERNANCE_ACTION'
  | 'TOOL_REGISTRY'
  | 'MEMBERSHIP'
  | 'ADAPTER'
  | 'AUDIT'
  | 'RUNTIME_REFERENCE';

export interface ContractVerificationIssue {
  id: string;
  category: ContractVerificationCategory;
  severity: ContractVerificationSeverity;
  location: string;
  summaryPlain: string;
  requiredActionPlain: string;
}

export interface ContractVerificationReport {
  status: ContractVerificationStatus;
  generatedAt: string;
  issueCount: number;
  errorCount: number;
  warningCount: number;
  issues: ContractVerificationIssue[];
  summaryPlain: string;
}

export function createContractVerificationReport(issues: ContractVerificationIssue[]): ContractVerificationReport {
  const errorCount = issues.filter((issue) => issue.severity === 'ERROR' || issue.severity === 'CRITICAL').length;
  const warningCount = issues.filter((issue) => issue.severity === 'WARNING').length;

  return {
    status: errorCount > 0 ? 'FAIL' : 'PASS',
    generatedAt: new Date().toISOString(),
    issueCount: issues.length,
    errorCount,
    warningCount,
    issues,
    summaryPlain: errorCount > 0
      ? `Contract verification failed with ${errorCount} blocking issue(s).`
      : `Contract verification passed with ${warningCount} warning(s).`,
  };
}
