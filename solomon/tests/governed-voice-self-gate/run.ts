#!/usr/bin/env tsx
/**
 * GOVERNED-VOICE SELF-ROUTE GATE SUITE
 * Proves that isSelfAssessmentRequest's SELF_STATE_TROUBLE branch ("what's broken", "what's failing")
 * only routes to introspection when the sentence carries an explicit self/system reference — a
 * possessive self-mention OR a Solomon/runtime noun — mirroring isSelfInspectionRequest.
 *
 * Before the fix, SELF_STATE_TROUBLE was applied BARE, so "what's broken with the customer's order"
 * (a business question) was stolen into Solomon's self-assessment. The gate keeps such questions out
 * while still catching genuine self-state questions ("what's broken with your build/release").
 *
 * Run: node ./server/node_modules/tsx/dist/cli.mjs tests/governed-voice-self-gate/run.ts
 */
import { isSelfAssessmentRequest } from '../../server/src/runtime/governed-voice-workflow.js';

interface R { test: string; pass: boolean; detail: string; }
const results: R[] = [];
function check(test: string, condition: boolean, detail: string): void {
  results.push({ test, pass: condition, detail });
  console.log(`  ${condition ? '✓' : '✗'} ${test}: ${detail}`);
}

function main(): void {
  console.log('\n═══════════════════════════════════════════════════════════');
  console.log('  GOVERNED-VOICE SELF-ROUTE GATE SUITE');
  console.log('═══════════════════════════════════════════════════════════\n');

  // ── SG-01: genuine self-state troubles STILL route to introspection ──
  const shouldMatch = [
    "what's broken with your build?",
    "what's broken with your release?",
    "what's failing in the build?",
    "what's wrong with solomon's release?",
    // capability + can-do phrasings must remain unaffected by the fix
    'what can you do?',
    'list your tools',
    'what capabilities do you have?',
  ];
  for (const q of shouldMatch) {
    check(`SG-01 self-state "${q}" → self-assessment`, isSelfAssessmentRequest(q) === true, String(isSelfAssessmentRequest(q)));
  }

  // ── SG-02: a "what's broken" question about a NON-Solomon subject is NOT stolen ──
  const shouldReject = [
    "what's broken with the customer's order?",
    "what's broken with the client's website?",
    "what's failing on the merchant's checkout?",
    "what's wrong with my car?",
  ];
  for (const q of shouldReject) {
    check(`SG-02 reject "${q}"`, isSelfAssessmentRequest(q) === false, String(isSelfAssessmentRequest(q)));
  }

  const passed = results.filter((r) => r.pass).length;
  const failed = results.length - passed;
  console.log(`\n${failed === 0 ? '✓' : '✗'} ${passed}/${results.length} checks passed\n`);
  if (failed > 0) process.exit(1);
}

main();
