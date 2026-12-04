// test/standing-rules.test.mjs — the standing-rule record (lib/standing-rules.mjs + the runner's
// consultation in lib/runner.mjs): autonomy spec §4 / §5 gap 3. The invariants under test: the owner's
// answer to an instruction-class question is recorded ONCE, with its provenance; a later job hitting
// the same case proceeds under the recorded decision instead of parking — the rule's id ledgered with
// the work; a case no rule covers still parks; a struck rule stops applying at once; and no standing
// rule ever pre-answers a reserved-class question (§2 escalates every time).
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { openOfficeStore } from '../lib/k-office.mjs';
import { createRunner, enqueueJob, pipelineDirs, recordInstruction, recordProposal } from '../lib/runner.mjs';
import { findStandingRule, loadStandingRules, recordStandingRule, strikeStandingRule, standingRulesFile } from '../lib/standing-rules.mjs';

const tmp = (prefix) => mkdtempSync(join(tmpdir(), prefix));
const ledgerOf = (dir) => readFileSync(join(dir, 'office-ledger.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const jobIn = (root, state) => readdirSync(pipelineDirs(root)[state])
  .filter((n) => n.endsWith('.json'))
  .map((n) => JSON.parse(readFileSync(join(pipelineDirs(root)[state], n), 'utf8')));

// A handler whose work hits a case no standing rule covers (yet): it names the case from its params
// and offers the runner a proceed path to run under the owner's recorded decision, if one exists.
const gated = async (job) => ({
  proposal: {
    reservedClass: 'instruction',
    case: { scope: 'gated-inventory', subject: job.params.subject },
    summary: `no standing rule covers inventory of ${job.params.subject}`,
    evidence: { subject: job.params.subject },
  },
  proceed: async (decision) => ({ result: { ran: job.params.subject, decision }, summary: { decision } }),
});

const setup = () => {
  const dir = tmp('k-office-rules-');
  const store = openOfficeStore(dir);
  const root = join(dir, 'pipeline');
  const token = store.mint({ seatId: 'research-desk', mintedBy: 'kingmaker' });
  const runner = createRunner({ store, token, root, handlers: { 'gated-inventory': gated } });
  const ask = (subject) => enqueueJob(root, {
    seat: 'research-desk', capability: 'research:read', kind: 'gated-inventory', params: { subject },
  });
  return { dir, store, root, runner, ask };
};

test('instruction flow: asked once, answered once, then the case runs under the rule — never asked twice', async () => {
  const { dir, store, runner, ask } = setup();

  // First time: no rule exists, so the job parks on a ledgered instruction proposal naming its case.
  const first = ask('outside-workspace');
  const [o1] = await runner.tick();
  assert.equal(o1.outcome, 'parked');
  const [parked] = jobIn(join(dir, 'pipeline'), 'parked');
  const proposalEvent = ledgerOf(dir).find((e) => e.type === 'proposal');
  assert.equal(proposalEvent.class, 'instruction');
  assert.deepEqual(proposalEvent.case, { scope: 'gated-inventory', subject: 'outside-workspace' });
  assert.equal(parked.proposal, proposalEvent.proposal);

  // Kingmaker relays the owner's spoken answer: the outcome writes back AND the answer becomes a
  // standing rule whose provenance is the proposal (and the call) — structurally, not re-typed.
  const rule = recordInstruction(store, { proposal: parked.proposal, decision: 'allow', call: 'call-0001', note: 'his word on the call' });
  assert.equal(rule.scope, 'gated-inventory');
  assert.equal(rule.subject, 'outside-workspace');
  assert.equal(rule.decision, 'allow');
  assert.deepEqual(rule.provenance, { proposal: parked.proposal, call: 'call-0001' });
  assert.ok(existsSync(standingRulesFile(dir)), 'the record is a file the office reads');
  assert.deepEqual(loadStandingRules(dir).rules.map((r) => r.id), [rule.id]);
  assert.equal(findStandingRule(dir, { scope: 'gated-inventory', subject: 'outside-workspace' }).id, rule.id);
  const types = ledgerOf(dir).map((e) => e.type);
  assert.ok(types.includes('proposal-outcome') && types.includes('rule-recorded'), 'outcome and rule both ledgered');
  assert.equal(ledgerOf(dir).find((e) => e.type === 'proposal-outcome').outcome, 'instructed');

  // Second time, same case: the job runs under the rule — done, not parked, no new proposal — and
  // the work carries the rule's id in the job record and in the ledger.
  const second = ask('outside-workspace');
  const [o2] = await runner.tick();
  assert.deepEqual([o2.job, o2.outcome], [second.id, 'done']);
  const [done] = jobIn(join(dir, 'pipeline'), 'done');
  assert.equal(done.standingRule, rule.id);
  assert.equal(done.result.decision, 'allow', 'the recorded decision is what the work ran under');
  const applied = ledgerOf(dir).find((e) => e.type === 'rule-applied');
  assert.deepEqual([applied.rule, applied.job], [rule.id, second.id]);
  assert.equal(ledgerOf(dir).find((e) => e.type === 'job-completed' && e.job === second.id).rule, rule.id);
  assert.equal(ledgerOf(dir).filter((e) => e.type === 'proposal').length, 1, 'the same case was asked exactly once');
});

test('an uncovered case still parks — rules are matched on scope AND subject, exactly', async () => {
  const { dir, store, runner, ask } = setup();
  recordStandingRule(store, {
    scope: 'gated-inventory', subject: 'outside-workspace', decision: 'allow', provenance: { proposal: 'prop-seed' },
  });
  // The scope half of the match, at the record: same subject, different scope — no rule.
  assert.equal(findStandingRule(dir, { scope: 'other-scope', subject: 'outside-workspace' }), null);
  // The subject half, through the runner: a different subject is a different question.
  const other = ask('inside-workspace');
  const [o1] = await runner.tick();
  assert.deepEqual([o1.job, o1.outcome], [other.id, 'parked']);
  const covered = ask('outside-workspace');
  const [o2] = await runner.tick();
  assert.deepEqual([o2.job, o2.outcome], [covered.id, 'done'], 'the covered case still runs under its rule');
});

test('a struck rule stops applying at once — the next job with its case parks again', async () => {
  const { dir, store, runner, ask } = setup();
  const rule = recordStandingRule(store, {
    scope: 'gated-inventory', subject: 'outside-workspace', decision: 'allow', provenance: { proposal: 'prop-seed' },
  });
  const covered = ask('outside-workspace');
  const [ran] = await runner.tick();
  assert.deepEqual([ran.job, ran.outcome], [covered.id, 'done']);

  assert.equal(strikeStandingRule(store, { rule: rule.id, note: 'owner struck it on the call', by: 'kingmaker' }), true);
  assert.equal(findStandingRule(dir, { scope: 'gated-inventory', subject: 'outside-workspace' }), null);
  assert.equal(loadStandingRules(dir).rules[0].struck.note, 'owner struck it on the call', 'the struck rule stays in the record, marked');
  assert.ok(ledgerOf(dir).some((e) => e.type === 'rule-struck' && e.rule === rule.id));

  const again = ask('outside-workspace');
  const [o2] = await runner.tick();
  assert.deepEqual([o2.job, o2.outcome], [again.id, 'parked'], 'struck is struck: the case is a question again');
  assert.equal(strikeStandingRule(store, { rule: rule.id }), false, 'already struck');
  assert.equal(strikeStandingRule(store, { rule: 'rule-nope' }), false, 'unknown id');
});

test('a standing rule never pre-answers a reserved class — §2 escalates every time', async () => {
  const { dir, store, root } = setup();
  recordStandingRule(store, {
    scope: 'apply-change', subject: 'price-change', decision: 'allow', provenance: { proposal: 'prop-seed' },
  });
  let proceedCalled = false;
  const token = store.mint({ seatId: 'merchant-desk', mintedBy: 'kingmaker' });
  const runner = createRunner({
    store, token, root,
    handlers: {
      'apply-change': async () => ({
        proposal: {
          reservedClass: 'money-out', case: { scope: 'apply-change', subject: 'price-change' },
          summary: 'apply the Clover price change', evidence: { diff: 3 },
        },
        proceed: async () => { proceedCalled = true; return { result: {} }; },
      }),
    },
  });
  const job = enqueueJob(root, { seat: 'merchant-desk', capability: 'proposals:write', kind: 'apply-change', params: {} });
  const [outcome] = await runner.tick();
  assert.equal(outcome.outcome, 'parked');
  assert.equal(proceedCalled, false, 'the runner never even offered the reserved case to the rule');
  assert.equal(jobIn(root, 'parked')[0].id, job.id);
  assert.equal(ledgerOf(dir).filter((e) => e.type === 'rule-applied').length, 0);
});

test('the record refuses shapeless rules and the relay refuses non-instruction proposals', async () => {
  const { dir, store } = setup();
  assert.throws(() => recordStandingRule(store, { scope: 's', subject: 'x', provenance: { proposal: 'p' } }), /records the decision/);
  assert.throws(() => recordStandingRule(store, { scope: 's', subject: 'x', decision: 'allow' }), /names the proposal/);
  assert.throws(() => recordStandingRule(store, { scope: '', subject: 'x', decision: 'allow', provenance: { proposal: 'p' } }), /names its scope/);
  const rule = recordStandingRule(store, { scope: 's', subject: 'x', decision: 'allow', provenance: { proposal: 'p' } });
  assert.throws(
    () => recordStandingRule(store, { scope: 's', subject: 'x', decision: 'deny', provenance: { proposal: 'p2' } }),
    /already covered/, 'one live answer per case — strike before re-answering',
  );
  assert.ok(rule.id);

  assert.throws(() => recordInstruction(store, { proposal: 'prop-ghost', decision: 'allow' }), /unknown proposal/);
  const money = recordProposal(store, { reservedClass: 'money-out', summary: 'spend something' });
  assert.throws(() => recordInstruction(store, { proposal: money, decision: 'allow' }), /not instruction/);
  const bare = recordProposal(store, { reservedClass: 'instruction', summary: 'a case with no key' });
  assert.throws(() => recordInstruction(store, { proposal: bare, decision: 'allow' }), /names no case/);
  assert.throws(() => recordProposal(store, { reservedClass: 'instruction', summary: 'bad case', case: { scope: 's' } }), /names its scope and its subject/);
});
