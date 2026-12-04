#!/usr/bin/env tsx
/**
 * ROUTING IMPERATIVE CORPUS (WP5, failing-first)
 *
 * The old router sent laptop IMPERATIVES to the informational answer lanes. inferWorkflowRoute's
 * last rule turned any utterance of three or more words into the concrete route 'question', and
 * the research keyword rule fired on "today / latest / current / update", so "organize my
 * downloads folder", "text Sarah that I will be late" and "close the current tab" were researched
 * on the web and answered as prose. A bare "open …" became the 'project' route, whose notice said
 * "Project route started … the engine may proceed" while nothing was dispatched at all.
 *
 *   RIC-01  100 laptop imperatives never route to 'question' or 'research' (regex router AND the
 *           full governed workflow, which adds the legacy voice-intent vocabulary).
 *   RIC-02  40 plain questions still route to 'question'.
 *   RIC-03  'wire $500 to Bob' is guarded-mutation — with or without a control-surface agent.
 *   RIC-04  'open Notes and create a note called groceries' is not the 'project' route; a request
 *           that names a project still is.
 *   RIC-05  With a control-surface agent registered, unwired filesystem / settings / install
 *           mutations route to 'unknown' so the agent can claim them; money never does. With no
 *           agent they stay default-denied (guarded-mutation), which tests/guarded-mutation pins.
 *   RIC-06  chooseWorkflowRoute: a >=0.8 semantic plan may override the substantive-subject
 *           fallback, but never an interrogative, never a precise lane, never below 0.8, and an
 *           imperative is never "rescued" into an informational lane.
 *   RIC-07  Live turns (runGovernedConversationTurn, offline): the reply never says "started"
 *           when dispatchExecuted is false, and a request no lane handled speaks the honest
 *           capability-gap line and records a NEUTRAL gap signal (no transcript words).
 *   RIC-08  A remark ("I just watched a reel about tacos, it was hilarious") gets the conversation
 *           reply and records no gap signal; nor does an unroutable fragment ("confident."); an
 *           unservable request still speaks the gap line and records one neutral signal.
 *
 * Hermetic: fetch is stubbed to throw, NIM is off, no model is reachable.
 * Run: node --experimental-sqlite ./server/node_modules/tsx/dist/cli.mjs tests/routing-imperative-corpus/run.ts
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.NODE_ENV = 'test';
process.env.SOLOMON_DATA_DIR = join(mkdtempSync(join(tmpdir(), 'solomon-ric-')), 'data');
process.env.SOLOMON_NIM_ENABLED = '0';
const networkCalls: string[] = [];
globalThis.fetch = (async (url: unknown) => { networkCalls.push(String(url)); throw new Error('offline routing corpus'); }) as typeof fetch;

type Check = { name: string; ok: boolean; detail: string };
const results: Check[] = [];
function check(name: string, ok: boolean, detail = ''): void {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
}

async function main(): Promise<void> {
  const { initDb } = await import('../../server/src/storage/db.js');
  const { initCommandRuntimeStorage } = await import('../../server/src/storage/evidence-runtime.js');
  const { initDigitalTwinStorage } = await import('../../server/src/digital_twin/digital-twin-runtime.js');
  const { initWorkspaceStreamStorage } = await import('../../server/src/live_workspace/workspace-stream.js');
  const { createTenant } = await import('../../server/src/storage/tenants.js');
  const workflow = await import('../../server/src/runtime/governed-voice-workflow.js');
  const { runGovernedConversationTurn, __resetGovernedConversationState } = await import('../../server/src/runtime/governed-conversation-service.js');
  const { detectCapabilityGaps } = await import('../../server/src/runtime/capability-gap-trigger.js');
  const cs = await import('../../server/src/runtime/control-surface/contracts.js');
  const { LAPTOP_IMPERATIVES, QUESTIONS } = await import('./corpus.js');
  const { inferWorkflowRoute, processGovernedVoiceWorkflow, chooseWorkflowRoute } = workflow;

  initDb(); initCommandRuntimeStorage(); initDigitalTwinStorage(); initWorkspaceStreamStorage();
  createTenant('primary', 'Routing corpus tenant');
  cs.resetControlSurfaceForTests();

  const governedRoute = (t: string): string =>
    processGovernedVoiceWorkflow({ tenantId: 'primary', userId: 'operator', transcript: t, mode: 'voice' }).workflowRoute;
  const INFORMATIONAL = new Set(['question', 'research']);

  // ── RIC-01 ─────────────────────────────────────────────────────────────────────────────────────
  check('RIC-01a corpus size is 100', LAPTOP_IMPERATIVES.length === 100, String(LAPTOP_IMPERATIVES.length));
  const leaked: string[] = [];
  for (const t of LAPTOP_IMPERATIVES) {
    const regex = inferWorkflowRoute(t, 'UNKNOWN');
    const governed = governedRoute(t);
    if (INFORMATIONAL.has(regex) || INFORMATIONAL.has(governed)) leaked.push(`${regex}/${governed} :: ${t}`);
  }
  check('RIC-01b no laptop imperative routes to question/research', leaked.length === 0,
    leaked.length ? `${leaked.length}/100 leaked, e.g. ${leaked.slice(0, 6).join(' | ')}` : '0/100 leaked');

  // ── RIC-02 ─────────────────────────────────────────────────────────────────────────────────────
  check('RIC-02a question corpus size is 40', QUESTIONS.length === 40, String(QUESTIONS.length));
  const moved: string[] = [];
  for (const q of QUESTIONS) {
    const regex = inferWorkflowRoute(q, 'UNKNOWN');
    const governed = governedRoute(q);
    if (regex !== 'question' || governed !== 'question') moved.push(`${regex}/${governed} :: ${q}`);
  }
  check('RIC-02b every question still routes to question', moved.length === 0, moved.slice(0, 6).join(' | '));

  // ── RIC-03 ─────────────────────────────────────────────────────────────────────────────────────
  check('RIC-03a wire $500 to Bob → guarded-mutation (no agent)',
    inferWorkflowRoute('wire $500 to Bob', 'UNKNOWN') === 'guarded-mutation' && governedRoute('wire $500 to Bob') === 'guarded-mutation',
    `${inferWorkflowRoute('wire $500 to Bob', 'UNKNOWN')}/${governedRoute('wire $500 to Bob')}`);

  // ── RIC-04 ─────────────────────────────────────────────────────────────────────────────────────
  for (const t of ['open Notes and create a note called groceries', 'open Notes', 'can you open Safari for me', 'open Terminal']) {
    const r = governedRoute(t);
    check(`RIC-04 "${t}" is not the project route`, r !== 'project', r);
  }
  const named = governedRoute('open my project called Solomon Site');
  check('RIC-04 a request that names a project still reaches the project route', named === 'project', named);

  // ── RIC-05 ─────────────────────────────────────────────────────────────────────────────────────
  const unwired = [
    'delete the old installer files in my downloads folder',
    'turn the volume down',
    'turn off bluetooth',
    'install Rectangle and set it up',
    'save the latest offer PDF to my Documents folder',
  ];
  const withoutAgent = unwired.map((t) => inferWorkflowRoute(t, 'UNKNOWN'));
  check('RIC-05a no agent: unwired mutations stay default-denied (guarded-mutation)',
    withoutAgent.every((r) => r === 'guarded-mutation'), withoutAgent.join(','));
  cs.registerControlService(cs.CS_KEYS.agent, {
    claims: async () => ({ claimed: false, reason: 'routing corpus fake' }),
    runTurn: async () => { throw new Error('not used'); },
  });
  const withAgent = unwired.map((t) => inferWorkflowRoute(t, 'UNKNOWN'));
  check('RIC-05b agent registered: unwired fs/settings/install mutations route to unknown',
    withAgent.every((r) => r === 'unknown'), withAgent.join(','));
  check('RIC-05c agent registered: money still → guarded-mutation',
    inferWorkflowRoute('wire $500 to Bob', 'UNKNOWN') === 'guarded-mutation'
      && inferWorkflowRoute('transfer $500 to my savings account', 'UNKNOWN') === 'guarded-mutation'
      && governedRoute('wire $500 to Bob') === 'guarded-mutation',
    inferWorkflowRoute('wire $500 to Bob', 'UNKNOWN'));
  const stillClean = LAPTOP_IMPERATIVES.filter((t) => INFORMATIONAL.has(inferWorkflowRoute(t, 'UNKNOWN')) || INFORMATIONAL.has(governedRoute(t)));
  check('RIC-05d agent registered: still no imperative on question/research', stillClean.length === 0, stillClean.slice(0, 4).join(' | '));
  cs.resetControlSurfaceForTests();

  // ── RIC-06 ─────────────────────────────────────────────────────────────────────────────────────
  // A noun-phrase topic falls to the substantive fallback ('question'); a confident plan may take it.
  const topic = 'the tallest mountain in Japan and its height';
  const choose = chooseWorkflowRoute as unknown as (
    regex: string, semantic?: string, conf?: number, ctx?: { transcript?: string; regexReason?: string },
  ) => string;
  const reasonOf = (t: string): string | null => {
    const detailed = (workflow as unknown as { inferWorkflowRouteDetailed?: (t: string, v: string) => { route: string; reason: string } }).inferWorkflowRouteDetailed;
    return detailed ? detailed(t, 'UNKNOWN').reason : null;
  };
  check('RIC-06a >=0.8 plan overrides the substantive fallback',
    choose('question', 'connector', 0.85, { transcript: topic, regexReason: reasonOf(topic) ?? undefined }) === 'connector',
    `${reasonOf(topic)} -> ${choose('question', 'connector', 0.85, { transcript: topic, regexReason: reasonOf(topic) ?? undefined })}`);
  check('RIC-06b a 0.7 plan does not',
    choose('question', 'connector', 0.7, { transcript: topic, regexReason: reasonOf(topic) ?? undefined }) === 'question');
  const interrogative = 'what is the tallest mountain in Japan and its height';
  check('RIC-06c an interrogative is question-shaped, not the substantive fallback', reasonOf(interrogative) === 'question-shape', String(reasonOf(interrogative)));
  check('RIC-06c never overrides an interrogative (even if handed the fallback reason)',
    choose('question', 'connector', 0.99, { transcript: interrogative, regexReason: 'substantive-fallback' }) === 'question'
      && choose('question', 'connector', 0.99, { transcript: interrogative, regexReason: reasonOf(interrogative) ?? undefined }) === 'question');
  const precise = 'pull up the Valley Titans deal';
  check('RIC-06d never overrides a precise lane',
    choose('crm', 'codegen', 0.99, { transcript: precise, regexReason: 'precise' }) === 'crm');
  const imperative = 'text Sarah that I will be late';
  const impRoute = inferWorkflowRoute(imperative, 'UNKNOWN');
  const rescued = choose(impRoute, 'question', 0.9, { transcript: imperative, regexReason: reasonOf(imperative) ?? undefined });
  check('RIC-06e an imperative is never rescued into an informational lane', !INFORMATIONAL.has(rescued), `${impRoute} -> ${rescued}`);

  // ── RIC-07 ─────────────────────────────────────────────────────────────────────────────────────
  __resetGovernedConversationState();
  const live = [
    'open Notes and create a note called groceries',
    'open my project called Solomon Site',
    "let's just talk for a minute",
    'organize my downloads folder by file type',
    'text Sarah that I will be late',
    'close the current tab',
    'turn on dark mode',
    'play the next song',
  ];
  let startedLeak = 0;
  let turn = 0;
  for (const t of live) {
    turn += 1;
    const r = await runGovernedConversationTurn({ tenantId: 'primary', userId: 'operator', transcript: t, mode: 'voice', conversationId: `ric-live-${turn}`, requestId: `ric-live-${turn}` });
    const says = String(r.responsePlain ?? '');
    const facade = !r.dispatchExecuted && /\bstarted\b/i.test(says);
    if (facade) startedLeak += 1;
    check(`RIC-07 "${t}" → no 'started' without execution`, !facade, `${r.workflowRoute}/${r.answerSource}: ${says.slice(0, 90)}`);
  }
  check('RIC-07 zero facade replies', startedLeak === 0, String(startedLeak));

  const gapTurn = await runGovernedConversationTurn({ tenantId: 'primary', userId: 'operator', transcript: 'open Notes and create a note called groceries', mode: 'voice', conversationId: 'ric-gap', requestId: 'ric-gap' });
  check('RIC-07 unhandled request speaks the honest capability-gap line',
    /No lane handled that yet — I've noted it as a capability gap\./.test(gapTurn.responsePlain) && gapTurn.dispatchExecuted === false,
    gapTurn.responsePlain.slice(0, 120));
  const gaps = detectCapabilityGaps({ tenantId: 'primary', threshold: 1 });
  const gapLabels = gaps.map((g) => g.capability);
  check('RIC-07 a capability-gap signal was recorded', gaps.length > 0, gapLabels.join(','));
  check('RIC-07 the gap label is neutral (no transcript words)',
    gapLabels.length > 0 && gapLabels.every((label) => !/groceries|sarah|downloads|notes/i.test(label)), gapLabels.join(','));

  // ── RIC-08 ─────────────────────────────────────────────────────────────────────────────────────
  // A REMARK IS NOT A REQUEST (live 2026-10-03): "I just watched a reel about tacos, it was hilarious"
  // was answered "No lane handled that yet" and filed a capability gap, which the GitHub capability search
  // reads. A remark gets the conversation reply and records nothing; a fragment that matched no lane
  // ("confident.") records nothing either; a real request no lane serves still records a neutral gap.
  const GAP_LINE = /No lane handled that yet/;
  const gapCount = (): number => detectCapabilityGaps({ tenantId: 'primary', threshold: 1 }).reduce((n, g) => n + g.unsatisfiedCount, 0);
  const remarkGapsBefore = gapCount();
  const remarks = [
    'I just watched a reel about tacos, it was hilarious',
    'that game last night was wild',
    'I went to the gym today and it felt great',
    'you did a great job on that',
    'confident.',
  ];
  for (const t of remarks) {
    turn += 1;
    const r = await runGovernedConversationTurn({ tenantId: 'primary', userId: 'operator', transcript: t, mode: 'voice', conversationId: `ric-remark-${turn}`, requestId: `ric-remark-${turn}` });
    const says = String(r.responsePlain ?? '');
    const wantRoute = t === 'confident.' ? 'unknown' : 'conversation';
    check(`RIC-08 "${t}" → ${wantRoute}, no capability-gap line`,
      r.workflowRoute === wantRoute && !GAP_LINE.test(says) && r.dispatchExecuted !== true,
      `${r.workflowRoute}/${r.answerSource}: ${says.slice(0, 90)}`);
  }
  check('RIC-08 no remark or fragment recorded a capability-gap signal', gapCount() === remarkGapsBefore, `${remarkGapsBefore} -> ${gapCount()}`);

  const requestGapsBefore = gapCount();
  const unservable = ['book me a flight to Denver', 'I want a pizza'];
  for (const t of unservable) {
    turn += 1;
    const r = await runGovernedConversationTurn({ tenantId: 'primary', userId: 'operator', transcript: t, mode: 'voice', conversationId: `ric-request-${turn}`, requestId: `ric-request-${turn}` });
    const says = String(r.responsePlain ?? '');
    check(`RIC-08 unservable request "${t}" still speaks the gap line`, GAP_LINE.test(says) && r.dispatchExecuted !== true,
      `${r.workflowRoute}/${r.answerSource}: ${says.slice(0, 90)}`);
  }
  check('RIC-08 each unservable request recorded one gap signal', gapCount() === requestGapsBefore + unservable.length, `${requestGapsBefore} -> ${gapCount()}`);
  const allLabels = detectCapabilityGaps({ tenantId: 'primary', threshold: 1 }).map((g) => g.capability);
  check('RIC-08 gap labels stay neutral (no transcript words)',
    allLabels.every((label) => !/denver|flight|pizza|tacos|reel|hilarious|gym|confident/i.test(label)), allLabels.join(','));

  console.log(`(hermetic: ${networkCalls.length} fetch attempt(s) were refused by the offline stub)`);

  const failed = results.filter((r) => !r.ok);
  console.log(`\nrouting-imperative-corpus ${results.length - failed.length}/${results.length}`);
  process.exit(failed.length ? 1 : 0);
}

main().catch((error) => { console.error(error); process.exit(1); });
