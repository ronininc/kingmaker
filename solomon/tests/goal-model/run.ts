#!/usr/bin/env tsx
/**
 * GOAL MODEL (WP5)
 *
 * The user's goals as a first-class, tenant+user-scoped, audited model:
 *
 *   GM-GRAMMAR   30 captures vs 30 non-goals ("I want a pizza" is not a goal); [R7] status remarks ("my goal is
 *                done") parse as captures to be READ BACK (GM-CONFIRM), questions ("… is what?") are not goals; plus update, review,
 *                list and reminder parsing — on a FIXED clock, so every dueAt is exact.
 *   GM-STORE     tenant AND user isolation; a goal.* / reminder.* ledger row for every mutation
 *                (sha256 + masked preview <= 80 chars, never the raw title); active-goal ordering
 *                (priority desc → due asc → recency); recordOutcome writes an event + a ledger row
 *                and refuses another user's goal; token-overlap references with ambiguity.
 *   GM-REMIND    reminder.due is published exactly once per reminder (sequential and racing ticks);
 *                with no event bus nothing is marked fired.
 *   GM-PROVIDER  grammar('my goal this quarter is to ship the beta') → goals.capture; execute refuses
 *                without an approval id and reads back "Saved your goal: ship the beta, this quarter."
 *   GM-CONFIRM   [R7] a goal write is NEVER auto-approved: every former refused-capture remark and every
 *                positive capture / status-priority update is PROPOSED with a read-back ('Save this as a goal:
 *                "<text>"? Say yes to save it.'); only the owner's yes stores it; a stranger never does.
 *   GM-ROUTES    /api/goals needs operator_typed: no verifier → 503, a local process → 403, the typed
 *                operator → 200/201; a foreign tenant → 403.
 *
 * Hermetic: in-process SQLite under a temp dir, TZ=UTC, no network.
 * Run: node --experimental-sqlite ./server/node_modules/tsx/dist/cli.mjs tests/goal-model/run.ts
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';

process.env.TZ = 'UTC';
process.env.NODE_ENV = 'test';
process.env.SOLOMON_DATA_DIR = join(mkdtempSync(join(tmpdir(), 'solomon-goal-model-')), 'data');

type Check = { name: string; ok: boolean; detail: string };
const results: Check[] = [];
function check(name: string, ok: boolean, detail = ''): void {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
}

// Tuesday 29 September 2026, 10:00 UTC.
const NOW = new Date(Date.UTC(2026, 8, 29, 10, 0, 0));
const iso = (y: number, mo: number, d: number, h = 23, mi = 59): string => new Date(Date.UTC(y, mo - 1, d, h, mi, 0)).toISOString();

const CAPTURES: Array<[string, { title: string; horizon?: string | null; dueAt?: string | null; priority?: number | null }]> = [
  ['my goal this quarter is to ship the beta', { title: 'ship the beta', horizon: 'this quarter', dueAt: iso(2026, 9, 30) }],
  ['my goal is to run a marathon by March', { title: 'run a marathon', horizon: 'by March 2027', dueAt: iso(2027, 3, 31) }],
  ['my top goal for the year is to hire two engineers', { title: 'hire two engineers', horizon: 'this year', dueAt: iso(2026, 12, 31), priority: 5 }],
  ['one of my goals is to read twenty books', { title: 'read twenty books', horizon: null, dueAt: null }],
  ['one of my goals this year is to learn Spanish', { title: 'learn Spanish', horizon: 'this year', dueAt: iso(2026, 12, 31) }],
  ['I want to launch the podcast by Friday', { title: 'launch the podcast', horizon: 'by Friday', dueAt: iso(2026, 10, 2) }],
  ['I want to lose ten pounds by the end of the year', { title: 'lose ten pounds', horizon: 'by the end of the year', dueAt: iso(2026, 12, 31) }],
  ['this quarter I need to land three paying customers', { title: 'land three paying customers', horizon: 'this quarter', dueAt: iso(2026, 9, 30) }],
  ['next month I want to finish the book draft', { title: 'finish the book draft', horizon: 'next month', dueAt: iso(2026, 10, 31) }],
  ['add a goal to learn the guitar', { title: 'learn the guitar' }],
  ['set a goal to save $5,000 by December', { title: 'save $5,000', horizon: 'by December', dueAt: iso(2026, 12, 31) }],
  ['new goal: exercise four times a week', { title: 'exercise four times a week' }],
  ['my main goal is to get the Series A term sheet signed', { title: 'get the Series A term sheet signed', priority: 5 }],
  ['Solomon, my goal this month is to clean up the codebase', { title: 'clean up the codebase', horizon: 'this month', dueAt: iso(2026, 9, 30) }],
  ['okay my goal for next quarter is to expand into Texas', { title: 'expand into Texas', horizon: 'next quarter', dueAt: iso(2026, 12, 31) }],
  ['my big goal this year is to buy a house', { title: 'buy a house', horizon: 'this year', dueAt: iso(2026, 12, 31) }],
  ["I'd like to finish the renovation by March 15", { title: 'finish the renovation', dueAt: iso(2027, 3, 15) }],
  ['I plan to ship version two by the end of the month', { title: 'ship version two', horizon: 'by the end of the month', dueAt: iso(2026, 9, 30) }],
  ['our goal this quarter is to double revenue', { title: 'double revenue', horizon: 'this quarter', dueAt: iso(2026, 9, 30) }],
  ['add a new goal to call every client this week', { title: 'call every client', horizon: 'this week', dueAt: iso(2026, 10, 4) }],
  ['create a goal to publish the research paper', { title: 'publish the research paper' }],
  ['my goal is to be debt free by 2027-06-30', { title: 'be debt free', dueAt: iso(2027, 6, 30) }],
  ['this year I want to run a half marathon', { title: 'run a half marathon', horizon: 'this year', dueAt: iso(2026, 12, 31) }],
  ['my goal is to learn to cook', { title: 'learn to cook', horizon: null, dueAt: null }],
  ['I want to write a novel by next year', { title: 'write a novel', horizon: 'next year', dueAt: iso(2027, 12, 31) }],
  ['my personal goal is to meditate every morning', { title: 'meditate every morning' }],
  ['set a new goal: visit Japan', { title: 'visit Japan' }],
  ['one of my goals for next year is to open a second shop', { title: 'open a second shop', horizon: 'next year', dueAt: iso(2027, 12, 31) }],
  ['I intend to get my pilot license by the end of the year', { title: 'get my pilot license', dueAt: iso(2026, 12, 31) }],
  ['hey Solomon my goal this week is to finish the quarterly taxes', { title: 'finish the quarterly taxes', horizon: 'this week', dueAt: iso(2026, 10, 4) }],
];

const NON_GOALS: string[] = [
  'I want a pizza', 'I want to go to bed', 'the goal of the game is to score', "what's the weather tomorrow",
  'they scored a goal this week', 'open Notes', 'remind me to call mom tomorrow at 6pm', 'I need to go to the bathroom',
  'I want to watch a movie tonight', 'I want to know the capital of France', 'set a timer for ten minutes', 'what are my goals',
  'my goal is', 'add milk to my grocery list', 'I want to buy a car by the way', 'set the goal posts up',
  'our goalkeeper is injured', 'my goals were unrealistic last year', 'is my goal realistic', 'tell me about goal setting',
  'the goal this quarter is unclear', 'I want to go by the store tomorrow', 'score a goal', 'what is a smart goal',
  "my wife's goal is to run a marathon", 'how do I set goals', 'add a goal', 'I want pizza by 7pm', 'goal!', 'play the next song',
];

// A copular goal frame also carries STATUS statements and questions about an existing goal. Captured, each
// became a new ACTIVE goal titled "done" / "off track" — auto-approved for the owner (grammar source). Rounds
// 4-6 refused them with ever-growing word lists; [R7] they are now read back and PROPOSED instead, so every
// one of them must end as a pending confirmation with NOTHING stored and NO auto-approval (GM-CONFIRM).
const STATUS_NON_GOALS: string[] = [
  'my goal is done', 'my goal is complete', 'my goal is finished', 'my goal is finished now', 'my goal is what?',
  'my goal is unclear', 'my goal is too ambitious', 'my goal is off track', 'my goal is on track',
  'my goal is not important', 'my goal this quarter is behind schedule', 'my goal is ahead of schedule',
  'my goal is the same as last year', 'my goal is still unclear', 'my goal is going well', 'my goal is in progress',
  'my goal is at risk', 'my goal is on hold', 'my goal is how to grow?', 'my goal is why we started',
  'one of my goals is done', 'one of my goals is off track', 'my top goal is complete', 'our goal is behind',
  'my goal is no longer relevant', 'my goal is done for now',
  // [R5] Probe phrasings that a status DENYLIST let through — the copular frame is now an allowlist.
  'my goal is all done', 'my goal is half done', 'my goal is done, thanks', 'my goal this quarter is slipping badly',
  'my goal is hopeless', 'my goal is doing great', 'my goal is 80% done', 'my goal is done yeah', 'my goal is done now thanks',
  'my goal is finished finally', 'my goal is progressing nicely', 'my goal is taking longer than expected',
  'my goal is a lost cause', 'my goal is dead in the water', 'my goal is on its way', 'my goal is complete, solomon',
  'my goal is to', 'my goal is still to', 'my goal is running late', 'my goal is the one from last week',
  'my goal is kind of stuck', 'my goal is getting there', 'my goal is out of reach', 'my goal is basically finished',
  'my goal is almost complete', 'my goal is pretty much done', 'my goal is well underway', 'my goal is moving slowly',
  'one of my goals is all done', 'one of my goals is a lost cause', 'our goal is doing fine', 'my top goal is half done',
  'my goal is a total disaster', 'my goal is ship shape', 'my goal is mine', 'my goal is up in the air',
  // [R6] A bare determiner or an unlisted "-ing" word is never a head: the allowlist is closed, not a denylist.
  'my goal is a waste of time', 'one of my goals is a long shot', 'my goal this quarter is a pipe dream',
  'my goal is an uphill battle', 'my goal is a nightmare', 'my goal is a bust', 'my goal is a moot point',
  'my goal is a thing of the past', 'my goal is a wrap', 'my goal is the pits', 'my goal is the least of my worries',
  'my goal is a mystery to me', 'my goal is making me anxious', 'my goal is stressing me out',
  'my goal is giving me a headache', 'my goal is ruining my week', 'my goal is running out of time',
  // Unlisted evaluative noun phrases the reviewer never named — caught by shape, not by a word list.
  'my goal is a work in progress', 'my goal is a tall order', 'my goal is a real headache', 'my goal is the elephant in the room',
  'my goal is an afterthought', 'my goal is a bridge too far', 'our goal is a moving target', 'my goal is cutting it close',
  // [R6] "to be honest/frank …" is a filler; the remark after it is re-screened.
  'my goal is to be honest pretty much done', 'my goal is to be frank done', 'my goal is to be honest, a lost cause',
];
// ...while action-shaped complements are still captured.
const COPULAR_CAPTURES: Array<[string, string]> = [
  ['my goal is still to launch the beta', 'launch the beta'],
  ['my goal is to not drink soda for a month', 'not drink soda for a month'],
  ['my goal is complete the migration', 'complete the migration'],
  ['my top goal is shipping v2', 'shipping v2'],
  ['my goal is a million in revenue', 'a million in revenue'],
  ['my goal is running a marathon', 'running a marathon'],
  ['my goal is 10k subscribers', '10k subscribers'],
  ['my goal is to get the migration done', 'get the migration done'],
  ['one of my goals is launching the podcast', 'launching the podcast'],
  ['my goal is the Series A', 'the Series A'],
  ['my goal is a promotion', 'a promotion'],
  ['my goal is two new engineers', 'two new engineers'],
  ['my goal is to be honest to ship the beta', 'be honest to ship the beta'],
  ['my goal is to be honest', 'be honest'],
];

async function main(): Promise<void> {
  const express = (await import('../../server/node_modules/express/index.js')).default as unknown as typeof import('express');
  const { initDb, getDb } = await import('../../server/src/storage/db.js');
  const { createTenant } = await import('../../server/src/storage/tenants.js');
  const grammar = await import('../../server/src/runtime/goals/goal-grammar.js');
  const time = await import('../../server/src/runtime/goals/time-parse.js');
  const store = await import('../../server/src/runtime/goals/goal-store.js');
  const { createGoalProvider, captureReadBack, GOAL_TOOL_DESCRIPTORS, goalReadBackSummary } = await import('../../server/src/runtime/goals/goal-provider.js');
  const GOAL_DESCRIPTOR = (toolId: string) => GOAL_TOOL_DESCRIPTORS.find((d) => d.toolId === toolId)!;
  const { createGoalContextProvider } = await import('../../server/src/runtime/goals/goal-context.js');
  const { runReminderTick } = await import('../../server/src/runtime/goals/reminder-scheduler.js');
  const { registerGoals, __stopGoalScheduler } = await import('../../server/src/runtime/goals/register.js');
  const { goalsRouter } = await import('../../server/src/routes/goals.js');
  const cs = await import('../../server/src/runtime/control-surface/contracts.js');
  type Principal = import('../../server/src/runtime/control-surface/contracts.js').Principal;
  type ControlEvent = import('../../server/src/runtime/control-surface/contracts.js').ControlEvent;

  initDb();
  for (const t of ['t1', 't2']) createTenant(t, t);
  store.__setGoalStoreClock(() => NOW);
  cs.resetControlSurfaceForTests();

  // ── GM-GRAMMAR ──────────────────────────────────────────────────────────────────────────────────
  check('GM-GRAMMAR corpus sizes are 30 + 30', CAPTURES.length === 30 && NON_GOALS.length === 30, `${CAPTURES.length}/${NON_GOALS.length}`);
  let captureOk = 0;
  for (const [said, want] of CAPTURES) {
    const got = grammar.parseGoalUtterance(said, NOW);
    const ok = got?.kind === 'capture'
      && got.title.toLowerCase() === want.title.toLowerCase()
      && (want.horizon === undefined || got.horizon === want.horizon)
      && (want.dueAt === undefined || got.dueAt === want.dueAt)
      && (want.priority === undefined || got.priority === want.priority);
    if (ok) captureOk += 1;
    else console.log(`   capture mismatch: "${said}" → ${JSON.stringify(got)}`);
  }
  check('GM-GRAMMAR 30/30 goal statements are captured with the right title/horizon/dueAt', captureOk === 30, `${captureOk}/30`);
  const stolen = NON_GOALS.filter((said) => grammar.parseGoalUtterance(said, NOW)?.kind === 'capture');
  check('GM-GRAMMAR 0/30 non-goals are captured ("I want a pizza" is not a goal)', stolen.length === 0, stolen.join(' | '));
  // [R7] Policy, not heuristics: the copular frame no longer refuses status remarks. Each one now parses as a
  // capture (and is PROPOSED with a read-back, never stored — see GM-CONFIRM below); only a question or an
  // unfinished complement is still not a goal utterance at all.
  const STATUS_EXPECTED_NULL = new Set(['my goal is what?', 'my goal is how to grow?', 'my goal is to', 'my goal is still to']);
  const statusShape = STATUS_NON_GOALS.filter((said) => {
    const got = grammar.parseGoalUtterance(said, NOW);
    return STATUS_EXPECTED_NULL.has(said) ? got !== null : got?.kind !== 'capture';
  });
  check(`GM-GRAMMAR the ${STATUS_NON_GOALS.length} former refused-capture remarks now parse as captures to read back (only ${STATUS_EXPECTED_NULL.size} questions/unfinished stay null)`,
    statusShape.length === 0, statusShape.map((said) => `${said} → ${JSON.stringify(grammar.parseGoalUtterance(said, NOW))}`).join(' | '));
  const copularMiss = COPULAR_CAPTURES.filter(([said, title]) => {
    const got = grammar.parseGoalUtterance(said, NOW);
    return !(got?.kind === 'capture' && got.title.toLowerCase() === title.toLowerCase());
  });
  check(`GM-GRAMMAR ${COPULAR_CAPTURES.length}/${COPULAR_CAPTURES.length} action-shaped copular complements are still captured`, copularMiss.length === 0,
    copularMiss.map(([said]) => `${said} → ${JSON.stringify(grammar.parseGoalUtterance(said, NOW))}`).join(' | '));

  const updates: Array<[string, Record<string, unknown>]> = [
    ['mark the beta goal as done', { kind: 'update', ref: 'beta', status: 'done' }],
    ['I finished my goal to ship the beta', { kind: 'update', ref: 'ship the beta', status: 'done' }],
    ['drop the marathon goal', { kind: 'update', ref: 'marathon', status: 'dropped' }],
    ['pause my Spanish goal', { kind: 'update', ref: 'Spanish', status: 'paused' }],
    ['resume my Spanish goal', { kind: 'update', ref: 'Spanish', status: 'active' }],
    ['make ship the beta my top priority', { kind: 'update', ref: 'ship the beta', priority: 5 }],
    ['make the guitar goal a low priority', { kind: 'update', ref: 'guitar', priority: 2 }],
    ['how am I doing on the marathon', { kind: 'review', ref: 'marathon' }],
    ["how's my Spanish goal going", { kind: 'review', ref: 'Spanish' }],
    ['what are my goals', { kind: 'list', top: false }],
    ['what are my priorities', { kind: 'list', top: false }],
    ["what's my top priority", { kind: 'list', top: true }],
    ['what are my reminders', { kind: 'reminder_list' }],
    ['cancel the reminder to call mom', { kind: 'reminder_cancel', ref: 'call mom' }],
  ];
  for (const [said, want] of updates) {
    const got = grammar.parseGoalUtterance(said, NOW) as Record<string, unknown> | null;
    const ok = !!got && Object.entries(want).every(([k, v]) => (typeof v === 'string' && typeof got[k] === 'string' ? String(got[k]).toLowerCase() === v.toLowerCase() : got[k] === v));
    check(`GM-GRAMMAR "${said}"`, ok, JSON.stringify(got));
  }
  // A negated update must never be bound — the lazy ref capture used to swallow "as not" / "not" and apply
  // the OPPOSITE status/priority ("mark the beta goal as not done" → done; "… not my top priority" → 5).
  const NEGATED_UPDATES = [
    'mark the beta goal as not done',
    'make the beta goal not my top priority',
    'mark ship the beta as not yet done',
    'mark my beta goal as never done',
    "mark the beta goal as isn't done",
    'mark the beta goal as no longer active',
    "I haven't finished my goal to ship the beta",
    "I didn't finish my goal to ship the beta",
    "don't drop the marathon goal",
    'do not pause my Spanish goal',
    'never resume the Spanish goal',
    'make ship the beta not a high priority',
    'mark the beta goal as not complete',
    // apostrophe-less typed/ASR contractions
    'mark the beta goal as dont done',
    'mark the beta goal as isnt done',
    'mark the beta goal as didnt done',
    'I didnt finish my goal to ship the beta',
    'dont drop the marathon goal',
    'make ship the beta isnt my top priority',
  ];
  // A QUALIFIED update must never be bound either: the only words allowed between the goal's name and the
  // status/priority word are the frame's own ("goal", "as", "my", "a"). The lazy ref capture used to swallow
  // "as almost" / "as far from" / "my second" and apply the plain update ("… as almost done" → done).
  const QUALIFIED_UPDATES = [
    'mark the beta goal as almost done',
    'mark the beta goal as nearly done',
    'mark the beta goal as far from done',
    'mark the beta goal as half done',
    'mark the beta goal as un done',
    'mark the beta goal as partially complete',
    'mark the beta goal as kind of finished',
    'mark the beta goal as close to done',
    'mark ship the beta as almost done',
    'mark ship the beta as far from done',
    'mark ship the beta almost done',
    'mark ship the beta half finished',
    'mark ship the beta nowhere near done',
    'make the beta goal my second top priority',
    'make ship the beta my second top priority',
    'make ship the beta my third highest priority',
    'make ship the beta kind of a high priority',
    'make the beta goal almost a high priority',
    'make the beta goal my next top priority',
  ];
  const qualifiedBound = QUALIFIED_UPDATES.map((said) => [said, grammar.parseGoalUtterance(said, NOW)] as const).filter(([, got]) => got !== null);
  check(`GM-GRAMMAR 0/${QUALIFIED_UPDATES.length} qualified updates are bound (no qualifier may sit between the goal and the status/priority word)`,
    qualifiedBound.length === 0, qualifiedBound.map(([said, got]) => `${said} → ${JSON.stringify(got)}`).join(' | '));
  const inverted = NEGATED_UPDATES.map((said) => [said, grammar.parseGoalUtterance(said, NOW)] as const).filter(([, got]) => got !== null);
  check(`GM-GRAMMAR 0/${NEGATED_UPDATES.length} negated updates are bound (a negation is never inverted into an update)`,
    inverted.length === 0, inverted.map(([said, got]) => `${said} → ${JSON.stringify(got)}`).join(' | '));
  const reminders: Array<[string, string | null, string | null]> = [
    ['remind me to call mom tomorrow at 6pm', 'call mom', iso(2026, 9, 30, 18, 0)],
    ['remind me in two hours to stretch', 'stretch', iso(2026, 9, 29, 12, 0)],
    ['remind me at 6 to take the bins out', 'take the bins out', iso(2026, 9, 29, 18, 0)],
    ['remind me tomorrow to email Dana', 'email Dana', iso(2026, 9, 30, 9, 0)],
    ['set a reminder to pay rent on Friday', 'pay rent', iso(2026, 10, 2, 9, 0)],
    ['remind me to call mom', null, null],
  ];
  for (const [said, text, dueAt] of reminders) {
    const got = grammar.parseGoalUtterance(said, NOW);
    const ok = text === null ? got === null : got?.kind === 'reminder_create' && got.text === text && got.dueAt === dueAt;
    check(`GM-GRAMMAR reminder "${said}"`, ok, JSON.stringify(got));
  }
  // Fixed-clock time parsing.
  const tp = (t: string, dayDefault: 'end' | 'morning' = 'end') => time.parseWhen(t, { now: NOW, dayDefault }).dueAt;
  check('GM-TIME today / tomorrow / at 6pm / in 2 hours / weekday / by month / periods / ISO',
    tp('today') === iso(2026, 9, 29) && tp('tomorrow', 'morning') === iso(2026, 9, 30, 9, 0) && tp('at 6pm') === iso(2026, 9, 29, 18, 0)
      && tp('in 2 hours') === iso(2026, 9, 29, 12, 0) && tp('on Monday', 'morning') === iso(2026, 10, 5, 9, 0) && tp('by March') === iso(2027, 3, 31)
      && tp('this week') === iso(2026, 10, 4) && tp('this month') === iso(2026, 9, 30) && tp('this quarter') === iso(2026, 9, 30)
      && tp('next quarter') === iso(2026, 12, 31) && tp('this year') === iso(2026, 12, 31) && tp('2026-11-05T14:30') === iso(2026, 11, 5, 14, 30)
      && tp('at 9am tomorrow') === iso(2026, 9, 30, 9, 0) && tp('nothing temporal here') === null,
    JSON.stringify({ today: tp('today'), monday: tp('on Monday', 'morning'), week: tp('this week'), at9: tp('at 9am tomorrow') }));

  // ── GM-STORE ────────────────────────────────────────────────────────────────────────────────────
  const owner = { principalKind: 'operator_typed', principalReason: 'desktop_nonce' };
  const beta = store.captureGoal({ tenantId: 't1', userId: 'u1', title: 'ship the beta', horizon: 'this quarter', dueAt: iso(2026, 9, 30), priority: 4, actor: owner });
  const marathon = store.captureGoal({ tenantId: 't1', userId: 'u1', title: 'run a marathon', dueAt: iso(2027, 3, 31), priority: 4, actor: owner });
  const spanish = store.captureGoal({ tenantId: 't1', userId: 'u1', title: 'learn Spanish', priority: 5, actor: owner });
  store.captureGoal({ tenantId: 't1', userId: 'u2', title: "u2's private plan", actor: owner });
  store.captureGoal({ tenantId: 't2', userId: 'u1', title: 'tenant two goal', actor: owner });
  const u1 = store.listGoals('t1', 'u1');
  check('GM-STORE tenant+user isolation', u1.length === 3 && u1.every((g) => g.tenantId === 't1' && g.userId === 'u1')
    && store.listGoals('t1', 'u2').length === 1 && store.listGoals('t2', 'u1').length === 1 && store.getGoal('t1', 'u2', beta.goalId) === null,
    `${u1.length}/${store.listGoals('t1', 'u2').length}/${store.listGoals('t2', 'u1').length}`);

  const ledgerRows = (getDb().prepare("SELECT requestPayload FROM ledger WHERE tenantId = 't1'").all() as Array<{ requestPayload: string }>)
    .map((row) => JSON.parse(row.requestPayload) as Record<string, unknown>)
    .filter((p) => String(p.kind ?? '').startsWith('goal.'));
  check('GM-STORE every capture wrote a goal.captured ledger row', ledgerRows.filter((p) => p.kind === 'goal.captured').length === 4, String(ledgerRows.length));
  check('GM-STORE ledger rows carry sha256 + masked preview <= 80, never the raw title field',
    ledgerRows.every((p) => typeof p.textSha256 === 'string' && String(p.textSha256).length === 64 && typeof p.preview === 'string' && String(p.preview).length <= 80 && !('title' in p)));

  const context = createGoalContextProvider();
  // Ordering: priority desc → due asc → recency. spanish(5) first; beta and marathon tie on 4 → beta (due sooner).
  let ordered = await context.activeGoals('t1', 'u1');
  check('GM-STORE activeGoals ordering (priority, then due date)', ordered.map((g) => g.title).join('|') === 'learn Spanish|ship the beta|run a marathon', ordered.map((g) => g.title).join('|'));
  store.__setGoalStoreClock(() => new Date(NOW.getTime() + 60_000));
  const hobby = store.captureGoal({ tenantId: 't1', userId: 'u1', title: 'paint the fence', priority: 4, dueAt: iso(2027, 3, 31), actor: owner });
  store.__setGoalStoreClock(() => NOW);
  ordered = await context.activeGoals('t1', 'u1');
  check('GM-STORE …then the most recently touched', ordered.map((g) => g.title).join('|') === 'learn Spanish|ship the beta|paint the fence|run a marathon', ordered.map((g) => g.title).join('|'));
  check('GM-STORE activeGoals carries keywords and defaults to 5', ordered.length === 4 && ordered[0].keywords.includes('spanish') && (await context.activeGoals('t1', 'u1', 2)).length === 2);

  await context.recordOutcome({ tenantId: 't1', userId: 'u1', goalId: beta.goalId, runId: 'run_1', outcome: 'advanced', note: 'drafted the release notes' });
  const events = store.listGoalEvents('t1', 'u1', beta.goalId);
  const outcomeLedger = (getDb().prepare("SELECT requestPayload FROM ledger WHERE tenantId = 't1'").all() as Array<{ requestPayload: string }>)
    .map((row) => JSON.parse(row.requestPayload) as Record<string, unknown>).filter((p) => p.kind === 'goal.outcome');
  check('GM-STORE recordOutcome writes an event and a goal.outcome ledger row', events.some((e) => e.kind === 'outcome' && e.outcome === 'advanced' && e.runId === 'run_1') && outcomeLedger.length === 1);
  let crossUser = 'no error';
  try { await context.recordOutcome({ tenantId: 't1', userId: 'u2', goalId: beta.goalId, runId: 'run_x', outcome: 'advanced', note: 'x' }); } catch (error) { crossUser = (error as Error).message; }
  check('GM-STORE recordOutcome refuses another user\'s goal', /GOAL_NOT_FOUND/.test(crossUser), crossUser);

  const one = store.resolveGoalRef('t1', 'u1', 'the beta');
  check('GM-STORE a reference resolves by token overlap', one.match?.goalId === beta.goalId, JSON.stringify(one.match?.title));
  store.captureGoal({ tenantId: 't1', userId: 'u1', title: 'run a half marathon', actor: owner });
  const amb = store.resolveGoalRef('t1', 'u1', 'marathon');
  check('GM-STORE an ambiguous reference returns candidates', amb.match === null && amb.candidates.length === 2, amb.candidates.map((g) => g.title).join('|'));
  check('GM-STORE an unrelated reference resolves to nothing', store.resolveGoalRef('t1', 'u1', 'quarterly taxes').match === null);
  const done = store.updateGoal({ tenantId: 't1', userId: 'u1', goalId: hobby.goalId, patch: { status: 'done' }, actor: owner });
  check('GM-STORE update writes a goal.updated row and leaves the active list', done?.status === 'done' && !(await context.activeGoals('t1', 'u1', 10)).some((g) => g.goalId === hobby.goalId));

  // ── GM-REMIND ───────────────────────────────────────────────────────────────────────────────────
  const r1 = store.createReminder({ tenantId: 't1', userId: 'u1', text: 'call mom', dueAt: new Date(NOW.getTime() + 60_000).toISOString(), actor: owner });
  check('GM-REMIND with no event bus a due reminder is NOT marked fired', (await runReminderTick(new Date(NOW.getTime() + 120_000))) === 0 && store.getReminder('t1', 'u1', r1.reminderId)?.status === 'pending');
  const published: ControlEvent[] = [];
  cs.registerControlService(cs.CS_KEYS.events, { publish: (event: ControlEvent) => { published.push(event); }, subscribe: () => () => undefined });
  check('GM-REMIND not yet due → nothing', (await runReminderTick(NOW)) === 0 && published.length === 0);
  const firstTick = await runReminderTick(new Date(NOW.getTime() + 120_000));
  const secondTick = await runReminderTick(new Date(NOW.getTime() + 180_000));
  const dueEvents = published.filter((e) => e.type === 'reminder.due');
  check('GM-REMIND reminder.due fires exactly once and the reminder is marked fired',
    firstTick === 1 && secondTick === 0 && dueEvents.length === 1 && dueEvents[0].tenantId === 't1' && dueEvents[0].data.reminderId === r1.reminderId
      && store.getReminder('t1', 'u1', r1.reminderId)?.status === 'fired', `${firstTick}/${secondTick}/${dueEvents.length}`);
  const r2 = store.createReminder({ tenantId: 't1', userId: 'u1', text: 'stretch', dueAt: new Date(NOW.getTime() + 60_000).toISOString(), actor: owner });
  const raced = await Promise.all([runReminderTick(new Date(NOW.getTime() + 300_000)), runReminderTick(new Date(NOW.getTime() + 300_000))]);
  check('GM-REMIND racing ticks still publish exactly once', raced[0] + raced[1] === 1 && published.filter((e) => e.type === 'reminder.due' && e.data.reminderId === r2.reminderId).length === 1, raced.join('+'));
  const firedLedger = (getDb().prepare("SELECT requestPayload FROM ledger WHERE tenantId = 't1'").all() as Array<{ requestPayload: string }>)
    .map((row) => JSON.parse(row.requestPayload) as Record<string, unknown>).filter((p) => p.kind === 'reminder.fired');
  check('GM-REMIND one reminder.fired ledger row per reminder', firedLedger.length === 2, String(firedLedger.length));

  // ── GM-PROVIDER ─────────────────────────────────────────────────────────────────────────────────
  const provider = createGoalProvider({ now: () => NOW });
  const calls = await provider.grammar!({ tenantId: 't1', userId: 'u1', utterance: 'my goal this quarter is to ship the beta' });
  check('GM-PROVIDER grammar → goals.capture for "my goal this quarter is to ship the beta"',
    calls?.length === 1 && calls[0].toolId === 'goals.capture' && calls[0].args.title === 'ship the beta' && calls[0].args.horizon === 'this quarter' && calls[0].args.dueAt === iso(2026, 9, 30),
    JSON.stringify(calls));
  check('GM-PROVIDER grammar → null for "I want a pizza" and for "mark the laundry task done" (no such goal)',
    (await provider.grammar!({ tenantId: 't1', userId: 'u1', utterance: 'I want a pizza' })) === null
      && (await provider.grammar!({ tenantId: 't1', userId: 'u1', utterance: 'mark the laundry task done' })) === null);
  // End to end through the provider, with "ship the beta" really stored for t1/u1: the negated forms produce
  // no goals.update call (so nothing reaches the broker's grammar auto-approval), the positive form still does.
  const negCalls = await provider.grammar!({ tenantId: 't1', userId: 'u1', utterance: 'mark the beta goal as not done' });
  const negPrio = await provider.grammar!({ tenantId: 't1', userId: 'u1', utterance: 'make the beta goal not my top priority' });
  const posCalls = await provider.grammar!({ tenantId: 't1', userId: 'u1', utterance: 'mark the beta goal as done' });
  check('GM-PROVIDER negated updates yield no goals.update call; the un-negated one still does',
    negCalls === null && negPrio === null && posCalls?.length === 1 && posCalls[0].toolId === 'goals.update' && posCalls[0].args.status === 'done',
    JSON.stringify({ negCalls, negPrio, posCalls }));
  // End to end with the approval the broker would auto-grant a grammar-sourced owner update: for a fresh user
  // holding only "ship the beta" (priority 3, active), no qualified/negated utterance may change the stored
  // goal — whether the grammar refuses it or the provider's full-coverage ref guard does (a qualifier the
  // grammar does not know, e.g. "partway" or a leading "almost", leaves words the goal cannot account for).
  const qTenant = 't1', qUser = 'u_qualified';
  const qGoal = store.captureGoal({ tenantId: qTenant, userId: qUser, title: 'ship the beta', priority: 3, actor: owner });
  const PROVIDER_REFUSED = [
    ...QUALIFIED_UPDATES, ...NEGATED_UPDATES,
    'mark ship the beta partway done',
    'mark almost the beta goal as done',
    'make ship the beta somewhat-ish a high priority',
    'mark the beta partway goal as done',
    // Qualifiers made ONLY of stop-words: invisible to the stop-word-filtered resolver score, so the
    // coverage guard must work on the raw ref tokens (each says the goal is NOT done yet).
    'mark ship the beta will be done',
    'mark ship the beta to be done',
    'mark ship the beta to get done',
    'mark ship the beta i will have done',
    'mark ship the beta that we need done',
    'mark ship the beta we want done',
    'mark the beta goal will be done',
    'make ship the beta some top priority',
    'make ship the beta their top priority',
    'make ship the beta your top priority',
    'make ship the beta we need a high priority',
  ];
  const qPrincipal: Principal = { kind: 'owner_voice', tenantId: qTenant, userId: qUser, enforced: true, decisionId: 'dec_q', utteranceId: null, transcriptSha256: null, similarity: 0.8, speechMs: 1500, capturedDuringNarration: false, reason: 'owner_match', verifiedAt: NOW.toISOString() };
  const qCtx = { tenantId: qTenant, userId: qUser, runId: 'run_q', approvalId: 'appr_q', principal: qPrincipal, audit: () => {} };
  const leaked: string[] = [];
  for (const said of PROVIDER_REFUSED) {
    const got = await provider.grammar!({ tenantId: qTenant, userId: qUser, utterance: said });
    if (got) for (const call of got) await provider.execute(call, qCtx);
    const after = store.getGoal(qTenant, qUser, qGoal.goalId);
    if (got || after?.status !== 'active' || after?.priority !== 3) leaked.push(`${said} → ${JSON.stringify(got)} stored=${after?.status}/${after?.priority}`);
  }
  check(`GM-PROVIDER 0/${PROVIDER_REFUSED.length} qualified/negated updates bind a call or change the stored goal (executed with an approval)`,
    leaked.length === 0, leaked.join(' | '));
  const qPos = await provider.grammar!({ tenantId: qTenant, userId: qUser, utterance: 'mark the beta goal as done' });
  const qPrio = await provider.grammar!({ tenantId: qTenant, userId: qUser, utterance: 'make ship the beta my top priority' });
  if (qPos) for (const call of qPos) await provider.execute(call, qCtx);
  if (qPrio) for (const call of qPrio) await provider.execute(call, qCtx);
  const qAfter = store.getGoal(qTenant, qUser, qGoal.goalId);
  check('GM-PROVIDER the unqualified updates still bind and apply ("mark the beta goal as done", "make ship the beta my top priority")',
    qPos?.[0]?.toolId === 'goals.update' && qPrio?.[0]?.toolId === 'goals.update' && qAfter?.status === 'done' && qAfter?.priority === 5,
    JSON.stringify({ qPos, qPrio, stored: qAfter && { status: qAfter.status, priority: qAfter.priority } }));
  const tools = await provider.listTools({ tenantId: 't1' });
  const ids = tools.map((t) => t.toolId).sort().join(',');
  check('GM-PROVIDER exposes the E4 tools, all private, with the right tiers',
    ids === 'goals.capture,goals.list,goals.review,goals.update,reminders.cancel,reminders.create,reminders.list'
      && tools.every((t) => t.touchesPrivateData && t.providerId === 'goals')
      && tools.filter((t) => t.riskTier === 'READ').map((t) => t.toolId).sort().join(',') === 'goals.list,goals.review,reminders.list', ids);
  const principal: Principal = { kind: 'owner_voice', tenantId: 't2', userId: 'u9', enforced: true, decisionId: 'dec_x', utteranceId: null, transcriptSha256: null, similarity: 0.8, speechMs: 1500, capturedDuringNarration: false, reason: 'owner_match', verifiedAt: NOW.toISOString() };
  const audits: string[] = [];
  const ctx = (approvalId: string | null) => ({ tenantId: 't2', userId: 'u9', runId: 'run_p', approvalId, principal, audit: (e: { kind: string }) => { audits.push(e.kind); } });
  const refused = await provider.execute(calls![0], ctx(null));
  check('GM-PROVIDER execute refuses without an approval id', refused.status === 'REFUSED' && store.listGoals('t2', 'u9').length === 0, refused.text);
  const saved = await provider.execute(calls![0], ctx('appr_1'));
  check('GM-PROVIDER capture read-back is exact and verified', saved.status === 'OK' && saved.verified === true && saved.text === 'Saved your goal: ship the beta, this quarter.' && saved.text === captureReadBack({ title: 'ship the beta', horizon: 'this quarter' }), saved.text);
  check('GM-PROVIDER a voice-captured goal is stored for the context user with the default priority', store.listGoals('t2', 'u9')[0]?.priority === 3 && store.listGoals('t2', 'u9')[0]?.dueAt === iso(2026, 9, 30));
  const listed = await provider.execute({ toolId: 'goals.list', args: {} }, ctx('appr_2'));
  check('GM-PROVIDER goals.list reads the goals back', listed.status === 'OK' && /ship the beta/.test(listed.text) && /1 active goal/.test(listed.text), listed.text);
  const reminderCall = await provider.grammar!({ tenantId: 't2', userId: 'u9', utterance: 'remind me to call mom tomorrow at 6pm' });
  check('GM-PROVIDER grammar → reminders.create with a bound dueAt', reminderCall?.[0].toolId === 'reminders.create' && reminderCall[0].args.text === 'call mom' && reminderCall[0].args.dueAt === iso(2026, 9, 30, 18, 0), JSON.stringify(reminderCall));
  check('GM-PROVIDER audits its writes', audits.includes('goal.captured'), audits.join(','));

  // ── GM-CONFIRM ──────────────────────────────────────────────────────────────────────────────────
  // [R7] A goal write is NEVER auto-approved: every goals.capture and every status/priority goals.update the
  // grammar binds is PROPOSED with a read-back, and only the owner's yes stores it. The broker below mirrors
  // the WP1 broker's decision rules verbatim where they matter here — (4) READ auto / private READ needs an
  // authorizer, (5) a local program / external agent is PROPOSED with the "A local program is asking me to: "
  // prefix (its proposal never supersedes an owner's, and a spoken reply never resolves it), (6) a
  // non-authorizer gets NEEDS_OWNER, (7) FD-2: an owner's GREEN grammar command with no
  // untrusted inputs is AUTO_APPROVED('direct_command'), (8) otherwise PROPOSED (superseding older pending
  // proposals in the same conversation) — so a goal write escapes AUTO only because its tier is really raised.
  // The effect model mirrors WP1's DefaultEffectModel: max(descriptor floor, the provider's classifyCall hint).
  // Every proposal summary goes through a mirror of WP1's sanitizeSummary: a summary that parses as — or
  // contains — an affirmation/challenge/negation reply is quoted inside the review line, as the real broker does.
  const REVIEW_PREFIX = 'Here is the exact step I prepared for you to review, quoted word for word:';
  const LOCAL_PROGRAM_PREFIX = 'A local program is asking me to: ';
  const containsReplyPhrase = (text: string): boolean => {
    const words = cs.normalizeUtterance(text).split(' ').filter(Boolean);
    for (let i = 0; i < words.length; i += 1) {
      for (let n = 1; n <= 6 && i + n <= words.length; n += 1) {
        const kind = cs.parseReply(words.slice(i, i + n).join(' ')).kind;
        if (kind === 'AFFIRM' || kind === 'CHALLENGE') return true;
      }
    }
    return false;
  };
  const sanitizeSummary = (summary: string): string => {
    let text = String(summary ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
    if (!text) text = 'run the requested step';
    if (text.length > 280) text = `${text.slice(0, 279)}…`;
    if (cs.parseReply(text).kind !== 'NOT_A_REPLY' || containsReplyPhrase(text)) text = `${REVIEW_PREFIX} “${text.replace(/[“”"]/g, "'")}”.`;
    return text;
  };
  const isLocalRequester = (p: Principal | null | undefined) => p?.kind === 'local_process' || p?.kind === 'external_agent';
  const { createTurnInterceptor } = await import('../../server/src/runtime/control-surface/integration/interceptor.js');
  const goalConfirm = await import('../../server/src/runtime/goals/goal-confirm.js');
  type ActionProposal = import('../../server/src/runtime/control-surface/contracts.js').ActionProposal;
  type ProposeInput = import('../../server/src/runtime/control-surface/contracts.js').ProposeInput;
  type ProposalContinuation = import('../../server/src/runtime/control-surface/contracts.js').ProposalContinuation;
  type ToolCallT = import('../../server/src/runtime/control-surface/contracts.js').ToolCall;
  type ToolDescriptorT = import('../../server/src/runtime/control-surface/contracts.js').ToolDescriptor;
  const makeBroker = (mode: 'wp1' | 'auto_everything' = 'wp1') => {
    let seq = 0;
    const b = {
      proposals: [] as ActionProposal[],
      approvals: new Map<string, { toolId: string; argsHash: string; used: boolean; tenantId: string }>(),
      autoApproved: [] as Array<{ toolId: string; reason: string }>,
      outcomes: [] as Array<{ approvalId: string; status: string; detail: string }>,
      continuations: new Map<string, ProposalContinuation>(),
      mint(tenantId: string, toolId: string, argsHash: string): string { const id = `apr_${++seq}`; this.approvals.set(id, { toolId, argsHash, used: false, tenantId }); return id; },
      async propose(input: ProposeInput) {
        const tier = input.verdict.tier;
        const argsHash = cs.argsHashOf(input.toolCall);
        const auto = (reason: 'read' | 'direct_command' | 'graduated') => { this.autoApproved.push({ toolId: input.toolCall.toolId, reason }); return { kind: 'AUTO_APPROVED' as const, approvalId: this.mint(input.tenantId, input.toolCall.toolId, argsHash), reason }; };
        if (mode === 'auto_everything') return auto('direct_command');
        if (tier === 'READ') return input.descriptor.touchesPrivateData && !cs.canAuthorize(input.requester) ? { kind: 'NEEDS_OWNER' as const, spoken: 'NEEDS_OWNER_LINE' } : auto('read');
        const localRequester = isLocalRequester(input.requester);
        if (!localRequester && !cs.canAuthorize(input.requester)) return { kind: 'NEEDS_OWNER' as const, spoken: 'NEEDS_OWNER_LINE' };
        if (!localRequester && tier === 'GREEN' && input.plannerSource === 'grammar' && input.untrustedInputsUsed !== true) return auto('direct_command');
        for (const older of this.proposals) {
          if (older.status !== 'PENDING' || older.conversationId !== input.conversationId) continue;
          if (localRequester && cs.canAuthorize(older.requester)) continue;
          older.status = 'SUPERSEDED';
        }
        const sanitized = sanitizeSummary(input.summary);
        const summary = localRequester ? `${LOCAL_PROGRAM_PREFIX}${sanitized}` : sanitized;
        const proposal: ActionProposal = {
          proposalId: `prp_${++seq}`, tenantId: input.tenantId, userId: input.userId, conversationId: input.conversationId, origin: input.origin, runId: input.runId ?? null,
          toolCall: { ...input.toolCall }, argsHash, riskTier: tier, actionClass: input.verdict.actionClass, summary, challenge: null, requester: input.requester,
          plannerSource: input.plannerSource, untrustedInputsUsed: input.untrustedInputsUsed === true, createdAt: NOW.toISOString(), expiresAt: NOW.toISOString(), status: 'PENDING',
        };
        this.proposals.push(proposal);
        return { kind: 'PROPOSED' as const, proposal, spoken: `${summary} Say "yes, go ahead" to confirm, or "cancel".` };
      },
      async resolveReply(input: { tenantId: string; userId: string; conversationId: string | null; utterance: string; principal: Principal }) {
        const reply = cs.parseReply(input.utterance);
        if (reply.kind === 'NOT_A_REPLY') return { outcome: 'NOT_A_REPLY' as const, spoken: '' };
        const p = this.proposals.find((x) => x.status === 'PENDING' && x.tenantId === input.tenantId && x.userId === input.userId && x.conversationId === input.conversationId && cs.canAuthorize(x.requester));
        if (!p) return { outcome: 'NO_PENDING' as const, spoken: 'Nothing is waiting.' };
        if (reply.kind === 'NEGATE') { p.status = 'CANCELLED'; return { outcome: 'CANCELLED' as const, proposal: p, spoken: 'Cancelled.' }; }
        if (!cs.canAuthorize(input.principal)) return { outcome: 'NEEDS_OWNER' as const, proposal: p, spoken: 'I heard a yes, but not from my owner.' };
        p.status = 'CONFIRMED';
        const approvalId = this.mint(p.tenantId, p.toolCall.toolId, p.argsHash);
        const fn = this.continuations.get(p.origin);
        const result = fn ? await fn(p, approvalId, input.principal) : { spoken: 'no continuation', status: 'FAILED' as const, verified: false };
        p.status = result.status === 'EXECUTED' ? 'EXECUTED' : 'FAILED';
        return { outcome: 'CONFIRMED' as const, proposal: p, spoken: result.spoken, continuation: result };
      },
      consumeApproval(input: { tenantId: string; approvalId: string; toolId: string; argsHash: string }) {
        const a = this.approvals.get(input.approvalId);
        if (!a || a.used || a.tenantId !== input.tenantId || a.toolId !== input.toolId || a.argsHash !== input.argsHash) return { ok: false, reason: 'invalid' };
        a.used = true; return { ok: true, reason: 'ok' };
      },
      async markOutcome(input: { approvalId: string; status: string; detail: string }) { this.outcomes.push({ approvalId: input.approvalId, status: input.status, detail: input.detail }); },
      registerContinuation(origin: string, fn: ProposalContinuation) { this.continuations.set(origin, fn); },
      async confirmById() { throw new Error('unused'); },
      async cancel() { return false; },
      isArmed() { return true; },
      setArmed() { return { ok: true, spoken: '' }; },
      pending(tenantId: string, userId?: string) { return this.proposals.filter((x) => x.status === 'PENDING' && x.tenantId === tenantId && (!userId || x.userId === userId)); },
    };
    return b;
  };
  const goalProvider = createGoalProvider({ now: () => NOW });
  const effectModel = {
    classify(descriptor: ToolDescriptorT, call: ToolCallT) {
      const hint = goalProvider.classifyCall?.(call, descriptor);
      const tier = hint && cs.RISK_ORDER[hint.tier] > cs.RISK_ORDER[descriptor.riskTier] ? hint.tier : descriptor.riskTier;
      return { tier, reasons: [`floor:${descriptor.riskTier}`, ...(hint?.reasons ?? [])], reversible: descriptor.reversible, externalWrite: descriptor.externalWrite, movesMoney: descriptor.movesMoney, actionClass: descriptor.actionClass };
    },
  };
  const wire = (broker: ReturnType<typeof makeBroker>) => {
    cs.resetControlSurfaceForTests();
    cs.registerToolProvider(goalProvider);
    cs.registerControlService(cs.CS_KEYS.broker, broker);
    cs.registerControlService(cs.CS_KEYS.effect, effectModel);
    cs.registerControlService(cs.CS_KEYS.gate, {
      async execute(input: { tenantId: string; userId: string; runId: string; call: ToolCallT; approvalId: string | null; principal: Principal }) {
        const consumed = broker.consumeApproval({ tenantId: input.tenantId, approvalId: String(input.approvalId ?? ''), toolId: input.call.toolId, argsHash: cs.argsHashOf(input.call) });
        if (!consumed.ok) return { status: 'REFUSED', text: 'approval not valid', untrusted: false, provenance: 'gate', verified: false };
        return goalProvider.execute(input.call, { tenantId: input.tenantId, userId: input.userId, runId: input.runId, approvalId: input.approvalId, principal: input.principal, audit: () => {} });
      },
    });
    return createTurnInterceptor();
  };
  const cTenant = 't1', cUser = 'u_confirm';
  const voice = (kind: 'owner_voice' | 'unverified_voice'): Principal => ({ kind, tenantId: cTenant, userId: cUser, enforced: true, decisionId: kind === 'owner_voice' ? 'dec_c' : null, utteranceId: null, transcriptSha256: null, similarity: kind === 'owner_voice' ? 0.8 : 0.2, speechMs: 1500, capturedDuringNarration: false, reason: kind === 'owner_voice' ? 'owner_match' : 'owner_mismatch', verifiedAt: NOW.toISOString() });
  const turn = (ic: ReturnType<typeof createTurnInterceptor>, utterance: string, who: 'owner_voice' | 'unverified_voice', conversationId: string) =>
    ic.intercept({ tenantId: cTenant, userId: cUser, conversationId, utterance, mode: 'voice', principal: voice(who), regexRoute: null });
  const storedFor = () => store.listGoals(cTenant, cUser, { limit: 500 });

  check('GM-CONFIRM the provider raises goal writes above the FD-2 direct-command tier (reads and reminders unchanged)',
    goalProvider.classifyCall!({ toolId: 'goals.capture', args: { title: 'x' } }, GOAL_DESCRIPTOR('goals.capture')).tier === 'YELLOW'
      && goalProvider.classifyCall!({ toolId: 'goals.update', args: { goalRef: 'x', status: 'done' } }, GOAL_DESCRIPTOR('goals.update')).tier === 'YELLOW'
      && goalProvider.classifyCall!({ toolId: 'goals.update', args: { goalRef: 'x', priority: 5 } }, GOAL_DESCRIPTOR('goals.update')).tier === 'YELLOW'
      && goalProvider.classifyCall!({ toolId: 'goals.list', args: {} }, GOAL_DESCRIPTOR('goals.list')).tier === 'READ'
      && goalProvider.classifyCall!({ toolId: 'reminders.create', args: { text: 'x', dueAt: NOW.toISOString() } }, GOAL_DESCRIPTOR('reminders.create')).tier === 'GREEN');

  // Every previous round's refused-capture corpus → a PROPOSED read-back; nothing stored, nothing AUTO.
  let broker = makeBroker();
  let ic = wire(broker);
  const corpus = [...STATUS_NON_GOALS.filter((said) => !STATUS_EXPECTED_NULL.has(said)), ...COPULAR_CAPTURES.map(([said]) => said)];
  const notProposed: string[] = [];
  for (const [i, said] of corpus.entries()) {
    const r = await turn(ic, said, 'owner_voice', `conf-corpus-${i}`);
    const title = String(grammar.parseGoalUtterance(said, NOW)?.kind === 'capture' ? (grammar.parseGoalUtterance(said, NOW) as { title: string }).title : '');
    // The read-back is the broker's (sanitized) copy of the provider's summary: verbatim, or — when the title
    // itself carries a reply phrase ("not important", "no longer relevant") — quoted inside WP1's review line.
    const verbatim = `Save this as a goal: “${title.replace(/["“”]/g, "'")}”`;
    const expected = r?.proposal ? `${sanitizeSummary(goalReadBackSummary(r.proposal.toolCall))} Say yes to save it, or "cancel".` : null;
    if (!(r && r.status === 'AWAITING_CONFIRMATION' && r.executed === false && r.proposal?.toolCall.toolId === 'goals.capture' && r.proposal.origin === goalConfirm.GOAL_CONFIRM_ORIGIN
      && r.spoken === expected && (r.spoken.startsWith(verbatim) || r.spoken.startsWith(`${REVIEW_PREFIX} “${verbatim.replace(/[“”]/g, "'")}`)))) notProposed.push(`${said} → ${r?.status}: ${r?.spoken}`);
  }
  check(`GM-CONFIRM ${corpus.length}/${corpus.length} former refused-capture remarks (and copular captures) yield a PROPOSED read-back`, notProposed.length === 0, notProposed.slice(0, 5).join(' | '));
  const nullShaped = [...STATUS_EXPECTED_NULL].map((said) => [said, broker.proposals.length] as const);
  for (const [said] of nullShaped) await turn(ic, said, 'owner_voice', 'conf-null');
  check('GM-CONFIRM questions / unfinished complements propose nothing and store nothing', broker.proposals.filter((p) => p.conversationId === 'conf-null').length === 0 && storedFor().length === 0);
  check('GM-CONFIRM … and NOT ONE of them stored a goal or was auto-approved', storedFor().length === 0 && broker.autoApproved.filter((a) => a.toolId.startsWith('goals.')).length === 0,
    `stored=${storedFor().length} auto=${JSON.stringify(broker.autoApproved)}`);
  const cancelled = await turn(ic, 'cancel', 'owner_voice', 'conf-corpus-0');
  check('GM-CONFIRM "cancel" on a read-back stores nothing', cancelled?.status === 'CANCELLED' && storedFor().length === 0, String(cancelled?.status));

  // Positive captures: proposed, then stored exactly once on the owner's yes, with the provider's read-back.
  const notStored: string[] = [];
  for (const [i, [said, want]] of CAPTURES.entries()) {
    const before = storedFor().length;
    const asked = await turn(ic, said, 'owner_voice', `conf-pos-${i}`);
    const between = storedFor().length;
    const yes = await turn(ic, 'yes', 'owner_voice', `conf-pos-${i}`);
    const after = storedFor();
    const ok = asked?.status === 'AWAITING_CONFIRMATION' && between === before && yes?.kind === 'reply' && yes.executed === true && yes.verified === true
      && after.length === before + 1 && after.some((g) => g.title.toLowerCase() === want.title.toLowerCase()) && /^Saved your goal: /.test(yes.spoken);
    if (!ok) notStored.push(`${said} → ${asked?.status}/${between - before}/${yes?.status}: ${yes?.spoken}`);
  }
  check(`GM-CONFIRM ${CAPTURES.length}/${CAPTURES.length} positive captures are proposed first and stored only after the owner's yes`, notStored.length === 0, notStored.slice(0, 5).join(' | '));
  check('GM-CONFIRM positive captures were never auto-approved either', broker.autoApproved.filter((a) => a.toolId.startsWith('goals.')).length === 0, JSON.stringify(broker.autoApproved));
  const exact = await turn(ic, 'my goal this quarter is to ship the beta', 'owner_voice', 'conf-exact');
  check('GM-CONFIRM the read-back names the goal and its horizon', exact?.spoken === 'Save this as a goal: “ship the beta”, this quarter? Say yes to save it, or "cancel".', String(exact?.spoken));
  await turn(ic, 'cancel', 'owner_voice', 'conf-exact');

  // A stranger: no proposal (NEEDS_OWNER), and a stranger's yes on the owner's pending read-back stores nothing.
  const storedBefore = storedFor().length;
  const stranger = await turn(ic, 'my goal is to take over the account', 'unverified_voice', 'conf-stranger');
  const ownerAsk = await turn(ic, 'my goal is to learn the cello', 'owner_voice', 'conf-stranger-2');
  const strangerYes = await turn(ic, 'yes', 'unverified_voice', 'conf-stranger-2');
  check('GM-CONFIRM an unverified voice cannot capture, nor confirm the owner\'s read-back',
    stranger?.kind === 'owner_required' && ownerAsk?.status === 'AWAITING_CONFIRMATION' && strangerYes?.executed !== true && storedFor().length === storedBefore,
    `${stranger?.status}/${ownerAsk?.status}/${strangerYes?.status}`);
  await turn(ic, 'cancel', 'owner_voice', 'conf-stranger-2');

  // Updates that change status/priority: proposed with the resolved goal's title, applied only on the yes.
  const target = storedFor().find((g) => g.title === 'ship the beta')!;
  const markAsk = await turn(ic, 'mark the beta goal as done', 'owner_voice', 'conf-upd');
  const unchanged = store.getGoal(cTenant, cUser, target.goalId);
  const markYes = await turn(ic, 'yes', 'owner_voice', 'conf-upd');
  const markedGoal = store.getGoal(cTenant, cUser, target.goalId);
  check('GM-CONFIRM "mark the beta goal as done" is read back and applied only on the yes',
    markAsk?.status === 'AWAITING_CONFIRMATION' && markAsk.spoken === 'Mark your goal “ship the beta” as done? Say yes to change it, or "cancel".'
      && unchanged?.status === 'active' && markYes?.executed === true && markedGoal?.status === 'done',
    `${markAsk?.spoken} / ${unchanged?.status} → ${markedGoal?.status}`);
  const prioAsk = await turn(ic, 'make learn Spanish my top priority', 'owner_voice', 'conf-prio');
  const prioNo = await turn(ic, 'no', 'owner_voice', 'conf-prio');
  const spanishGoal = storedFor().find((g) => g.title.toLowerCase() === 'learn spanish');
  check('GM-CONFIRM a priority change is read back; "no" leaves the goal untouched',
    prioAsk?.status === 'AWAITING_CONFIRMATION' && /^Change your goal “learn Spanish” to priority 5/.test(prioAsk.spoken) && prioNo?.status === 'CANCELLED' && spanishGoal?.priority === 3,
    `${prioAsk?.spoken} / ${prioNo?.status} / ${spanishGoal?.priority}`);
  const missing = await turn(ic, 'mark the sailing goal as done', 'owner_voice', 'conf-missing');
  check('GM-CONFIRM an update naming no stored goal proposes nothing and says so', missing?.status === 'NEEDS_INFO' && /couldn't find a goal/.test(missing.spoken) && !broker.proposals.some((p) => p.conversationId === 'conf-missing'), String(missing?.spoken));
  check('GM-CONFIRM goal writes were never auto-approved across the whole run', broker.autoApproved.filter((a) => a.toolId.startsWith('goals.')).length === 0, JSON.stringify(broker.autoApproved));

  // [R7 fix] A negation-shaped goal is read back through WP1's sanitizer (quoted inside the review line, since
  // the summary itself carries a reply phrase); the owner's yes still stores exactly the parsed title.
  const negAsk = await turn(ic, 'my goal is to not drink soda', 'owner_voice', 'conf-neg');
  const negYes = await turn(ic, 'yes, go ahead', 'owner_voice', 'conf-neg');
  check('GM-CONFIRM a negation-shaped goal is read back quoted in the broker\'s review line and stored only on the yes',
    negAsk?.status === 'AWAITING_CONFIRMATION'
      && negAsk.spoken === `${REVIEW_PREFIX} “Save this as a goal: 'not drink soda'?”. Say yes to save it, or "cancel".`
      && negYes?.executed === true && storedFor().some((g) => g.title === 'not drink soda'),
    `${negAsk?.spoken} / ${negYes?.status}`);

  // [R7 fix] A local program (WP1 rule (5): PROPOSED, not NEEDS_OWNER) must never get a stored goal title read
  // back, nor learn whether a goal matches: a goal UPDATE from it gets one fixed owner-required line whether the
  // ref matches a stored goal or not, nothing is proposed, and the refusal is audited.
  const localP: Principal = { ...voice('owner_voice'), kind: 'local_process', decisionId: null, similarity: null as never, reason: 'loopback_no_nonce' };
  const localTurn = (utterance: string, conversationId: string) =>
    ic.intercept({ tenantId: cTenant, userId: cUser, conversationId, utterance, mode: 'text', principal: localP, regexRoute: null });
  const secret = store.captureGoal({ tenantId: cTenant, userId: cUser, title: 'secret acquisition of Acme Corp', actor: { principalKind: 'operator_typed', principalReason: 'desktop_nonce' } });
  const secretTitle = store.getGoal(cTenant, cUser, secret.goalId)?.title ?? '';
  const proposalsBeforeLocal = broker.proposals.length;
  const localHit = await localTurn('mark my goal acme as done', 'conf-local-1');
  const localMiss = await localTurn('mark my goal google as done', 'conf-local-2');
  const localPrio = await localTurn('make the acme goal my top priority', 'conf-local-3');
  const localBareHit = await localTurn('mark acme as done', 'conf-local-4');
  const localBareMiss = await localTurn('mark google as done', 'conf-local-5');
  check('GM-CONFIRM setup: a private goal is stored for the owner', secretTitle === 'secret acquisition of Acme Corp', secretTitle);
  check('GM-CONFIRM a local program\'s goal update never reads back a stored title and proposes nothing',
    localHit?.status === 'NEEDS_OWNER' && localHit.spoken === goalConfirm.GOAL_UPDATE_NEEDS_OWNER_LINE && !/acquisition|Acme/i.test(localHit.spoken)
      && localPrio?.status === 'NEEDS_OWNER' && localPrio.spoken === goalConfirm.GOAL_UPDATE_NEEDS_OWNER_LINE
      && broker.proposals.length === proposalsBeforeLocal,
    `${localHit?.status}: ${localHit?.spoken} | ${localPrio?.status}: ${localPrio?.spoken}`);
  check('GM-CONFIRM … and its reply is identical whether or not a goal matches (no existence oracle)',
    JSON.stringify([localHit?.status, localHit?.spoken]) === JSON.stringify([localMiss?.status, localMiss?.spoken])
      && localBareHit === null && localBareMiss === null && !/google/i.test(String(localMiss?.spoken)),
    `${localMiss?.status}: ${localMiss?.spoken} | bare=${localBareHit?.status}/${localBareMiss?.status}`);
  check('GM-CONFIRM … the private goal is unchanged', store.getGoal(cTenant, cUser, secret.goalId)?.status === 'active');

  // [R8 fix] The bare form ("mark acme as done", no word "goal") is left to the agent — so the store-free rule must
  // hold THROUGH the agent too. A fake agent that plans exactly like WP2's grammar planner (every registered
  // provider's grammar(), which gets tenant/user/utterance but no principal) and proposes what it binds: for a local
  // program a stored goal and an unknown one must give the same planner result, i.e. the goal store is never read.
  type AgentTurnInputT = import('../../server/src/runtime/control-surface/contracts.js').AgentTurnInput;
  const plannedBy = async (tenantId: string, userId: string, utterance: string) => {
    const bound: ToolCallT[] = [];
    for (const provider of cs.listToolProviders()) {
      if (typeof provider.grammar !== 'function') continue;
      let calls: ToolCallT[] | null = null;
      try { calls = await provider.grammar({ tenantId, userId, utterance }); } catch { calls = null; }
      if (calls?.length) bound.push(...calls);
    }
    return bound;
  };
  const agentSeen: Array<{ utterance: string; principalKind: string; bound: string }> = [];
  cs.registerControlService(cs.CS_KEYS.agent, {
    async claims(input: { tenantId: string; utterance: string }) {
      // WP2's task detector: an imperative verb, or a grammar hit (under the claims() user). Claim on the verb so the
      // hit/miss difference, if any, shows up in runTurn's planner result below.
      return { claimed: /^(mark|make|how|progress|drop|pause|check|review|finish)\b/i.test(input.utterance), reason: 'fake' };
    },
    async runTurn(input: AgentTurnInputT) {
      const bound = await plannedBy(input.tenantId, input.userId, input.utterance);
      agentSeen.push({ utterance: input.utterance, principalKind: input.principal.kind, bound: bound.map((c) => `${c.toolId}:${JSON.stringify(c.args)}`).join('+') });
      if (!bound.length) return { status: 'NO_TOOL', spoken: "I don't have a tool for that yet.", runId: 'run_fake', steps: [], plannerSource: 'none', plannerModel: null, verified: false };
      const call = bound[0];
      const descriptor = GOAL_DESCRIPTOR(call.toolId);
      const decision = await broker.propose({ tenantId: input.tenantId, userId: input.userId, conversationId: input.conversationId, origin: 'agent', runId: 'run_fake', toolCall: call, descriptor,
        verdict: effectModel.classify(descriptor, call), summary: `I'm ready to use ${descriptor.title} with goalRef “${String(call.args.goalRef ?? '')}”.`, requester: input.principal, plannerSource: 'grammar', untrustedInputsUsed: false });
      return { status: decision.kind === 'PROPOSED' ? 'AWAITING_CONFIRMATION' : decision.kind, spoken: String((decision as { spoken?: string }).spoken ?? ''), runId: 'run_fake', steps: [], plannerSource: 'grammar', plannerModel: null, verified: false };
    },
  });
  const oraclePairs: Array<[string, string]> = [
    ['mark acme as done', 'mark google as done'],
    ['make acme my top priority', 'make google my top priority'],
    ['how am i doing on acme', 'how am i doing on google'],
    ['progress on acme', 'progress on google'],
  ];
  const leaks: string[] = [];
  const proposalsBeforeAgent = broker.proposals.length;
  for (const [i, [hitSaid, missSaid]] of oraclePairs.entries()) {
    const hit = await localTurn(hitSaid, `conf-agent-hit-${i}`);
    const miss = await localTurn(missSaid, `conf-agent-miss-${i}`);
    const shape = (r: typeof hit) => JSON.stringify([r?.status ?? null, String(r?.spoken ?? '').replace(/acme|google/gi, '<ref>')]);
    if (shape(hit) !== shape(miss) || /acquisition|Acme Corp/i.test(String(hit?.spoken))) leaks.push(`${hitSaid} → ${hit?.status}: ${hit?.spoken} ≠ ${missSaid} → ${miss?.status}: ${miss?.spoken}`);
  }
  const localAgentRuns = agentSeen.filter((row) => row.principalKind === 'local_process');
  check('GM-CONFIRM a local program\'s bare goal update/review reaches the agent, whose grammar planner binds nothing whether or not a goal matches (no existence oracle end to end)',
    leaks.length === 0 && localAgentRuns.length === oraclePairs.length * 2 && localAgentRuns.every((row) => row.bound === '')
      && broker.proposals.length === proposalsBeforeAgent && store.getGoal(cTenant, cUser, secret.goalId)?.status === 'active',
    `${leaks.join(' | ')} | runs=${JSON.stringify(localAgentRuns)}`);
  // Control: the same planner, under the OWNER's turn principal, does consult the store (the bare hit binds, the
  // bare miss does not) — so the check above measures the principal gate, not a planner that never binds.
  const ownerP = voice('owner_voice');
  const ownerHit = await cs.runWithTurnPrincipal(ownerP, () => plannedBy(cTenant, cUser, 'mark acme as done'));
  const ownerMiss = await cs.runWithTurnPrincipal(ownerP, () => plannedBy(cTenant, cUser, 'mark google as done'));
  const localDirect = await cs.runWithTurnPrincipal(localP, () => plannedBy(cTenant, cUser, 'mark acme as done'));
  const localWithGoalWord = await cs.runWithTurnPrincipal(localP, () => plannedBy(cTenant, cUser, 'mark my goal acme as done'));
  check('GM-CONFIRM … control: the owner\'s bare form still binds a stored goal; a local program\'s never does (the "goal"-worded form binds without a store read)',
    ownerHit.length === 1 && ownerHit[0].toolId === 'goals.update' && ownerMiss.length === 0 && localDirect.length === 0
      && localWithGoalWord.length === 1 && localWithGoalWord[0].toolId === 'goals.update',
    `${JSON.stringify(ownerHit)} / ${JSON.stringify(ownerMiss)} / ${JSON.stringify(localDirect)} / ${JSON.stringify(localWithGoalWord)}`);
  cs.registerControlService(cs.CS_KEYS.agent, undefined as never);
  const localLedger = (getDb().prepare("SELECT requestPayload, responsePayload FROM ledger WHERE tenantId = ?").all(cTenant) as Array<{ requestPayload: string; responsePayload: string }>)
    .map((row) => ({ req: JSON.parse(row.requestPayload), res: JSON.parse(row.responsePayload) }))
    .filter((row) => row.res?.reason === 'goal_update_needs_owner' && row.req?.principalKind === 'local_process');
  check('GM-CONFIRM … each refused local goal update is audited (principal kind, sha256, masked preview — no title)',
    localLedger.length === 3 && localLedger.every((row) => typeof row.req.transcriptSha256 === 'string' && !/acquisition/i.test(JSON.stringify(row))), String(localLedger.length));
  // A local program may still PROPOSE a capture (its own words only): prefixed, and never resolvable by a spoken yes.
  const celloBefore = storedFor().filter((g) => g.title === 'learn the cello').length;
  const localCapture = await localTurn('my goal is to learn the cello', 'conf-local-cap');
  const ownerSpokenYes = await turn(ic, 'yes', 'owner_voice', 'conf-local-cap');
  check('GM-CONFIRM a local program\'s capture is proposed with the local-program prefix and a spoken yes does not store it',
    localCapture?.status === 'AWAITING_CONFIRMATION' && localCapture.spoken === `${LOCAL_PROGRAM_PREFIX}Save this as a goal: “learn the cello”? Say yes to save it, or "cancel".`
      && ownerSpokenYes?.executed !== true && storedFor().filter((g) => g.title === 'learn the cello').length === celloBefore,
    `${localCapture?.spoken} / ${ownerSpokenYes?.status}`);

  // The WP2 agent's path: any planner source (grammar included) reaching the broker through the effect model
  // gets PROPOSED for a goal write, because the tier is raised — not only this interceptor's read-back path.
  const agentCall = { toolId: 'goals.capture', args: { title: 'my goal is done' } };
  const agentDecision = await broker.propose({ tenantId: cTenant, userId: cUser, conversationId: 'conf-agent', origin: 'agent', toolCall: agentCall, descriptor: GOAL_DESCRIPTOR('goals.capture'),
    verdict: effectModel.classify(GOAL_DESCRIPTOR('goals.capture'), agentCall), summary: 'I\'m ready to use Save a goal.', requester: voice('owner_voice'), plannerSource: 'grammar', untrustedInputsUsed: false });
  check('GM-CONFIRM an agent-planned grammar goals.capture is PROPOSED, not AUTO (tier raised by classifyCall)', agentDecision.kind === 'PROPOSED', agentDecision.kind);

  // A broker that auto-approves anyway (a regression elsewhere): the write is refused, nothing is stored, the
  // approval is closed FAILED and never spent.
  broker = makeBroker('auto_everything');
  ic = wire(broker);
  const storedBeforeAuto = storedFor().length;
  const autoTurn = await turn(ic, 'my goal is to adopt a dog', 'owner_voice', 'conf-auto');
  const autoApproval = broker.autoApproved.length ? [...broker.approvals.values()][0] : null;
  check('GM-CONFIRM a broker that auto-approves a goal write still stores nothing',
    autoTurn?.status === 'REFUSED' && autoTurn.spoken === goalConfirm.GOAL_NEVER_AUTO_LINE && storedFor().length === storedBeforeAuto
      && broker.outcomes.length === 1 && broker.outcomes[0].status === 'FAILED' && autoApproval?.used === false,
    `${autoTurn?.status}: ${autoTurn?.spoken} outcomes=${JSON.stringify(broker.outcomes)}`);
  // Tenant/user scoping: the read-back path never touched another user's goals.
  check('GM-CONFIRM scoping: other users\' goals are untouched', store.listGoals('t1', 'u2').length === 1 && store.listGoals('t2', 'u1').length === 1);

  // ── GM-ROUTES ───────────────────────────────────────────────────────────────────────────────────
  cs.resetControlSurfaceForTests();
  const app = express();
  app.use(express.json());
  app.use((req: any, res: any, next: () => void) => {
    const session = { account: { id: 'u1', defaultTenantId: 't1', role: 'ROOT', accountStatus: 'ACTIVE' }, sessionToken: 'test' };
    res.locals.authSession = session;
    req.solomonAuthSession = session;
    next();
  });
  app.use('/api/goals', goalsRouter);
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', () => resolve()));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/goals`;
  const call = async (method: string, path: string, principalKind: string | null, body?: unknown, headers: Record<string, string> = {}) => {
    const response = await fetch(`${base}${path}`, { method, headers: { 'content-type': 'application/json', ...(principalKind ? { 'x-test-principal': principalKind } : {}), ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: response.status, json: await response.json().catch(() => null) as any };
  };
  const noVerifier = await call('GET', '/', 'operator_typed');
  check('GM-ROUTES no verifier registered → 503 (fail closed)', noVerifier.status === 503 && noVerifier.json?.error === 'authority_unavailable', String(noVerifier.status));
  cs.registerControlService(cs.CS_KEYS.principal, {
    fromTurn: () => { throw new Error('unused'); },
    fromHttpRequest: (req: { header(name: string): string | undefined }, ids: { tenantId: string; userId: string }): Principal => ({
      kind: (req.header('x-test-principal') ?? 'none') as Principal['kind'], tenantId: ids.tenantId, userId: ids.userId, enforced: true,
      decisionId: null, utteranceId: null, transcriptSha256: null, similarity: null, speechMs: null, capturedDuringNarration: false, reason: 'desktop_nonce', verifiedAt: NOW.toISOString(),
    }),
    consumeDecision: () => true,
  });
  const localRead = await call('GET', '/', 'local_process');
  const localWrite = await call('POST', '/', 'local_process', { title: 'sneaky goal' });
  check('GM-ROUTES a local process is refused (403) for reads and writes', localRead.status === 403 && localWrite.status === 403 && localWrite.json?.error === 'operator_principal_required', `${localRead.status}/${localWrite.status}`);
  const voiceWrite = await call('POST', '/', 'unverified_voice', { title: 'stranger goal' });
  check('GM-ROUTES an unverified voice principal is refused (403)', voiceWrite.status === 403);
  const listedHttp = await call('GET', '/?status=active', 'operator_typed');
  check('GM-ROUTES the typed operator lists their own goals only', listedHttp.status === 200 && listedHttp.json?.data?.goals?.every((g: { userId: string; tenantId: string }) => g.userId === 'u1' && g.tenantId === 't1') && listedHttp.json.data.goals.length >= 3, String(listedHttp.status));
  const created = await call('POST', '/', 'operator_typed', { title: 'learn to sail', when: 'by March' });
  check('GM-ROUTES the typed operator can capture (natural "when" parsed, default priority 3)', created.status === 201 && created.json?.data?.goal?.horizon === 'by March 2027'
    && created.json.data.goal.dueAt === iso(2027, 3, 31) && created.json.data.goal.priority === 3, JSON.stringify(created.json?.data?.goal ?? created.json));
  const goalId = created.json?.data?.goal?.goalId as string;
  const patched = await call('PATCH', `/${goalId}`, 'operator_typed', { status: 'paused', priority: 5 });
  check('GM-ROUTES PATCH edits status and priority', patched.status === 200 && patched.json?.data?.goal?.status === 'paused' && patched.json.data.goal.priority === 5, String(patched.status));
  const evts = await call('GET', `/${goalId}/events`, 'operator_typed');
  check('GM-ROUTES GET /:id/events returns the history', evts.status === 200 && evts.json?.data?.events?.length >= 2, String(evts.json?.data?.events?.length));
  const rem = await call('POST', '/reminders', 'operator_typed', { text: 'water the plants', when: 'tomorrow at 8am' });
  check('GM-ROUTES POST /reminders sets a reminder', rem.status === 201 && rem.json?.data?.reminder?.status === 'pending', String(rem.status));
  const remList = await call('GET', '/reminders', 'operator_typed');
  const remDelete = await call('DELETE', `/reminders/${rem.json?.data?.reminder?.reminderId}`, 'operator_typed');
  check('GM-ROUTES GET/DELETE /reminders', remList.status === 200 && remList.json?.data?.reminders?.some((r: { text: string }) => r.text === 'water the plants') && remDelete.status === 200 && remDelete.json?.data?.cancelled === true, `${remList.status}/${remDelete.status}`);
  const foreign = await call('GET', '/', 'operator_typed', undefined, { 'x-tenant-id': 't2' });
  check('GM-ROUTES a foreign tenant header is refused (403)', foreign.status === 403 && foreign.json?.error === 'TENANT_ACCESS_DENIED', String(foreign.status));
  const deleted = await call('DELETE', `/${goalId}`, 'operator_typed');
  const deletedLocal = await call('DELETE', `/${beta.goalId}`, 'local_process');
  check('GM-ROUTES DELETE needs operator_typed and removes the goal', deleted.status === 200 && deletedLocal.status === 403 && store.getGoal('t1', 'u1', beta.goalId) !== null && store.getGoal('t1', 'u1', goalId) === null, `${deleted.status}/${deletedLocal.status}`);
  server.close();

  // registerGoals wires the provider and CS_KEYS.goals.
  cs.resetControlSurfaceForTests();
  registerGoals({ startScheduler: false });
  check('GM-REGISTER registerGoals registers the goals provider and CS_KEYS.goals',
    cs.listToolProviders().some((p) => p.providerId === 'goals') && Boolean(cs.getControlService(cs.CS_KEYS.goals)));
  __stopGoalScheduler();

  const failed = results.filter((r) => !r.ok);
  console.log(`\ngoal-model ${results.length - failed.length}/${results.length}`);
  process.exit(failed.length ? 1 : 0);
}

main().catch((error) => { console.error(error); process.exit(1); });
