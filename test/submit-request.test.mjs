// "Submit a request to Ronin Inc" (lib/submit-request.mjs) — FIXTURE-GRADE suite: the account
// is a fixture member, the CRM intake is a fake transport capturing the record, and the outbox
// is a temp folder. No live CRM route exists in this build copy, so no live delivery is
// claimed. What is proven: the standard's record shape, identity prefill that cannot be
// forged from the form, the schema-held tool registration, the PENDING OWNER GATE status
// that no transport can move, and the no-promise confirmation.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  GATE_STATUS, REQUEST_FIELDS, SUBMIT_REQUEST_LABEL, SUBMISSION_SCHEMA,
  buildSubmission, confirmationFor, createSubmitter, runSubmitRequestTool, submitRequestTools,
} from '../lib/submit-request.mjs';
import { fitsSchema, pickPrompt, pickSchema } from '../lib/tool-call.mjs';

const ACCOUNT = { memberId: 'member-123', email: 'member@example.com', name: 'Fixture Member' };
const FORM = {
  type: 'tool',
  name: 'Fixture Scanner',
  source: 'https://example.invalid/fixture-scanner',
  description: 'Scans fixtures and reports what it finds.',
  license: 'MIT',
  notes: 'Submitted from the test suite.',
};
const outbox = () => mkdtempSync(join(tmpdir(), 'ronin-requests-'));

test('the label is the owner\'s words, and the field set is the standard one', () => {
  assert.equal(SUBMIT_REQUEST_LABEL, 'Submit a request to Ronin Inc');
  assert.deepEqual(REQUEST_FIELDS.map((f) => f.key), ['type', 'name', 'source', 'description', 'license', 'notes']);
  assert.ok(REQUEST_FIELDS.every((f) => !/email|member|identity/i.test(f.key)), 'identity is never a form field');
});

test('the tool registers in the tool-calling layer shape and is pickable', () => {
  const tools = submitRequestTools();
  assert.equal(tools.length, 1);
  const t = tools[0];
  assert.equal(t.type, 'function');
  assert.equal(t.function.name, 'ronin_submit_request');
  assert.ok(t.function.description.includes(SUBMIT_REQUEST_LABEL));
  assert.ok(pickSchema(tools).properties.tool.enum.includes('ronin_submit_request'));
  assert.ok(pickPrompt(tools).includes('ronin_submit_request'));
  assert.ok(fitsSchema(FORM, t.function.parameters));
  assert.equal(fitsSchema({ ...FORM, type: 'weights' }, t.function.parameters), false);
  assert.equal(fitsSchema({ type: 'tool', name: 'x' }, t.function.parameters), false);
});

test('identity is prefilled from the account and cannot be forged from the form', () => {
  const forged = { ...FORM, email: 'attacker@example.invalid', memberId: 'member-999', requester: { email: 'a@b.invalid' } };
  const rec = buildSubmission({ account: ACCOUNT, product: 'kingmaker', input: forged, now: new Date('2026-11-05T10:22:00Z'), id: 'req-fixture-1' });
  assert.equal(rec.requester.memberId, 'member-123');
  assert.equal(rec.requester.email, 'member@example.com');
  assert.equal(rec.acknowledgment.to, 'member@example.com');
  assert.ok(!JSON.stringify(rec).includes('attacker@example.invalid'));
});

test('the record is the intake contract: PENDING OWNER GATE, product of origin, no admission', () => {
  const rec = buildSubmission({ account: ACCOUNT, product: 'kingmaker', input: FORM, now: new Date('2026-11-05T10:22:00Z'), id: 'req-fixture-2' });
  assert.equal(rec.schema, SUBMISSION_SCHEMA);
  assert.equal(rec.status, GATE_STATUS);
  assert.equal(rec.gate, 'owner-personal');
  assert.equal(rec.productOfOrigin, 'kingmaker');
  assert.equal(rec.request.license, 'MIT');
  assert.equal(rec.acknowledgment.copyStatus, 'PENDING OWNER REVIEW');
  assert.ok(!('admission' in rec) && !('libraryEntry' in rec), 'filing a request admits nothing');
});

test('validation refuses what the standard requires, naming the problem', () => {
  assert.throws(() => buildSubmission({ account: ACCOUNT, product: 'kingmaker', input: { ...FORM, type: 'weights' } }), /request type/);
  assert.throws(() => buildSubmission({ account: ACCOUNT, product: 'kingmaker', input: { ...FORM, name: ' ' } }), /name of the thing/);
  assert.throws(() => buildSubmission({ account: ACCOUNT, product: 'kingmaker', input: { ...FORM, source: '' } }), /source/);
  assert.throws(() => buildSubmission({ account: ACCOUNT, product: 'kingmaker', input: { ...FORM, description: '' } }), /description/);
  assert.throws(() => buildSubmission({ account: {}, product: 'kingmaker', input: FORM }), /signed-in member/);
  assert.throws(() => buildSubmission({ account: ACCOUNT, product: '', input: FORM }), /product of origin/);
});

test('submit records to the outbox and hands the same record to the intake transport', async () => {
  const dir = outbox();
  const seen = [];
  const submitter = createSubmitter({
    account: ACCOUNT, product: 'kingmaker', outboxDir: dir,
    transport: async (record) => { seen.push(record); return { delivery: 'crm-intake-fixture' }; },
    now: () => new Date('2026-11-05T10:22:00Z'),
  });
  const res = await submitter.submit(FORM);
  assert.equal(res.ok, true);
  assert.equal(res.delivery, 'crm-intake-fixture');
  assert.equal(seen.length, 1);
  assert.deepEqual(seen[0], res.record);
  const lines = readFileSync(join(dir, 'requests-outbox.jsonl'), 'utf8').trim().split('\n');
  assert.equal(lines.length, 1);
  assert.deepEqual(JSON.parse(lines[0]), res.record);
  // The transport answered — the gate status did not move.
  assert.equal(res.record.status, GATE_STATUS);
});

test('without a transport the request waits locally, still PENDING OWNER GATE', async () => {
  const submitter = createSubmitter({ account: ACCOUNT, product: 'scripture-armor', outboxDir: outbox() });
  const res = await submitter.submit({ ...FORM, type: 'brain' });
  assert.equal(res.delivery, 'queued-local');
  assert.equal(res.record.productOfOrigin, 'scripture-armor');
  assert.equal(res.record.status, GATE_STATUS);
});

test('the tool runner holds calls to the registered schema before anything runs', async () => {
  const submitter = createSubmitter({ account: ACCOUNT, product: 'kingmaker', outboxDir: outbox() });
  const bad = await runSubmitRequestTool(submitter, 'ronin_submit_request', { type: 'tool', name: 'x' });
  assert.equal(bad.ok, false);
  assert.match(bad.reason, /do not fit the registered schema/);
  const unknown = await runSubmitRequestTool(submitter, 'ronin_other', FORM);
  assert.equal(unknown.ok, false);
  const good = await runSubmitRequestTool(submitter, 'ronin_submit_request', FORM);
  assert.equal(good.ok, true);
  assert.equal(good.record.status, GATE_STATUS);
});

test('the confirmation says received and pending — no promise, no timeline', () => {
  const rec = buildSubmission({ account: ACCOUNT, product: 'kingmaker', input: FORM, id: 'req-fixture-3' });
  const text = confirmationFor(rec);
  assert.ok(text.includes('received'));
  assert.ok(text.includes('pending review'));
  assert.ok(text.includes(rec.id));
  for (const promise of ['approved', 'accepted into', 'will be added', 'guarantee', 'within 7', 'timeline for review is']) {
    assert.ok(!text.toLowerCase().includes(promise), `confirmation must not contain: ${promise}`);
  }
});
