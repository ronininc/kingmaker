// ANSWER FAST, DELIVER LATER — heavy lanes (codegen / decision / create) acknowledge within ~3 s and finish
// in the background; the result is delivered on the turn feed and the task registry, and "how's that
// coming" answers from the registry (no model) and shifts the board to the task view.
//
// In-process against an isolated runtime root (never the operator's running backend). The local model
// endpoint is pointed at a closed port so the semantic planner degrades to the deterministic router
// instantly and nothing here loads a model on the operator's 8 GB box.
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.NODE_ENV = 'test';
const RT = mkdtempSync(join(tmpdir(), 'background-tasks-'));
process.env.SOLOMON_RUNTIME_ROOT = RT;
process.env.SOLOMON_DATA_DIR = join(RT, 'data');
process.env.SOLOMON_ENV_PATH = join(RT, '.env');
process.env.SOLOMON_SECURE_ROOT = join(RT, 'secure');
process.env.SOLOMON_OLLAMA_ENDPOINT = 'http://127.0.0.1:9';

let pass = 0;
const ok = (name: string, cond: unknown, detail = '') => { assert.ok(cond, `${name} ${detail}`); pass += 1; console.log(`  PASS ${name}`); };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(cond: () => boolean, ms = 10_000): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (cond()) return true; await sleep(25); }
  return cond();
}

async function main(): Promise<void> {
  const reg = await import('../../server/src/runtime/background-task-registry.js');
  const lane = await import('../../server/src/runtime/heavy-lane-async.js');
  const status = await import('../../server/src/runtime/background-task-status.js');
  const feed = await import('../../server/src/runtime/turn-feed.js');
  const contract = await import('../../server/src/intelligence/answer-contract.js');

  // ── 1. REGISTRY LIFECYCLE ─────────────────────────────────────────────────────────────────────────
  reg.__resetBackgroundTasksForTests();
  const seen: string[] = [];
  const off = reg.onBackgroundTaskChange((t) => seen.push(`${t.id}:${t.status}`));
  const t1 = reg.createBackgroundTask({ tenantId: 'ta', conversationId: 'c1', kind: 'create', route: 'create', transcript: 'Make a poster for a bakery called Sweet Spot' });
  ok('BT-01 a new task is queued, tenant+conversation scoped, titled from the request',
    t1.status === 'queued' && t1.tenantId === 'ta' && t1.conversationId === 'c1' && /poster for a bakery called Sweet Spot/i.test(t1.title), t1.title);
  reg.markBackgroundTaskRunning(t1.id, 'Designing');
  reg.setBackgroundTaskPhase(t1.id, 'Laying out the type');
  ok('BT-02 running with a phase', reg.getBackgroundTask(t1.id)?.status === 'running' && reg.getBackgroundTask(t1.id)?.phase === 'Laying out the type');
  ok('BT-03 active list holds it; another tenant sees nothing', reg.activeBackgroundTasks('ta').length === 1 && reg.listBackgroundTasks('tb').length === 0);
  const cursor = new Date().toISOString();
  await sleep(5);
  reg.completeBackgroundTask(t1.id, { spoken: 'Designed a poster for Sweet Spot. It is on the evidence square.', spokenKind: 'engine-report', executed: true, artifactId: 'art-1', awaitingSlotId: null, awaitingConfirmation: false });
  const done1 = reg.getBackgroundTask(t1.id)!;
  ok('BT-04 done carries the real result + a one-line ready notice', done1.status === 'done' && done1.result?.artifactId === 'art-1' && /^It's ready — Designed a poster for Sweet Spot\./.test(String(done1.readyLine)), String(done1.readyLine));
  ok('BT-05 updates?since returns only what changed after the cursor', reg.listBackgroundTasks('ta', { since: cursor }).map((t) => t.id).join() === t1.id);
  ok('BT-06 listeners saw queued → running → done', ['queued', 'running', 'done'].every((s) => seen.includes(`${t1.id}:${s}`)));
  off();
  const t2 = reg.createBackgroundTask({ tenantId: 'ta', conversationId: 'c1', kind: 'codegen', route: 'codegen', transcript: 'write a function that reverses a string' });
  reg.markBackgroundTaskRunning(t2.id);
  reg.__reloadBackgroundTasksFromDiskForTests();
  const restarted = reg.getBackgroundTask(t2.id)!;
  ok('BT-07 persisted; a task still running at restart reloads as FAILED, never "running" forever',
    restarted.status === 'failed' && /restarted/.test(String(restarted.error)) && reg.getBackgroundTask(t1.id)?.status === 'done');

  // ── 2. THE RACE (unit) ────────────────────────────────────────────────────────────────────────────
  reg.__resetBackgroundTasksForTests();
  const outcome = (spoken: string, extra: Partial<import('../../server/src/runtime/heavy-lane-async.js').HeavyLaneOutcome> = {}) => ({
    spoken, spokenKind: 'engine-report' as const, executed: true, artifactId: null, awaitingSlotId: null,
    awaitingConfirmation: false, evidence: null, confidence: null, output: null, error: null, ...extra,
  });
  feed.registerTurnConversation('race-fast', 'ta');
  const fast = await lane.raceHeavyLane({ tenantId: 'ta', conversationId: 'race-fast', route: 'create', kind: 'create', transcript: 'make a logo for Ronin', budgetMs: 500, work: async () => outcome('Designed a logo for Ronin.') });
  ok('BT-08 a lane that finishes inside the budget settles in-line (no task, old behaviour)', fast.kind === 'settled' && reg.listBackgroundTasks('ta').length === 0);

  feed.registerTurnConversation('race-slow', 'ta');
  const started = Date.now();
  const slow = await lane.raceHeavyLane({ tenantId: 'ta', conversationId: 'race-slow', route: 'codegen', kind: 'codegen', transcript: 'write a function that sums a list', budgetMs: 150,
    work: async () => { await sleep(700); return outcome('Wrote sumList and ran it: 3 of 3 checks passed.'); } });
  const ackMs = Date.now() - started;
  ok('BT-09 a slow lane acknowledges at the budget with the spoken line', slow.kind === 'background' && ackMs < 600
    && slow.kind === 'background' && slow.ack === "Writing that function now — I'll show you when it's ready.", `${ackMs}ms`);
  const slowId = slow.kind === 'background' ? slow.task.id : '';
  ok('BT-10 the task is running while the lane works', reg.getBackgroundTask(slowId)?.status === 'running');
  await until(() => reg.getBackgroundTask(slowId)?.status === 'done');
  const delivered = feed.recentTurnEventsForTenant('race-slow', 'ta').find((e) => e.meta?.backgroundTaskDelivered === true);
  ok('BT-11 the SAME lane finished later with its real result, delivered on the tenant-scoped turn feed',
    reg.getBackgroundTask(slowId)?.result?.spoken === 'Wrote sumList and ran it: 3 of 3 checks passed.'
    && delivered?.phase === 'answered' && /^It's ready — Wrote sumList/.test(delivered.detail), delivered?.detail);
  ok('BT-12 another tenant cannot read that delivery', feed.recentTurnEventsForTenant('race-slow', 'tb').length === 0);

  // Failure path: the lane's own honest failure (execute threw) and an outright rejection.
  feed.registerTurnConversation('race-fail', 'ta');
  const failing = await lane.raceHeavyLane({ tenantId: 'ta', conversationId: 'race-fail', route: 'create', kind: 'create', transcript: 'make a poster for the grand opening', budgetMs: 50,
    work: async () => { await sleep(150); return outcome('I could not run that: renderer offline. Nothing was changed.', { executed: false, error: 'renderer offline' }); } });
  const failId = failing.kind === 'background' ? failing.task.id : '';
  await until(() => reg.getBackgroundTask(failId)?.status === 'failed');
  const failTask = reg.getBackgroundTask(failId)!;
  ok('BT-13 a failed lane is FAILED with an honest spoken line (never "ready")',
    failTask.status === 'failed' && /^That poster did not finish: renderer offline\. Nothing was changed\.$/.test(String(failTask.readyLine)), String(failTask.readyLine));
  const failEvent = feed.recentTurnEventsForTenant('race-fail', 'ta').find((e) => e.meta?.backgroundTaskDelivered === true);
  ok('BT-14 the failure is published as failed on the feed', failEvent?.phase === 'failed');
  const rejecting = await lane.raceHeavyLane({ tenantId: 'ta', conversationId: 'race-fail', route: 'decision', kind: 'decision', transcript: 'should I hire a second cook', budgetMs: 50,
    work: async () => { await sleep(120); throw new Error('reasoner crashed'); } });
  const rejId = rejecting.kind === 'background' ? rejecting.task.id : '';
  await until(() => reg.getBackgroundTask(rejId)?.status === 'failed');
  ok('BT-15 a rejected lane is FAILED too', /reasoner crashed/.test(String(reg.getBackgroundTask(rejId)?.readyLine)));
  const quickReject = await lane.raceHeavyLane({ tenantId: 'ta', conversationId: 'race-fail', route: 'decision', kind: 'decision', transcript: 'x', budgetMs: 500,
    work: async () => { throw new Error('in-budget failure'); } }).then(() => 'resolved', (e) => String(e?.message));
  ok('BT-16 a rejection INSIDE the budget is re-thrown to the turn\'s own failure path', quickReject === 'in-budget failure');

  // Proposal outcome: a lane that comes back asking for "go ahead" keeps the confirm flow.
  const proposing = await lane.raceHeavyLane({ tenantId: 'ta', conversationId: 'race-fail', route: 'codegen', kind: 'codegen', transcript: 'maybe a website for the shop', budgetMs: 30,
    work: async () => { await sleep(80); return outcome('I can generate that. Say go ahead and I will build it.', { executed: false, awaitingConfirmation: true }); } });
  const propId = proposing.kind === 'background' ? proposing.task.id : '';
  await until(() => reg.getBackgroundTask(propId)?.status === 'done');
  ok('BT-17 a proposal delivered later says it is waiting for the go-ahead', /ready for your go-ahead — I can generate that\. Say go ahead/.test(String(reg.getBackgroundTask(propId)?.readyLine)));

  ok('BT-18 flag defaults ON; 0/false/off switch it off', lane.asyncHeavyLanesEnabled({}) && !lane.asyncHeavyLanesEnabled({ SOLOMON_ASYNC_HEAVY_LANES: '0' }) && !lane.asyncHeavyLanesEnabled({ SOLOMON_ASYNC_HEAVY_LANES: 'off' }));
  ok('BT-19 the budget subtracts time already spent, with a floor', lane.heavyLaneAckBudgetMs(1_000, 1_500, {}) === 2_000 && lane.heavyLaneAckBudgetMs(1_000, 9_000, {}) === 400);
  ok('BT-20 only codegen/decision/create are heavy lanes', lane.heavyLaneKind('codegen') === 'codegen' && lane.heavyLaneKind('decision') === 'decision' && lane.heavyLaneKind('create') === 'create'
    && lane.heavyLaneKind('crm') === null && lane.heavyLaneKind('research') === null && lane.heavyLaneKind('question') === null);

  // ── 3. STATUS GRAMMAR ─────────────────────────────────────────────────────────────────────────────
  const P = status.parseTaskStatusQuestion;
  const positives: Array<[string, string]> = [
    ["how's that function coming", 'about'], ['How is the poster coming along?', 'about'], ["what's the status of my poster", 'about'],
    ['what is the progress on the logo', 'about'], ['is the website done yet?', 'about'], ['any update on that decision', 'about'],
    ['Hey Solomon, how far along is the poster?', 'about'],
    ['what are you working on', 'list'], ['What are you working on right now?', 'list'], ["what's running in the background", 'list'],
    ['show me my tasks', 'list'], ['what tasks are running', 'list'],
    ['is it done yet', 'referential'], ['Is it ready?', 'referential'], ['are you done yet', 'referential'], ["how's it coming along", 'referential'],
    ['how much longer', 'referential'], ['any update on it', 'referential'],
  ];
  for (const [text, kind] of positives) assert.equal(P(text)?.kind, kind, `positive: ${text}`);
  ok(`BT-21 status grammar claims ${positives.length} status phrasings`, true);
  const negatives = [
    'what is the status of my amazon order', 'how is the weather coming along today', 'is the pizza done yet',
    'what is the status of the Valley Titans deal', 'how do I write a function in python', 'make a poster for my bakery',
    'write a function that reverses a string', 'should I raise prices at my taco truck', 'what is a function in math',
    'system status', 'how are you doing', 'are you working', 'what are you', 'is it raining', 'is it done the right way to cook rice',
    'what are you working on for the Valley Titans site redesign next quarter and how much will it cost',
    'how is my pipeline doing', 'what is going on with the website industry', 'tell me about the status quo',
  ];
  for (const text of negatives) assert.equal(P(text), null, `negative: ${text}`);
  ok(`BT-22 status grammar does not steal ${negatives.length} normal questions/commands`, true);

  // Claim rules: a noun/referential question claims only when a matching task exists.
  reg.__resetBackgroundTasksForTests();
  ok('BT-23 "is it done yet" with no task does NOT claim the turn', status.resolveTaskStatusQuestion('tq', 'cq', 'is it done yet') === null);
  ok('BT-24 "how is the poster coming" with no poster task does NOT claim', status.resolveTaskStatusQuestion('tq', 'cq', 'how is the poster coming') === null);
  ok('BT-25 "what are you working on" always claims (an empty list is an answer)',
    status.speakTaskStatus(status.resolveTaskStatusQuestion('tq', 'cq', 'what are you working on')!) === 'Nothing is running in the background right now.');
  const poster = reg.createBackgroundTask({ tenantId: 'tq', conversationId: 'cq', kind: 'create', route: 'create', transcript: 'make a poster for Sweet Spot' });
  reg.markBackgroundTaskRunning(poster.id, 'Designing');
  const aboutCode = status.resolveTaskStatusQuestion('tq', 'cq', "how's that function coming");
  ok('BT-26 a function question does not claim a poster task', aboutCode === null);
  const aboutPoster = status.resolveTaskStatusQuestion('tq', 'cq', "how's that poster coming")!;
  ok('BT-27 a poster question focuses the poster task and speaks registry state',
    aboutPoster.focus?.id === poster.id && /^Still working on a poster for Sweet Spot — (?:just started|\d+ seconds? so far)\. Right now: Designing\. I'll tell you when it's ready\.$/.test(status.speakTaskStatus(aboutPoster)), status.speakTaskStatus(aboutPoster));
  ok('BT-28 the answer contract keeps a task-board answer verbatim (never templated)',
    contract.resolveAnswerContractMode({ answerSource: 'answer-lane', workflowRoute: 'question', deterministicExact: false, taskBoard: { view: 'tasks' } }) === 'verbatim');

  // ── 4. THROUGH THE GOVERNED TURN ──────────────────────────────────────────────────────────────────
  const [db, evi, twin, ws, conv, tenants, pi, dispatch] = await Promise.all([
    import('../../server/src/storage/db.js'),
    import('../../server/src/storage/evidence-runtime.js'),
    import('../../server/src/digital_twin/digital-twin-runtime.js'),
    import('../../server/src/live_workspace/workspace-stream.js'),
    import('../../server/src/runtime/governed-conversation-service.js'),
    import('../../server/src/storage/tenants.js'),
    import('../../server/src/runtime/pending-intent.js'),
    import('../../server/src/runtime/route-dispatch.js'),
  ]);
  db.initDb(); evi.initCommandRuntimeStorage(); twin.initDigitalTwinStorage(); ws.initWorkspaceStreamStorage();
  tenants.createTenant('primary', 'Background tasks tenant');
  conv.__resetGovernedConversationState(); pi.__resetPendingIntents();
  reg.__resetBackgroundTasksForTests();
  const tenantId = 'primary';
  let n = 0;
  const say = (conversationId: string, transcript: string) => conv.runGovernedConversationTurn({ tenantId, userId: 'robbie', mode: 'voice', conversationId, requestId: `bt-${++n}`, transcript });

  // A fake SLOW decision lane: the real planDecision code path runs around it (composition, rails).
  const DECISION = 'On balance, raise prices by 5 percent and watch the ticket count for two weeks.';
  let decisionDelayMs = 3_000;
  dispatch.__setDecisionEngineForTest((async () => { await sleep(decisionDelayMs); return { executiveSummary: DECISION }; }) as never);
  process.env.SOLOMON_ASYNC_ACK_MS = '2500';
  // What the REAL decision lane says for a transcript (planDecision's own composition), with no delay.
  const laneSays = async (transcript: string): Promise<string> => {
    const keep = decisionDelayMs; decisionDelayMs = 0;
    try {
      const plan = await dispatch.planRoute('decision', { tenantId, userId: 'robbie', conversationId: 'bt-probe', transcript });
      return plan.kind === 'ANSWER' ? plan.spoken : `(${plan.kind})`;
    } finally { decisionDelayMs = keep; }
  };

  const q = 'should I raise prices at my taco truck';
  const t0 = Date.now();
  const ack = await say('bt-decision', q);
  const ackElapsed = Date.now() - t0;
  console.log(`    decision ack in ${ackElapsed}ms: ${ack.responsePlain}`);
  ok('BT-29 a slow decision is acknowledged inside ~3 s with the honest line', ack.workflowRoute === 'decision' && ackElapsed < 3_500
    && ack.responsePlain === "Thinking that decision through — I'll tell you when I have it.", `${ackElapsed}ms route=${ack.workflowRoute}`);
  ok('BT-30 the ack result carries the task handle, a board directive, and claims no execution',
    ack.backgroundTask?.kind === 'decision' && ack.backgroundTask.pollPath === `/api/tasks/${ack.backgroundTask.id}`
    && ack.taskBoard?.view === 'tasks' && ack.taskBoard.focusTaskId === ack.backgroundTask.id && ack.dispatchExecuted === false && ack.backgroundWorkPending === true);
  const decisionTaskId = ack.backgroundTask!.id;

  // Status by voice, like the map, while it is still running.
  const s0 = Date.now();
  const coming = await say('bt-decision', "how's that decision coming?");
  const statusMs = Date.now() - s0;
  console.log(`    status in ${statusMs}ms: ${coming.responsePlain}`);
  ok('BT-31 "how\'s that decision coming" answers from the registry (no model) in under a second',
    coming.answerFramework === 'task-status' && statusMs < 1_000 && /^Still working on /.test(coming.responsePlain), `${statusMs}ms ${coming.answerFramework}`);
  ok('BT-32 …and shifts the board to the task view focused on that task',
    coming.taskBoard?.view === 'tasks' && coming.taskBoard.focusTaskId === decisionTaskId && coming.workflowRoute === 'question');
  const working = await say('bt-other-conv', 'what are you working on');
  ok('BT-33 "what are you working on" lists it tenant-wide', /I'm working on one thing: /.test(working.responsePlain) && working.taskBoard?.focusTaskId === decisionTaskId, working.responsePlain);

  await until(() => reg.getBackgroundTask(decisionTaskId)?.status === 'done', 10_000);
  const decided = reg.getBackgroundTask(decisionTaskId)!;
  ok('BT-34 the decision completes later with the REAL lane result (same planDecision composition)',
    decided.status === 'done' && decided.result?.spoken === await laneSays(q) && /^It's ready — /.test(String(decided.readyLine)), String(decided.readyLine));
  ok('BT-34b the spoken ready line quotes none of the advisory model prose (it runs outside the spoken rail)',
    decided.readyLine === "It's ready — my read on whether to raise prices at your taco truck is on the board.", String(decided.readyLine));
  const deliveredTurn = feed.recentTurnEventsForTenant('bt-decision', tenantId).find((e) => e.meta?.backgroundTaskDelivered === true);
  ok('BT-35 the finished answer is delivered on the conversation\'s turn feed', deliveredTurn?.meta?.answer === decided.result?.spoken);
  const doneStatus = await say('bt-decision', 'is it done yet');
  ok('BT-36 "is it done yet" now reports done and focuses it', /is done/.test(doneStatus.responsePlain) && doneStatus.taskBoard?.focusTaskId === decisionTaskId, doneStatus.responsePlain);

  // Normal questions are not stolen by the status grammar even with tasks in the registry.
  const normal = await say('bt-decision', 'what is 12 times 12');
  ok('BT-37 an ordinary question still answers on its own lane', normal.answerFramework !== 'task-status' && !normal.taskBoard, `${normal.answerFramework}`);

  // A fast lane inside the budget is unchanged: no task, the answer is in the turn.
  decisionDelayMs = 50;
  const quickQ = 'should I open on sundays at my taco truck';
  const quick = await say('bt-quick', quickQ);
  ok('BT-38 a decision that settles inside the budget returns in-line, no background task',
    !quick.backgroundTask && quick.responsePlain === await laneSays(quickQ), quick.responsePlain.slice(0, 120));

  // Flag off = the old synchronous turn, even for a slow lane.
  process.env.SOLOMON_ASYNC_HEAVY_LANES = '0';
  decisionDelayMs = 3_000;
  const before = reg.listBackgroundTasks(tenantId).length;
  const s1 = Date.now();
  const syncQ = 'should I hire a second cook for my taco truck';
  const sync = await say('bt-sync', syncQ);
  const syncMs = Date.now() - s1;
  ok('BT-39 flag off: the turn waits for the lane and answers with its result, no task registered',
    syncMs >= 2_900 && !sync.backgroundTask && sync.responsePlain === await laneSays(syncQ) && reg.listBackgroundTasks(tenantId).length === before, `${syncMs}ms`);
  delete process.env.SOLOMON_ASYNC_HEAVY_LANES;

  // ── 5. THE READ ROUTE (/api/tasks) — what the desktop and the board poll ─────────────────────────────
  const { default: express } = await import('../../server/node_modules/express/index.js');
  const { backgroundTasksRouter } = await import('../../server/src/routes/background-tasks.js');
  const app = express();
  app.use('/api/tasks', backgroundTasksRouter);
  const server = app.listen(0);
  const port = (server.address() as import('node:net').AddressInfo).port;
  const get = async (path: string, headers: Record<string, string> = {}) => {
    const r = await fetch(`http://127.0.0.1:${port}${path}`, { headers });
    return { status: r.status, body: await r.json() as any };
  };
  try {
    const list = await get('/api/tasks');
    ok('BT-40 GET /api/tasks lists the bound (guest → primary) tenant\'s tasks', list.status === 200 && list.body.data.tasks.some((t: { id: string }) => t.id === decisionTaskId));
    const one = await get(`/api/tasks/${decisionTaskId}`);
    ok('BT-41 GET /api/tasks/:id returns the task with its ready line', one.status === 200 && one.body.data.task.readyLine === decided.readyLine);
    const since = await get(`/api/tasks/updates?since=${encodeURIComponent(new Date(Date.now() + 60_000).toISOString())}`, { 'x-tenant-id': 'primary' });
    ok('BT-42 /updates?since= returns nothing newer than the cursor, plus a fresh cursor', since.status === 200 && since.body.data.tasks.length === 0 && typeof since.body.data.now === 'string');
    const foreign = await get('/api/tasks', { 'x-tenant-id': 'someone-else' });
    ok('BT-43 a mismatched tenant header is refused (403), never another tenant\'s tasks', foreign.status === 403);
    const other = reg.createBackgroundTask({ tenantId: 'other-tenant', conversationId: 'x', kind: 'create', route: 'create', transcript: 'make a logo' });
    ok('BT-44 another tenant\'s task id is a 404 here', (await get(`/api/tasks/${other.id}`)).status === 404);
  } finally { server.close(); }

  dispatch.__setDecisionEngineForTest(null);
  console.log(`\nbackground tasks: ${pass}/${pass} passed`);
  console.log('BACKGROUND_TASKS PASS');
  process.exit(0);
}

main().catch((err) => { console.error(err); process.exit(1); });
