// Opinion / suggestion questions get Solomon's REASONED answer, not a blank "couldn't ground it".
//
// Benchmark failure (sbench, 2026-09-25): "what's a good name for a golden retriever puppy" → routed
// as a plain `question`, reached out (correct — doctrine), found nothing usable, and shipped the
// fail-forward disclosure with NO answer at confidence 0.35. A judgement call has no single web fact to
// cite; when the reach-out comes back empty or off-topic, the answer is Solomon's own reasoning,
// labelled as such. The reach-out itself is kept (every question reaches the internet).
//
//   node --experimental-sqlite ./server/node_modules/tsx/dist/cli.mjs tests/opinion-suggestion-reasoning/run.ts
import assert from 'node:assert/strict';
import {
  buildGroundedInformationalResult,
  isConversationalOrAdvice,
  isOpinionOrSuggestion,
} from '../../server/src/intelligence/informational-engine.js';
import { extractEntitySubject } from '../../server/src/runtime/entity-resolution.js';

const CLASSIFICATION = { type: 'INFORMATIONAL', confidence: 0.8, signals: [] } as never;
const REQ = (query: string) => ({ query, tenantId: 'primary', userId: 'local-owner' }) as never;
const UNGROUNDED = { grounded: false, query: 'q', reason: 'No relevant page was found.', unread: [] } as never;

async function main(): Promise<void> {
let passed = 0;

// (a) Classification: judgement asks are recognised; fact lookups that merely share words are not.
const opinion = [
  "what's a good name for a golden retriever puppy",
  'what is a good name for my bakery',
  'what are some fun ideas for a team offsite',
  'suggest a name for our food truck',
  'any ideas for a 10 year old birthday party',
  'give me names for a black cat',
];
const facts = [
  'what are the names for the planets',
  'what is the capital of france',
  'who won the 2022 world cup',
  'how tall is mount everest',
  'what is a good source of vitamin d in the news today', // current-events wording stays advice/current
];
for (const q of opinion) {
  assert.ok(isOpinionOrSuggestion(q), `opinion/suggestion must be recognised: "${q}"`);
  assert.ok(isConversationalOrAdvice(q), `opinion/suggestion must take the reasoning lane: "${q}"`);
}
for (const q of facts.slice(0, 4)) assert.ok(!isOpinionOrSuggestion(q), `a fact lookup must NOT be treated as opinion: "${q}"`);
console.log(`PASS (a) ${opinion.length} opinion/suggestion asks recognised; ${facts.length - 1} fact lookups left alone`);
passed += 1;

// (a2) Entity resolution: a suggestion ask has NO named subject (live failure after the first fix:
// the whole-name guard refused all 6 dog-name pages because none said "golden retriever puppy"
// verbatim, and the search was narrowed to "golden retriever puppy" + the operator's region).
assert.equal(extractEntitySubject("what's a good name for a golden retriever puppy"), null, 'suggestion ask → no entity subject');
assert.equal(extractEntitySubject('suggest a name for our food truck'), null, 'suggestion ask → no entity subject');
const titans = extractEntitySubject('tell me about the Valley Titans arena football team');
assert.ok(titans?.named && /Valley Titans/.test(titans.phrase), `named-entity recall must be untouched, got ${JSON.stringify(titans)}`);
console.log('PASS (a2) suggestion asks carry no entity subject; "Valley Titans" recall still resolves the name');
passed += 1;

// (b) The benchmark case: web came back empty → Solomon REASONS, doesn't ship a blank disclosure.
let grounderCalled = false;
let promptSeen = '';
const names = 'A few that fit a golden retriever: Maple (the coat colour), Sunny (the temperament), Biscuit, Goldie, or Cooper. I would pick Maple: short, warm, and easy to call across a park.';
const puppy = await buildGroundedInformationalResult(
  REQ("what's a good name for a golden retriever puppy"),
  CLASSIFICATION,
  async () => { grounderCalled = true; return UNGROUNDED; },
  {
    forceRefresh: true,
    reasoner: async (prompt: string) => {
      promptSeen = prompt;
      return { ok: true, tier: 'local' as const, model: 'qwen3:1.7b', response: names, escalated: false };
    },
  },
);
assert.ok(grounderCalled, 'the internet reach-out must still happen (doctrine: every question reaches out)');
assert.match(puppy.executiveSummary, /Maple/, 'the reasoned suggestions must be the answer');
assert.doesNotMatch(puppy.executiveSummary.split('[[WHY]]')[0], /couldn't ground|turn on internet access/i, 'no fail-forward disclosure as the answer');
assert.equal(puppy.providerDisplayName, 'Solomon Governed Reasoning', 'labelled as Solomon\'s reasoning, not a lookup');
assert.ok(puppy.confidence <= 0.5, `a reasoned judgement stays capped (≤0.5), got ${puppy.confidence}`);
assert.match(promptSeen, /suggestions/i, 'a suggestion ask uses the suggestion prompt');
assert.doesNotMatch(promptSeen, /margin|elasticity|churn/i, 'a puppy name must NOT get the business-pricing prompt');
assert.match(puppy.executiveSummary, /\[\[WHY\]\][\s\S]*own reasoning/i, 'the WHY record says it is reasoning, not a web quote');
console.log('PASS (b) "good name for a golden retriever puppy" + empty web → reasoned suggestions, labelled, capped ≤0.5');
passed += 1;

// (c) Reasoning lane down too → honest, still no business template for a non-business ask.
const offline = await buildGroundedInformationalResult(
  REQ("what's a good name for a golden retriever puppy"),
  CLASSIFICATION,
  async () => UNGROUNDED,
  { forceRefresh: true, reasoner: async () => ({ ok: false, tier: 'local' as const, model: '', response: '', escalated: false, error: 'local-empty' }) },
);
assert.ok(offline.confidence <= 0.35, 'no answer → capped low');
assert.doesNotMatch(offline.executiveSummary.split('[[WHY]]')[0], /margin|pricing|elasticity/i, 'never a business template for a puppy name');
assert.doesNotMatch(offline.executiveSummary, /off-topic \(0% coverage\)|0 live sources? that came back/i, 'no nonsense "0 off-topic sources" wording');
console.log('PASS (c) reasoning offline → honest short "can\'t right now", no business template, no 0-source nonsense');
passed += 1;

// (e) LIVE failure after fix #2: the web FOUND the right pages (rover.com, petfinder, dailypaws) but
// they blocked full reads, so only title-ish text came back; the extractive synthesis turned the
// title into "names like 'Golden Retriever' and 'Golden'". A suggestion ask must be REASONED over
// what the pages say (as material), and the pages stay attached as sources.
const TITLE_ONLY = {
  grounded: true as const, query: 'q', searchProvider: 'test', injectionWarnings: [] as string[], unread: [] as unknown[],
  sources: [
    { url: 'https://www.rover.com/blog/top-golden-retriever-dog-names/', title: 'Top Golden Retriever Dog Names' },
    { url: 'https://www.dailypaws.com/dogs-puppies/dog-names/golden-retriever-names', title: '150 Golden Retriever Names' },
  ],
  passages: [
    { text: 'Top Golden Retriever Dog Names. Popular picks this year include Cooper, Maple, Sunny and Honey.', url: 'https://www.rover.com/blog/top-golden-retriever-dog-names/', title: 'Top Golden Retriever Dog Names', score: 6 },
    { text: '150 Golden Retriever Names for your golden retriever puppy.', url: 'https://www.dailypaws.com/dogs-puppies/dog-names/golden-retriever-names', title: '150 Golden Retriever Names', score: 5 },
  ],
};
let groundedPrompt = '';
const grounded = await buildGroundedInformationalResult(
  REQ("what's a good name for a golden retriever puppy"),
  CLASSIFICATION,
  async () => TITLE_ONLY as never,
  { forceRefresh: true, reasoner: async (prompt: string) => { groundedPrompt = prompt; return { ok: true, tier: 'local' as const, model: 'qwen3:0.6b', response: 'Cooper, Maple, Sunny or Honey all suit a golden. I would pick Maple: warm, short and it matches the coat.', escalated: false }; } },
);
assert.match(groundedPrompt, /Cooper, Maple, Sunny and Honey/, 'the page text is handed to the reasoner as material');
assert.match(grounded.executiveSummary.split('[[WHY]]')[0], /Maple/, 'the answer is the reasoned pick');
assert.doesNotMatch(grounded.executiveSummary.split('[[WHY]]')[0], /names like "Golden Retriever"/i, 'never a title turned into a name');
assert.equal(grounded.providerDisplayName, 'Solomon Governed Reasoning');
assert.ok((grounded.sources ?? []).some((x: { url?: string }) => /rover\.com/.test(String(x.url))), 'the pages it read stay attached as sources');
assert.doesNotMatch(grounded.executiveSummary, /off-topic/i, 'pages used as material are not called off-topic');
console.log('PASS (e) pages found (title-only) → reasoned over as material, sources kept, never a title as a name');
passed += 1;

// (f) LIVE failure after fix #3: material was name-list INTROS with no names; the model echoed them
// ("the top 350+ names are available") and named nothing. A suggestion answer must list options —
// retry once WITHOUT the material, and use that.
const prompts: string[] = [];
const retried = await buildGroundedInformationalResult(
  REQ("what's a good name for a golden retriever puppy"),
  CLASSIFICATION,
  async () => TITLE_ONLY as never,
  { forceRefresh: true, reasoner: async (prompt: string) => {
      prompts.push(prompt);
      const response = prompts.length === 1
        ? 'Golden Retriever names are popular and should be considered for a loyal companion. The top 350+ names are available.'
        : '1. Maple, for the coat. 2. Sunny, for the temperament. 3. Biscuit, playful. I would pick Maple.';
      return { ok: true, tier: 'local' as const, model: 'qwen3:0.6b', response, escalated: false };
    } },
);
assert.equal(prompts.length, 2, 'a no-options answer triggers exactly one retry');
assert.doesNotMatch(prompts[1], /Here is what pages about this say/, 'the retry drops the page material');
assert.match(retried.executiveSummary.split('[[WHY]]')[0], /Maple/, 'the listed retry answer is used');
assert.doesNotMatch(retried.executiveSummary, /350\+ names are available/, 'the echo is never shipped');
console.log('PASS (f) answer that names nothing → one retry without material → listed suggestions used');
passed += 1;

// (g) LIVE: "suggest a name for our food truck" searched Wikipedia and got "Truck driver" / "Self-driving
// truck". Off-topic pages are NOT material and are NOT attached as sources.
const OFF_TOPIC_TRUCKS = {
  grounded: true as const, query: 'q', searchProvider: 'test', injectionWarnings: [] as string[], unread: [] as unknown[],
  sources: [{ url: 'https://en.wikipedia.org/wiki/Truck_driver', title: 'Truck driver' }],
  passages: [{ text: 'A truck driver is a person who earns a living as the driver of a truck, usually a semi truck or box truck.', url: 'https://en.wikipedia.org/wiki/Truck_driver', title: 'Truck driver', score: 3 }],
};
let truckPrompt = '';
const truck = await buildGroundedInformationalResult(
  REQ('suggest a name for our food truck'),
  CLASSIFICATION,
  async () => OFF_TOPIC_TRUCKS as never,
  { forceRefresh: true, reasoner: async (prompt: string) => { truckPrompt = prompt; return { ok: true, tier: 'local' as const, model: 'qwen3:0.6b', response: '1. Rolling Fork. 2. Curbside Kitchen. 3. Wheel Good Eats. I would pick Rolling Fork.', escalated: false }; } },
);
assert.doesNotMatch(truckPrompt, /Here is what pages about this say|truck driver/i, 'off-topic pages never reach the prompt');
assert.match(truckPrompt, /They want NAMES/, 'a name ask tells the model it wants names, not items (live: menu items came back)');
assert.ok(!(truck.sources ?? []).some((x: { url?: string }) => /Truck_driver/.test(String(x.url))), 'off-topic pages are not attached as sources');
assert.match(truck.executiveSummary.split('[[WHY]]')[0], /Rolling Fork/);
console.log('PASS (g) off-topic pages (Truck driver) → not material, not attached; judgement answer stands');
passed += 1;

// (d) A fact question with an empty web keeps today's fail-forward disclosure — the fix is scoped.
const fact = await buildGroundedInformationalResult(
  REQ('who won the 2022 world cup'),
  CLASSIFICATION,
  async () => UNGROUNDED,
  { forceRefresh: true, reasoner: async () => { throw new Error('a fact question must not be answered by opinion reasoning'); } },
);
assert.match(fact.executiveSummary, /couldn't ground/i, 'fact lookups still disclose the ungrounded state');
console.log('PASS (d) fact question + empty web → unchanged honest disclosure (fix is scoped to judgement asks)');
passed += 1;

console.log(`\nopinion-suggestion-reasoning: ${passed}/8 passed`);
if (passed !== 8) { console.error('INCOMPLETE'); process.exit(1); }
}

main().catch((error) => { console.error(error); process.exit(1); });
