#!/usr/bin/env tsx
/**
 * ANSWER CONFIDENCE + PLANNER SKIP (measured 2026-09-25: confidence 0.35 on 30/30 CRM turns; the semantic planner
 * timing out at 4 s on turns a precise rule had already routed)
 *
 * Confidence: the turn reported the VOICE-COMMAND classifier's score (0.35 unless the words were a recognised voice
 * command), then capped it by evidence — and a live CRM read carried no evidence, so it was "ungrounded" too. Now a
 * live read from a connected system is `connector` evidence (proven), and the base is the confidence of the lane
 * that produced the answer. The evidence ceiling is unchanged: an ungrounded answer stays capped.
 *
 *   ACL-01  a connector read grounds the answer (provenance connector, ONLINE_PROVEN, sufficiency grounded)
 *   ACL-02  ceiling: a grounded connector answer keeps full confidence; with no read it is still capped at 0.35
 *   ACL-03  CRM record answers carry the live-read provenance + engine confidence 1
 *   ACL-04  a CRM that cannot be reached answers WITHOUT provenance (never grounded on a failure)
 *   ACL-05  a clarifying question ("which deal?") is not presented as a grounded record read
 *   ACL-06  precise route: CRM reads / commands / engines / a known contact claim 'crm' (planner skipped);
 *           a general question and a bare "customers" keyword do NOT (the planner still rescues those)
 *   ACL-07  the engine concert does not re-run other engines on a precise CRM request; a real tandem still does
 *   ACL-08  "which skills should I use to build a restaurant site" → crm (skill library); "which laptop should
 *           I buy" → decision
 *
 * Run: node --experimental-sqlite ./server/node_modules/tsx/dist/cli.mjs tests/answer-confidence-lane/run.ts
 */
import assert from 'node:assert/strict';
import { bootstrapMetaGovernanceStorage, initMetaGovernanceTestRuntime } from '../meta-governance/setup.js';

let passed = 0;
function check(label: string, cond: boolean, detail = ''): void { assert.ok(cond, `FAIL ${label} ${detail}`); console.log(`PASS ${label}`); passed += 1; }

async function main(): Promise<void> {
  initMetaGovernanceTestRuntime('solomon-answer-confidence-');
  await bootstrapMetaGovernanceStorage();
  const { buildAnswerEvidence } = await import('../../server/src/intelligence/answer-evidence.js');
  const { confidenceSupportedByEvidence } = await import('../../server/src/runtime/evaluation-response.js');
  const { planRoute } = await import('../../server/src/runtime/route-dispatch.js');
  const { preciseDeterministicRoute } = await import('../../server/src/runtime/governed-voice-workflow.js');
  const { RoninCrm, __setRoninCrmForTests, rememberRoninContactNames } = await import('../../server/src/runtime/ronin-crm-mcp.js');

  // ACL-01
  const read = { label: 'Ronin Inc CRM (ronininc.org)', value: '294 contacts, 1 open deal', detail: 'Live read (situation_report) over the authenticated CRM connector' };
  const grounded = buildAnswerEvidence({ query: "how's my pipeline looking", connectorReads: [read], answerText: '294 contacts, 1 open deal' });
  const src = grounded.sources.find((s: any) => s.provenance === 'connector');
  check('ACL-01 a connector read grounds the answer', grounded.sufficiency === 'grounded' && src?.state === 'ONLINE_PROVEN' && /live, authenticated read/i.test(String(src?.acceptedBecause)), JSON.stringify({ suff: grounded.sufficiency, src }));

  // ACL-02
  const bare = buildAnswerEvidence({ query: "how's my pipeline looking", answerText: '294 contacts, 1 open deal' });
  check('ACL-02 grounded connector answer keeps full confidence; with no read it is still capped',
    confidenceSupportedByEvidence(1, grounded) === 1 && bare.sufficiency === 'ungrounded' && confidenceSupportedByEvidence(1, bare) === 0.35,
    JSON.stringify({ g: confidenceSupportedByEvidence(1, grounded), u: confidenceSupportedByEvidence(1, bare) }));

  // Fake CRM
  let failing = false;
  const crm = new RoninCrm({
    async callTool(tool: string) {
      if (failing) return { ok: false, error: 'MCP_HTTP_503' } as never;
      const data: Record<string, unknown> = {
        situation_report: { contacts_by_status: [{ status: 'lead', n: 230 }], pipeline: [{ name: 'New', n: 1, value_cents: 0 }], meetings_by_status: [], unread_replies: 0, active_campaigns: 0, revenue_received_cents: 0, autopilot: { enabled: false } },
        list_leads: { leads: [{ id: 'k1', name: 'Iridescent Counseling', status: 'lead', created_at: 1_758_000_000 }] },
        list_ventures: { contacts: 294, deals_open: 3444, cash_buyers: 100, blogs: [] },
        list_acquisition_deals: { total: 3444, deals: [{ id: 'd1', address: '4211 E WILSHIRE DR', stage: 'sourced' }] },
      };
      return { ok: true, result: { structuredContent: data[tool] ?? {} } } as never;
    },
  });
  __setRoninCrmForTests(crm);
  const plan = (t: string) => planRoute('crm', { tenantId: 'primary', userId: 'owner', conversationId: `c-${Math.random()}`, transcript: t } as never) as Promise<any>;

  // ACL-03
  const reads = await Promise.all(["how's my pipeline looking", 'who are my newest leads', 'what ventures do I have going'].map(plan));
  check('ACL-03 CRM record answers carry live-read provenance + confidence 1',
    reads.every((p) => p.kind === 'ANSWER' && p.confidence === 1 && /Live read \(/.test(p.evidence?.detail ?? '')),
    reads.map((p) => `${p.confidence}:${p.evidence?.detail}`).join(' | '));

  // ACL-04
  failing = true;
  const down = await plan("how's my pipeline looking");
  failing = false;
  check('ACL-04 an unreachable CRM answers without provenance', down.kind === 'ANSWER' && !down.evidence && down.confidence === undefined && /couldn't/i.test(down.spoken), JSON.stringify(down));

  // ACL-05
  const which = await plan('underwrite the deal I have in the crm');
  check('ACL-05 a clarifying question is not a grounded record read', which.kind === 'ANSWER' && /which one\?/i.test(which.spoken) && !which.evidence, JSON.stringify({ spoken: which.spoken, ev: which.evidence }));
  __setRoninCrmForTests(undefined);

  // ACL-06
  rememberRoninContactNames(['Iridescent Counseling']);
  const claimed = ['who are my newest leads', 'add a note to Pizza Studio: call back Friday', 'run the autopilot on my crm', 'tell me about Iridescent Counseling'].map(preciseDeterministicRoute);
  const left = ['what is the capital of France', 'how do I get more customers', 'tell me about the roman empire'].map(preciseDeterministicRoute);
  check('ACL-06 precise CRM turns claim crm (planner skipped); general/ambiguous turns do not',
    claimed.every((r) => r === 'crm') && left.every((r) => r === null), JSON.stringify({ claimed, left }));

  // ACL-07
  const { shouldRunConcert } = await import('../../server/src/runtime/engine-concert-turn.js');
  const { isTandemRequest } = await import('../../server/src/runtime/engine-tandem-runtime.js');
  const ctx = (t: string) => ({ tenantId: 'primary', userId: 'owner', conversationId: 'c', transcript: t }) as never;
  const compound = 'what ventures do I have going and which skills should I use to build a restaurant site';
  const tandem = "add a lead for Vito's and build them a website";
  check('ACL-07 no concert on a precise CRM request; a real tandem keeps it',
    shouldRunConcert({ ctx: ctx(compound), primaryRoute: 'crm', awaitingAnswer: false }) === false
    && shouldRunConcert({ ctx: ctx(tandem), primaryRoute: 'crm', awaitingAnswer: false }) === isTandemRequest(ctx(tandem)),
    JSON.stringify({ tandemIsTandem: isTandemRequest(ctx(tandem)) }));

  // ACL-08
  const { inferWorkflowRoute } = await import('../../server/src/runtime/governed-voice-workflow.js');
  check('ACL-08 skill-library question → crm; a real choice → decision',
    inferWorkflowRoute('which skills should I use to build a restaurant site', 'UNKNOWN') === 'crm'
    && inferWorkflowRoute('which laptop should I buy', 'UNKNOWN') === 'decision',
    JSON.stringify([inferWorkflowRoute('which skills should I use to build a restaurant site', 'UNKNOWN'), inferWorkflowRoute('which laptop should I buy', 'UNKNOWN')]));

  console.log(`\nanswer-confidence-lane: ${passed}/8 PASS`);
}

main().catch((err) => { console.error(err); process.exit(1); });
