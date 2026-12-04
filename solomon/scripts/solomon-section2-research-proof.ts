import { writeFileSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { initMetaGovernanceTestRuntime } from '../tests/meta-governance/setup.js';

async function main() {
  initMetaGovernanceTestRuntime('section2-research-');
  const { initDb } = await import('../server/src/storage/db.js');
  const { createTenant } = await import('../server/src/storage/tenants.js');
  const { ensureOsirisLiveSkill, readOsirisLiveIntelligence } = await import('../server/src/runtime/osiris-live-intelligence.js');
  initDb(); createTenant('proof', 'Read-only public source proof'); ensureOsirisLiveSkill('proof');
  const startedAt = new Date().toISOString(), started = Date.now();
  const plan = { operations:['earthquakes','news'] as ('earthquakes'|'news')[] };
  const first = await readOsirisLiveIntelligence('proof', plan);
  const cached = await readOsirisLiveIntelligence('proof', plan);
  const pass = first.ok && !first.partial && first.observations.length === 2
    && first.receipts.length === 2 && first.observations.every(o=>!o.cached && o.invocationId)
    && cached.observations.every(o=>o.cached) && cached.observations.length === 2;
  const output = resolve('.test-runtime/section2-20260913/research.json');
  mkdirSync(resolve(output,'..'),{recursive:true});
  writeFileSync(output,JSON.stringify({startedAt,elapsedMs:Date.now()-started,status:pass?'PASS':'FAIL',
    scope:'Actual public OSIRIS reads through registered capability executor, receipts and cache. Does not prove independent corroboration, full articles, or answer synthesis.',
    first,cached},null,2));
  console.log(JSON.stringify({status:pass?'PASS':'FAIL',observations:first.observations.length,failures:first.failures,output}));
  if (!pass) process.exitCode=1;
}
main().catch(error=>{console.error(error);process.exitCode=1;});
