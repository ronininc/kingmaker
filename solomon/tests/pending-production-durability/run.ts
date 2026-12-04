import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { writeFileSync, readFileSync } from 'node:fs';
import { promisify } from 'node:util';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// Resolve tsx from THIS file, not cwd: run-all runs from server/, where 'server/node_modules'
// resolved to server/server/node_modules and every child process failed to start.
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const TSX_CLI = join(REPO_ROOT, 'server', 'node_modules', 'tsx', 'dist', 'cli.mjs');
import { initMetaGovernanceTestRuntime } from '../meta-governance/setup.js';

async function main() {
const root = initMetaGovernanceTestRuntime('pending-restart-proof-');
const moduleUrl = pathToFileURL(join(REPO_ROOT, 'server/src/runtime/pending-production.ts')).href;
const child = join(root, 'child.mts');
writeFileSync(child, `
const m = await import(${JSON.stringify(moduleUrl)});
const [action, tenant='primary', conversation='restart'] = process.argv.slice(2);
if(action==='arm') { m.armPendingProduction(tenant,conversation,{route:'fabrication',transcript:'a 20mm cube'}); console.log('armed'); }
if(action==='peek') console.log(JSON.stringify(m.__peekPendingProduction(tenant,conversation)));
if(action==='resume') console.log(JSON.stringify(await m.resumePendingProduction(tenant,conversation,async p=>({outcome:'SUCCESS',result:{original:p.transcript}}))));
if(action==='crash') await m.resumePendingProduction(tenant,conversation,async ()=>{process.exit(0);});
if(action==='expire') {m.runPendingProductionMaintenance(Date.now()+700000); console.log('expired');}
if(action==='race') console.log(JSON.stringify(await m.resumePendingProduction(tenant,conversation,async()=>{
  const {appendFileSync}=await import('node:fs');
  appendFileSync(${JSON.stringify(join(root, 'effects.log'))},'effect\\n');
  await new Promise(resolve=>setTimeout(resolve,100));
  return {outcome:'SUCCESS',result:{}};
})));
`);
const run = (action: string, tenant = 'primary', conversation = 'restart') => execFileSync(process.execPath,
  [TSX_CLI, child, action, tenant, conversation],
  { env: process.env, encoding: 'utf8', timeout: 30000 }).trim();

run('arm');
const saved = JSON.parse(run('peek'));
assert.equal(saved.transcript, 'a 20mm cube');
assert.equal(JSON.parse(run('resume')).status, 'EXECUTED');
assert.equal(JSON.parse(run('resume')).status, 'NOT_ARMED');
run('arm', 'primary', 'crash'); run('crash', 'primary', 'crash');
const interrupted = JSON.parse(run('resume', 'primary', 'crash'));
assert.equal(interrupted.status, 'RECOVERY_REQUIRED');
assert.equal(interrupted.route, 'fabrication');
assert.equal(JSON.parse(run('peek', 'other', 'crash')), null);
run('arm', 'a␟b', 'c');
assert.equal(JSON.parse(run('peek', 'a', 'b␟c')), null);
run('arm', 'primary', 'expires'); run('expire');
assert.equal(JSON.parse(run('resume', 'primary', 'expires')).status, 'NOT_ARMED');
run('arm', 'primary', 'race');
const raced = await Promise.all([1,2].map(()=>promisify(execFile)(process.execPath,
  [TSX_CLI,child,'race','primary','race'],{env:process.env,timeout:30000})));
assert.equal(raced.filter(r=>JSON.parse(r.stdout).status==='EXECUTED').length,1);
assert.equal(readFileSync(join(root,'effects.log'),'utf8'),'effect\n');

const m = await import('../../server/src/runtime/pending-production.js');
m.armPendingProduction('primary', 'replace', {route:'codegen', transcript:'original request'});
let complete!: (value: any) => void;
const first = m.resumePendingProduction('primary', 'replace', () => new Promise(resolve => {complete=resolve;}));
m.armPendingProduction('primary', 'replace', {route:'codegen', transcript:'new request'});
complete({outcome:'SUCCESS',result:{}}); await first;
assert.equal(m.__peekPendingProduction('primary', 'replace')?.transcript, 'new request');
let fail!: (value: any) => void;
const cancelled = m.resumePendingProduction('primary', 'replace', () => new Promise(resolve => {fail=resolve;}));
m.cancelPendingProduction('primary','replace');
fail({outcome:'RETRYABLE_FAILURE',reason:'late failure'});
assert.equal((await cancelled).status,'SUPERSEDED');
assert.equal(m.__peekPendingProduction('primary','replace'),null);
console.log('PASS durable proposal restart, one-shot completion, crash reconciliation, tenant isolation, TTL, replacement and cancellation races');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
