#!/usr/bin/env tsx
// Proof: Solomon reads and (governed) writes the operator's real CRM — ronininc.org's /mcp/solomon —
// through its own tool vocabulary. Hermetic: an in-memory fake speaks the CRM's exact result shape
// ({content:[{type:'text', text: JSON}]}, isError for denials). The live wire is proven separately
// against a local wrangler dev of the CRM (see the commit).
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { RoninCrm, resolveRoninCrmConfig, __setRoninCrmForTests, __resetRoninContactNamesForTests, nameSimilarity, stageIdFor, stageName, type McpToolCaller } from '../../server/src/runtime/ronin-crm-mcp.js';
import { buildRevenueBrief, parseCrmCommand } from '../../server/src/runtime/crm-commands.js';
import { namedCrm } from '../../server/src/runtime/crm-read.js';
import { inferWorkflowRoute, primeKnownCrmContact, knownContactCueSubject } from '../../server/src/runtime/governed-voice-workflow.js';
import { parseCrmEngineCommand } from '../../server/src/runtime/crm-engines.js';
import { planRoute, __setGeneralProposalExecutorForTest } from '../../server/src/runtime/route-dispatch.js';
import { jsonRpcEnvelopeFromSse } from '../../server/src/runtime/generic-mcp-connector.js';

interface R { test: string; pass: boolean; detail: string }
const results: R[] = [];
const check = (test: string, pass: boolean, detail = '') => { results.push({ test, pass, detail }); console.log(`  ${pass ? 'PASS' : 'FAIL'} ${test}${detail ? ': ' + detail : ''}`); };

// ── A fake of the CRM's MCP, same result shape as worker/solomon-mcp.ts ──────────
const T = 1790200000;
const contacts = [
  { id: 'c_quik', name: 'Quik Burrito', status: 'lead', source: 'map', created_at: T - 5 * 3600 },
  { id: 'c_titans', name: 'Valley Titans', status: 'active', source: 'referral', created_at: T - 3 * 86400 },
  { id: 'c_pizza', name: 'Pizza Studio', status: 'lead', source: 'map', created_at: T - 4 * 86400 },
  { id: 'c_lupitas', name: 'Lupitas Hot Dogs', status: 'customer', source: 'website', created_at: T - 9 * 86400 },
];
const deals: Record<string, Array<{ id: string; title: string; value_cents: number; stage_id: string; updated_at: number }>> = {
  c_titans: [{ id: 'd_titans', title: 'Valley Titans site + CRM', value_cents: 185000, stage_id: 'stage_proposal', updated_at: T - 86400 }],
  c_quik: [{ id: 'd_quik', title: 'Quik Burrito 2-location site', value_cents: 185000, stage_id: 'stage_new', updated_at: T - 5 * 3600 }],
};
const writes: Array<{ tool: string; args: Record<string, unknown> }> = [];
let listLeadsCalls = 0;
const ok = (v: unknown) => ({ ok: true, isError: false, error: null, result: { content: [{ type: 'text', text: JSON.stringify(v) }] } });
const denied = (msg: string) => ({ ok: true, isError: true, error: null, result: { isError: true, content: [{ type: 'text', text: msg }] } });
const fake: McpToolCaller = {
  async callTool(tool, args = {}) {
    switch (tool) {
      case 'list_leads': {
        listLeadsCalls += 1;
        const rows = contacts.filter((c) => !args.status || c.status === args.status).sort((a, b) => b.created_at - a.created_at);
        return ok({ leads: rows.slice(0, Number(args.limit ?? 25)) });
      }
      case 'get_contact': {
        const c = contacts.find((x) => x.id === args.contact_id);
        return c ? ok({ contact: c, deals: deals[c.id] ?? [], meetings: c.id === 'c_titans' ? [{ id: 'm1', title: 'Titans site review', status: 'scheduled', starts_at: T + 86400 }] : [], activities: [{ type: 'note', actor: 'robbie', created_at: T - 2 * 86400 }] }) : denied('Contact not found.');
      }
      case 'situation_report':
        return ok({ contacts_by_status: [{ status: 'active', n: 1 }, { status: 'customer', n: 1 }, { status: 'lead', n: 2 }], pipeline: [{ name: 'New', n: 1, value_cents: 185000 }, { name: 'Qualified', n: 0, value_cents: 0 }, { name: 'Proposal', n: 1, value_cents: 185000 }, { name: 'Won', n: 0, value_cents: 0 }], meetings_by_status: [{ status: 'scheduled', n: 1 }], unread_replies: 2, active_campaigns: 0, revenue_received_cents: 0, payments_received: 0, autopilot: { enabled: false } });
      case 'set_contact_status': case 'add_note': case 'move_deal':
        writes.push({ tool, args });
        return ok({ ok: true });
      // Revenue mission control — mirrors ronininc-crm worker/revenue-control.ts + solomon-mcp.ts: the status names the
      // exact attestation statement for the batch, and approval binds to the manifest hash AND that statement, verbatim.
      case 'revenue_workflow_status':
        return ok({ workflow: { state: revenueState, changed_by: 'owner', changed_at: T }, approval_batch: { count: wholesaleDrafts.length, manifest_hash: batchHash(), ...(withholdStatement ? {} : { attestation_statement: attestation() }), drafts: wholesaleDrafts } });
      case 'start_revenue_workflow': case 'stop_revenue_workflow':
        writes.push({ tool, args }); revenueState = tool === 'start_revenue_workflow' ? 'active' : 'stopped';
        return ok({ ok: true, state: revenueState });
      case 'approve_wholesale_batch':
        if (typeof args.attestation !== 'string' || args.attestation.length < 40) return denied('ATTESTATION_REQUIRED');
        if (args.manifest_hash !== batchHash()) return denied('The batch changed. Review the current manifest and approve its new hash.');
        if (args.attestation !== attestation()) return denied('The attestation does not match this exact batch (count, manifest or name).');
        writes.push({ tool, args });
        return ok({ ok: true, approved: wholesaleDrafts.length, transmitted: 0 });
      default: return denied(`unknown tool ${tool}`);
    }
  },
};
let revenueState: 'active' | 'stopped' = 'stopped';
const wholesaleDrafts = [
  { id: 'wd1', audience: 'seller', channel: 'email', to_name: 'Maria Lopez', subject: 'Offer on 12 Elm St' },
  { id: 'wd2', audience: 'buyer', channel: 'email', to_name: 'Desert Cash Buyers', subject: '12 Elm St assignment' },
];
const batchHash = () => createHash('sha256').update(JSON.stringify(wholesaleDrafts)).digest('hex');
// Same wording as the CRM's attestationStatement(count, manifestHash, who) for the operator the token names.
const attestation = () => `I, Robbie, attest for these exact ${wholesaleDrafts.length} wholesale draft${wholesaleDrafts.length === 1 ? '' : 's'} (manifest ${batchHash().slice(0, 12)}…): before any call or text from them I will scrub against the Do-Not-Call lists and hold consent (TCPA), and I will honor every opt-out. Approving sends nothing.`;
let withholdStatement = false;
const ronin = new RoninCrm(fake);

async function main() {
  // ── Language ──
  const cmd = (q: string) => JSON.stringify(parseCrmCommand(q));
  check('RC-lang pipeline question', parseCrmCommand("how's my pipeline?")?.kind === 'pipeline' && parseCrmCommand('give me a situation report')?.kind === 'pipeline', cmd("how's my pipeline?"));
  check('RC-lang revenue brief + next action', parseCrmCommand('show me my revenue funnel')?.kind === 'revenue-brief' && parseCrmCommand('what should I do next to make money?')?.kind === 'revenue-brief', cmd('show me my revenue funnel'));
  check('RC-lang contact lookup', JSON.stringify(parseCrmCommand('pull up the Valley Titans deal')) === '{"kind":"contact","name":"Valley Titans"}', cmd('pull up the Valley Titans deal'));
  check('RC-lang status write', JSON.stringify(parseCrmCommand('mark Pizza Studio as a customer')) === '{"kind":"set-status","name":"Pizza Studio","status":"customer"}', cmd('mark Pizza Studio as a customer'));
  check('RC-lang note write', JSON.stringify(parseCrmCommand('add a note to Valley Titans: wants a roster page')) === '{"kind":"note","name":"Valley Titans","body":"wants a roster page"}', cmd('add a note to Valley Titans: wants a roster page'));
  check('RC-lang deal move', JSON.stringify(parseCrmCommand('move Valley Titans to won')) === '{"kind":"move-deal","name":"Valley Titans","stage":"won"}' && parseCrmCommand('mark the Quik Burrito deal as won')?.kind === 'move-deal', cmd('mark the Quik Burrito deal as won'));
  for (const q of ['pull up the weather in Phoenix', 'what is a sales pipeline?', 'what are deals in retail?', 'how do I build a pipeline for leads', 'move the meeting to Friday', 'show me the Blender manual'])
    check(`RC-lang "${q}" is NOT a CRM command`, parseCrmCommand(q) === null, cmd(q));

  // ── Routing ──
  for (const q of ["how's my pipeline?", 'pull up the Valley Titans deal', 'mark Pizza Studio as a customer', 'add a note to Valley Titans: wants a roster page', 'move Valley Titans to proposal'])
    check(`RC-route "${q}" → crm`, inferWorkflowRoute(q, 'UNKNOWN') === 'crm', inferWorkflowRoute(q, 'UNKNOWN'));
  // The revenue brief answers from the operator's own CRM — so it must reach the crm lane, and a
  // definition, another company's numbers, or an open-ended decision must not.
  for (const q of ['show me my revenue funnel', 'what should I do next to make money?', 'whats my next revenue move'])
    check(`RC-route revenue "${q}" → crm`, inferWorkflowRoute(q, 'UNKNOWN') === 'crm', inferWorkflowRoute(q, 'UNKNOWN'));
  for (const q of ['what is a revenue funnel?', 'show me the revenue report for Nvidia', "what are Tesla's sales numbers?", 'what should I do next?'])
    check(`RC-route "${q}" stays OFF the crm lane`, inferWorkflowRoute(q, 'UNKNOWN') !== 'crm', inferWorkflowRoute(q, 'UNKNOWN'));

  // ── Config: inert until keyed ──
  check('RC-config no token, no vault → inert (null)', resolveRoninCrmConfig({}, () => null) === null);
  const cfg = resolveRoninCrmConfig({ RONIN_CRM_MCP_TOKEN: 'tok' });
  check('RC-config a token defaults to ronininc.org/mcp/solomon with a bearer', cfg?.serverUrl === 'https://www.ronininc.org/mcp/solomon' && cfg?.headers?.Authorization === 'Bearer tok', cfg?.serverUrl ?? 'null');
  check('RC-stage ids round-trip', stageIdFor('Proposal') === 'stage_proposal' && stageName('stage_proposal') === 'Proposal');

  // ── SSE transport (the 406 root cause's other half) ──
  const env = jsonRpcEnvelopeFromSse('event: message\ndata: {"result":{"content":[]},"jsonrpc":"2.0","id":1}\n\n');
  check('RC-sse the JSON-RPC response is read out of an SSE frame', !!env && 'result' in env, JSON.stringify(env));

  // ── End to end through planCrm ──
  const ctx = (transcript: string) => ({ tenantId: 'primary', userId: 'robbie', conversationId: 'c', transcript });
  __setRoninCrmForTests(null);
  const notConnected = await planRoute('crm', ctx("how's my pipeline?"));
  check('RC-e2e not connected → says so and how to connect (no web answer)', notConnected.kind === 'ANSWER' && /not connected/.test(notConnected.spoken) && /connect my CRM/.test(notConnected.spoken) && !/RONIN_CRM_MCP_TOKEN/.test(notConnected.spoken), notConnected.kind === 'ANSWER' ? notConnected.spoken.slice(0, 80) : notConnected.kind);

  __setRoninCrmForTests(ronin);
  const leads = await planRoute('crm', ctx('Who are my most recent leads?'));
  check('RC-e2e leads read from the real CRM, newest first', leads.kind === 'ANSWER' && /from Ronin Inc CRM \(ronininc\.org\): 1\. Quik Burrito/.test(leads.spoken), leads.kind === 'ANSWER' ? leads.spoken : leads.kind);
  const customers = await planRoute('crm', ctx('list our customers'));
  check('RC-e2e customers = status customer', customers.kind === 'ANSWER' && /Lupitas Hot Dogs/.test(customers.spoken) && !/Quik/.test(customers.spoken), customers.kind === 'ANSWER' ? customers.spoken : customers.kind);
  const pipe = await planRoute('crm', ctx("how's my pipeline?"));
  check('RC-e2e pipeline summary: open deals + value + stages', pipe.kind === 'ANSWER' && /2 open deals worth \$3,700/.test(pipe.spoken) && /Proposal 1/.test(pipe.spoken) && /2 unread replies/.test(pipe.spoken), pipe.kind === 'ANSWER' ? pipe.spoken : pipe.kind);
  // A second business's CRM, named, is never answered from the bound one (sbench 2026-10-05: an Orosolu question came
  // back with Ronin Inc CRM's leads at confidence 1). Naming the bound CRM still reads it.
  check('RC-named which CRM was named', namedCrm('how many warm leads do I have in the Orosolu CRM') === 'Orosolu'
    && namedCrm("what's in Orosolu's CRM") === 'Orosolu' && namedCrm("what's in my Ronin CRM pipeline today") === 'Ronin'
    && namedCrm('check the Ronin Inc CRM') === 'Ronin Inc' && namedCrm('who are the leads in my CRM') === null
    && namedCrm('what is in our sales CRM') === null && namedCrm('show me the new leads') === null,
  JSON.stringify([namedCrm('how many warm leads do I have in the Orosolu CRM'), namedCrm("what's in my Ronin CRM pipeline today"), namedCrm('what is in our sales CRM')]));
  const readsBefore = listLeadsCalls;
  const other = await planRoute('crm', ctx('how many warm leads do I have in the Orosolu CRM'));
  check('RC-named an Orosolu question with only Ronin connected → "isn\'t connected", nothing read from Ronin',
    other.kind === 'ANSWER' && /The Orosolu CRM isn't connected to me/.test(other.spoken) && /Ronin Inc CRM \(ronininc\.org\)/.test(other.spoken)
      && !/Quik Burrito|Pizza Studio/.test(other.spoken) && listLeadsCalls === readsBefore, other.kind === 'ANSWER' ? other.spoken : other.kind);
  const namedBound = await planRoute('crm', ctx('who are the most recent leads in my Ronin CRM?'));
  check('RC-named naming the bound CRM still reads it', namedBound.kind === 'ANSWER' && /1\. Quik Burrito/.test(namedBound.spoken), namedBound.kind === 'ANSWER' ? namedBound.spoken : namedBound.kind);
  check('RC-lang the CRM named inside "my … pipeline"', parseCrmCommand("what's in my Ronin CRM pipeline today")?.kind === 'pipeline'
    && parseCrmCommand('what is a sales pipeline?') === null, cmd("what's in my Ronin CRM pipeline today"));
  const namedPipe = await planRoute('crm', ctx("what's in my Ronin CRM pipeline today"));
  check('RC-e2e "what\'s in my Ronin CRM pipeline today" → the pipeline summary', namedPipe.kind === 'ANSWER' && /2 open deals worth \$3,700/.test(namedPipe.spoken), namedPipe.kind === 'ANSWER' ? namedPipe.spoken : namedPipe.kind);
  const revenue = await planRoute('crm', ctx('what should I do next to make money?'));
  check('RC-e2e revenue brief: live funnel math + one safe next action + attribution gaps', revenue.kind === 'ANSWER'
    && /2 open deals worth \$3,700/.test(revenue.spoken)
    && /customers are 25% of non-archived/.test(revenue.spoken)
    && /Review the 2 unread replies first/.test(revenue.spoken)
    && /explicit approval before sending/.test(revenue.spoken)
    && /lead-source and campaign attribution/.test(revenue.spoken), revenue.kind === 'ANSWER' ? revenue.spoken : revenue.kind);
  const noOutcomes = buildRevenueBrief({ contacts_by_status: [], pipeline: [], meetings_by_status: [], unread_replies: 0, active_campaigns: 0, revenue_received_cents: 0, payments_received: 0, autopilot: { enabled: false } });
  check('RC-revenue math never invents conversion history or a send authorization', /not measurable/.test(noOutcomes.funnel) && /not a historical conversion rate/.test(noOutcomes.gaps) && /before authorizing outreach/.test(noOutcomes.nextAction), JSON.stringify(noOutcomes));
  const look = await planRoute('crm', ctx('pull up the Valley Titans deal'));
  check('RC-e2e contact lookup: status, deal+stage, meeting, last activity', look.kind === 'ANSWER' && /Valley Titans — active/.test(look.spoken) && /in Proposal/.test(look.spoken) && /Titans site review/.test(look.spoken) && /Last activity: note by robbie/.test(look.spoken), look.kind === 'ANSWER' ? look.spoken : look.kind);
  const nobody = await planRoute('crm', ctx('pull up the Zeta Corp lead'));
  check('RC-e2e unknown name → says so, never guesses', nobody.kind === 'ANSWER' && /couldn't find "Zeta Corp"/.test(nobody.spoken), nobody.kind === 'ANSWER' ? nobody.spoken : nobody.kind);

  // Writes: proposed first, nothing written until execute; executed through the governed gate.
  const proposals: string[] = [];
  __setGeneralProposalExecutorForTest((input) => { proposals.push(`${input.category}:${input.action}:${(input.args as { fullName?: string }).fullName}`); return { status: 'PROPOSED', executed: false, category: 'crm', lane: 'test', proposalId: `p${proposals.length}`, requiresGovernedExecution: true, spoken: '' } as never; });
  const mark = await planRoute('crm', ctx('mark Pizza Studio as a customer'));
  check('RC-write status change is PROPOSED, nothing written yet', mark.kind === 'READY' && /mark Pizza Studio as customer \(currently lead\)/.test(mark.spoken) && writes.length === 0, mark.kind === 'READY' ? mark.spoken : mark.kind);
  const done = mark.kind === 'READY' ? await mark.execute() : null;
  check('RC-write on "go ahead" it goes through the governed gate, then writes', done?.executed === true && proposals[0] === 'crm:set-status:Pizza Studio' && writes[0]?.tool === 'set_contact_status' && writes[0]?.args.status === 'customer', `${done?.spoken} | ${JSON.stringify(writes[0])}`);
  const note = await planRoute('crm', ctx('add a note to Valley Titans: wants a roster page'));
  if (note.kind === 'READY') await note.execute();
  check('RC-write a note lands on the right contact', writes[1]?.tool === 'add_note' && writes[1]?.args.contact_id === 'c_titans' && writes[1]?.args.body === 'wants a roster page', JSON.stringify(writes[1]));
  const move = await planRoute('crm', ctx('move Valley Titans to won'));
  check('RC-write deal move names from→to stages', move.kind === 'READY' && /move "Valley Titans site \+ CRM" from Proposal to Won/.test(move.spoken), move.kind === 'READY' ? move.spoken : move.kind);
  if (move.kind === 'READY') await move.execute();
  check('RC-write move_deal gets the deal id + stage id', writes[2]?.tool === 'move_deal' && writes[2]?.args.deal_id === 'd_titans' && writes[2]?.args.stage_id === 'stage_won', JSON.stringify(writes[2]));
  const same = await planRoute('crm', ctx('mark Lupitas Hot Dogs as a customer'));
  check('RC-write a no-op change is refused as a no-op (no proposal)', same.kind === 'ANSWER' && /already customer/.test(same.spoken), same.kind === 'ANSWER' ? same.spoken : same.kind);
  __setGeneralProposalExecutorForTest(() => ({ status: 'DENIED', executed: false, category: 'crm', code: 'TEST_DENY', reason: 'denied for the test.' }) as never);
  const refused = await planRoute('crm', ctx('mark Quik Burrito as active'));
  const refusedRun = refused.kind === 'READY' ? await refused.execute() : null;
  check('RC-write a refused proposal writes NOTHING', refusedRun?.executed === false && writes.length === 3, refusedRun?.spoken ?? 'null');
  __setGeneralProposalExecutorForTest(null);

  // ── Revenue mission control: a spoken kill switch must reach the CRM, not a prose answer. ──
  __setGeneralProposalExecutorForTest((input) => ({ status: 'PROPOSED', executed: false, category: 'crm', lane: 'test', proposalId: `rv-${String(input.action)}`, requiresGovernedExecution: true, spoken: '' }) as never);
  const wf = await planRoute('crm', ctx("what's the revenue workflow status?"));
  check('RC-revenue status reads the CRM: state + the exact batch + hash, grounded', wf.kind === 'ANSWER' && !!wf.evidence && /is stopped/.test(wf.spoken) && /2 wholesale drafts await approval/.test(wf.spoken) && /Maria Lopez/.test(wf.spoken) && wf.spoken.includes(batchHash().slice(0, 8)) && /never transmits/.test(wf.spoken), wf.kind === 'ANSWER' ? wf.spoken : wf.kind);
  const before = writes.length;
  const stop = await planRoute('crm', ctx('stop the revenue workflow'));
  check('RC-revenue stop is PROPOSED with its blast radius, nothing written yet', stop.kind === 'READY' && /pause every active outreach campaign/.test(stop.spoken) && /queue and draft is kept/.test(stop.spoken) && writes.length === before, stop.kind === 'READY' ? stop.spoken : stop.kind);
  const stopped = stop.kind === 'READY' ? await stop.execute() : null;
  check('RC-revenue stop on "go ahead" calls stop_revenue_workflow', stopped?.executed === true && writes.at(-1)?.tool === 'stop_revenue_workflow', stopped?.spoken ?? 'null');
  const start = await planRoute('crm', ctx('start the revenue workflow'));
  check('RC-revenue start says it authorizes no send/spend', start.kind === 'READY' && /does not authorize any send, publish, contract, purchase or spend/.test(start.spoken), start.kind === 'READY' ? start.spoken : start.kind);
  if (start.kind === 'READY') await start.execute();
  check('RC-revenue start calls start_revenue_workflow', writes.at(-1)?.tool === 'start_revenue_workflow' && revenueState === 'active', JSON.stringify(writes.at(-1)));
  const approve = await planRoute('crm', ctx('approve the wholesale batch'));
  const heard = batchHash();
  check('RC-revenue approve names the recipients + batch, reads the attestation verbatim, and says it sends nothing', approve.kind === 'READY' && /exactly these 2 wholesale drafts/.test(approve.spoken) && /Maria Lopez, Desert Cash Buyers/.test(approve.spoken) && approve.spoken.includes(heard.slice(0, 8)) && approve.spoken.includes(attestation()) && /does not send anything/.test(approve.spoken), approve.kind === 'READY' ? approve.spoken : approve.kind);
  const approved = approve.kind === 'READY' ? await approve.execute() : null;
  // The CRM contract changed from a compliance_ack flag to the operator's verbatim attestation (solomon-mcp.ts approve_wholesale_batch).
  check('RC-revenue approve submits the hash the operator HEARD with the attestation statement verbatim', approved?.executed === true && writes.at(-1)?.tool === 'approve_wholesale_batch' && writes.at(-1)?.args.manifest_hash === heard && writes.at(-1)?.args.attestation === attestation() && !('compliance_ack' in (writes.at(-1)?.args ?? {})), `${approved?.spoken} | ${JSON.stringify(writes.at(-1))}`);
  const stale = await planRoute('crm', ctx('approve all the wholesale drafts'));
  wholesaleDrafts[0]!.subject = 'Offer on 12 Elm St — raised';   // a draft changes between proposal and "go ahead"
  const approvedCount = writes.filter((w) => w.tool === 'approve_wholesale_batch').length;
  const staleRun = stale.kind === 'READY' ? await stale.execute() : null;
  check('RC-revenue a batch that changed after the proposal is NOT approved', staleRun?.executed === false && writes.filter((w) => w.tool === 'approve_wholesale_batch').length === approvedCount && /batch changed/i.test(staleRun?.spoken ?? ''), staleRun?.spoken ?? 'null');
  // The live "go ahead" RE-PLANS from the transcript; the proposal's readback binding is all that carries the
  // hash the operator heard. A re-plan that re-read the batch would approve the changed one.
  const heardPlan = await planRoute('crm', ctx('approve the wholesale batch'));
  const heardHash = batchHash();
  wholesaleDrafts[1]!.subject = `${wholesaleDrafts[1]!.subject} (edited)`;   // changes after the readback
  const goAhead = await planRoute('crm', { ...ctx('approve the wholesale batch'), confirmedBinding: heardPlan.kind === 'READY' ? heardPlan.binding : undefined });
  const boundRun = goAhead.kind === 'READY' ? await goAhead.execute() : null;
  const heardBinding = heardPlan.kind === 'READY' && heardPlan.binding ? JSON.parse(heardPlan.binding) as { hash: string; statement: string } : null;
  check('RC-revenue "go ahead" approves only the hash read back: a batch changed since is NOT approved', heardBinding?.hash === heardHash && /^I, Robbie, attest/.test(heardBinding?.statement ?? '') && goAhead.kind === 'READY' && goAhead.binding === (heardPlan.kind === 'READY' ? heardPlan.binding : null) && boundRun?.executed === false && writes.filter((w) => w.tool === 'approve_wholesale_batch').length === approvedCount && /batch changed/i.test(boundRun?.spoken ?? ''), boundRun?.spoken ?? goAhead.kind);
  const rePlan = await planRoute('crm', ctx('approve the wholesale batch'));
  const reGoAhead = await planRoute('crm', { ...ctx('approve the wholesale batch'), confirmedBinding: rePlan.kind === 'READY' ? rePlan.binding : undefined });
  const reRun = reGoAhead.kind === 'READY' ? await reGoAhead.execute() : null;
  check('RC-revenue re-heard batch: "go ahead" approves its new hash on its own attestation', reRun?.executed === true && writes.at(-1)?.tool === 'approve_wholesale_batch' && writes.at(-1)?.args.manifest_hash === batchHash() && writes.at(-1)?.args.attestation === attestation() && batchHash() !== heardHash, `${reRun?.spoken} | ${JSON.stringify(writes.at(-1))}`);
  withholdStatement = true;
  const writesBefore = writes.length;
  const noStatement = await planRoute('crm', ctx('approve the wholesale batch'));
  check('RC-revenue no attestation statement from the CRM: nothing is proposed or approved', noStatement.kind === 'ANSWER' && /attestation statement/.test(noStatement.spoken) && /Nothing was approved/.test(noStatement.spoken) && writes.length === writesBefore, noStatement.kind === 'ANSWER' ? noStatement.spoken : noStatement.kind);
  withholdStatement = false;
  for (const q of ["don't stop the revenue workflow", 'how do I stop the revenue workflow', 'what is a revenue workflow?', 'do not approve the wholesale batch yet'])
    check(`RC-revenue "${q}" is NOT a mission-control command`, parseCrmEngineCommand(q) === null, JSON.stringify(parseCrmEngineCommand(q)));
  for (const q of ['stop the revenue workflow', 'approve the wholesale batch', 'show me the approval batch'])
    check(`RC-route mission control "${q}" → crm`, inferWorkflowRoute(q, 'UNKNOWN') === 'crm', inferWorkflowRoute(q, 'UNKNOWN'));
  __setGeneralProposalExecutorForTest(null);

  // ── A real-sized CRM: clients buried under 150 newer outreach leads, and a name search (list_leads q) that
  //    behaves like worker/solomon-mcp.ts (case-insensitive contains, exact names first). ──
  const deep = [
    ...Array.from({ length: 150 }, (_, i) => ({ id: `f${i}`, name: `Outreach Prospect ${i}`, status: 'lead', source: 'discovery', created_at: T - i })),
    { id: 'c_booster', name: 'Valley Titans Booster Club', status: 'lead', source: 'csv', created_at: T - 500 },
    { id: 'c_mesa1', name: 'Mesa Tacos', status: 'lead', source: 'map', created_at: T - 600 },
    { id: 'c_mesa2', name: 'Mesa Tacoz', status: 'lead', source: 'map', created_at: T - 700 },
    { id: 'c_titans', name: 'Valley Titans', status: 'active', source: 'referral', created_at: T - 90 * 86400 },
    { id: 'c_quik', name: 'Quik Burrito', status: 'lead', source: 'map', created_at: T - 95 * 86400 },
  ];
  const searchCalls: string[] = [];
  const deepCrm = new RoninCrm({
    async callTool(tool, args = {}) {
      if (tool === 'list_leads') {
        const q = typeof args.q === 'string' ? args.q.toLowerCase() : null;
        if (q) searchCalls.push(q);
        const rows = deep.filter((c) => (!q || c.name.toLowerCase().includes(q)) && (!args.status || c.status === args.status))
          .sort((a, b) => (q ? Number(b.name.toLowerCase() === q) - Number(a.name.toLowerCase() === q) : 0) || b.created_at - a.created_at);
        return ok({ leads: rows.slice(0, Number(args.limit ?? 25)) });
      }
      return fake.callTool(tool, args);
    },
  });
  __resetRoninContactNamesForTests();
  __setRoninCrmForTests(deepCrm);
  const buried = await planRoute('crm', ctx('pull up the Valley Titans deal'));
  check('RC-search a client older than the newest 100 is found by name (exact beats the newer "Booster Club")', buried.kind === 'ANSWER' && /Valley Titans — active/.test(buried.spoken) && !/I heard/.test(buried.spoken), buried.kind === 'ANSWER' ? buried.spoken.slice(0, 90) : buried.kind);
  const misheard = await planRoute('crm', ctx('Pull up the valley tightens deal.'));
  check('RC-fuzzy STT slip "valley tightens" → Valley Titans, and says it heard a near name', misheard.kind === 'ANSWER' && /^I heard "valley tightens" — the closest name in Ronin Inc CRM \(ronininc\.org\) is Valley Titans\. Valley Titans — active/.test(misheard.spoken), misheard.kind === 'ANSWER' ? misheard.spoken.slice(0, 140) : misheard.kind);
  const quick = await planRoute('crm', ctx('Show me the quick burrito deal.'));
  check('RC-fuzzy "quick burrito" → Quik Burrito', quick.kind === 'ANSWER' && /is Quik Burrito\. Quik Burrito — lead/.test(quick.spoken), quick.kind === 'ANSWER' ? quick.spoken.slice(0, 120) : quick.kind);
  const fuzzyWrite = await planRoute('crm', ctx('mark valley tightens as a customer'));
  check('RC-fuzzy a write on a near name names the match in the proposal and still waits for "go ahead"', fuzzyWrite.kind === 'READY' && /^I heard "valley tightens" — the closest name .* is Valley Titans\. In .*, I will mark Valley Titans as customer/.test(fuzzyWrite.spoken), fuzzyWrite.kind === 'READY' ? fuzzyWrite.spoken : fuzzyWrite.kind);
  const close2 = await planRoute('crm', ctx('pull up the mesa tacoss lead'));
  check('RC-fuzzy two equally close names → no guess', close2.kind === 'ANSWER' && /couldn't find "mesa tacoss"/.test(close2.spoken), close2.kind === 'ANSWER' ? close2.spoken : close2.kind);
  const none = await planRoute('crm', ctx('pull up the Zeta Corp lead'));
  check('RC-fuzzy nothing close → says so, never guesses', none.kind === 'ANSWER' && /couldn't find "Zeta Corp"/.test(none.spoken), none.kind === 'ANSWER' ? none.spoken : none.kind);
  check('RC-fuzzy similarity: the said name outranks a longer name that contains it', nameSimilarity('valley tightens', 'Valley Titans') >= 0.75 && nameSimilarity('valley tightens', 'Valley Titans Booster Club') < 0.7, `${nameSimilarity('valley tightens', 'Valley Titans').toFixed(2)} vs ${nameSimilarity('valley tightens', 'Valley Titans Booster Club').toFixed(2)}`);

  // Routing a question about a named party: the CRM is asked first, so a client is answered from the CRM,
  // and a question about anyone else is left to its own lane.
  __resetRoninContactNamesForTests();
  check('RC-prime cue subject', knownContactCueSubject("What's going on with Valley Titans?") === 'Valley Titans' && knownContactCueSubject('who is the best roofer to call about a leak in my garage roof') === null, String(knownContactCueSubject("What's going on with Valley Titans?")));
  const beforePrime = inferWorkflowRoute("What's going on with Valley Titans?", 'UNKNOWN');
  await primeKnownCrmContact('primary', "What's going on with Valley Titans?");
  check('RC-prime a client asked about by name routes to the CRM once the CRM confirms the name', beforePrime !== 'crm' && inferWorkflowRoute("What's going on with Valley Titans?", 'UNKNOWN') === 'crm', `${beforePrime} → ${inferWorkflowRoute("What's going on with Valley Titans?", 'UNKNOWN')}`);
  const asked = await planRoute('crm', ctx("What's going on with Valley Titans?"));
  check('RC-prime …and is answered from the record', asked.kind === 'ANSWER' && /Valley Titans — active/.test(asked.spoken), asked.kind === 'ANSWER' ? asked.spoken.slice(0, 80) : asked.kind);
  await primeKnownCrmContact('primary', 'who is the president of France');
  check('RC-prime a non-contact stays off the CRM lane', inferWorkflowRoute('who is the president of France', 'UNKNOWN') !== 'crm', inferWorkflowRoute('who is the president of France', 'UNKNOWN'));
  await primeKnownCrmContact('primary', 'tell me about valley tightens');
  check('RC-prime never primes on a near name (a slip is resolved only inside the CRM lane)', inferWorkflowRoute('tell me about valley tightens', 'UNKNOWN') !== 'crm', inferWorkflowRoute('tell me about valley tightens', 'UNKNOWN'));
  __setRoninCrmForTests(undefined);

  const failed = results.filter((r) => !r.pass);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed.`);
  assert.equal(failed.length, 0, `ronin-crm checks failed: ${failed.map((r) => r.test).join('; ')}`);
  console.log('RONIN_CRM_PASS\n');
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
