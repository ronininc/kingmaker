#!/usr/bin/env tsx
/**
 * REACH-OUT GARBAGE GUARD SUITE
 * Proves isUnsearchableQuery — the shared chokepoint that stops ANY reach-out path (the /turn
 * informational lane AND the /evaluate decision lane both funnel through searchWeb/groundAnswer) from
 * spending a 30s multi-engine web search on a fragment. The live failure it fixes: a voice turn heard
 * as "you" ran wikipedia+etymonline+bing+ddg+marginalia+mojeek for ~30s and answered "couldn't find a
 * source". The discriminator is FILLER, not word length: "you"/"it"/"the" are stop-words with nothing to
 * search; "MMA"/"NVIDIA" are short but real content and must still reach out.
 *
 * Run: node --experimental-sqlite ./server/node_modules/tsx/dist/cli.mjs tests/reach-out-guard/run.ts
 */
import { isUnsearchableQuery } from '../../server/src/intelligence/grounded-answer.js';

let passed = 0, failed = 0;
function check(label: string, cond: boolean, detail: string): void {
  console.log(`  ${cond ? 'PASS' : 'FAIL'} ${label}: ${detail}`);
  if (cond) passed += 1; else failed += 1;
}

function main(): void {
  // UNSEARCHABLE — must be refused (no reach-out)
  for (const q of ['you', 'it', 'the', 'how are you', 'hey solomon', '', '   ', 'uh uh uh', 'Buh Buh Buh Buh', 'the the the']) {
    check(`RG unsearchable: ${JSON.stringify(q)}`, isUnsearchableQuery(q) === true, 'expected true');
  }
  // SEARCHABLE — short but real content must still reach out
  for (const q of ['MMA', 'NVIDIA', 'NVIDIA earnings', 'what is the capital of France', 'who won the fight last night', 'hey solomon what happened in tech', 'weather in Mesa']) {
    check(`RG searchable: ${JSON.stringify(q)}`, isUnsearchableQuery(q) === false, 'expected false');
  }
  // The exact repeated-token signature at the 0.34 boundary
  check('RG "buh buh buh buh" ratio 0.25 -> garble', isUnsearchableQuery('Buh, Buh, Buh, Buh.') === true, '0.25<=0.34');
  check('RG "cats and dogs" ratio 0.75 -> real', isUnsearchableQuery('cats and dogs and cats') === false, 'has content, ratio ok');

  console.log(`\nreach-out-guard ${passed}/${passed + failed}`);
  if (failed > 0) process.exit(1);
}

main();
