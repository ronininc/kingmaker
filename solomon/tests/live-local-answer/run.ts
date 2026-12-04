import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
process.env.NODE_ENV = 'test';
process.env.SOLOMON_DATA_DIR = join(mkdtempSync(join(tmpdir(), 'solomon-exact-')), 'data');
process.env.SOLOMON_NIM_ENABLED = '0';
// This tests the real turn service with no internet or local model server.
const calls: string[] = [];
globalThis.fetch = (async (url: unknown) => { calls.push(String(url)); throw new Error('Offline regression test'); }) as typeof fetch;
async function main() {
const { initDb } = await import('../../server/src/storage/db.js');
const { initCommandRuntimeStorage } = await import('../../server/src/storage/evidence-runtime.js');
const { initDigitalTwinStorage } = await import('../../server/src/digital_twin/digital-twin-runtime.js');
const { initWorkspaceStreamStorage } = await import('../../server/src/live_workspace/workspace-stream.js');
const { createTenant } = await import('../../server/src/storage/tenants.js');
const { runGovernedConversationTurn } = await import('../../server/src/runtime/governed-conversation-service.js');
initDb(); initCommandRuntimeStorage(); initDigitalTwinStorage(); initWorkspaceStreamStorage();
createTenant('primary', 'Exact local answer test');
for (const mode of ['text', 'voice'] as const) {
  calls.length = 0;
  const result = await runGovernedConversationTurn({tenantId:'primary', userId:'operator', transcript:'What is 17 plus 25?', mode, requestId:`exact-${mode}`});
  assert.equal(result.workflowRoute, 'question');
  assert.equal(result.disposition, 'ACCEPTED');
  assert.match(result.responsePlain, /17 \+ 25 = 42/);
  assert.equal(calls.length, 0, `Exact tools must not contact a model or web: ${calls}`);
  console.log(`PASS ${mode}: exact answer, accepted, zero network calls`);
}

}
main().catch(error => { console.error(error); process.exit(1); });
