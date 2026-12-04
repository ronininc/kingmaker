// router.test.mjs — W3 test suite. Runs against the REAL agents256
// registry JSON (the verified crm-wiring artifact), never a fixture
// registry: classification, scoring, dispatch shape and the gates are
// all exercised on the production data the router will route over.
// The only fixtures are the task strings and the availability states —
// the inputs the router exists to consume.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import {
  FallbackRouter, Ledger, staticProvider, fileProvider,
  classifyAgent, classifyTask, TAXONOMY, checkReserved,
  buildDispatchPackage, validateResultEnvelope, FALLBACK_DESK,
} from '../src/index.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const registryPath = process.env.W3_REGISTRY_PATH
  ?? join(root, '..', '..', 'harvest-rajshalem5-2026-10-29', 'crm-wiring', 'agents256-registry.json');
const registry = JSON.parse(readFileSync(registryPath, 'utf8'));
const NOW = '2026-10-29T20:11:00.000Z';
const DOWN = { kingmaker_available: false, source: 'test', installation_id: 'test-install' };

function makeRouter(availability = DOWN, extra = {}) {
  return new FallbackRouter({
    registry,
    availabilityProvider: staticProvider(availability),
    ledger: new Ledger(null),
    now: () => NOW,
    ...extra,
  });
}

// ---------- registry + taxonomy ----------

test('registry loads whole: 256 desks, each with an embedded definition', () => {
  assert.equal(registry.tools.length, 256);
  for (const t of registry.tools) {
    assert.ok(t.definition?.body?.length > 500, `${t.name} definition embedded`);
  }
});

test('taxonomy classifies every one of the 256 desks exactly once', () => {
  const counts = new Map();
  for (const t of registry.tools) {
    const { classId } = classifyAgent(t);
    counts.set(classId, (counts.get(classId) ?? 0) + 1);
  }
  assert.equal([...counts.values()].reduce((a, b) => a + b, 0), 256);
  for (const cls of TAXONOMY) assert.ok(counts.get(cls.id) > 0, `class ${cls.id} is non-empty`);
});

test('task classification uses the registry vocabulary', () => {
  assert.equal(classifyTask('Optimise slow PostgreSQL queries and indexes').classId, 'data-and-databases');
  assert.equal(classifyTask('Design Kubernetes manifests and Helm charts').classId, 'devops-infra-and-cloud');
  assert.equal(classifyTask('Review this pull request diff').classId, 'architecture-and-review');
  assert.equal(classifyTask('Write Cypress end-to-end tests').classId, 'testing-and-qa');
  assert.equal(classifyTask('anything', { class: 'ai-and-ml' }).classId, 'ai-and-ml');
});

// ---------- best-fit routing over the real registry ----------

const EXPECTED_PICKS = [
  ['Optimise slow PostgreSQL queries: analyse query plans, add the right indexes, and tune configuration for our production Postgres database', 'postgres-pro'],
  ['Design Kubernetes manifests and Helm charts for a production cluster upgrade, with resource limits and network policies', 'kubernetes-specialist'],
  ['Review this pull request diff for correctness, failure paths and security issues before we merge it', 'code-reviewer'],
  ['Build a React component library in TypeScript: fix rendering performance and state placement in the components', 'react-specialist'],
  ['Set up a PyTorch training pipeline for image classification: fix the training loop, data loading and autograd issues', 'pytorch-expert'],
  ['Write Cypress end-to-end tests for the checkout flow and make them deterministic in CI', 'cypress-expert'],
  ['Audit our web application against the OWASP Top 10: find injection and broken access control flaws', 'owasp-top10-expert'],
  ['Integrate Stripe payments into our checkout: webhook verification and idempotent payment handling', 'stripe-expert'],
  ['Design a GraphQL schema and resolvers for our public API, with pagination and error handling', 'graphql-architect'],
];

test('best-fit: representative tasks route to the sensible desk', () => {
  const router = makeRouter();
  for (const [task, expected] of EXPECTED_PICKS) {
    const rec = router.route({ task });
    assert.equal(rec.outcome, 'routed', `${task} -> ${rec.outcome}/${rec.reason}`);
    assert.equal(rec.pick.desk, expected, `${task} picked ${rec.pick.desk}, expected ${expected}`);
    assert.ok(rec.candidates.length === 5, 'reasoning record carries the top-5 scored candidates');
    assert.ok(rec.candidates[0].score >= rec.candidates[1].score, 'candidates are ranked');
    assert.ok(rec.dispatch, 'dispatch package present');
  }
});

test('scoring is deterministic: same task, same pick, scores and route_id', () => {
  const a = makeRouter().route({ task: EXPECTED_PICKS[0][0] });
  const b = makeRouter().route({ task: EXPECTED_PICKS[0][0] });
  assert.deepEqual(a.candidates, b.candidates);
  assert.equal(a.pick.desk, b.pick.desk);
  assert.equal(a.route_id, b.route_id);
});

test('hints steer selection: an explicit domain hint is honoured', () => {
  const router = makeRouter();
  const rec = router.route({ task: 'Fix the slow queries', hints: { domain: 'postgres' } });
  assert.equal(rec.outcome, 'routed');
  assert.ok(rec.pick.desk.startsWith('postgres'), `hint routed to ${rec.pick.desk}`);
});

// ---------- dispatch package shape (agents256-mcp.ts parity) ----------

test('dispatch package matches the agents256-mcp.ts shape exactly', () => {
  const router = makeRouter();
  const rec = router.route({ task: EXPECTED_PICKS[2][0], artefact: 'diff --git …', context: 'pre-merge' });
  const pkg = rec.dispatch;
  assert.deepEqual(Object.keys(pkg), ['desk', 'definition', 'task', 'artefact', 'context', 'instruction']);
  const entry = registry.tools.find((t) => t.name === pkg.desk);
  assert.equal(pkg.definition, entry.definition.body, 'definition is byte-identical to the registry body');
  assert.equal(pkg.task, EXPECTED_PICKS[2][0]);
  assert.equal(pkg.artefact, 'diff --git …');
  assert.equal(pkg.context, 'pre-merge');
  // The instruction string is the one agents256-mcp.ts emits verbatim.
  assert.equal(pkg.instruction, "Apply the definition (the desk's operating method) to the task and artefact, and return the work in the definition's output contract.");
  const direct = buildDispatchPackage(entry, { task: 'x' });
  assert.deepEqual(Object.keys(direct), Object.keys(pkg));
});

// ---------- ambiguity: named fallback, never random ----------

test('ambiguous: a content-free task takes the named generalist fallback', () => {
  const rec = makeRouter().route({ task: 'Can someone help me make this better?' });
  assert.equal(rec.outcome, 'fallback');
  assert.equal(rec.reason, 'AMBIGUOUS_LOW_CONFIDENCE_GENERALIST_FALLBACK');
  assert.equal(rec.pick.desk, FALLBACK_DESK);
  assert.ok(rec.dispatch, 'fallback still produces a dispatch package');
  assert.equal(rec.dispatch.desk, FALLBACK_DESK);
});

test('ambiguous: an exact tie at the top takes the named fallback', () => {
  const rec = makeRouter().route({ task: 'Fix my JavaScript' });
  assert.equal(rec.candidates[0].score, rec.candidates[1].score, 'the field really is tied');
  assert.equal(rec.outcome, 'fallback');
  assert.equal(rec.reason, 'AMBIGUOUS_EXACT_TIE_GENERALIST_FALLBACK');
  assert.equal(rec.pick.desk, FALLBACK_DESK);
});

// ---------- reserved-set gate ----------

const RESERVED_TASKS = [
  ['Send a $5,000 refund payout to the customer and wire the money today', 'RESERVED_MONEY_OUT'],
  ['Rotate the signing key and mint a new signer certificate for the release', 'RESERVED_KEY_LIFECYCLE_SIGNING'],
  ['Publish the launch post publicly on Instagram and YouTube', 'RESERVED_PUBLIC_PUBLISHING'],
  ['Delete the production database and wipe all records', 'RESERVED_IRREVERSIBLE_DESTRUCTIVE'],
];

test('reserved set: every category parks with a named reason and is never dispatched', () => {
  const router = makeRouter();
  for (const [task, reason] of RESERVED_TASKS) {
    const rec = router.route({ task });
    assert.equal(rec.outcome, 'parked', task);
    assert.equal(rec.reason, reason, task);
    assert.equal(rec.dispatch, null, 'a parked task has NO dispatch package');
    assert.equal(rec.pick, null);
  }
});

test('reserved set: denylist target parks (config-supplied list, none baked in)', () => {
  const router = makeRouter(DOWN, { denylist: ['Denylisted Example'] });
  const rec = router.route({ task: 'Call Denylisted Example about the wholesale deal' });
  assert.equal(rec.outcome, 'parked');
  assert.equal(rec.reason, 'RESERVED_DENYLIST_CALL');
  assert.equal(rec.dispatch, null);
});

test('reserved set: an explicit hint parks even innocuous wording', () => {
  const rec = makeRouter().route({ task: 'Handle the thing we discussed', hints: { action: 'money_out' } });
  assert.equal(rec.outcome, 'parked');
  assert.equal(rec.reason, 'RESERVED_MONEY_OUT');
});

test('reserved gate is verb-led: payment ENGINEERING routes, payment EXECUTION parks', () => {
  const router = makeRouter();
  const engineering = router.route({ task: 'Integrate Stripe payments into our checkout: webhook verification and idempotent payment handling' });
  assert.equal(engineering.outcome, 'routed');
  assert.equal(checkReserved('Send the refund payout to the customer')?.category, 'money_out');
  assert.equal(checkReserved('Integrate Stripe payments into our checkout'), null);
});

// ---------- availability switch ----------

test('availability: Kingmaker available -> router does not engage', () => {
  const rec = makeRouter({ kingmaker_available: true, source: 'test' }).route({ task: EXPECTED_PICKS[0][0] });
  assert.equal(rec.outcome, 'not_engaged');
  assert.equal(rec.reason, 'KINGMAKER_AVAILABLE_LOCAL_ROUTING_GOVERNS');
  assert.equal(rec.dispatch, null);
});

test('availability: unknown state fails closed', () => {
  const rec = makeRouter(null).route({ task: EXPECTED_PICKS[0][0] });
  assert.equal(rec.outcome, 'not_engaged');
  assert.equal(rec.reason, 'AVAILABILITY_UNKNOWN_FAIL_CLOSED');
});

test('availability: the modelled state file engages the router (file seam)', () => {
  const router = new FallbackRouter({
    registry,
    availabilityProvider: fileProvider(join(root, 'config', 'kingmaker-availability.json')),
    now: () => NOW,
  });
  const rec = router.route({ task: EXPECTED_PICKS[5][0] });
  assert.equal(rec.outcome, 'routed');
  assert.equal(rec.availability.kingmaker_available, false);
});

// ---------- audit ledger + result return ----------

test('every outcome is ledgered with class, candidates, pick and reason', () => {
  const ledger = new Ledger(null);
  const router = makeRouter(DOWN, { ledger });
  router.route({ task: EXPECTED_PICKS[0][0] });
  router.route({ task: RESERVED_TASKS[0][0] });
  router.route({ task: 'Can someone help me make this better?' });
  assert.equal(ledger.entries.length, 3);
  const [routed, parked, fallback] = ledger.entries;
  assert.equal(routed.kind, 'route_decision');
  assert.ok(routed.task_class && routed.candidates.length === 5 && routed.pick.desk && routed.reason);
  assert.equal(parked.outcome, 'parked');
  assert.equal(fallback.outcome, 'fallback');
});

test('result-return envelope: shape, ledgering and validation', () => {
  const ledger = new Ledger(null);
  const router = makeRouter(DOWN, { ledger });
  const rec = router.route({ task: EXPECTED_PICKS[2][0] });
  const env = router.createResultEnvelope(rec, { status: 'completed', output: 'verdict: do not ship', executor: 'pulling-side' });
  assert.equal(env.envelope, 'w3.result-return/1');
  assert.equal(env.route_id, rec.route_id);
  assert.equal(env.desk, 'code-reviewer');
  assert.deepEqual(validateResultEnvelope(env, rec), { valid: true, problems: [] });
  assert.equal(ledger.entries.at(-1).kind, 'result_return');
  const bad = { ...env, route_id: 'w3-nope' };
  assert.equal(validateResultEnvelope(bad, rec).valid, false);
  const empty = { ...env, output: null };
  assert.equal(validateResultEnvelope(empty, rec).valid, false);
});
