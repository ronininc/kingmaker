// Proof of the delegation LANE — classify delegation-worthy commands and compose the governed task.
// Hermetic, pure.
import { createResultsHarness } from '../meta-governance/setup.js';
import { classifyDelegationIntent, composeDelegationRequest } from '../../server/src/runtime/delegation-lane.js';

const h = createResultsHarness('DELEGATION LANE (classify + compose)');
h.start();

// DL-01 positives per kind
const positives: Array<[string, string]> = [
  ['draft my emails for me', 'draft-comms'],
  ['reply to the messages from today', 'draft-comms'],
  ['build me a website for the taco shop', 'build'],
  ['make a landing page for the salon', 'build'],
  ['research these ten restaurants near me', 'research'],
  ['find competitors for my business', 'research'],
  ['summarize this contract', 'summarize'],
  // A single function is now written + RUN locally (codegen-snippet.ts); larger code work still delegates.
  ['refactor the checkout code into typescript', 'generate-code'],
  ['write me a blog post about our new menu', 'write'],
];
for (const [t, kind] of positives) {
  const r = classifyDelegationIntent(t);
  h.check(`DL-01 "${t}" → delegation ${kind}`, r.isDelegation && r.kind === kind, `${r.isDelegation}/${r.kind}`);
}

// DL-02 negatives — not delegations
for (const t of ['what is the weather today', 'show me the crm', 'good morning', 'handle my comms', 'send the acks', 'what did you write down', 'is the store open']) {
  h.check(`DL-02 "${t}" is NOT a delegation`, classifyDelegationIntent(t).isDelegation === false, JSON.stringify(classifyDelegationIntent(t)));
}

// DL-03 compose a governed task with real criteria + a brain
const draft = composeDelegationRequest('draft my emails for me');
h.check('DL-03 draft-comms composes a JSON-array contract + criteria + brain', !!draft && draft.brain === 'claude' && /JSON/i.test(draft.plan.outputContract) && draft.plan.acceptanceCriteria.length >= 2, JSON.stringify(draft?.plan.acceptanceCriteria));
const research = composeDelegationRequest('research these ten restaurants near me');
h.check('DL-03b research requires a source per result', !!research && research.plan.acceptanceCriteria.some((c) => /source/i.test(c)), JSON.stringify(research?.plan.acceptanceCriteria));
const code = composeDelegationRequest('refactor the checkout code into typescript');
h.check('DL-03d a single function is NOT delegated — it is written and verified locally', classifyDelegationIntent('write a function that parses the CSV').isDelegation === false, classifyDelegationIntent('write a function that parses the CSV').reason);
h.check('DL-03c generate-code requires code-only, no prose', !!code && code.plan.acceptanceCriteria.some((c) => /only the code|no prose/i.test(c)), JSON.stringify(code?.plan.acceptanceCriteria));
h.check('DL-03d a non-delegation composes null', composeDelegationRequest('what is the weather') === null, '');
h.check('DL-03e the goal is the operator\'s own words (redaction happens downstream)', draft?.plan.goal === 'draft my emails for me', draft?.plan.goal ?? '');

h.finish();
