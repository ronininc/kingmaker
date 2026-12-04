// The local semantic planner's breaker: two failures in a row and the planner is skipped (fast null →
// the deterministic router) instead of costing every voice turn another 2-5 s timeout.
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.NODE_ENV = 'test';
const RT = mkdtempSync(join(tmpdir(), 'semantic-planner-breaker-'));
process.env.SOLOMON_RUNTIME_ROOT = RT;
process.env.SOLOMON_DATA_DIR = join(RT, 'data');
process.env.SOLOMON_OLLAMA_ENDPOINT = 'http://127.0.0.1:9';
process.env.OLLAMA_HOST = 'http://127.0.0.1:9';

let pass = 0;
const ok = (name: string, cond: unknown, detail = '') => { assert.ok(cond, `${name} ${detail}`); pass += 1; console.log(`  PASS ${name}`); };

async function main(): Promise<void> {
const planner = await import('../../server/src/runtime/semantic-voice-planner.js');
planner.resetSemanticPlannerBreaker();
ok('SPB-01 breaker starts closed', planner.semanticPlannerBreakerOpen() === false);
ok('SPB-02 an unreachable model is a null plan (deterministic fallback)', (await planner.planVoiceSemantically('what is the weather in tempe')) === null);
ok('SPB-03 one failure does not open the breaker', planner.semanticPlannerBreakerOpen() === false);
await planner.planVoiceSemantically('open the crm');
ok('SPB-04 two failures in a row open it', planner.semanticPlannerBreakerOpen() === true);
const t0 = Date.now();
ok('SPB-05 while open the planner returns null without calling the model', (await planner.planVoiceSemantically('make me a site')) === null && Date.now() - t0 < 50, `${Date.now() - t0}ms`);
ok('SPB-06 the cool-down ends after 60 s', planner.semanticPlannerBreakerOpen(Date.now() + 61_000) === false);
planner.resetSemanticPlannerBreaker();
console.log(`\nSEMANTIC-PLANNER-BREAKER: ${pass} checks passed.`);
}

main().catch((e) => { console.error(e); process.exit(1); });
