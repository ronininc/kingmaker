// Suite exit-status classification for the run-all aggregator, extracted as a pure
// module so it can be unit-tested without running the whole 93-suite build.
//
// Convention: exit 0 = PASS, exit 2 = SKIP (prereqs absent — a suite that did NOT
// run, not a pass), any other nonzero = FAIL. A skip is never counted as a pass,
// and "all suites passed" is only claimed when there are zero skips and zero fails.

export type SuiteStatus = 'PASS' | 'FAIL' | 'SKIP';

export function classifySuiteExit(code: number | null): SuiteStatus {
  if (code === 0) return 'PASS';
  if (code === 2) return 'SKIP';
  return 'FAIL';
}

export interface SuiteTally {
  passed: number;
  skipped: number;
  failed: number;
  total: number;
  /** The build is green only when nothing FAILED (skips are allowed but disclosed). */
  buildOk: boolean;
  /** True only when every suite truly ran and passed. */
  allPassed: boolean;
}

export function tallySuiteStatuses(statuses: SuiteStatus[]): SuiteTally {
  const passed = statuses.filter((s) => s === 'PASS').length;
  const skipped = statuses.filter((s) => s === 'SKIP').length;
  const failed = statuses.filter((s) => s === 'FAIL').length;
  return { passed, skipped, failed, total: statuses.length, buildOk: failed === 0, allPassed: failed === 0 && skipped === 0 };
}
