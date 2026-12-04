import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = fileURLToPath(new URL('../..', import.meta.url));
mkdirSync(join(repo, '.test-runtime'), { recursive: true });
const root = mkdtempSync(join(repo, '.test-runtime/workspace-routing-'));
Object.assign(process.env, { NODE_ENV: 'test', SOLOMON_RUNTIME_ROOT: root, SOLOMON_DATA_DIR: join(root, 'data'),
  SOLOMON_SECURE_ROOT: join(root, 'secure'), SOLOMON_ENV_PATH: join(root, 'no-env'), SOLOMON_INTERNET_ACCESS: '0' });
globalThis.fetch = (async () => { throw new Error('Network is forbidden in this routing fixture.'); }) as typeof fetch;

async function main() {
  const { initDb } = await import('../../server/src/storage/db.js');
  const { createTenant } = await import('../../server/src/storage/tenants.js');
  const { planMultiStep } = await import('../../server/src/runtime/multi-step-planner.js');
  const { inferWorkflowRoute } = await import('../../server/src/runtime/governed-voice-workflow.js');
  const { shouldUseSystemStatusSummary } = await import('../../server/src/runtime/governed-conversation-service.js');
  initDb(); createTenant('fixture', 'Synthetic routing');
  const ctx = (transcript: string) => ({ tenantId: 'fixture', userId: 'fixture-user', conversationId: `fixture-${Date.now()}`, transcript });
  const plans = [
    'The workspace keeps fetching worker and engine status. Make it react when workers, jobs and installed engines change, including after reconnects. Show what is actually running without claiming an installed file is a healthy engine. How should we do that?',
    'How should we replace the workspace status polling with worker, installation and process events?',
    'The workspace needs engine status without polling. What is the plan?',
    'Show runtime status changes without polling, but what needs fixing?',
  ];
  for (const text of plans) { assert.equal(shouldUseSystemStatusSummary(text), false, text); assert.equal(inferWorkflowRoute(text, ''), 'decision', text); }
  for (const text of ['status', 'are you okay', 'how is everything', 'is anything down', 'are the engines working'])
    assert.equal(shouldUseSystemStatusSummary(text), true, text);
  console.log('PASS implementation plans retain the decision lane and genuine health questions keep their summary');
  const snippets = [
    'Write a Node TypeScript helper that records the artifact paths a synchronous inventory reads, then watches those paths without polling. It must notice files created under missing directories and atomic replacements, refresh watches after directory changes, coalesce notifications, and close everything when the last subscriber leaves.',
    'Write a Node TypeScript helper that records which installation paths a pure inventory reads, then watches those paths without polling. Handle missing paths, parent directories, symlinks and cleanup.',
    'Write a TypeScript function that opens a file, then reads its lines and returns the count.',
    'Write a JavaScript function that validates input and then returns the result.',
  ];
  for (const text of snippets) {
    const plan = await planMultiStep(ctx(text));
    assert.equal(plan.hops.length, 1, text); assert.equal(plan.hops[0].route, 'codegen');
    assert.equal(plan.hops[0].segment, text); assert.equal(plan.multiStep, false);
  }
  console.log('PASS third-person helper behavior remains one intact code request');
  for (const text of ['build a website, then deploy it to cloudflare', 'build a website and then deploy it to cloudflare',
    'build a website, afterwards deploy it to cloudflare', 'build a website; deploy it to cloudflare']) {
    const plan = await planMultiStep(ctx(text));
    assert.equal(plan.hops.length, 2, text); assert.ok(plan.hops.every((hop) => hop.requiresConfirmation));
    assert.equal(plan.hops[1].consumesArtifactFromHop, 0);
  }
  console.log('PASS genuine imperative sequences retain separate approval and upstream artifact gates');
  const crm = await planMultiStep(ctx('give me my revenue brief and next best sales action'));
  assert.equal(crm.hops.length, 1); assert.equal(crm.hops[0].route, 'crm');
  console.log('PASS next-best-action noun stays in the same CRM read');
  console.log('WORKSPACE_ROUTING_PASS 4/4');
}
main().then(() => process.exit(0), (error) => { console.error(error); process.exit(1); });
