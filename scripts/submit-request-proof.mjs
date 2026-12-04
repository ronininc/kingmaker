// scripts/submit-request-proof.mjs — proof run for "Submit a request to Ronin Inc" in this
// build copy: a fixture member files one request through the registered tool, with a fixture
// CRM-intake transport capturing the record. Prints the registration, the recorded submission,
// and the confirmation the member sees. Fixture-grade: no live CRM route is wired in this copy.
//   node scripts/submit-request-proof.mjs
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSubmitter, runSubmitRequestTool, submitRequestTools, SUBMIT_REQUEST_LABEL } from '../lib/submit-request.mjs';
import { pickSchema } from '../lib/tool-call.mjs';

const account = { memberId: 'member-proof', email: 'member@example.com', name: 'Proof Member' };
const outboxDir = mkdtempSync(join(tmpdir(), 'ronin-requests-proof-'));
const intake = [];
const submitter = createSubmitter({
  account, product: 'kingmaker', outboxDir,
  transport: async (record) => { intake.push(record); return { delivery: 'crm-intake-fixture' }; },
});

console.log(`ITEM: ${SUBMIT_REQUEST_LABEL}`);
console.log(`REGISTERED TOOL: ${submitRequestTools().map((t) => t.function.name).join(', ')}`);
console.log(`PICK SCHEMA ENUM: ${pickSchema(submitRequestTools()).properties.tool.enum.join(', ')}`);

const res = await runSubmitRequestTool(submitter, 'ronin_submit_request', {
  type: 'brain',
  name: 'Fixture Brain 7B',
  source: 'https://example.invalid/fixture-brain',
  description: 'A small fixture brain used to prove the request path.',
  license: 'apache-2.0',
  notes: 'Proof run — not a real submission.',
});
console.log(`SUBMIT OK: ${res.ok} · DELIVERY: ${res.delivery} · DIGEST: ${res.digest}`);
console.log(`INTAKE RECORDS: ${intake.length} · OUTBOX LINES: ${readFileSync(join(outboxDir, 'requests-outbox.jsonl'), 'utf8').trim().split('\n').length}`);
console.log('RECORDED SUBMISSION:');
console.log(JSON.stringify(res.record, null, 2));
console.log('CONFIRMATION THE MEMBER SEES:');
console.log(res.confirmation);
