// A code snippet the 8 GB box could not write (the coder was held for memory) must never read as DONE.
// Operator screenshot 2026-10-01: a CODE task showed "DONE" with "the 8GB coder residency contract held the
// coder…" as its result. The answer now says it plainly, and the background task built from it FAILS with a
// short human reason.
// Run: node --experimental-sqlite ./server/node_modules/tsx/dist/cli.mjs tests/snippet-held-for-memory/run.ts
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(fileURLToPath(new URL('.', import.meta.url)), '..', '..');
process.env.SOLOMON_DATA_DIR = join(mkdtempSync(join(tmpdir(), 'solomon-snippet-held-')), 'data');

async function main(): Promise<void> {
  const snippet = await import('../../server/src/runtime/codegen-snippet.js');
  const lane = await import('../../server/src/runtime/heavy-lane-async.js');
  const held = {
    request: { language: 'typescript' }, code: null, attempts: 1, model: 'qwen2.5-coder:1.5b',
    verdict: { verified: false, checks: [], problem: 'the local coder model returned nothing usable (the 8GB coder residency contract held the coder, so it was not called (Heavy work was not started because memory pressure is still active. Retry after pressure clears.))' },
  } as never;
  const spoken = snippet.formatSnippetAnswer(held);
  assert.match(spoken, /memory is tight/i, 'says what happened in plain words');
  assert.doesNotMatch(spoken, /residency|contract|pressure is still active/i, 'no engine internals in the answer');
  assert.equal(snippet.snippetNotWrittenReason(held), 'memory is tight right now, so the local coder waited');

  // The route answer carries the failure, and the service maps it onto the lane outcome in BOTH lanes.
  const dispatch = readFileSync(join(root, 'server', 'src', 'runtime', 'route-dispatch.ts'), 'utf8');
  assert.match(dispatch, /result\.code \? \{\} : \{ failed: snippetNotWrittenReason\(result\) \}/, 'a snippet with no code is a failed ANSWER');
  const service = readFileSync(join(root, 'server', 'src', 'runtime', 'governed-conversation-service.ts'), 'utf8');
  assert.equal((service.match(/out\.error = plan\.failed \?\? null;/g) ?? []).length, 2, 'both lane builders carry plan.failed into the outcome');

  // A backgrounded lane whose outcome carries that error FAILS the task (never "done").
  const delivered = await new Promise<{ status: string; readyLine: string | null }>((resolve) => {
    void lane.raceHeavyLane({
      tenantId: 'primary', conversationId: 'conv-held', route: 'codegen', kind: 'codegen', transcript: 'a typescript function markdownToHtml(src)', budgetMs: 1,
      work: () => new Promise((r) => setTimeout(() => r({
        spoken, spokenKind: 'engine-report', executed: false, artifactId: null, awaitingSlotId: null, awaitingConfirmation: false,
        evidence: null, confidence: null, output: null, error: snippet.snippetNotWrittenReason(held),
      }), 20)),
      onDelivered: (task) => resolve({ status: task.status, readyLine: task.readyLine ?? null }),
    });
  });
  assert.equal(delivered.status, 'failed', 'the CODE task is failed, not DONE');
  assert.match(delivered.readyLine ?? '', /memory is tight right now, so the local coder waited/, 'its tracker line gives the plain reason');
  console.log('SNIPPET_HELD_FOR_MEMORY_PASS: plain answer, failed task, plain tracker line');
}

main().catch((error) => { console.error(error); process.exit(1); });
