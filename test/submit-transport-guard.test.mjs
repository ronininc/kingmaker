// "Submit a request to Ronin Inc" — G7 transport guard suite.
// Proves the safeguard on the item's one egress moment: destination binding + egress-policy
// check + vault-daemon liveness, with the local outbox as the fail-closed fallback in every
// refusal mode. The sender is a capturing fake; no network is touched.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSubmitter } from '../lib/submit-request.mjs';
import { createGuardedSubmitTransport } from '../lib/submit-transport-guard.mjs';
import { createEgressPolicy } from '../lib/egress-guard.mjs';

const ACCOUNT = { memberId: 'member-123', email: 'member@example.com' };
const FORM = { type: 'tool', name: 'Fixture Scanner', source: 'https://example.invalid/x', description: 'Scans fixtures.' };
const CRM = 'https://ronininc.org/api/requests';
const outbox = () => mkdtempSync(join(tmpdir(), 'ronin-g7-'));
const outboxLines = (dir) => readFileSync(join(dir, 'requests-outbox.jsonl'), 'utf8').trim().split('\n');

const harness = ({ endpoint = CRM, policy, alive = true, sendImpl } = {}) => {
  const sent = [];
  const send = sendImpl ?? (async (record) => { sent.push(record); return { delivery: 'sent-to-crm-intake' }; });
  const transport = createGuardedSubmitTransport({ endpoint, send, policy, vaultAlive: async () => alive });
  return { sent, transport };
};

test('happy path: both guards pass, the sender receives the record, delivery is the receipt', async () => {
  const { sent, transport } = harness();
  const r = await transport({ id: 'rec-1' });
  assert.equal(r.delivery, 'sent-to-crm-intake');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].id, 'rec-1');
});

test('destination binding: a guarded transport cannot even be constructed for a non-CRM host', () => {
  for (const endpoint of ['https://api.github.com/api/requests', 'https://evil.example/api/requests', 'https://ronininc.org.evil.example/api/requests']) {
    assert.throws(() => harness({ endpoint }), /not the Ronin Inc CRM origin/, endpoint);
  }
});

test('egress: tor-only policy refuses the clearnet CRM endpoint', async () => {
  const { sent, transport } = harness({ policy: createEgressPolicy({ torOnly: true }) });
  const r = await transport({ id: 'rec-3' });
  assert.equal(r.delivery, 'queued-local');
  assert.equal(r.guard, 'egress-refused');
  assert.equal(sent.length, 0);
});

test('vault down: the send never happens and delivery stays queued-local', async () => {
  const { sent, transport } = harness({ alive: false });
  const r = await transport({ id: 'rec-4' });
  assert.equal(r.delivery, 'queued-local');
  assert.equal(r.guard, 'vault-daemon-down');
  assert.equal(sent.length, 0);
});

test('a throwing sender queues the delivery instead of throwing', async () => {
  const { transport } = harness({ sendImpl: async () => { throw new Error('intake unreachable'); } });
  const r = await transport({ id: 'rec-5' });
  assert.equal(r.delivery, 'queued-local');
  assert.equal(r.guard, 'transport-error');
});

test('end to end through the submitter: the record is in the outbox in EVERY mode', async () => {
  for (const mode of [{ alive: true }, { alive: false }, { policy: createEgressPolicy({ torOnly: true }) }]) {
    const dir = outbox();
    const { transport } = harness(mode);
    const submitter = createSubmitter({ account: ACCOUNT, product: 'kingmaker', outboxDir: dir, transport });
    const res = await submitter.submit(FORM);
    assert.equal(res.ok, true);
    assert.equal(res.record.status, 'PENDING OWNER GATE');
    assert.equal(outboxLines(dir).length, 1);
    assert.equal(JSON.parse(outboxLines(dir)[0]).id, res.record.id);
  }
});

test('end to end: guarded delivery states reach the caller honestly', async () => {
  const up = createSubmitter({ account: ACCOUNT, product: 'kingmaker', outboxDir: outbox(), transport: harness().transport });
  assert.equal((await up.submit(FORM)).delivery, 'sent-to-crm-intake');
  const down = createSubmitter({ account: ACCOUNT, product: 'kingmaker', outboxDir: outbox(), transport: harness({ alive: false }).transport });
  assert.equal((await down.submit(FORM)).delivery, 'queued-local');
});

test('an unguarded throwing transport can no longer break queue-first either', async () => {
  const dir = outbox();
  const submitter = createSubmitter({
    account: ACCOUNT, product: 'kingmaker', outboxDir: dir,
    transport: async () => { throw new Error('naive transport blew up'); },
  });
  const res = await submitter.submit(FORM);
  assert.equal(res.ok, true);
  assert.equal(res.delivery, 'queued-local');
  assert.equal(outboxLines(dir).length, 1);
});

test('the constructor refuses a malformed endpoint or a missing sender', () => {
  assert.throws(() => createGuardedSubmitTransport({ endpoint: 'not a url', send: async () => {} }), /valid URL/);
  assert.throws(() => createGuardedSubmitTransport({ endpoint: CRM }), /send function/);
});
