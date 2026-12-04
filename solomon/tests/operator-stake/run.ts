#!/usr/bin/env tsx
// The classifier's worst failure: a restaurant operator's business vocabulary is
// identical to lifestyle vocabulary, so scoring words routed their livelihood
// questions to casual chat. These cases are the actual measured failures.

import assert from 'node:assert/strict';
import { detectOperatorStake } from '../../server/src/intelligence/operator-stake.js';
import { classifyRequestPath } from '../../server/src/intelligence/request-path-classifier.js';

const path = (q: string) => String((classifyRequestPath({ tenantId: 't', userId: 'u', query: q } as never) as Record<string, unknown>).path);

async function main(): Promise<void> {
  let passed = 0;

  // OS-01: THE REGRESSION. More business detail made it LESS business.
  assert.equal(path('should I raise my prices?'), 'OPERATIONAL_DECISION');
  assert.equal(path('should I raise prices on my lunch menu?'), 'OPERATIONAL_DECISION',
    'adding "my lunch menu" must not demote a pricing decision to casual chat');
  console.log('PASS OS-01 "should I raise prices on my lunch menu?" is a decision, not casual chat');
  passed += 1;

  // OS-02: every measured failure, fixed.
  for (const q of [
    'my food costs are up 8%, what do I do?',
    'should I switch from Clover to Toast?',
    'is it worth opening on Mondays?',
    'should I hire another server or cut hours?',
  ]) {
    assert.equal(path(q), 'OPERATIONAL_DECISION', `"${q}" must reach a decision path`);
  }
  console.log('PASS OS-02 all four remaining measured misroutes now reach a decision path');
  passed += 1;

  // OS-03: and the questions that are genuinely NOT decisions did not move. A
  // fix that swept everything into the decision path would be no fix at all.
  assert.equal(path('what time is it in Tokyo?'), 'INFORMATIONAL_REFERENCE');
  assert.equal(path('what is a good restaurant profit margin?'), 'INFORMATIONAL_REFERENCE',
    'a benchmark question is a lookup, not a decision about this operator');
  console.log('PASS OS-03 genuine lookups stayed lookups — the fix is not a landslide');
  passed += 1;

  // OS-04: the signal is GRAMMAR, not topic. That is what survives the collision.
  const menu = detectOperatorStake('should I raise prices on my lunch menu?');
  assert.equal(menu.level, 'CLEAR');
  assert.equal(menu.dominatesCasual, true);
  assert.ok(menu.signals.includes('possession of a business thing'));
  assert.ok(menu.signals.includes('a pending first-person choice'));
  console.log(`PASS OS-04 stake is read from grammar: ${menu.signals.join(' + ')}`);
  passed += 1;

  // OS-05: a decision form alone is enough, because no noun list can be finished
  // — every operator's vocabulary is their own suppliers, tools and days.
  const clover = detectOperatorStake('should I switch from Clover to Toast?');
  assert.equal(clover.level, 'CLEAR');
  assert.match(clover.reason, /Nobody phrases a question this way about a fact/);
  console.log('PASS OS-05 "should I" alone establishes a decision — no noun list required');
  passed += 1;

  // OS-06: a plain question about the world carries no stake.
  const world = detectOperatorStake('what time is it in Tokyo?');
  assert.equal(world.level, 'NONE');
  assert.equal(world.dominatesCasual, false);
  assert.equal(detectOperatorStake('').level, 'NONE');
  console.log('PASS OS-06 a question about the world carries no stake and is left alone');
  passed += 1;

  // OS-07: the reason is written for the operator to DISAGREE with. A routing
  // decision they cannot inspect is one they cannot correct.
  assert.match(menu.reason, /that vocabulary IS their trade/);
  for (const s of [menu, clover, world]) assert.ok(s.reason.length > 40, 'every verdict must explain itself');
  console.log('PASS OS-07 every verdict explains itself in words the operator can argue with');
  passed += 1;

  // OS-08: THE REGRESSION THIS FIX CAUSED, and the distinction that resolved it.
  // Treating any decision form as sufficient sent the canonical casual question
  // to a business path. "WHAT should we eat" is an open request for a suggestion;
  // "SHOULD we eat" would be a verdict. The interrogative is the separator.
  assert.equal(path('what should we eat for dinner tonight?'), 'CASUAL_ADVISORY',
    'the canonical casual question must not become a business decision');
  assert.equal(path('what should I cook tonight?'), 'CASUAL_ADVISORY');
  // Same open-ended form, but the operator owns what is at stake.
  assert.equal(path('what should I do about my food costs?'), 'OPERATIONAL_DECISION',
    'an open-ended ask about the operator\'s OWN costs is still a decision');
  console.log('PASS OS-08 "what should we eat" stays casual; "what should I do about my food costs" does not');
  passed += 1;

  console.log(`operator stake PASS (${passed}/8)`);
}
main().catch((e) => { console.error(e instanceof Error ? e.stack : e); process.exit(1); });
