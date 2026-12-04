#!/usr/bin/env tsx
// Proof: a question about the operator's OWN records is routed to the CRM and answered FROM it.
// Measured 2026-09-23 (sbench): "Who are my most recent leads?" routed to research and was answered
// from a Sanskrit corpus passage; the singular form reached a write-only CRM lane that asked for a
// customer name to add. Hermetic — an in-memory lead store stands in for the tenant's CRM.
import assert from 'node:assert/strict';
import { parseCrmReadRequest, formatCrmReadAnswer } from '../../server/src/runtime/crm-read.js';
import { inferWorkflowRoute } from '../../server/src/runtime/governed-voice-workflow.js';
import { planRoute } from '../../server/src/runtime/route-dispatch.js';
import {
  InMemoryLeadStore, createLocalCrmConnector, registerTenantCrmConnector, roninOwnerBinding, __resetTenantCrmConnectors,
} from '../../server/src/runtime/crm-connector-local.js';
import { __resetCrmRegistry } from '../../server/src/runtime/crm-connector.js';

interface R { test: string; pass: boolean; detail: string }
const results: R[] = [];
const check = (test: string, pass: boolean, detail = '') => { results.push({ test, pass, detail }); console.log(`  ${pass ? 'PASS' : 'FAIL'} ${test}${detail ? ': ' + detail : ''}`); };

// ── Recogniser ───────────────────────────────────────────────────────────────
const reads = ['Who are my most recent leads?', 'show me my leads', 'how many leads do I have', 'any new leads?', 'list our customers', 'who is my most recent lead?', 'which customers are new?'];
for (const q of reads) check(`CR-read "${q}" is a CRM read`, parseCrmReadRequest(q) !== null, JSON.stringify(parseCrmReadRequest(q)));
const notReads = ['how do I get more customers', 'what are leads in sales?', 'add a lead called Pizza Studio', 'text my leads about the promo', 'follow up with my newest lead', 'what is a customer lifetime value'];
for (const q of notReads) check(`CR-not "${q}" is NOT a CRM read`, parseCrmReadRequest(q) === null, JSON.stringify(parseCrmReadRequest(q)));
check('CR-limit "my last 3 leads" reads 3', parseCrmReadRequest('show me my last 3 leads')?.limit === 3, `${parseCrmReadRequest('show me my last 3 leads')?.limit}`);
check('CR-limit "my most recent lead" (singular) reads 1, the plural reads a list', parseCrmReadRequest('who is my most recent lead?')?.limit === 1 && parseCrmReadRequest('who are my most recent leads?')?.limit === 5, `${parseCrmReadRequest('who is my most recent lead?')?.limit}/${parseCrmReadRequest('who are my most recent leads?')?.limit}`);
check('CR-subject customers vs leads', parseCrmReadRequest('list our customers')?.subject === 'customers' && parseCrmReadRequest('show me my leads')?.subject === 'leads', '');

// ── Router: the plural no longer falls to research ─────────────────────────────
check('CR-route plural question routes to crm (was research)', inferWorkflowRoute('Who are my most recent leads?', 'UNKNOWN') === 'crm', inferWorkflowRoute('Who are my most recent leads?', 'UNKNOWN'));
check('CR-route an advice question is not stolen by the read lane', inferWorkflowRoute('how do I get more customers for my restaurant', 'UNKNOWN') !== 'crm' || parseCrmReadRequest('how do I get more customers for my restaurant') === null, inferWorkflowRoute('how do I get more customers for my restaurant', 'UNKNOWN'));

// ── Formatter ────────────────────────────────────────────────────────────────
const req = { subject: 'leads' as const, limit: 5 };
const txt = formatCrmReadAnswer(req, [
  { name: 'Urban Outfitters', location: 'Phoenix Metro', source: 'map', createdAt: '2026-09-19T06:26:40.749Z' },
  { name: 'Pizza Studio', location: 'Phoenix Metro', source: 'map', createdAt: '2026-09-19T06:44:10.054Z' },
], 'Ronin Inc CRM (local)');
check('CR-fmt newest-added first, names the CRM it read', /^Your 2 most recent leads, from Ronin Inc CRM \(local\): 1\. Pizza Studio/.test(txt) && txt.indexOf('Pizza Studio') < txt.indexOf('Urban Outfitters'), txt);
check('CR-fmt an empty CRM says so (no invented leads)', formatCrmReadAnswer(req, [], 'X CRM') === 'Your X CRM has no leads yet.', formatCrmReadAnswer(req, [], 'X CRM'));

// ── End to end: route plan reads the tenant's CRM ─────────────────────────────
async function main() {
  const tenantId = 'crm-read-proof';
  __resetCrmRegistry(); __resetTenantCrmConnectors();
  const store = new InMemoryLeadStore(tenantId);
  const connector = createLocalCrmConnector(roninOwnerBinding(), tenantId, store);
  registerTenantCrmConnector(tenantId, connector);
  await connector.upsertLead({ id: 'a', name: 'Urban Outfitters', source: 'map', location: { label: 'Phoenix Metro' } });
  await new Promise((r) => setTimeout(r, 5));
  await connector.upsertLead({ id: 'b', name: 'Pizza Studio', source: 'map', location: { label: 'Phoenix Metro' } });
  const plan = await planRoute('crm', { tenantId, userId: 'robbie', conversationId: 'c1', transcript: 'Who are my most recent leads?' });
  check('CR-e2e the CRM route ANSWERS a read (no write proposal, no name slot)', plan.kind === 'ANSWER', plan.kind);
  const spoken = plan.kind === 'ANSWER' ? plan.spoken : '';
  check('CR-e2e the answer lists the stored leads, newest first', /1\. Pizza Studio.*2\. Urban Outfitters/.test(spoken) && /Ronin Inc CRM/.test(spoken), spoken);
  const write = await planRoute('crm', { tenantId, userId: 'robbie', conversationId: 'c2', transcript: 'add a lead called Taco Town' });
  check('CR-e2e a write still goes through the governed write path', write.kind === 'NEEDS' || write.kind === 'READY', write.kind);

  const failed = results.filter((r) => !r.pass);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed.`);
  assert.equal(failed.length, 0, `crm-read checks failed: ${failed.map((r) => r.test).join('; ')}`);
  console.log('CRM_READ_PASS\n');
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
