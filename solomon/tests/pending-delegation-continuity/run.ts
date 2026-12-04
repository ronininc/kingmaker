// A helper choice cannot replace the production command it belongs to. Hermetic:
// the helper and route planner are injected, so no model, browser, network, or
// production engine is touched.
//
// NOTE (snippet lane): since 187492ea "write TypeScript code for X" is a LOCAL code-snippet
// request (codegen-snippet.ts — written by the local coder and executed before it is shown),
// so composeDelegationRequest correctly returns null for it. The generate-code continuity
// cases below use "implement … in TypeScript", which still reaches the generate-code
// delegation lane; PDC-00 pins that split so neither lane silently swallows the other.
import assert from 'node:assert/strict';
import { createResultsHarness, initMetaGovernanceTestRuntime } from '../meta-governance/setup.js';

initMetaGovernanceTestRuntime('pending-delegation-continuity-');
const h = createResultsHarness('PENDING DELEGATION CONTINUITY');
h.start();

async function main(): Promise<void> {
  const { composeDelegationRequest } = await import('../../server/src/runtime/delegation-lane.js');
  const { __resetPendingIntents, consumeSlotAnswer } = await import('../../server/src/runtime/pending-intent.js');
  const { continueDelegatedProduction, localRouteForDelegatedProduction } = await import('../../server/src/routes/conversation.js');

  const request = (goal: string) => {
    const value = composeDelegationRequest(goal);
    assert.ok(value, `expected a delegated production request for: ${goal}`);
    return value;
  };
  const poster = request('create a poster for the Ronin fall launch');
  const website = request('build a website for the Ronin studio');
  const code = request('implement a bounded job scheduler in TypeScript');
  const { classifyDelegationIntent } = await import('../../server/src/runtime/delegation-lane.js');

  h.check('PDC-00 a code snippet stays local; a code implementation delegates',
    composeDelegationRequest('write TypeScript code for a bounded job scheduler') === null
      && /snippet/.test(classifyDelegationIntent('write TypeScript code for a bounded job scheduler').reason)
      && code.kind === 'generate-code',
    `snippet→local, implement→${code.kind}`);

  h.check('PDC-01 build route mapping is deterministic',
    localRouteForDelegatedProduction(website) === 'codegen'
      && localRouteForDelegatedProduction(poster) === 'create'
      && localRouteForDelegatedProduction(code) === 'codegen',
    'website→codegen, poster→create, generate-code→codegen');

  let helperCalls = 0;
  let plannedRoute = '';
  let plannedTranscript = '';
  const declined = await continueDelegatedProduction({
    tenantId: 'primary', userId: 'operator', conversationId: 'conv-poster-decline', request: poster, confirmed: false,
  }, {
    executeHelper: async () => { helperCalls += 1; throw new Error('helper must not run'); },
    plan: async (route, ctx) => {
      plannedRoute = route; plannedTranscript = ctx.transcript;
      return { kind: 'READY', spoken: 'ready', execute: async () => ({ spoken: 'Poster produced.', executed: true, artifactId: 'poster-1', output: { title: 'Ronin fall launch' } }) };
    },
  });
  h.check('PDC-02 declining the helper runs the original poster locally',
    declined.kind === 'EXECUTED' && declined.route === 'create' && declined.exec.executed
      && plannedRoute === 'create' && plannedTranscript === poster.plan.goal && helperCalls === 0,
    JSON.stringify({ kind: declined.kind, plannedRoute, plannedTranscript, helperCalls }));
  h.check('PDC-03 local artifact retains continuity instead of becoming Untitled',
    declined.kind === 'EXECUTED'
      && declined.exec.output?.originalTask === poster.plan.goal
      && declined.exec.output?.taskContinuity === 'PRESERVED'
      && (declined.exec.output?.helper as { status?: string })?.status === 'DECLINED_BY_OPERATOR',
    declined.kind === 'EXECUTED' ? JSON.stringify(declined.exec.output) : declined.kind);

  let localRunsAfterThrow = 0;
  const helperThrew = await continueDelegatedProduction({
    tenantId: 'primary', userId: 'operator', conversationId: 'conv-poster-helper-throw', request: poster, confirmed: true,
  }, {
    executeHelper: async () => { throw new Error('membership browser timed out'); },
    plan: async (route, ctx) => ({
      kind: 'READY', spoken: `${route}:${ctx.transcript}`,
      execute: async () => { localRunsAfterThrow += 1; return { spoken: 'Poster produced locally.', executed: true, artifactId: 'poster-2' }; },
    }),
  });
  h.check('PDC-04 helper transport failure cannot consume the original build',
    helperThrew.kind === 'EXECUTED' && helperThrew.exec.executed && localRunsAfterThrow === 1
      && helperThrew.helper.status === 'FAILED',
    JSON.stringify({ kind: helperThrew.kind, localRunsAfterThrow }));

  const helperFailureResult = {
    brain: 'claude', helperAttempted: true, grounded: null, cloudDecision: 'requested',
    result: { taskId: 'task-1', brain: 'claude', status: 'BRAIN_ERROR', approved: false, advisory: true, output: '{"concept":"rejected advice"}', acceptance: [], reason: 'failed', redactions: [] },
  } as never;
  let localRunsAfterFailure = 0;
  const helperFailed = await continueDelegatedProduction({
    tenantId: 'primary', userId: 'operator', conversationId: 'conv-poster-helper-failed', request: poster, confirmed: true,
  }, {
    executeHelper: async () => helperFailureResult,
    plan: async () => ({ kind: 'READY', spoken: 'ready', execute: async () => { localRunsAfterFailure += 1; return { spoken: 'Local media complete.', executed: true }; } }),
  });
  h.check('PDC-05 a returned helper failure still runs Solomon locally and cannot influence it',
    helperFailed.kind === 'EXECUTED' && localRunsAfterFailure === 1 && helperFailed.helper.status === 'BRAIN_ERROR'
      && helperFailed.helper.advisoryUsed === false,
    JSON.stringify({ kind: helperFailed.kind, localRunsAfterFailure }));

  const designAdvice = JSON.stringify({
    concept: 'Editorial precision', visualDirection: 'Warm metal on charcoal',
    sections: ['Proof', 'Services'], interactions: ['Mobile navigation'],
    contentConstraints: ['Unknown facts stay unknown'],
  });
  const helperSuccess = {
    brain: 'claude', helperAttempted: true, grounded: null, cloudDecision: 'requested', receiptId: 'helper-proof-1',
    result: { taskId: 'task-2', brain: 'claude', status: 'ACCEPTED', approved: true, advisory: true, output: designAdvice, acceptance: [], reason: 'accepted', redactions: [] },
  } as never;
  let websiteContext = '';
  const websiteBuilt = await continueDelegatedProduction({
    tenantId: 'primary', userId: 'operator', conversationId: 'conv-site-helper', request: website, confirmed: true,
  }, {
    executeHelper: async () => helperSuccess,
    plan: async (route, ctx) => {
      websiteContext = String(ctx.helperAdvisoryText ?? '');
      assert.equal(route, 'codegen');
      assert.equal(ctx.transcript, website.plan.goal);
      assert.equal(ctx.preferDeterministicGenerator, true);
      return { kind: 'READY', spoken: 'ready', execute: async () => ({ spoken: 'Website built and checked.', executed: true, artifactId: 'site-1' }) };
    },
  });
  h.check('PDC-06 successful helper advice supplements the authoritative website build',
    websiteBuilt.kind === 'EXECUTED' && websiteBuilt.exec.executed && websiteBuilt.helper.advisoryUsed
      && websiteContext.includes('Editorial precision'),
    JSON.stringify({ kind: websiteBuilt.kind, advisory: websiteContext }));

  const codeHelperSuccess = {
    ...helperSuccess,
    result: { ...helperSuccess.result, taskId: 'task-3', output: 'export const bounded = (n: number) => Math.max(0, n);' },
  } as never;
  let codeContext = '';
  const codeBuilt = await continueDelegatedProduction({
    tenantId: 'primary', userId: 'operator', conversationId: 'conv-code-helper', request: code, confirmed: true,
  }, {
    executeHelper: async () => codeHelperSuccess,
    plan: async (route, ctx) => {
      codeContext = String(ctx.helperAdvisoryText ?? '');
      assert.equal(route, 'codegen');
      assert.equal(ctx.transcript, code.plan.goal);
      assert.equal(ctx.preferDeterministicGenerator, undefined);
      return { kind: 'READY', spoken: 'ready', execute: async () => ({ spoken: 'Code generated and checked.', executed: true, artifactId: 'code-1' }) };
    },
  });
  h.check('PDC-07 generate-code also preserves the task and treats helper code as advice',
    codeBuilt.kind === 'EXECUTED' && codeBuilt.exec.executed && codeBuilt.helper.advisoryUsed
      && codeContext.includes('export const bounded'),
    JSON.stringify({ kind: codeBuilt.kind, advisory: codeContext }));

  __resetPendingIntents();
  let executedWhileNeeds = false;
  const needs = await continueDelegatedProduction({
    tenantId: 'primary', userId: 'operator', conversationId: 'conv-media-needs', request: poster, confirmed: false,
  }, {
    plan: async () => ({ kind: 'NEEDS', slotId: 'human.media.purposeAudience', question: 'Who is this for?' }),
    executeHelper: async () => { throw new Error('must not run'); },
  });
  const joined = consumeSlotAnswer('conv-media-needs', 'restaurant owners');
  h.check('PDC-08 creative NEEDS arms the normal slot continuation with the original task',
    needs.kind === 'NEEDS' && !executedWhileNeeds && joined?.route === 'create'
      && joined.slotId === 'human.media.purposeAudience'
      && joined.transcript.startsWith(poster.plan.goal)
      && joined.answer === 'restaurant owners',
    JSON.stringify({ needs, joined, executedWhileNeeds }));

  const other = request('research ten competitors in Phoenix');
  const ignored = await continueDelegatedProduction({
    tenantId: 'primary', userId: 'operator', conversationId: 'conv-research', request: other, confirmed: false,
  }, { plan: async () => { throw new Error('must not plan'); } });
  h.check('PDC-09 non-production delegation behavior stays outside this continuation', ignored.kind === 'NOT_APPLICABLE', ignored.kind);

  h.finish();
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
