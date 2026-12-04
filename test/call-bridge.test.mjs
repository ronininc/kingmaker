// test/call-bridge.test.mjs — the proposal→call bridge + office call client (lib/call-bridge.mjs,
// lib/call-client.mjs): autonomy spec §5 gaps 4–6 and Addenda 1–2. The invariants under test: a
// parked proposal assembles into a call record carrying a speakable script; a fake-transport round
// trip writes answers back through the office's REAL relays (an instruction answer becomes a
// standing rule; a reserved answer records its outcome); a deferral re-queues with a 3-hour re-call
// and re-presents; a denied money offer never re-appears in the next day's batch; a buy call exists
// as its own record kind and goes quiet in Phase C; and the client speaks only under a call:present
// token. The receiver is a local fake in every test — no real call is placed, ever.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { openOfficeStore } from '../lib/k-office.mjs';
import { createRunner, enqueueJob, pipelineDirs } from '../lib/runner.mjs';
import { findStandingRule } from '../lib/standing-rules.mjs';
import {
  CALL_RECALL_MS, assembleInstructionCall, assembleMoneyBatch, assembleReservedCall, createBuyCall,
  dueCallRecords, getCallRecord, recordMoneyProposal, renderCallScript,
} from '../lib/call-bridge.mjs';
import { CALL_PRESENT_CAPABILITY, createCallClient } from '../lib/call-client.mjs';

const tmp = (prefix) => mkdtempSync(join(tmpdir(), prefix));
const ledgerOf = (dir) => readFileSync(join(dir, 'office-ledger.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const jobIn = (root, state) => readdirSync(pipelineDirs(root)[state])
  .filter((n) => n.endsWith('.json'))
  .map((n) => JSON.parse(readFileSync(join(pipelineDirs(root)[state], n), 'utf8')));

const T0 = Date.UTC(2026, 9, 28, 15, 0, 0); // 2026-10-28 15:00 UTC
const ENDPOINT = 'https://crm.invalid/api/seeker/call-transport';

const setup = () => {
  const dir = tmp('k-office-calls-');
  let t = T0;
  const now = () => t;
  const store = openOfficeStore(dir, { now });
  const root = join(dir, 'pipeline');
  const callToken = store.mint({ seatId: 'crm-desk', capabilities: [CALL_PRESENT_CAPABILITY], mintedBy: 'kingmaker' });
  return { dir, store, root, callToken, now, advance: (ms) => { t += ms; }, at: () => t };
};

/** Park a job on a proposal of the given class from the given seat. Returns the proposal id. */
const parkProposal = async ({ store, root, now }, { seat, capability, kind, proposal }) => {
  const token = store.mint({ seatId: seat, mintedBy: 'kingmaker' });
  const runner = createRunner({ store, token, root, now, handlers: { [kind]: async () => ({ proposal }) } });
  const job = enqueueJob(root, { seat, capability, kind, params: {} });
  const [outcome] = await runner.tick();
  assert.equal(outcome.outcome, 'parked');
  return jobIn(root, 'parked').find((j) => j.id === job.id).proposal;
};

const clientWith = ({ store, callToken, now }, respond) => {
  const requests = [];
  const transport = async (req) => { requests.push(req); return respond(req); };
  const client = createCallClient({ store, token: callToken, endpoint: ENDPOINT, transport, now });
  return { client, requests };
};

test('reserved: a parked proposal assembles into a call record with a script; consent writes the outcome back', async () => {
  const ctx = setup();
  const { dir, store } = ctx;
  const proposal = await parkProposal(ctx, {
    seat: 'merchant-desk', capability: 'proposals:write', kind: 'pay-print-shop',
    proposal: { reservedClass: 'money-out', summary: 'pay the print shop $240 for the shirt run', evidence: { invoice: 'inv-9' } },
  });

  const record = assembleReservedCall(store, { now: ctx.now });
  assert.equal(record.kind, 'reserved');
  assert.equal(record.state, 'queued');
  assert.equal(record.items.length, 1);
  assert.deepEqual(
    (({ proposal: p, summary, options }) => ({ proposal: p, summary, options }))(record.items[0]),
    { proposal, summary: 'pay the print shop $240 for the shirt run', options: ['consent', 'deny', 'defer'] },
  );
  assert.match(record.script, /Seeker calling\. 1 item needs your word\./);
  assert.match(record.script, /pay the print shop \$240/);
  assert.match(record.script, /Say consent, deny, or defer\./);
  assert.ok(ledgerOf(dir).some((e) => e.type === 'call-assembled' && e.call === record.id));

  const { client, requests } = clientWith(ctx, () => ({ status: 200, json: { answers: [{ proposal, verdict: 'consent' }] } }));
  const result = await client.present(record.id);
  assert.equal(result.ok, true);
  assert.equal(result.state, 'answered');
  assert.equal(requests.length, 1);
  assert.equal(requests[0].method, 'POST');
  assert.equal(requests[0].url, ENDPOINT);
  assert.equal(requests[0].body.schema, 'kingmaker.k-office/call/1');
  assert.match(requests[0].body.script, /pay the print shop/);
  assert.equal(getCallRecord(store, record.id).state, 'answered');
  assert.equal(ledgerOf(dir).find((e) => e.type === 'proposal-outcome' && e.proposal === proposal).outcome, 'consented');
  assert.equal(assembleReservedCall(store, { now: ctx.now }), null, 'nothing pending, no second call');
});

test('instruction: the owner\'s answer lands as a standing rule through the relay — the case is never asked twice', async () => {
  const ctx = setup();
  const { dir, store, root } = ctx;
  const gated = async (job) => ({
    proposal: {
      reservedClass: 'instruction',
      case: { scope: 'gated-inventory', subject: job.params.subject },
      summary: `no standing rule covers inventory of ${job.params.subject}`,
    },
    proceed: async (decision) => ({ result: { ran: job.params.subject, decision } }),
  });
  const token = store.mint({ seatId: 'research-desk', mintedBy: 'kingmaker' });
  const runner = createRunner({ store, token, root, now: ctx.now, handlers: { 'gated-inventory': gated } });
  enqueueJob(root, { seat: 'research-desk', capability: 'research:read', kind: 'gated-inventory', params: { subject: 'outside-workspace' } });
  const [o1] = await runner.tick();
  assert.equal(o1.outcome, 'parked');
  const proposal = jobIn(root, 'parked')[0].proposal;

  const record = assembleInstructionCall(store, { now: ctx.now });
  assert.equal(record.kind, 'instruction');
  assert.match(record.script, /Give me the instruction, or say defer\./);

  const { client } = clientWith(ctx, () => ({
    status: 200, json: { answers: [{ proposal, verdict: 'instruct', decision: 'allow', note: 'his word on the call' }] },
  }));
  const result = await client.present(record.id);
  assert.equal(result.state, 'answered');

  const rule = findStandingRule(dir, { scope: 'gated-inventory', subject: 'outside-workspace' });
  assert.ok(rule, 'the answer became a standing rule');
  assert.equal(rule.decision, 'allow');
  assert.deepEqual(rule.provenance, { proposal, call: record.id }, 'provenance is the proposal and THIS call');
  assert.equal(ledgerOf(dir).find((e) => e.type === 'proposal-outcome' && e.proposal === proposal).outcome, 'instructed');

  enqueueJob(root, { seat: 'research-desk', capability: 'research:read', kind: 'gated-inventory', params: { subject: 'outside-workspace' } });
  const [o2] = await runner.tick();
  assert.equal(o2.outcome, 'done', 'same case runs under the rule — asked once, ever');
});

test('defer: the item re-queues on the same record with a 3-hour re-call, then re-presents and resolves', async () => {
  const ctx = setup();
  const { dir, store } = ctx;
  const proposal = await parkProposal(ctx, {
    seat: 'kronos-desk', capability: 'proposals:write', kind: 'open-position',
    proposal: { reservedClass: 'money-out', summary: 'open the position Kronos flagged', evidence: { ticker: 'XYZ' } },
  });
  const record = assembleReservedCall(store, { now: ctx.now });

  let verdict = 'defer';
  const { client } = clientWith(ctx, () => ({ status: 200, json: { answers: [{ proposal, verdict }] } }));
  const first = await client.present(record.id);
  assert.equal(first.state, 'queued');
  const deferred = getCallRecord(store, record.id);
  assert.equal(deferred.recallAt, T0 + CALL_RECALL_MS, 're-call lands exactly 3 hours out');
  assert.equal(deferred.items[0].answer, null, 'a deferred item is still open');
  assert.equal(deferred.items[0].deferred.count, 1);
  assert.equal(ledgerOf(dir).find((e) => e.type === 'proposal-outcome' && e.proposal === proposal).outcome, 'deferred');
  assert.equal(assembleReservedCall(store, { now: ctx.now }), null, 'the deferred item stays on its own record — no duplicate call');
  assert.deepEqual(dueCallRecords(store, { now: ctx.now }), [], 'not due before the re-call time');

  ctx.advance(CALL_RECALL_MS);
  assert.deepEqual(dueCallRecords(store, { now: ctx.now }).map((r) => r.id), [record.id], 'due at the re-call time');
  verdict = 'consent';
  const second = await client.present(record.id);
  assert.equal(second.state, 'answered');
  assert.match(renderCallScript(getCallRecord(store, record.id)), /0 items/, 'nothing left to speak');
});

test('unanswered: nobody picked up — the record re-queues for a 3-hour re-call, nothing is lost', async () => {
  const ctx = setup();
  const { store } = ctx;
  await parkProposal(ctx, {
    seat: 'merchant-desk', capability: 'proposals:write', kind: 'publish-post',
    proposal: { reservedClass: 'public-publishing', summary: 'publish the launch post', evidence: {} },
  });
  const record = assembleReservedCall(store, { now: ctx.now });
  const { client } = clientWith(ctx, () => ({ status: 200, json: { answers: [] } }));
  const result = await client.present(record.id);
  assert.equal(result.ok, true);
  assert.equal(result.reason, 'unanswered');
  assert.equal(result.recallAt, T0 + CALL_RECALL_MS);
  assert.equal(getCallRecord(store, record.id).state, 'queued');
});

test('money batch: the day\'s offers batch line-item style; a denied offer never re-appears tomorrow', async () => {
  const ctx = setup();
  const { dir, store } = ctx;
  const jacket = recordMoneyProposal(store, { seat: 'merchant-desk', summary: 'package the leather jacket as a paid crafted listing', evidence: { sku: 'jacket' } });
  const gig = recordMoneyProposal(store, { seat: 'build-desk', summary: 'list the site-audit gig on the gig board', evidence: { gig: 'audit' } });

  const batch = assembleMoneyBatch(store, { now: ctx.now });
  assert.equal(batch.kind, 'money-batch');
  assert.equal(batch.day, '2026-10-28');
  assert.equal(batch.items.length, 2);
  assert.match(batch.script, /today's money proposals: 2 items/);

  const { client } = clientWith(ctx, () => ({
    status: 200,
    json: {
      answers: [
        { proposal: jacket, verdict: 'approve' },
        { proposal: gig, verdict: 'deny', note: 'not that board' },
      ],
    },
  }));
  const result = await client.present(batch.id);
  assert.equal(result.state, 'answered');
  const outcomes = Object.fromEntries(ledgerOf(dir).filter((e) => e.type === 'proposal-outcome').map((e) => [e.proposal, e.outcome]));
  assert.deepEqual(outcomes, { [jacket]: 'consented', [gig]: 'denied' });

  // Tomorrow: a daemon re-files the denied offer verbatim, plus one genuinely new offer.
  ctx.advance(24 * 60 * 60 * 1000);
  recordMoneyProposal(store, { seat: 'build-desk', summary: 'list the site-audit gig on the gig board', evidence: { gig: 'audit' } });
  const fresh = recordMoneyProposal(store, { seat: 'kronos-desk', summary: 'sell the weekly signals digest as a subscription', evidence: {} });
  const tomorrow = assembleMoneyBatch(store, { now: ctx.now });
  assert.equal(tomorrow.day, '2026-10-29');
  assert.deepEqual(tomorrow.items.map((i) => i.proposal), [fresh], 'the denied offer is filtered by fingerprint; only the new offer is asked');
  assert.equal(assembleMoneyBatch(store, { now: ctx.now, phase: 'B' }), null, 'Phase B places no proposal call');
});

test('buy: a purchase gets its own immediate call record; in Phase C the record exists but is never presented', async () => {
  const ctx = setup();
  const { dir, store } = ctx;
  const buy = createBuyCall(store, { order: 'order-123', summary: 'Order order-123: one embroidered leather jacket, $850', evidence: { order: 'order-123' } });
  assert.equal(buy.kind, 'buy');
  assert.equal(buy.suppressed, null);
  assert.deepEqual(buy.items[0].options, ['fulfill', 'defer']);

  const { client } = clientWith(ctx, () => ({ status: 200, json: { answers: [{ proposal: 'order-123', verdict: 'fulfill' }] } }));
  const result = await client.present(buy.id);
  assert.equal(result.state, 'answered');
  assert.equal(getCallRecord(store, buy.id).items[0].answer.verdict, 'fulfill');
  assert.ok(ledgerOf(dir).some((e) => e.type === 'call-answered' && e.call === buy.id));

  const quiet = createBuyCall(store, { order: 'order-124', summary: 'Order order-124: one logo hoodie, $120' }, { phase: 'C', now: ctx.now });
  assert.match(quiet.suppressed, /retire in phase C/);
  let dialed = false;
  const { client: quietClient } = clientWith(ctx, () => { dialed = true; return { status: 200, json: {} }; });
  const refused = await quietClient.present(quiet.id);
  assert.equal(refused.ok, false);
  assert.equal(dialed, false, 'a suppressed record never reaches the transport');
});

test('async seam: a receipt parks the call; answers arrive by poll or by callback — same write-back', async () => {
  const ctx = setup();
  const { dir, store } = ctx;
  const proposal = await parkProposal(ctx, {
    seat: 'merchant-desk', capability: 'proposals:write', kind: 'wipe-cache',
    proposal: { reservedClass: 'irreversible', summary: 'wipe the staging cache volume', evidence: {} },
  });
  const record = assembleReservedCall(store, { now: ctx.now });

  let polled = 0;
  const { client, requests } = clientWith(ctx, (req) => {
    if (req.method === 'POST') return { status: 202, json: { receipt: 'rcpt-7' } };
    polled += 1;
    return polled === 1
      ? { status: 200, json: { answers: [] } }
      : { status: 200, json: { answers: [{ proposal, verdict: 'deny', note: 'not yet' }] } };
  });
  const presented = await client.present(record.id);
  assert.deepEqual([presented.ok, presented.state, presented.receipt], [true, 'presented', 'rcpt-7']);
  const early = await client.poll(record.id);
  assert.deepEqual([early.ok, early.state], [true, 'presented'], 'no answers yet is a normal state');
  const settled = await client.poll(record.id);
  assert.equal(settled.state, 'answered');
  assert.equal(requests.at(-1).url, `${ENDPOINT}/rcpt-7`);
  assert.equal(ledgerOf(dir).find((e) => e.type === 'proposal-outcome' && e.proposal === proposal).outcome, 'denied');

  // The callback door: a second call, answers delivered out of band.
  const proposal2 = await parkProposal(ctx, {
    seat: 'merchant-desk', capability: 'proposals:write', kind: 'rotate-keys',
    proposal: { reservedClass: 'key-lifecycle', summary: 'rotate the staging signing key', evidence: {} },
  });
  const record2 = assembleReservedCall(store, { now: ctx.now });
  const { client: client2 } = clientWith(ctx, () => ({ status: 202, json: { receipt: 'rcpt-8' } }));
  await client2.present(record2.id);
  const delivered = client2.deliverAnswers(record2.id, [{ proposal: proposal2, verdict: 'consent' }]);
  assert.equal(delivered.state, 'answered');
  assert.equal(ledgerOf(dir).filter((e) => e.type === 'proposal-outcome' && e.proposal === proposal2).at(-1).outcome, 'consented');
});

test('the client speaks only under a call:present token — and no token is minted here', async () => {
  const ctx = setup();
  const { store } = ctx;
  const researchToken = store.mint({ seatId: 'research-desk', mintedBy: 'kingmaker' });
  assert.throws(
    () => createCallClient({ store, token: researchToken, endpoint: ENDPOINT, transport: async () => ({ status: 200, json: {} }), now: ctx.now }),
    /refuses its token: capability call:present not in scope/,
  );
  assert.throws(
    () => createCallClient({ store, token: ctx.callToken, endpoint: '', transport: async () => ({ status: 200, json: {} }), now: ctx.now }),
    /needs a call-transport endpoint/,
  );
  // call:present is presentable, never executable: no seat can mint an execute capability at all.
  assert.throws(
    () => store.mint({ seatId: 'crm-desk', capabilities: ['call:execute'], mintedBy: 'kingmaker' }),
    /no seat executes/,
  );
  assert.equal(assembleReservedCall(store, { now: ctx.now }), null, 'an empty queue assembles no call');
  assert.equal(assembleInstructionCall(store, { now: ctx.now }), null);
  assert.equal(assembleMoneyBatch(store, { now: ctx.now }), null);
});
