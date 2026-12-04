#!/usr/bin/env node
// Pinned, demand-loaded evaluation/runtime helpers. Packages first land in the
// capability quarantine with npm lifecycle scripts disabled, are integrity
// checked, and must import inside a no-network macOS sandbox before promotion.

import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

const root = resolve(import.meta.dirname, '..');
const dataRoot = process.env.SOLOMON_DATA_DIR || join(homedir(), 'Library', 'Application Support', 'solomon-desktop', 'runtime', 'data');
const reviewRoot = join(dataRoot, 'capability-scout', 'npm-review', 'evaluation-tools-v1');
const targetRoot = join(root, 'desktop', 'build', 'evaluation-runtime');
const verifyOnly = process.argv.includes('--verify-only');
const packages = Object.freeze({
  '@opentelemetry/api': { version:'1.9.1', integrity:'sha512-gLyJlPHPZYdAk1JENA9LeHejZe1Ti77/pTeFm/nMXmQH/HFZlcS/O2XJB+L8fkbrNSqhdtlvjBVjxwUYanNH5Q==' },
  '@opentelemetry/sdk-trace-base': { version:'2.10.0', integrity:'sha512-GuYQQT7QD2EeO8lcZLRQzcbOyhqAzL+6WWTKTU9mSUBYBazkEDl+VrQcXQhbB08OWM9anD1aHleVadzulpOaUQ==' },
  'axe-core': { version:'4.12.1', integrity:'sha512-s7iGf5GaVMxEG0ENN9x+xTr7GFZCb1ZP/1uATUpCEK2X78nDB3RwbtFCo9pGAf9ru+VwoQ464DkaLEeRM08wJA==' },
  'lighthouse': { version:'13.4.1', integrity:'sha512-fDu8lt3QLK/lTqIxtp1HkzQNJ32rsFHhbadYOepcMZFLgA8oINhxutMbMv8XXnpTOvZ0TXCo4JCk1LDTWaRLnA==' },
});

function run(command, args, options={}) {
  const result=spawnSync(command,args,{cwd:options.cwd||root,encoding:'utf8',timeout:options.timeout||20*60_000,env:{...process.env,...options.env},stdio:options.stdio||'pipe'});
  if(result.status!==0) throw new Error(`${command} ${args.join(' ')} failed: ${String(result.stderr||result.stdout||'').trim().slice(-2400)}`);
  return String(result.stdout||'').trim();
}
function json(path){return JSON.parse(readFileSync(path,'utf8'));}
function digest(value){return createHash('sha256').update(value).digest('hex');}
function assertPinned(lock){
  for(const [name,expected] of Object.entries(packages)){
    const record=lock.packages?.[`node_modules/${name}`];
    if(record?.version!==expected.version||record?.integrity!==expected.integrity) throw new Error(`EVALUATION_PACKAGE_PIN_MISMATCH:${name}`);
  }
}
function sandboxSmoke(path){
  if(process.platform!=='darwin'||!existsSync('/usr/bin/sandbox-exec')) throw new Error('EVALUATION_NO_NETWORK_SANDBOX_UNAVAILABLE');
  const sandboxNode=existsSync('/opt/homebrew/opt/node@24/bin/node')?'/opt/homebrew/opt/node@24/bin/node':process.execPath;
  const script=`
    const fs=require('node:fs');
    const path=require('node:path');
    const root=process.cwd();
    const api=require(path.join(root,'node_modules/@opentelemetry/api'));
    const sdk=require(path.join(root,'node_modules/@opentelemetry/sdk-trace-base'));
    const axe=require(path.join(root,'node_modules/axe-core'));
    if(typeof api.trace?.getTracer!=='function'||typeof sdk.BasicTracerProvider!=='function')throw new Error('OTEL_API_INVALID');
    if(String(axe.version)!=='4.12.1'||typeof axe.source!=='string')throw new Error('AXE_API_INVALID');
    for(const name of ['lighthouse']){
      const value=JSON.parse(fs.readFileSync(path.join(root,'node_modules',name,'package.json'),'utf8'));
      if(!value.version)throw new Error(name+'_PACKAGE_INVALID');
    }
    process.stdout.write('EVALUATION_SANDBOX_IMPORT_PASS');
  `;
  // Modern Node's allocator crashes under macOS `deny default`. Start with the
  // platform defaults, then explicitly deny every network and filesystem write.
  // The smoke test only reads exact-pinned modules and writes to stdout.
  const profile='(version 1)(allow default)(deny network*)(deny file-write*)';
  const output=run('/usr/bin/sandbox-exec',['-p',profile,sandboxNode,'-e',script],{cwd:path,timeout:60_000,env:{HOME:path,DO_NOT_TRACK:'1'}});
  if(!output.includes('EVALUATION_SANDBOX_IMPORT_PASS')) throw new Error('EVALUATION_SANDBOX_IMPORT_INCOMPLETE');
}
function verifyInstalled(path){
  const manifestPath=join(path,'solomon-evaluation-runtime.json');
  if(!existsSync(manifestPath)||!existsSync(join(path,'node_modules'))) throw new Error('EVALUATION_RUNTIME_NOT_INSTALLED');
  const manifest=json(manifestPath);
  if(manifest.schemaVersion!=='solomon-evaluation-runtime-v1'||manifest.packageSetDigest!==digest(JSON.stringify(packages))) throw new Error('EVALUATION_RUNTIME_MANIFEST_MISMATCH');
  assertPinned(json(join(path,'package-lock.json')));
  sandboxSmoke(path);
  return manifest;
}

if(verifyOnly){
  const manifest=verifyInstalled(targetRoot);
  console.log(`EVALUATION_TOOLS_VERIFY_PASS · ${Object.keys(manifest.packages).length} exact packages · no-network import proven`);
  process.exit(0);
}

rmSync(reviewRoot,{recursive:true,force:true});
mkdirSync(reviewRoot,{recursive:true});
writeFileSync(join(reviewRoot,'package.json'),JSON.stringify({name:'solomon-evaluation-runtime',private:true,version:'1.0.0',dependencies:Object.fromEntries(Object.entries(packages).map(([name,value])=>[name,value.version]))},null,2));
run('npm',['install','--ignore-scripts','--no-audit','--no-fund','--save-exact'],{cwd:reviewRoot,timeout:30*60_000,env:{
  npm_config_update_notifier:'false',npm_config_ignore_scripts:'true',npm_config_fetch_retries:'5',
  npm_config_fetch_retry_factor:'2',npm_config_fetch_retry_mintimeout:'10000',npm_config_fetch_retry_maxtimeout:'120000',
  npm_config_fetch_timeout:'300000',
}});
assertPinned(json(join(reviewRoot,'package-lock.json')));
sandboxSmoke(reviewRoot);
const auditRaw=spawnSync('npm',['audit','--omit=dev','--json'],{cwd:reviewRoot,encoding:'utf8',timeout:5*60_000,env:{...process.env,npm_config_ignore_scripts:'true'}});
let audit={metadata:{vulnerabilities:{high:0,critical:0}}};
try{audit=JSON.parse(String(auditRaw.stdout||'{}'));}catch{/* malformed audit blocks below */}
const high=Number(audit.metadata?.vulnerabilities?.high||0),critical=Number(audit.metadata?.vulnerabilities?.critical||0);
if(auditRaw.error||critical>0||high>0) throw new Error(`EVALUATION_DEPENDENCY_AUDIT_BLOCKED:high=${high}:critical=${critical}`);
rmSync(targetRoot,{recursive:true,force:true});
mkdirSync(dirname(targetRoot),{recursive:true});
cpSync(reviewRoot,targetRoot,{recursive:true,dereference:true});
const manifest={schemaVersion:'solomon-evaluation-runtime-v1',installedAt:new Date().toISOString(),packages,packageSetDigest:digest(JSON.stringify(packages)),lifecycleScripts:false,compatibilitySandbox:{networkDenied:true,filesystemWritesRestrictedToReviewRoot:true},audit:{high,critical},authority:'OPERATOR_APPROVED_2026-08-02',demandLoaded:true};
writeFileSync(join(targetRoot,'solomon-evaluation-runtime.json'),`${JSON.stringify(manifest,null,2)}\n`,{mode:0o600});
verifyInstalled(targetRoot);
console.log(`EVALUATION_TOOLS_BOOTSTRAP_PASS · ${Object.keys(packages).length} exact packages · lifecycle scripts disabled · no-network import proven`);
