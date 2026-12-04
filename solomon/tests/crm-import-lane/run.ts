#!/usr/bin/env tsx
/**
 * CRM IMPORT LANE — the operator plan's MAP step, end to end against a fake CRM MCP (no network).
 *
 * Solomon is attached to the CRM as its brain: rows from any source → mapped by a spec Solomon proposes
 * from the headers → the CRM's own import_contacts DRY RUN is the diff → operator confirms → commit →
 * ledger receipt. The fake below dedupes the way the real CRM does (email, then phone digits), so the
 * lane's plumbing is proven against the real contract; the CRM side is proven in ronininc-crm
 * (npm run proof:solomon-import, 8/8).
 *
 *   CIL-01  headers → spec: first+last joined, E-mail/Mobile/Lead Status mapped, unknown columns reported
 *   CIL-02  sanitise: aliased status mapped, unknown status left unset with a note, over-long name truncated
 *   CIL-03  propose writes NOTHING (only dry_run calls) and renumbers the diff to SOURCE rows
 *   CIL-04  commit sends exactly the previewed records, returns a ledger receipt, and is single-use
 *   CIL-05  a commit from another tenant is refused and does NOT consume the proposal
 *   CIL-06  no CRM attached → NOT_CONNECTED, nothing proposed
 *   CIL-07  1,201 rows → three ≤500 chunks, source row numbers stay correct across chunks
 *   CIL-08  drift: a contact added between preview and commit is reported, never double-created
 *   CIL-09  a CRM failure at commit returns ok:false with a FAILED receipt — never a fake success
 *   CIL-10  "add X to the CRM" capture resolves to the attached Ronin CRM, else the local store
 *   CIL-11  planner: "import this csv into my crm" → target crm, MAP → crm-import-lane, route 'crm';
 *           "sync crm leads to a google sheet" still targets the sheet
 *   CIL-12  CSV source: quoted commas, embedded newlines, "" escapes, BOM
 *   CIL-13  voice/text "import my leads csv into the crm" asks for the file (preview-first), not "who is the customer?"
 *
 * Run: node --experimental-sqlite ./server/node_modules/tsx/dist/cli.mjs tests/crm-import-lane/run.ts
 */
import assert from 'node:assert/strict';
import {
  proposeContactMappingSpec, sanitizeContactRecord, mapContactRows, rowsFromCsv,
  proposeCrmImport, commitCrmImport, __setCrmImportResolverForTests,
} from '../../server/src/runtime/crm-import-lane.js';
import { RoninCrm, __setRoninCrmForTests, type RoninContactRecord } from '../../server/src/runtime/ronin-crm-mcp.js';
import { resolveCrmCaptureAdapter, __resetCrmCaptureAdapters } from '../../server/src/runtime/crm-capture-adapter.js';
import { understandObjective, planGovernedOperations } from '../../server/src/runtime/intelligent-operator.js';
import { mapObjectiveToRoute } from '../../server/src/runtime/operator-route-mapping.js';
import { planRoute } from '../../server/src/runtime/route-dispatch.js';

let passed = 0;
function check(label: string, cond: boolean, detail = ''): void { assert.ok(cond, `FAIL ${label} ${detail}`); console.log(`PASS ${label}`); passed += 1; }

/** A fake CRM MCP with the real import_contacts contract: dedupe by email then phone digits. */
function fakeCrm(seed: Array<{ id: string; email?: string; phone?: string }> = []) {
  const contacts = [...seed];
  const calls: Array<{ tool: string; args: Record<string, unknown> }> = [];
  let failNextCommit = false;
  const digits = (p?: string) => { const d = String(p ?? '').replace(/\D/g, ''); return d.length === 11 && d.startsWith('1') ? d.slice(1) : d; };
  const crm = new RoninCrm({
    async callTool(tool, args = {}) {
      calls.push({ tool, args });
      if (tool === 'import_contacts') {
        const dry = args.dry_run !== false;
        if (!dry && failNextCommit) { failNextCommit = false; return { ok: false, error: 'MCP_HTTP_503', result: undefined } as never; }
        const records = args.records as RoninContactRecord[];
        const rows: unknown[] = []; let created = 0; let would = 0; let dups = 0;
        const batchEmail = new Map<string, string>(); const batchPhone = new Map<string, string>();
        records.forEach((r, i) => {
          const email = (r.email ?? '').toLowerCase(); const d = digits(r.phone);
          const hit = (email && (batchEmail.get(email) ?? contacts.find((c) => c.email === email)?.id))
            || (d.length >= 7 && (batchPhone.get(d) ?? contacts.find((c) => digits(c.phone) === d)?.id));
          if (hit) { dups++; rows.push({ row: i + 1, outcome: 'duplicate', name: r.name ?? '', existingId: hit, matchedOn: email ? 'email' : 'phone' }); return; }
          const id = `new-${contacts.length + batchEmail.size + batchPhone.size + i}`;
          if (email) batchEmail.set(email, id); if (d.length >= 7) batchPhone.set(d, id);
          would++;
          if (dry) { rows.push({ row: i + 1, outcome: 'create', name: r.name ?? '' }); return; }
          contacts.push({ id, email, phone: r.phone }); created++;
          rows.push({ row: i + 1, outcome: 'created', name: r.name ?? '', contactId: id });
        });
        return { ok: true, result: { structuredContent: { ok: true, dryRun: dry, created, wouldCreate: would, duplicates: dups, skipped: 0, rows, errors: [] } } } as never;
      }
      if (tool === 'capture_contact') return { ok: true, result: { structuredContent: { ok: true, created: true, contact_id: 'ronin-c1' } } } as never;
      return { ok: false, error: `unknown tool ${tool}`, result: undefined } as never;
    },
  });
  return { crm, calls, contacts, failCommit: () => { failNextCommit = true; }, addContact: (c: { id: string; email?: string; phone?: string }) => contacts.push(c) };
}

async function main(): Promise<void> {
  // CIL-01
  const headers = ['First Name', 'Last Name', 'E-mail', 'Mobile', 'Lead Status', 'Notes'];
  const spec = proposeContactMappingSpec(headers);
  check('CIL-01 headers → spec (joined name, synonyms, unmapped reported)',
    spec.usable && spec.joinedName?.first === 'First Name' && spec.mapping.email === 'E-mail' && spec.mapping.phone === 'Mobile'
    && spec.mapping.status === 'Lead Status' && spec.unmappedHeaders.join() === 'Notes', JSON.stringify(spec.mapping));

  // CIL-02
  const s1 = sanitizeContactRecord({ name: 'x'.repeat(150), status: 'Client' });
  const s2 = sanitizeContactRecord({ name: 'Ok', status: 'hot-maybe' });
  check('CIL-02 sanitise status + lengths, with notes',
    s1.record.status === 'customer' && s1.record.name?.length === 120 && s1.notes.some((n) => /truncated/.test(n))
    && s2.record.status === undefined && s2.notes.some((n) => /not a CRM status/.test(n)));

  // CIL-03 / 04 — propose then commit
  const f = fakeCrm([{ id: 'c-ana', email: 'ana@x.invalid' }, { id: 'c-bo', phone: '(602) 555-0002' }]);
  __setCrmImportResolverForTests(() => f.crm);
  const rows = [
    { 'First Name': 'Cruz', 'Last Name': 'New', 'E-mail': 'cruz@x.invalid', Mobile: '602-555-0100' },
    { 'First Name': '', 'Last Name': '', 'E-mail': '', Mobile: '' },                     // dropped by mapping (source row 2)
    { 'First Name': 'Ana', 'Last Name': 'Again', 'E-mail': 'ANA@x.invalid', Mobile: '' }, // duplicate (email)
    { 'First Name': 'Bo', 'Last Name': 'Fmt', 'E-mail': '', Mobile: '+1 602.555.0002' },  // duplicate (phone)
    { 'First Name': 'Dee', 'Last Name': 'Phone', 'E-mail': '', Mobile: '4805550199', 'Lead Status': 'won' },
  ];
  const proposed = await proposeCrmImport({ tenantId: 't-1', requestedBy: 'op-1', rows, headers, sourceLabel: 'leads.csv' });
  assert.ok(proposed.ok, JSON.stringify(proposed));
  const p = proposed.preview;
  const onlyDry = f.calls.every((c) => c.tool === 'import_contacts' && c.args.dry_run === true);
  const bySrc = Object.fromEntries(p.rows.map((r) => [r.sourceRow, r.outcome]));
  check('CIL-03 propose writes nothing and the diff is in SOURCE rows',
    onlyDry && f.contacts.length === 2 && p.totals.create === 2 && p.totals.duplicates === 2 && p.totals.dropped === 1
    && bySrc[1] === 'create' && bySrc[3] === 'duplicate' && bySrc[4] === 'duplicate' && bySrc[5] === 'create'
    && p.dropped[0]?.sourceRow === 2 && /Nothing has been written/.test(p.summaryPlain), JSON.stringify({ bySrc, t: p.totals }));

  const previewRecords = JSON.stringify(f.calls[0].args.records);
  const committed = await commitCrmImport({ tenantId: 't-1', approvedBy: 'op-1', proposalId: p.proposalId });
  const commitCall = f.calls.find((c) => c.args.dry_run === false);
  const again = await commitCrmImport({ tenantId: 't-1', approvedBy: 'op-1', proposalId: p.proposalId });
  check('CIL-04 commit = the previewed records, ledgered, single-use',
    committed.ok && committed.created === 2 && !committed.drift && !!committed.ledgerReceipt
    && JSON.stringify(commitCall?.args.records) === previewRecords && f.contacts.length === 4
    && !again.ok && again.code === 'UNKNOWN_PROPOSAL', JSON.stringify(committed));

  // CIL-05
  const f5 = fakeCrm();
  __setCrmImportResolverForTests(() => f5.crm);
  const p5 = await proposeCrmImport({ tenantId: 't-1', requestedBy: 'op-1', rows: [{ email: 'e@x.invalid' }], sourceLabel: 's' });
  assert.ok(p5.ok);
  const wrong = await commitCrmImport({ tenantId: 't-OTHER', approvedBy: 'op-9', proposalId: p5.preview.proposalId });
  const right = await commitCrmImport({ tenantId: 't-1', approvedBy: 'op-1', proposalId: p5.preview.proposalId });
  check('CIL-05 cross-tenant commit refused without consuming the proposal', !wrong.ok && wrong.code === 'WRONG_TENANT' && right.ok && right.created === 1);

  // CIL-06
  __setCrmImportResolverForTests(() => null);
  const none = await proposeCrmImport({ tenantId: 't-1', requestedBy: 'op-1', rows: [{ email: 'e@x.invalid' }], sourceLabel: 's' });
  check('CIL-06 no CRM attached → NOT_CONNECTED', !none.ok && none.code === 'NOT_CONNECTED' && /connect my CRM/.test(none.reason) && !/RONIN_CRM_MCP_TOKEN/.test(none.reason));

  // CIL-07
  const f7 = fakeCrm();
  __setCrmImportResolverForTests(() => f7.crm);
  const big = Array.from({ length: 1201 }, (_, i) => ({ name: `P${i + 1}`, email: `p${i + 1}@x.invalid` }));
  big[1100] = { name: 'Dup', email: 'p1@x.invalid' }; // source row 1101 duplicates source row 1, across chunks
  const p7 = await proposeCrmImport({ tenantId: 't-1', requestedBy: 'op-1', rows: big, sourceLabel: 'big' });
  assert.ok(p7.ok);
  const chunks = f7.calls.map((c) => (c.args.records as unknown[]).length);
  const r1201 = p7.preview.rows.find((r) => r.sourceRow === 1201);
  check('CIL-07 1,201 rows → 500/500/201 chunks, source rows correct',
    chunks.join() === '500,500,201' && p7.preview.rows.length === 1201 && r1201?.name === 'P1201', JSON.stringify({ chunks, r1201 }));
  // Honest limit, asserted so it cannot silently change: the CRM dedupes WITHIN a call, so a repeat that
  // lands in a later chunk of a dry run is reported as create (nothing is in the CRM yet). At COMMIT the
  // first chunk is already written, so the repeat is caught then — reported as drift, never double-created.
  const c7 = await commitCrmImport({ tenantId: 't-1', approvedBy: 'op-1', proposalId: p7.preview.proposalId });
  check('CIL-07b a cross-chunk repeat is caught at commit (drift), never double-created',
    c7.ok && c7.created === 1200 && c7.duplicates === 1 && c7.drift && f7.contacts.length === 1200);

  // CIL-08
  const f8 = fakeCrm();
  __setCrmImportResolverForTests(() => f8.crm);
  const p8 = await proposeCrmImport({ tenantId: 't-1', requestedBy: 'op-1', rows: [{ email: 'a@x.invalid' }, { email: 'b@x.invalid' }], sourceLabel: 's' });
  assert.ok(p8.ok);
  f8.addContact({ id: 'someone-else', email: 'b@x.invalid' }); // added in the CRM between preview and confirm
  const c8 = await commitCrmImport({ tenantId: 't-1', approvedBy: 'op-1', proposalId: p8.preview.proposalId });
  check('CIL-08 drift reported, not double-created', c8.ok && c8.created === 1 && c8.duplicates === 1 && c8.drift && c8.previewedCreate === 2);

  // CIL-09
  const f9 = fakeCrm();
  __setCrmImportResolverForTests(() => f9.crm);
  const p9 = await proposeCrmImport({ tenantId: 't-1', requestedBy: 'op-1', rows: [{ email: 'z@x.invalid' }], sourceLabel: 's' });
  assert.ok(p9.ok);
  f9.failCommit();
  const c9 = await commitCrmImport({ tenantId: 't-1', approvedBy: 'op-1', proposalId: p9.preview.proposalId });
  check('CIL-09 CRM failure → ok:false with a FAILED receipt', !c9.ok && c9.code === 'CRM_ERROR' && !!c9.ledgerReceipt && f9.contacts.length === 0);
  __setCrmImportResolverForTests(null);

  // CIL-10
  __resetCrmCaptureAdapters();
  __setRoninCrmForTests(fakeCrm().crm);
  const attached = resolveCrmCaptureAdapter('primary');
  const cap = await attached.capture({ tenantId: 'primary', name: 'Eve', phone: '6025550777' });
  __setRoninCrmForTests(null);
  const local = resolveCrmCaptureAdapter('primary');
  __setRoninCrmForTests(undefined);
  check('CIL-10 capture lands in the attached CRM, else local', attached.id === 'ronin-crm-mcp' && cap.contactId === 'ronin-c1' && local.id === 'local-crm-core');

  // CIL-11
  const o1 = await understandObjective('import this csv into my crm');
  const plan1 = planGovernedOperations(o1);
  const o2 = await understandObjective('sync crm leads to a google sheet');
  check('CIL-11 planner targets the CRM and MAP runs the import lane',
    o1.action === 'WRITE' && o1.targetSystem === 'crm' && o1.sourceHint === 'upload'
    && plan1.steps.some((s) => s.kind === 'MAP' && s.target === 'crm-import-lane') && plan1.needsConfirmation
    && mapObjectiveToRoute(o1) === 'crm' && o2.targetSystem === 'google_sheets',
    JSON.stringify({ o1: [o1.action, o1.targetSystem, o1.sourceHint], steps: plan1.steps.map((s) => `${s.kind}:${s.target}`), o2: o2.targetSystem }));

  // CIL-12
  const csv = '﻿name,email,notes\r\n"Doe, Jane",jane@x.invalid,"line1\nline2"\r\n"Q ""Quote"" Co",q@x.invalid,\r\n\r\n';
  const parsed = rowsFromCsv(csv);
  check('CIL-12 CSV: quotes, commas, newlines, escapes, BOM',
    parsed.headers.join() === 'name,email,notes' && parsed.rows.length === 2 && parsed.rows[0].name === 'Doe, Jane'
    && parsed.rows[0].notes === 'line1\nline2' && parsed.rows[1].name === 'Q "Quote" Co');

  // CIL-13
  __setRoninCrmForTests(fakeCrm().crm);
  const withCrm = await planRoute('crm', { tenantId: 'primary', userId: 'op-1', conversationId: 'c13', transcript: 'import my leads csv into the crm' } as never) as { kind: string; spoken?: string };
  __setRoninCrmForTests(null);
  const noCrm = await planRoute('crm', { tenantId: 'primary', userId: 'op-1', conversationId: 'c13b', transcript: 'import my leads csv into the crm' } as never) as { kind: string; spoken?: string };
  __setRoninCrmForTests(undefined);
  check('CIL-13 an import request asks for the file, preview-first; unattached CRM says how to connect',
    withCrm.kind === 'ANSWER' && /Send me the file/.test(withCrm.spoken ?? '') && /Nothing is written until you confirm/.test(withCrm.spoken ?? '')
    && noCrm.kind === 'ANSWER' && /connect my CRM/.test(noCrm.spoken ?? '') && !/RONIN_CRM_MCP_TOKEN/.test(noCrm.spoken ?? '') && !/who is the customer/i.test(`${withCrm.spoken}${noCrm.spoken}`),
    JSON.stringify({ withCrm, noCrm }).slice(0, 300));

  console.log(`\ncrm-import-lane: ${passed}/14 PASS`);
}

main().catch((err) => { console.error(err); process.exit(1); });
