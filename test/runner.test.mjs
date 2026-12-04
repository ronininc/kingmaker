// test/runner.test.mjs — the daemon runner (lib/runner.mjs): job one of the autonomy loop
// (docs/AUTONOMY-LOOP-SPEC.md build order #1). The invariants under test: a job runs ONLY under a valid
// seat token (scope, expiry, revocation, and the addressed seat all re-verified per job), every outcome
// lands in the office's one ledger, an execute capability is refused on sight, and the proof job
// (directory-inventory) runs the full loop — enqueue → claim → work → done, with the record in the file.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { openOfficeStore } from '../lib/k-office.mjs';
import { createRunner, enqueueJob, pipelineDirs, recordProposal, recordProposalOutcome } from '../lib/runner.mjs';

const tmp = (prefix) => mkdtempSync(join(tmpdir(), prefix));
const ledgerOf = (dir) => readFileSync(join(dir, 'office-ledger.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const jobIn = (root, state) => {
  const files = readdirSync(pipelineDirs(root)[state]).filter((n) => n.endsWith('.json'));
  return files.map((n) => JSON.parse(readFileSync(join(pipelineDirs(root)[state], n), 'utf8')));
};

// A small fixture tree the proof job inventories: two files and a subfolder, known bytes.
const fixture = () => {
  const dir = tmp('k-office-fixture-');
  writeFileSync(join(dir, 'a.txt'), 'abc');
  writeFileSync(join(dir, 'b.md'), '');
  return dir;
};

const setup = (now) => {
  const dir = tmp('k-office-');
  const store = openOfficeStore(dir, now ? { now } : {});
  const root = join(dir, 'pipeline');
  return { dir, store, root };
};

test('proof job: directory-inventory runs end-to-end under a seat token, ledgered claimed → completed', async () => {
  const { dir, store, root } = setup();
  const token = store.mint({ seatId: 'research-desk', mintedBy: 'kingmaker' });
  const job = enqueueJob(root, {
    seat: 'research-desk', capability: 'research:read', kind: 'directory-inventory', params: { path: fixture() },
  });
  const runner = createRunner({ store, token, root });
  const outcomes = await runner.tick();
  assert.deepEqual(outcomes, [{ job: job.id, outcome: 'done' }]);
  assert.equal(jobIn(root, 'inbox').length, 0, 'the inbox is drained');
  const [done] = jobIn(root, 'done');
  assert.equal(done.id, job.id);
  assert.equal(done.state, 'done');
  assert.equal(done.jti, store.listTokens()[0].jti, 'the job record names the token that claimed it');
  assert.deepEqual(done.result.entries.map((e) => [e.name, e.type, e.size]), [['a.txt', 'file', 3], ['b.md', 'file', 0]]);
  const types = ledgerOf(dir).map((e) => e.type);
  assert.deepEqual(types, ['mint', 'job-claimed', 'job-completed'], 'one ledger, the whole life of the job');
  assert.equal(ledgerOf(dir)[2].summary.count, 2);
});

test('expired token: the job is refused before it runs, and the refusal is ledgered', async () => {
  let clock = 1_000_000;
  const { dir, store, root } = setup(() => clock);
  const token = store.mint({ seatId: 'research-desk', capabilities: ['research:read'], minutes: 10, mintedBy: 'kingmaker' });
  const job = enqueueJob(root, {
    seat: 'research-desk', capability: 'research:read', kind: 'directory-inventory', params: { path: fixture() },
  });
  clock += 11 * 60_000;
  const outcomes = await createRunner({ store, token, root }).tick();
  assert.deepEqual(outcomes, [{ job: job.id, outcome: 'refused', reason: 'token expired' }]);
  const [refused] = jobIn(root, 'refused');
  assert.equal(refused.refusal, 'token expired');
  assert.equal(jobIn(root, 'done').length, 0, 'the job never ran');
  const refusal = ledgerOf(dir).find((e) => e.type === 'job-refused');
  assert.equal(refusal.job, job.id);
  assert.equal(refusal.reason, 'token expired');
});

test('revoked token: revocation is the brake — the next job refuses', async () => {
  const { dir, store, root } = setup();
  const token = store.mint({ seatId: 'research-desk', mintedBy: 'kingmaker' });
  const { claims } = store.verify(token);
  store.revoke(claims.jti);
  const job = enqueueJob(root, {
    seat: 'research-desk', capability: 'research:read', kind: 'directory-inventory', params: { path: fixture() },
  });
  const outcomes = await createRunner({ store, token, root }).tick();
  assert.deepEqual(outcomes, [{ job: job.id, outcome: 'refused', reason: 'token revoked' }]);
  assert.equal(jobIn(root, 'refused').length, 1);
  assert.ok(ledgerOf(dir).some((e) => e.type === 'job-refused' && e.reason === 'token revoked'));
});

test('mis-scoped token and wrong-seat job: both refuse, neither runs', async () => {
  const { store, root } = setup();
  const narrow = store.mint({ seatId: 'research-desk', capabilities: ['research:read'], mintedBy: 'kingmaker' });
  const scoped = enqueueJob(root, {
    seat: 'research-desk', capability: 'reports:write', kind: 'directory-inventory', params: { path: fixture() },
  });
  const [o1] = await createRunner({ store, token: narrow, root }).tick();
  assert.equal(o1.outcome, 'refused');
  assert.match(o1.reason, /not in scope/);

  // reports:write sits in several seats' scopes: the token verifies for the capability, so the
  // refusal must come from the seat check — the job belongs to another seat's desk.
  const addressed = enqueueJob(root, {
    seat: 'market-analysts', capability: 'reports:write', kind: 'directory-inventory', params: { path: fixture() },
  });
  const full = store.mint({ seatId: 'research-desk', mintedBy: 'kingmaker' });
  const [o2] = await createRunner({ store, token: full, root }).tick();
  assert.deepEqual([o2.job, o2.outcome], [addressed.id, 'refused']);
  assert.match(o2.reason, /addressed to seat market-analysts/);
  assert.equal(jobIn(root, 'done').length, 0);
});

test('an execute capability is refused on sight — proposals only, even with a valid token', async () => {
  const { store, root } = setup();
  const token = store.mint({ seatId: 'kronos-desk', mintedBy: 'kingmaker' });
  const job = enqueueJob(root, { seat: 'kronos-desk', capability: 'trades:execute', kind: 'directory-inventory', params: { path: fixture() } });
  const [outcome] = await createRunner({ store, token, root }).tick();
  assert.equal(outcome.outcome, 'refused');
  assert.match(outcome.reason, /no seat executes/);
  assert.equal(jobIn(root, 'refused').length, 1);
});

test('failed work lands in failed/ with the error in the record and the ledger', async () => {
  const { dir, store, root } = setup();
  const token = store.mint({ seatId: 'research-desk', mintedBy: 'kingmaker' });
  const runner = createRunner({ store, token, root, handlers: { boom: async () => { throw new Error('stage exploded'); } } });
  const unknown = enqueueJob(root, { seat: 'research-desk', capability: 'research:read', kind: 'no-such-kind', params: {} });
  const [o1] = await runner.tick();
  assert.equal(o1.outcome, 'failed');
  const throwing = enqueueJob(root, { seat: 'research-desk', capability: 'research:read', kind: 'boom', params: {} });
  const [o2] = await runner.tick();
  assert.equal(o2.outcome, 'failed');
  const failed = jobIn(root, 'failed');
  assert.deepEqual(failed.map((j) => j.id).sort(), [throwing.id, unknown.id].sort());
  assert.match(failed.find((j) => j.id === unknown.id).error, /no handler for job kind/);
  assert.equal(failed.find((j) => j.id === throwing.id).error, 'stage exploded');
  assert.equal(ledgerOf(dir).filter((e) => e.type === 'job-failed').length, 2);
});

test('a malformed job file is filed under failed/, never run, never fatal to the pass', async () => {
  const { dir, store, root } = setup();
  const token = store.mint({ seatId: 'research-desk', mintedBy: 'kingmaker' });
  const dirs = pipelineDirs(root);
  mkdirSync(dirs.inbox, { recursive: true });
  writeFileSync(join(dirs.inbox, 'broken.json'), 'this is not a job');
  const good = enqueueJob(root, {
    seat: 'research-desk', capability: 'research:read', kind: 'directory-inventory', params: { path: fixture() },
  });
  const outcomes = await createRunner({ store, token, root }).tick();
  assert.equal(outcomes.find((o) => o.job === 'broken').outcome, 'failed');
  assert.equal(outcomes.find((o) => o.job === good.id).outcome, 'done', 'the pass continues past the broken file');
  assert.equal(jobIn(root, 'failed').length, 1);
  assert.ok(ledgerOf(dir).some((e) => e.type === 'job-failed' && /malformed/.test(e.error)));
});

test('a job that hits a reserved item parks on a ledgered proposal; outcomes write back against it', async () => {
  const { dir, store, root } = setup();
  const token = store.mint({ seatId: 'merchant-desk', mintedBy: 'kingmaker' });
  const runner = createRunner({
    store, token, root,
    handlers: {
      'apply-change': async () => ({
        proposal: { reservedClass: 'money-out', summary: 'apply the Clover price change', evidence: { diff: 3 } },
      }),
    },
  });
  const job = enqueueJob(root, { seat: 'merchant-desk', capability: 'proposals:write', kind: 'apply-change', params: {} });
  const [outcome] = await runner.tick();
  assert.equal(outcome.outcome, 'parked');
  const [parked] = jobIn(root, 'parked');
  assert.equal(parked.id, job.id);
  const proposal = ledgerOf(dir).find((e) => e.type === 'proposal');
  assert.equal(proposal.class, 'money-out');
  assert.equal(proposal.job, job.id);
  assert.equal(parked.proposal, proposal.proposal, 'the parked job names its proposal — one representation');
  assert.ok(ledgerOf(dir).some((e) => e.type === 'job-parked' && e.proposal === proposal.proposal));

  recordProposalOutcome(store, { proposal: proposal.proposal, outcome: 'denied', note: 'not this week' });
  const written = ledgerOf(dir).find((e) => e.type === 'proposal-outcome');
  assert.deepEqual([written.proposal, written.outcome, written.note], [proposal.proposal, 'denied', 'not this week']);
  assert.throws(() => recordProposal(store, { reservedClass: 'whatever', summary: 'x' }), /unknown proposal class/);
  assert.throws(() => recordProposalOutcome(store, { proposal: proposal.proposal, outcome: 'shrug' }), /unknown proposal outcome/);
  assert.ok(existsSync(join(dir, 'office-ledger.jsonl')));
});
