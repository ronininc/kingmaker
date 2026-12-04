import assert from 'node:assert/strict';
import {
  discoveryContentIsRelevant,
  discoveryQuestionFromUrl,
  discoveryRelevanceTerms,
  extractSearchDiscoveryUrls,
} from '../../server/src/runtime/internet-governance.js';

const search = 'https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=Should+we+allocate+our+company+budget+of+%2420+000+to+Facebook+ads+this+month';
const question = discoveryQuestionFromUrl(search);
assert.match(question, /Facebook ads/i);
assert.deepEqual(discoveryRelevanceTerms(question).includes('facebook'), true);

assert.equal(discoveryContentIsRelevant(
  question,
  'Facebook advertising campaign budget planning should compare conversion rate, customer acquisition cost, and ad spend.',
), true, 'a page visibly addressing Facebook ads must survive');

assert.equal(discoveryContentIsRelevant(
  question,
  'List of humanitarian aid to Ukraine during the Russo-Ukrainian war. Albania donated funds and supplies.',
), false, 'a coincidental allocation/budget search match must not become evidence');

const wikipediaResults = JSON.stringify({ query: { search: [
  { title: 'List of humanitarian aid to Ukraine during the Russo-Ukrainian war' },
  { title: 'Facebook advertising campaign budget optimization' },
] } });
assert.deepEqual(
  extractSearchDiscoveryUrls(search, wikipediaResults),
  ['https://en.wikipedia.org/wiki/Facebook_advertising_campaign_budget_optimization'],
  'off-topic discovery results must be discarded before any page fetch',
);

assert.equal(discoveryQuestionFromUrl('https://example.com/a-direct-source'), '', 'direct source reads are not mistaken for search discovery');
console.log('internet discovery relevance: off-topic search drift is rejected before SOURCE_EXTRACTED');
