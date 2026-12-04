import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.NODE_ENV = 'test';
process.env.SOLOMON_DATA_DIR = join(mkdtempSync(join(tmpdir(), 'solomon-concert-')), 'data');

// THE ENGINE CONCERT REACHES THE LIVE TURN.
//
// runEngineTandem was written, tested and soak-scripted — and had ZERO production callers.
// Every reference to it outside its own module was a comment. So on a real turn the only
// thing an engine box ever received was an `engine_planned` routing prior ("Conductor
// assessed codegen for this turn"), which the publisher itself documents as NOT engine
// execution and NOT engine-produced knowledge. The operator watched a dashboard of engines
// narrating that they had been considered while the work stayed invisible (observed
// 2026-09-22). These checks pin the wiring AND the three things that make it safe to run on
// the main turn path of an 8 GB box.

import {
  runEngineConcertForTurn, shouldRunConcert, concertPhaseFor,
  CONCERT_MAX_ENGINES, CONCERT_NEVER_EXECUTE,
} from '../../server/src/runtime/engine-concert-turn.js';

let pass = 0;
const planned = 11;
function check(id: string, ok: boolean, detail: string): void {
  console.log(`  ${ok ? 'PASS' : 'FAIL'} ${id} ${detail}`);
  if (ok) pass++;
}

const BUILD = 'design a poster for Valley Titans and code me a landing page for it';
const ctxFor = (transcript: string) => ({
  tenantId: 'primary', userId: 'operator', conversationId: 'concert-test', transcript,
}) as any;

async function main(): Promise<void> {
  console.log('\n=== ENGINE CONCERT ON A LIVE TURN ===\n');

  // ── When it may run at all ───────────────────────────────────────────────────
  check('ECT-01', shouldRunConcert({ ctx: ctxFor(BUILD), primaryRoute: 'codegen', awaitingAnswer: false }) === true,
    'a multi-engine build with a dispatched primary route fans out');
  check('ECT-02', shouldRunConcert({ ctx: ctxFor(BUILD), primaryRoute: 'codegen', awaitingAnswer: true }) === false,
    'a turn that ASKED the operator something never fans out — Solomon is waiting, not working');
  check('ECT-03', shouldRunConcert({ ctx: ctxFor(BUILD), primaryRoute: null, awaitingAnswer: false }) === false,
    'no primary route dispatched → no concert (nothing to supplement)');
  check('ECT-04', shouldRunConcert({ ctx: ctxFor('what is the square root of 995'), primaryRoute: 'question', awaitingAnswer: false }) === false,
    'an ordinary single-engine question does not pay for a concert it does not need');

  // ── What it asks the tandem for ──────────────────────────────────────────────
  let seen: any = null;
  const spy = async (_ctx: any, options: any) => {
    seen = options;
    return { activated: true, activatedByCommand: true, routes: [], engines: [], engineCount: 0, executedCount: 0, grounding: null, board: { tiles: [] } } as any;
  };
  await runEngineConcertForTurn({ ctx: ctxFor(BUILD), primaryRoute: 'codegen', awaitingAnswer: false, dispatch: spy });

  check('ECT-05', Array.isArray(seen?.excludeRoutes) && seen.excludeRoutes.includes('codegen'),
    `the PRIMARY route is excluded so it cannot run twice (excludeRoutes=${JSON.stringify(seen?.excludeRoutes)})`);
  check('ECT-06', CONCERT_NEVER_EXECUTE.every((r) => seen?.neverExecuteRoutes?.includes(r)),
    `writes may plan but never commit here (neverExecuteRoutes=${JSON.stringify(seen?.neverExecuteRoutes)})`);
  check('ECT-07', seen?.maxEngines === CONCERT_MAX_ENGINES && CONCERT_MAX_ENGINES <= 4,
    `fan-out is bounded at ${seen?.maxEngines} engines`);

  // ── What it publishes ────────────────────────────────────────────────────────
  // The dashboard's truth invariant: only real produced output may read PRODUCED. A
  // proposal, a question or a routing prior must not be dressed as a rendered result.
  const mixed = async () => ({
    activated: true, activatedByCommand: true, routes: [], engineCount: 4, executedCount: 1, grounding: null, board: { tiles: [] },
    engines: [
      { engine: 'CodeGen', route: 'codegen', status: 'EXECUTED', spoken: 'Built and verified 22 files.', executed: true, artifactId: 'sol_art_1', requiresConfirmation: false },
      { engine: 'Media', route: 'create', status: 'NEEDS_INPUT', spoken: 'What is the specific moment this should communicate?', executed: false, requiresConfirmation: false, question: 'What is the specific moment this should communicate?' },
      { engine: 'CRM', route: 'crm', status: 'PROPOSED', spoken: 'Say go ahead to write it.', executed: false, requiresConfirmation: true },
      { engine: 'Research', route: 'research', status: 'NO_DISPATCH', spoken: '', executed: false, requiresConfirmation: false },
    ],
  }) as any;

  const published = await runEngineConcertForTurn({ ctx: ctxFor(BUILD), primaryRoute: 'question', awaitingAnswer: false, dispatch: mixed });

  check('ECT-08', published.length === 3 && !published.some((p) => p.engine === 'research'),
    `an engine that did nothing publishes nothing (${published.length} publications, NO_DISPATCH dropped)`);

  const byEngine = Object.fromEntries(published.map((p) => [p.engine, p]));
  check('ECT-09', byEngine.codegen?.phase === 'executed' && byEngine.codegen?.meta.executionObserved === true
    && String(byEngine.codegen?.message).includes('22 files'),
    'real produced output reaches its box as executed, with the engine\'s own words');
  check('ECT-10', byEngine.create?.phase === 'asked' && byEngine.create?.meta.executionObserved === false
    && String(byEngine.create?.message).includes('moment'),
    'an engine that needs an answer shows THE QUESTION, not an empty box — and is never marked produced');
  check('ECT-11', byEngine.crm?.phase === 'proposed' && byEngine.crm?.meta.executionObserved === false,
    'a write shows its proposal and is never marked produced');

  // A defensive check on the phase mapping the boxes read.
  const mapped = concertPhaseFor('EXECUTED', false);
  if (mapped !== 'failed') { console.log(`  FAIL ECT-XX an EXECUTED plan that did not execute must read failed, got ${mapped}`); process.exit(1); }

  console.log(`\n=== ENGINE CONCERT ON A LIVE TURN: ${pass}/${planned} passed ===\n`);
  if (pass !== planned) { console.error(`INCOMPLETE: ${pass}/${planned}`); process.exit(1); }
}

main().catch((e) => { console.error(e); process.exit(1); });
