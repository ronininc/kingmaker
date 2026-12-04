import { buildStrategyResult } from '../src/intelligence/strategy-engine.js';
import { classifyIntent } from '../src/intelligence/intent-classifier.js';
import type { DecisionRequest } from '../../contracts/types.js';

const query = 'Our churn is high. 80% of exit interviews cite pricing. Options: 1. Cut prices immediately 2. Improve onboarding 3. Ignore it';
const classification = classifyIntent(query);
console.log('intent:', classification.type, classification.signals.join(','));

const req: DecisionRequest = {
  query,
  tenantId: 'test',
  userId: 'u',
  requestId: 'r',
  timestamp: new Date().toISOString(),
  metadata: {},
};
const r = buildStrategyResult(req, classification);
const opts = r.comparativeOptions ?? r.optionRanking;
if (opts && opts.length > 0) {
  for (const o of opts) {
    console.log(`${o.rank}: ${o.label}`);
  }
} else {
  console.log('no options');
}
console.log('direction preview:', r.recommendedDirection.slice(0, 120));
