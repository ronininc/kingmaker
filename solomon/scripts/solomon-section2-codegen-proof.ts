import { writeFileSync, readFileSync, mkdirSync, realpathSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { initMetaGovernanceTestRuntime } from '../tests/meta-governance/setup.js';

async function main() {
  initMetaGovernanceTestRuntime('section2-codegen-');
  process.env.SOLOMON_LOCAL_CODING_MODEL = process.env.SOLOMON_PROOF_MODEL || 'qwen2.5-coder:1.5b';
  process.env.SOLOMON_CODEGEN_MODEL_TIMEOUT_MS = '60000';
  process.env.SOLOMON_LOCAL_CODING_NUM_PREDICT = '768';
  const { initDb } = await import('../server/src/storage/db.js');
  const { createTenant } = await import('../server/src/storage/tenants.js');
  const { runGovernedCodeGeneration } = await import('../server/src/runtime/codegen-core.js');
  initDb(); createTenant('proof','Local model proof');
  const startedAt = new Date().toISOString(), started = Date.now();
  const prompt = 'Create a node command line tool called Fib Reporter that prints the first ten Fibonacci numbers.';
  const result = await runGovernedCodeGeneration({tenantId:'proof',userId:'proof',prompt,promptOrigin:'typed',surfaceOrigin:'codegen'});
  const path = result.artifactOpenPath;
  const hash = path ? createHash('sha256').update(readFileSync(path)).digest('hex') : null;
  let stdout = '', behaviorError: string | undefined;
  try {
    if (!path || !result.project?.rootPath) throw new Error('No runnable artifact');
    const root = realpathSync(result.project.rootPath);
    stdout = execFileSync(process.execPath,['--permission',`--allow-fs-read=${root}`,realpathSync(path)],
      {cwd:root,encoding:'utf8',timeout:5000,env:{NODE_ENV:'test',ELECTRON_RUN_AS_NODE:'1'},maxBuffer:65536}).trim();
  } catch(error) { behaviorError = error instanceof Error ? error.message.slice(0,500) : String(error); }
  const numbers = stdout.replace(/^\[/,'').replace(/\]$/,'').trim();
  const parsed = numbers && /^[\d,\s]+$/.test(numbers) ? numbers.split(/[,\s]+/).map(Number) : [];
  const expectedVariants = [[0,1,1,2,3,5,8,13,21,34],[1,1,2,3,5,8,13,21,34,55]];
  const behaviorPass = !behaviorError && expectedVariants.some(expected=>JSON.stringify(expected)===JSON.stringify(parsed));
  const pass = result.outputTruth === 'TESTED' && result.generationProvenance?.modelGenerated === true
    && result.validationChecks.length > 0 && result.validationChecks.every(c=>c.passed) && Boolean(hash) && behaviorPass;
  const output=resolve(process.env.SOLOMON_PROOF_OUTPUT || '.test-runtime/section2-20260913/codegen-focused.json');
  mkdirSync(resolve(output,'..'),{recursive:true});
  writeFileSync(output,JSON.stringify({startedAt,elapsedMs:Date.now()-started,status:pass?'PASS':'FAIL',prompt,
    scope:'One real-model Node CLI through governed generation and its validation. Not arbitrary software or multi-language/debugging proof.',
    outputTruth:result.outputTruth,provenance:result.generationProvenance,checks:result.validationChecks,
    artifactOpenPath:path,sha256:hash,proofManifestPath:result.proofManifestPath,blockedReasons:result.blockedReasons,
    independentBehavior:{pass:behaviorPass,stdout,error:behaviorError,expectedVariants}},null,2));
  console.log(JSON.stringify({status:pass?'PASS':'FAIL',truth:result.outputTruth,provenance:result.generationProvenance,output}));
  if (!pass) process.exitCode=1;
}
main().catch(error=>{console.error(error);process.exitCode=1;});
