#!/usr/bin/env tsx
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

// Resolve repo files from THIS test's location, not the spawn cwd — run-all spawns suites from
// server/, where a bare 'app/src/...' path (process.cwd()) does not exist.
const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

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

async function main(): Promise<void> {
  console.log('\n============================================================');
  console.log('  SOLOMON HISTORY UI REGRESSION SUITE');
  console.log('============================================================\n');

  const file = join(REPO_ROOT, 'app', 'src', 'components', 'SessionHistoryWorkspace.tsx');
  const source = readFileSync(file, 'utf8');

  check(
    'HIST-01 safe load failure message is present',
    source.includes('Session history could not be loaded.'),
    'history fetch failures must render a customer-safe error',
  );
  check(
    'HIST-02 retry and back recovery controls are present',
    source.includes('RecoveryActions') && source.includes('Retry') && source.includes('Back'),
    'history screen must provide recovery navigation',
  );
  check(
    'HIST-03 full response object is formatted before rendering',
    source.includes('formatAnswerForDisplay(selected.fullResponse'),
    'fullResponse must not be rendered as a raw React child',
  );
  check(
    'HIST-04 raw object rendering regression is absent',
    !source.includes("{selected.fullResponse ?? selected.responseSummary ?? 'Answer unavailable'}"),
    'raw fullResponse expression is not present',
  );

  const failed = results.filter((result) => !result.pass).length;
  console.log('\n============================================================');
  console.log(`  HISTORY UI: ${results.length - failed}/${results.length} PASSED | ${failed} FAILED`);
  console.log('============================================================');
  if (failed > 0) process.exit(1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
