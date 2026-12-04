#!/usr/bin/env tsx
/**
 * IDEATE → SELECT → BUILD — the companion mode that can hand off to a governed build.
 *
 * Proves the extension to the long-form no-task companion mode:
 *   1. A companion conversation surfaces ≥2 CANDIDATE IDEAS (captured to a durable local
 *      list tied to the conversation), while plain chat turns capture nothing.
 *   2. SELECTING one ("build that", "let's build the second idea") creates a PROPOSED
 *      build that REFERENCES the discussed idea.
 *   3. The build stays PROPOSED (executed:false) until an explicit operator confirm —
 *      a confirm attempt WITHOUT operatorConfirmed is refused and nothing runs.
 *   4. On confirm, it ROUTES to the governed build path (codegen) and only then executes.
 *
 * The build runner is injected, so the whole capture → select → confirm loop runs with
 * no codegen engine.
 *
 * Run: node --experimental-sqlite ./server/node_modules/tsx/dist/cli.mjs tests/companion-ideation/run.ts
 */
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  CompanionIdeationRuntime,
  createCompanionIdeationSession,
  detectCandidateIdea,
  resolveSelectionOrdinalHint,
  isIdeationTurn,
  COMPANION_IDEATION_CONTRACT,
  type ProposedBuild,
} from '../../server/src/runtime/companion-ideation.ts';

let passed = 0;
function ok(name: string): void { passed += 1; console.log(`  ok  ${name}`); }

async function main(): Promise<void> {
  const store = join(mkdtempSync(join(tmpdir(), 'ideation-')), 'store.json');
  const rt = new CompanionIdeationRuntime(store);
  rt.resetForTests();
  const conv = 'conv-harvest-night';

  // ── 1) Detection is precise: ideas in, selections/chat out ────────────────────────
  assert.ok(detectCandidateIdea('what if we built a tide-chart widget for the dock')?.text.includes('tide-chart'));
  assert.ok(detectCandidateIdea('maybe we could build a little inventory tracker')?.text.includes('inventory tracker'));
  assert.ok(detectCandidateIdea('idea: a one-page menu site for the taco truck')?.text.includes('menu site'));
  assert.equal(detectCandidateIdea('i had a rough day'), null, 'a reflection is not an idea');
  assert.equal(detectCandidateIdea('build the second idea'), null, 'a selection is not a fresh idea');
  ok('CI-01 candidate-idea detection captures proposing turns, ignores chat and selections');

  assert.equal(resolveSelectionOrdinalHint('build that'), -1);
  assert.equal(resolveSelectionOrdinalHint("let's build the second idea"), 2);
  assert.equal(resolveSelectionOrdinalHint('build idea 1'), 1);
  assert.equal(resolveSelectionOrdinalHint('build the last one'), -1);
  assert.equal(resolveSelectionOrdinalHint('what if we built a widget'), null, 'a proposing turn is not a selection');
  ok('CI-02 selection resolves ordinals, relative markers, and rejects proposing turns');

  // ── 2) A conversation surfaces ≥2 candidate ideas, durably, in order ──────────────
  const session = createCompanionIdeationSession(conv, rt);
  const t1 = session.offerTurn("i've been thinking about the harvest"); // pure chat
  assert.equal(t1.kind, 'chat');
  const t2 = session.offerTurn('what if we built a tide-chart widget for the dock');
  assert.equal(t2.kind, 'idea-captured');
  assert.equal(t2.idea?.ordinal, 1);
  const t3 = session.offerTurn('maybe we could build a little inventory tracker for the shed');
  assert.equal(t3.kind, 'idea-captured');
  assert.equal(t3.idea?.ordinal, 2);
  const ideas = session.ideas;
  assert.equal(ideas.length, 2, 'exactly two candidate ideas captured');
  assert.ok(ideas[0].text.includes('tide-chart') && ideas[1].text.includes('inventory tracker'));
  assert.equal(isIdeationTurn("i've been thinking about the harvest"), false, 'plain chat is not an ideation turn');
  ok('CI-03 a companion conversation surfaces ≥2 candidate ideas, tied to the conversation in order');

  // ── 3) Selecting one creates a PROPOSED build referencing the discussed idea ───────
  const selectTurn = session.offerTurn("let's build the second idea");
  assert.equal(selectTurn.kind, 'build-proposed');
  const build = selectTurn.build as ProposedBuild;
  assert.equal(build.state, 'PROPOSED');
  assert.equal(build.executed, false, 'a proposed build has NOT executed');
  assert.equal(build.ideaOrdinal, 2);
  assert.ok(build.ideaText.includes('inventory tracker'), 'the build references the discussed idea');
  assert.equal(build.buildLane, 'codegen', 'routed to the existing governed build path');
  assert.equal(build.requiresGovernedExecution, true);
  ok('CI-04 selecting the second idea creates a PROPOSED build referencing that idea (executed:false)');

  // ── 4) The build STAYS PROPOSED until an explicit operator confirm ────────────────
  let buildRan = false;
  const runBuild = async (b: ProposedBuild) => { buildRan = true; return { ok: true, ref: `codegen_${b.ideaOrdinal}` }; };

  // A confirm attempt WITHOUT operatorConfirmed is refused — nothing runs.
  const refused = await rt.confirmBuild({ buildId: build.buildId, operatorConfirmed: false, runBuild });
  assert.equal(refused.status, 'REFUSED');
  assert.equal(refused.executed, false);
  assert.equal(refused.routedTo, null);
  assert.equal(buildRan, false, 'the injected build runner was NEVER invoked without confirm');
  assert.equal(rt.getBuild(build.buildId)?.state, 'PROPOSED', 'the build is still PROPOSED');
  ok('CI-05 without operator confirm the build stays PROPOSED and nothing is built');

  // ── With an explicit confirm, it routes to the build path and executes ────────────
  const built = await session.confirm(build.buildId, runBuild);
  assert.equal(built.status, 'BUILT');
  assert.equal(built.executed, true);
  assert.equal(built.routedTo, 'codegen', 'confirmed build routed to the codegen build path');
  assert.equal(buildRan, true, 'the build runner was invoked only after confirm');
  const finalBuild = rt.getBuild(build.buildId);
  assert.equal(finalBuild?.state, 'BUILT');
  assert.equal(finalBuild?.operatorConfirmed, true);
  assert.ok(finalBuild?.buildResultRef?.startsWith('codegen_'), 'a real build result reference is recorded');
  ok('CI-06 an explicit confirm routes the build to codegen and executes it');

  // ── 5) Contract invariants are asserted as data ───────────────────────────────────
  assert.equal(COMPANION_IDEATION_CONTRACT.proposedBuildExecutedFalseUntilConfirm, true);
  assert.equal(COMPANION_IDEATION_CONTRACT.buildRunsOnlyAfterOperatorConfirm, true);
  assert.equal(COMPANION_IDEATION_CONTRACT.neverBuildsSilently, true);
  assert.equal(COMPANION_IDEATION_CONTRACT.routesToExistingGovernedBuildPath, true);
  ok('CI-07 the ideation contract encodes the propose→confirm build invariant');

  console.log(`\nCOMPANION_IDEATION_TESTS PASS (${passed} checks)`);
}

main().catch((error) => { console.error(error); process.exit(1); });
