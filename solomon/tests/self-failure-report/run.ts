#!/usr/bin/env tsx
/**
 * SELF-FAILURE REPORT — questions about Solomon's own failures are answered from its own records
 *
 * Live 2026-10-07T00:02Z (voice): "Solomon, please give a breakdown of your most recent failures to Claude."
 * went to WEB RESEARCH and answered "Searched and found 5 candidate page(s) (5 discarded as being about other
 * subjects)". Records before tools: the turn ledger, the voice-turn ledger, the background-task registry,
 * runtime traces and the self-assessment already hold the answer.
 *
 * Proves:
 *   A. self failure / status / limits questions route to 'introspection'; the same words about someone else,
 *      the operator's own mistakes, a create command about failures, a message relayed to someone ("text Yordi:
 *      sorry about your issues") or a CRM read ("what did you miss in my pipeline") do not;
 *   B. the turn classifier on the real recorded answers (owner gate, ungrounded, research timeout, no lane,
 *      capability gap, lane error) — a good answer, or one QUOTING a failure in the world, is not a failure;
 *   C. the voice ledger: a turn that failed after a command was heard counts; a bare wake (room noise) and a
 *      completed turn do not;
 *   D. the report: counts by kind, newest first, the open issues from the self-assessment, a past question
 *      about Solomon is not itself counted, an unreadable record is said (never read as "no failures") through
 *      the REAL readers too, while a ledger not created yet is simply empty,
 *      and an unverified voice hears counts/kinds/times only — never what was asked or answered;
 *   E. end to end through runGovernedConversationTurn (unverified voice, the live utterance): the
 *      introspection route answers it from the seeded ledgers, no web search, local evidence boxes.
 * Hermetic: temp data dir, fixture voice ledger, network closed, Ollama on a closed port.
 * Run: node --experimental-sqlite ./server/node_modules/tsx/dist/cli.mjs tests/self-failure-report/run.ts
 */
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = mkdtempSync(join(tmpdir(), 'solomon-self-failures-'));
const voiceLedgerPath = join(root, 'voice-turns.jsonl');
Object.assign(process.env, {
  NODE_ENV: 'test', SOLOMON_RUNTIME_ROOT: root, SOLOMON_DATA_DIR: join(root, 'data'), SOLOMON_ENV_PATH: join(root, 'no-env'),
  SOLOMON_SECURE_ROOT: join(root, 'secure'), SOLOMON_MODE: 'local', SOLOMON_INTERNET_ACCESS: '0', SOLOMON_OLLAMA_ENDPOINT: 'http://127.0.0.1:9',
  SOLOMON_NIM_ENABLED: '0', SOLOMON_VOICE_TURNS_PATH: voiceLedgerPath, SOLOMON_DESKTOP_USER_DATA: root,
});
delete process.env.RONIN_CRM_MCP_TOKEN;
const fetchCalls: string[] = [];
globalThis.fetch = (async (url: unknown) => { fetchCalls.push(String(url)); throw new Error(`network is closed in this suite: ${String(url)}`); }) as typeof fetch;

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, detail = ''): void {
  console.log(`  ${ok ? 'PASS' : 'FAIL'} ${name}${detail && !ok ? ` — ${detail}` : ''}`);
  if (ok) passed += 1; else failed += 1;
}

const LIVE = 'Solomon, please give a breakdown of your most recent failures to Claude.';
const OWNER_LINE = "I can only do that for my owner's verified voice. Type it, or enroll your voice in Settings.";
const UNGROUNDED = "I couldn't ground that with a live source yet — Searched and found 5 candidate page(s) (5 discarded as being about other subjects), but nothing in them addressed the question.";
const TIMEOUT = 'Live research did not settle quickly enough, so I stopped making you wait. I can continue it as a deeper research task.';
const NO_LANE = "I didn't catch a CRM action in that. In Ronin Inc CRM (ronininc.org) I can handle your revenue brief and next steps.";
const GAP = "General Manufacturing: I can't fabricate that yet — The CAD kernel (build123d/cadquery/OpenCASCADE) is not installed.";
const LANE_ERROR = 'I could not put the brief together just now, so I would rather say nothing than guess.';
const GOOD = "In Phoenix, United States, it's 98°F and clear, feeling like 100°.";

async function main(): Promise<void> {
  const w = await import('../../server/src/runtime/governed-voice-workflow.js');
  const r = await import('../../server/src/runtime/self-failure-report.js');

  console.log('A. routing: self questions go to the self lane, never the web');
  for (const u of [
    LIVE, 'what have you gotten wrong today', 'where did you fail this week', 'show me your error log',
    'what went wrong with you earlier', 'how many times have you failed today', 'what are your most recent errors',
    "what can't you do", 'what are your limitations', "what's your status", 'how is your health',
  ]) check(`"${u}" → introspection`, w.inferWorkflowRoute(u, 'UNKNOWN') === 'introspection', w.inferWorkflowRoute(u, 'UNKNOWN'));
  for (const u of LIVE_FAILURE_ONLY) check(`"${u}" is a failure-history ask`, w.isSelfFailureHistoryRequest(u));
  for (const u of [
    'research the biggest failures of the Apollo program', 'what went wrong with the Boeing 737 MAX', 'what are my biggest mistakes in sales',
    'make a video about your failures', "what's your status on the poster", 'tell me what happened in the news cycle this week',
    'what are your thoughts on the problems with my pricing',
    // Relayed words: the "your" is the recipient's. And a qualifier that is not one of Solomon's parts.
    "text Yordi: sorry about your website issues, we're fixing them today", 'Solomon, text Yordi: sorry about your issues',
    'email the client that we resolved your payment problems', 'remind me to call Hector about your billing issues',
    'tell Maria we fixed your errors', 'pull up the Valley Titans deal and tell me about your client issues',
  ]) {
    const route = w.inferWorkflowRoute(u, 'UNKNOWN');
    check(`near-miss "${u}" is not a failure-history ask`, !w.isSelfFailureHistoryRequest(u), route);
  }
  for (const u of ['send me your error log', 'tell me about your mistakes', 'what are your voice errors', 'what are your biggest problems']) {
    check(`self ask with a self qualifier or "me" "${u}" → introspection`, w.inferWorkflowRoute(u, 'UNKNOWN') === 'introspection', w.inferWorkflowRoute(u, 'UNKNOWN'));
  }
  check('"set your status to away" is not a self-status ask', w.inferWorkflowRoute('set your status to away', 'UNKNOWN') !== 'introspection', w.inferWorkflowRoute('set your status to away', 'UNKNOWN'));
  for (const u of ["email the client that we resolved your payment problems", "text Yordi: sorry about your website issues, we're fixing them today", 'pull up the Valley Titans deal and tell me about your client issues']) {
    check(`relayed / own-record ask keeps its lane: "${u.slice(0, 50)}"`, w.inferWorkflowRoute(u, 'UNKNOWN') !== 'introspection', w.inferWorkflowRoute(u, 'UNKNOWN'));
  }
  check('a relayed complaint is not a self-fault report', !w.isSelfFaultReport('text Yordi: your system is terrible'));
  for (const u of ['what did you miss in my pipeline', 'what did you get wrong on my leads']) {
    check(`a CRM read the own-record matchers claim keeps the CRM lane: "${u}"`, w.inferWorkflowRoute(u, 'UNKNOWN') === 'crm', w.inferWorkflowRoute(u, 'UNKNOWN'));
  }
  check('a third-party failure question is not routed to the self lane', w.inferWorkflowRoute('research the biggest failures of the Apollo program', 'UNKNOWN') !== 'introspection');
  // Live 2026-10-07T00:15Z: this went to web research and timed out.
  const VOICE_COMPLAINT = 'Let me check. Solomon, how come your voice sucks on this device when taking in my commands, but everyone else seems to be able to use all of their engines at will whenever they want?';
  for (const u of [VOICE_COMPLAINT, 'your hearing is garbage today', 'why is your voice so slow', 'your research really sucks']) {
    check(`plain-spoken complaint "${u.slice(0, 60)}" → the self-diagnosis lane`, w.isSelfFaultReport(u) && w.inferWorkflowRoute(u, 'UNKNOWN') === 'introspection', w.inferWorkflowRoute(u, 'UNKNOWN'));
  }
  for (const u of ['I love your voice', 'their voice sucks on that podcast', 'make a song about how your voice sucks', 'my microphone sucks, recommend a better one']) {
    check(`not a self complaint: "${u}"`, !w.isSelfFaultReport(u), w.inferWorkflowRoute(u, 'UNKNOWN'));
  }

  console.log('B. the turn classifier, on recorded answers');
  const cls = (text: string, flags: string[] = []) => r.classifyTurnFailure({ solomonResponse: text, governanceFlags: flags });
  check('owner-voice refusal (flag)', cls('anything', ['UNVERIFIED_VOICE_OWNER_REQUIRED']) === 'owner-gate');
  check('owner-voice refusal (line)', cls(OWNER_LINE) === 'owner-gate');
  check('ungrounded answer', cls(UNGROUNDED) === 'ungrounded');
  check('research timeout', cls(TIMEOUT) === 'research-timeout');
  check('no lane for the request', cls(NO_LANE) === 'not-understood');
  check('capability gap', cls(GAP) === 'capability-gap');
  check('lane error', cls(LANE_ERROR) === 'lane-error');
  check('a good answer is not a failure', cls(GOOD) === null);
  for (const quoted of [
    'Recent reporting I read: investigators still do not know what went wrong on the flight.',
    'Recent reporting I read: ceasefire talks timed out overnight and rescuers could not reach the village.',
    'The Senate vote failed: 48 to 52, and the session ran out of time before a second vote.',
  ]) check(`an answer QUOTING a failure in the world is not Solomon's failure: "${quoted.slice(0, 50)}"`, cls(quoted) === null, String(cls(quoted)));

  console.log('C. the voice ledger');
  const sinceMs = Date.parse('2026-10-06T00:00:00Z');
  const line = (o: Record<string, unknown>) => JSON.stringify({ turn: 1, durationMs: 1000, ...o });
  const ledger = [
    line({ startedAt: '2026-10-06T23:34:36.491Z', startedAtMs: Date.parse('2026-10-06T23:34:36.491Z'), outcome: 'aborted', stalledAt: 'SUBMITTING_GOVERNED_TURN', reason: 'governed_turn_failed_stay_armed', transcriptChars: 55 }),
    line({ startedAt: '2026-10-06T23:30:00.000Z', startedAtMs: Date.parse('2026-10-06T23:30:00.000Z'), outcome: 'aborted', stalledAt: 'CAPTURING_COMMAND', reason: 'no_speech', transcriptChars: 0 }),
    line({ startedAt: '2026-10-06T23:35:10.764Z', startedAtMs: Date.parse('2026-10-06T23:35:10.764Z'), outcome: 'completed', reason: 'narration_complete', transcriptChars: 59 }),
    line({ startedAt: '2026-10-06T22:00:00.000Z', startedAtMs: Date.parse('2026-10-06T22:00:00.000Z'), outcome: 'stalled', stalledAt: 'TRANSCRIBING', reason: 'stt_timeout', transcriptChars: 0 }),
    line({ startedAt: '2026-10-01T10:00:00.000Z', startedAtMs: Date.parse('2026-10-01T10:00:00.000Z'), outcome: 'failed', reason: 'old', transcriptChars: 10 }),
    '{"torn',
  ].join('\n');
  const vf = r.voiceTurnFailures(ledger, sinceMs);
  check('a turn that failed after the command was heard counts', vf.some((v) => v.reason === 'governed_turn_failed_stay_armed'));
  check('a stalled turn counts', vf.some((v) => v.outcome === 'stalled'));
  check('a bare wake (room noise) and a completed turn do not count; old turns are outside the window', vf.length === 2, JSON.stringify(vf));

  console.log('D. the report');
  const now = Date.parse('2026-10-07T00:02:31Z');
  const turns = [
    { turnId: 't6', timestamp: '2026-10-07T00:01:00Z', mode: 'text', userText: "what's broken with your systems", solomonResponse: 'I could not complete my self-assessment just now.', governanceFlagsJson: '[]' },
    { turnId: 't5', timestamp: '2026-10-06T23:35:46Z', mode: 'voice', userText: 'Solomon, can you read those sources to me?', solomonResponse: OWNER_LINE, governanceFlagsJson: '["UNVERIFIED_VOICE_OWNER_REQUIRED"]' },
    { turnId: 't4', timestamp: '2026-10-06T23:34:46Z', mode: 'voice', userText: 'what is the status of my bot in my CRM', solomonResponse: OWNER_LINE, governanceFlagsJson: '["UNVERIFIED_VOICE_OWNER_REQUIRED"]' },
    { turnId: 't3', timestamp: '2026-10-06T21:17:59Z', mode: 'text', userText: 'who is the current CEO of Intel', solomonResponse: UNGROUNDED, governanceFlagsJson: '[]' },
    { turnId: 't2', timestamp: '2026-10-06T21:17:35Z', mode: 'text', userText: "what's the weather in Phoenix", solomonResponse: GOOD, governanceFlagsJson: '[]' },
    { turnId: 't1', timestamp: '2026-10-06T21:17:34Z', mode: 'text', userText: "what's the latest news on the Phoenix Suns", solomonResponse: TIMEOUT, governanceFlagsJson: '[]' },
  ];
  const tasks = [
    { id: 'task_a', tenantId: 'primary', conversationId: 'c', kind: 'create', title: 'poster for Sweet Spot bakery', route: 'create', transcript: 'x', status: 'failed', phase: null, startedAt: '2026-10-06T19:31:55Z', updatedAt: '2026-10-06T19:33:00Z', finishedAt: '2026-10-06T19:33:00Z', result: null, error: 'render timed out', readyLine: null },
    { id: 'task_b', tenantId: 'primary', conversationId: 'c', kind: 'codegen', title: 'site', route: 'codegen', transcript: 'x', status: 'done', phase: null, startedAt: '2026-10-06T19:00:00Z', updatedAt: '2026-10-06T19:05:00Z', finishedAt: '2026-10-06T19:05:00Z', result: null, error: null, readyLine: null },
  ];
  const assessment = async () => ({ posture: 'DEGRADED' as const, weaknesses: [
    { id: 'permissions:screen', label: 'screen permission', weakness: 'The screen permission is "denied", not granted.', severity: 'WARN' as const, layer: 'permissions', status: 'denied', evidence: '' },
    { id: 'info:x', label: 'optional', weakness: 'optional add-on', severity: 'INFO' as const, layer: 'capabilities', status: 'x', evidence: '' },
  ] as never });
  const deps = {
    now: () => now, timeZone: 'America/Phoenix',
    turns: () => turns, voiceLedger: () => ledger, backgroundTasks: () => tasks as never, traces: () => [],
    assessment, isSelfQuestion: (t: string) => w.inferWorkflowRoute(t, 'UNKNOWN') === 'introspection',
  };
  const owner = await r.buildSelfFailureReport({ tenantId: 'primary', transcript: LIVE, includePrivate: true, deps });
  check('counts by kind', owner.counts['owner-gate'] === 2 && owner.counts.ungrounded === 1 && owner.counts['research-timeout'] === 1 && owner.counts['voice-turn'] === 2 && owner.counts['background-task'] === 1, JSON.stringify(owner.counts));
  check('the fixture self question really is one (its answer would read as a lane error)', w.inferWorkflowRoute(turns[0]!.userText, 'UNKNOWN') === 'introspection' && r.classifyTurnFailure({ solomonResponse: turns[0]!.solomonResponse, governanceFlags: [] }) === 'lane-error');
  check('a past question about Solomon is not itself counted', !owner.failures.some((f) => f.ref === 'failure:turn:t6') && owner.turnsConsidered === 5, String(owner.turnsConsidered));
  check('a good answer is not counted', !owner.failures.some((f) => f.ref === 'failure:turn:t2'));
  check('newest first', owner.failures[0]!.ref === 'failure:turn:t5', owner.failures[0]!.ref);
  check('the breakdown is spoken with the window and the total', /^In the last 24 hours I logged 7 failures/.test(owner.spoken), owner.spoken);
  check('the owner hears what was asked on the most recent failures', /read those sources to me/.test(owner.spoken), owner.spoken);
  check('the owner-gate refusals are explained (enroll the voice)', /enrolling your voice/.test(owner.spoken));
  check('the open issues come from the self-assessment (INFO excluded)', owner.openIssues.length === 1 && /posture is DEGRADED with 1 open issue/.test(owner.spoken), owner.spoken);
  check('evidence boxes are local records, never web', owner.sources.length > 0 && owner.sources.every((s) => s.origin === 'local' && s.url === '' && s.proofId.startsWith('failure:')));
  check('the owner\'s boxes carry what was asked and answered', owner.sources.some((s) => /Asked: "Solomon, can you read those sources to me\?"/.test(s.relevantPassage)));

  const stranger = await r.buildSelfFailureReport({ tenantId: 'primary', transcript: LIVE, includePrivate: false, deps });
  const strangerText = `${stranger.spoken} ${JSON.stringify(stranger.sources)} ${JSON.stringify(stranger.failures)}`;
  check('an unverified voice gets the same counts', JSON.stringify(stranger.counts) === JSON.stringify(owner.counts));
  check('an unverified voice never hears what was asked or answered', !/read those sources|CEO of Intel|status of my bot|Sweet Spot|Phoenix Suns|Asked:|Answered:/.test(strangerText), strangerText.slice(0, 400));
  check('an unverified voice never sees a failed task\'s error text (it can name the task)', !/render timed out/.test(strangerText) && owner.failures.some((f) => /render timed out/.test(f.what)), strangerText.slice(0, 400));
  check('an unverified voice is told how to hear the details', /Type the question, or enroll your voice/.test(stranger.spoken));

  const week = await r.buildSelfFailureReport({ tenantId: 'primary', transcript: 'what have you gotten wrong this week', includePrivate: true, deps: { ...deps, turns: () => [], voiceLedger: () => '', backgroundTasks: () => [], assessment: async () => null } });
  check('"this week" widens the window', week.windowHours === 168 && /the last 7 days/.test(week.spoken), week.spoken);
  check('no failures is said plainly', /no failed turns/.test(week.spoken));
  check('an unreadable self-assessment is said, not hidden', week.unread.includes('self-assessment') && /could not read self-assessment/.test(week.spoken), week.spoken);
  const broken = await r.buildSelfFailureReport({ tenantId: 'primary', transcript: LIVE, includePrivate: true, deps: { ...deps, turns: () => { throw new Error('db locked'); } } });
  check('an unreadable turn ledger is said, never read as "no failures"', broken.unread.includes('conversation_turns') && /could not read conversation_turns/.test(broken.spoken), broken.spoken);
  // The REAL readers (not an injected throw): only a ledger that does not exist yet is "no records".
  const realTurns = await r.buildSelfFailureReport({ tenantId: 'primary', transcript: LIVE, includePrivate: true, deps: { ...deps, turns: undefined } });
  check('the real turn reader: a database that cannot be read is said, never read as "no failures"', realTurns.unread.includes('conversation_turns'), JSON.stringify(realTurns.unread));
  const dirLedger = await r.buildSelfFailureReport({ tenantId: 'primary', transcript: LIVE, includePrivate: true, env: { ...process.env, SOLOMON_VOICE_TURNS_PATH: root }, deps: { ...deps, voiceLedger: undefined } });
  check('the real voice-ledger reader: an unreadable ledger is said, never read as "no failures"', dirLedger.unread.includes('voice-turns.jsonl'), JSON.stringify(dirLedger.unread));
  const noLedger = await r.buildSelfFailureReport({ tenantId: 'primary', transcript: LIVE, includePrivate: true, env: { ...process.env, SOLOMON_VOICE_TURNS_PATH: join(root, 'absent.jsonl') }, deps: { ...deps, voiceLedger: undefined } });
  check('the real voice-ledger reader: an absent ledger is no voice turns yet, not unread', !noLedger.unread.includes('voice-turns.jsonl') && !noLedger.failures.some((f) => f.kind === 'voice-turn'), JSON.stringify(noLedger.unread));

  console.log('E. end to end: the live utterance is answered from the records');
  const [{ initDb }, { createTenant }, { initCommandRuntimeStorage }, { initDigitalTwinStorage }, { initWorkspaceStreamStorage }] = await Promise.all([
    import('../../server/src/storage/db.js'),
    import('../../server/src/storage/tenants.js'),
    import('../../server/src/storage/evidence-runtime.js'),
    import('../../server/src/digital_twin/digital-twin-runtime.js'),
    import('../../server/src/live_workspace/workspace-stream.js'),
  ]);
  initDb(); initCommandRuntimeStorage(); initDigitalTwinStorage(); initWorkspaceStreamStorage();
  try { createTenant('primary', 'Self failure report tenant'); } catch { /* exists */ }
  const { logGovernedConversationTurn } = await import('../../server/src/storage/conversation-governance.js');
  const base = { tenantId: 'primary', userId: 'owner', internetUsed: false, uploadedContextUsed: false, memoryUsed: false, confidence: 0.35, sourceProofIds: [], changeMindClause: '' };
  logGovernedConversationTurn({ ...base, mode: 'voice', userText: 'Solomon, can you read those sources to me?', solomonResponse: OWNER_LINE, governanceFlags: ['UNVERIFIED_VOICE_OWNER_REQUIRED'] });
  logGovernedConversationTurn({ ...base, mode: 'text', userText: 'who is the current CEO of Intel', solomonResponse: UNGROUNDED, governanceFlags: [] });
  logGovernedConversationTurn({ ...base, mode: 'text', userText: "what's the weather in Phoenix", solomonResponse: GOOD, governanceFlags: [] });
  const nowIso = new Date().toISOString();
  writeFileSync(voiceLedgerPath, `${JSON.stringify({ turn: 1, startedAt: nowIso, startedAtMs: Date.now(), outcome: 'aborted', stalledAt: 'SUBMITTING_GOVERNED_TURN', reason: 'governed_turn_failed_stay_armed', transcriptChars: 55 })}\n`);
  const svc = await import('../../server/src/runtime/governed-conversation-service.js');
  const { runWithTurnPrincipal, nonePrincipal } = await import('../../server/src/runtime/control-surface/contracts.js');
  const strangerPrincipal = { ...nonePrincipal('primary', 'owner', 'owner_mismatch', true), kind: 'unverified_voice' as const };
  const before = fetchCalls.length;
  const turn = await runWithTurnPrincipal(strangerPrincipal, () => svc.runGovernedConversationTurn({ tenantId: 'primary', userId: 'owner', mode: 'voice', conversationId: 'sfr-e2e', requestId: 'sfr-1', transcript: LIVE } as never));
  check('E1 routed to the self lane', turn.workflowRoute === 'introspection', turn.workflowRoute);
  check('E2 answered by the failure report, not web research', turn.answerFramework === 'self-failure-report' && turn.answerInternetUsed === false, `${turn.answerFramework} | ${turn.responsePlain}`);
  check('E3 no web request was attempted for it', fetchCalls.slice(before).every((u) => !/news\.google|bing\.com|duckduckgo|wikipedia|searx|marginalia|mojeek/.test(u)), JSON.stringify(fetchCalls.slice(before)));
  check('E4 it counts the seeded failures from the ledgers', /logged 3 failures/.test(turn.responsePlain) && /refused at the owner-voice gate/.test(turn.responsePlain) && /couldn't ground/.test(turn.responsePlain) && /voice turn that failed after I heard it/.test(turn.responsePlain), turn.responsePlain);
  check('E5 the unverified voice hears no seeded utterance', !/CEO of Intel|read those sources|weather in Phoenix/.test(turn.responsePlain), turn.responsePlain);
  check('E6 not refused at the owner gate (a public self question)', !/only do that for my owner/.test(turn.responsePlain));
  check('E8 a ledger table not created yet (runtime traces) is no records, not an unreadable record', !/could not read/.test(turn.responsePlain), turn.responsePlain);
  check('E7 its evidence boxes are local failure records', (turn.answerEvidenceSources ?? []).length >= 3 && (turn.answerEvidenceSources ?? []).every((s) => String(s.proofId).startsWith('failure:')), JSON.stringify((turn.answerEvidenceSources ?? []).map((s) => s.proofId)));

  console.log(`\nSELF FAILURE REPORT: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exitCode = 1;
  setTimeout(() => process.exit(process.exitCode ?? 0), 50).unref();
}

const LIVE_FAILURE_ONLY = [LIVE, 'what have you gotten wrong today', 'show me your error log', 'how many times have you failed today'];

main().catch((error) => { console.error(error); process.exitCode = 1; process.exit(1); });
