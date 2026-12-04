import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
const pkg = JSON.parse(readFileSync('package.json','utf8'));
const hasScript = (name) => Boolean(pkg.scripts?.[name]);
const redact = (text) => String(text || '').replace(/(OPENAI|ANTHROPIC|GEMINI|GOOGLE|AZURE)[A-Z_]*=\S+/g, '$1=REDACTED');
const required = [
 ['readme-scope-proof','npm',['run','solomon:readme-scope-flagship-completion-proof']],
 ['readme-scope-runtime-test','npm',['run','test:readme-scope-flagship-completion']],
 ['north-star-proof','npm',['run','solomon:north-star-completion-stack-proof']],
 ['north-star-runtime-test','npm',['run','test:north-star-completion-stack']],
 ['personal-console-runtime-bridge-proof','npm',['run','solomon:personal-console-runtime-bridge-proof']],
 ['build-server','npm',['run','build:server']],
 ['build-app','npm',['run','build:app']],
 ['shell-validation','node',['--experimental-sqlite','./server/node_modules/tsx/dist/cli.mjs','tests/solomon-os-shell/run.ts']],
];
const optionalScripts = [
 { name:'solomon:clover-validated-menu-snapshot-diff-proof' },
 { name:'solomon:interface-screenshot-gallery-proof' },
 { name:'solomon:audit-integrity-proof' },
 { name:'solomon:data-leakage-proof' },
 { name:'solomon:primary-constant-audit' },
 { name:'package:test', supervisedLaunch:true },
 { name:'solomon:validate:clean-install', supervisedLaunch:true },
 { name:'solomon:deployment-runtime-proof', supervisedLaunch:true },
 { name:'solomon:ui-visual-qa', supervisedLaunch:true },
];
const results = [];
function run(id, cmd, args, requiredCommand) {
 const startedAtLabel = new Date().toISOString();
 const env = { ...process.env, OPENAI_API_KEY:'', ANTHROPIC_API_KEY:'', GEMINI_API_KEY:'', GOOGLE_API_KEY:'', AZURE_OPENAI_API_KEY:'' };
 const r = spawnSync(cmd, args, { encoding:'utf8', env, maxBuffer: 1024 * 1024 * 8 });
 const out = redact(`${r.stdout || ''}\n${r.stderr || ''}`);
 const entry = { proofId:id, command:[cmd,...args].join(' '), status:r.status === 0 ? 'PASS' : 'FAIL', required:requiredCommand, completedAtLabel:new Date().toISOString(), evidenceSummary: out.split('\n').filter(Boolean).slice(-3).join(' | '), releaseReady:false };
 results.push(entry);
}
for (const [id, cmd, args] of required) run(id, cmd, args, true);
for (const item of optionalScripts) {
 const script = item.name;
 if (!hasScript(script)) { results.push({ proofId:script, command:`npm run ${script}`, status:'NOT_RUN', required:false, evidenceSummary:'Package script missing; optional proof not run.', releaseReady:false }); continue; }
 if (item.supervisedLaunch && process.env.SOLOMON_ALLOW_SUPERVISED_APP_LAUNCH !== '1') {
  results.push({ proofId:script, command:`npm run ${script}`, status:'DEFERRED', required:false, evidenceSummary:'Requires a packaged-app launch. Set SOLOMON_ALLOW_SUPERVISED_APP_LAUNCH=1 only during an authorized supervised acceptance session.', releaseReady:false });
  continue;
 }
 run(script, 'npm', ['run', script], false);
}
const summary = {
 requiredPass:results.filter(r=>r.required&&r.status==='PASS').length,
 optionalPass:results.filter(r=>!r.required&&r.status==='PASS').length,
 failed:results.filter(r=>r.status==='FAIL').length,
 blocked:results.filter(r=>r.status==='BLOCKED').length,
 deferred:results.filter(r=>r.status==='DEFERRED').length,
 notRun:results.filter(r=>r.status==='NOT_RUN').length,
 releaseReady:false,
};
summary.releaseReady = summary.requiredPass === required.length && summary.failed === 0 && summary.blocked === 0 && summary.deferred === 0 && summary.notRun === 0;
for (const item of results) item.releaseReady = summary.releaseReady;
console.log('FLAGSHIP_GATE_LEDGER_BEGIN'); for (const item of results) console.log(JSON.stringify(item)); console.log('FLAGSHIP_GATE_LEDGER_END'); console.log(JSON.stringify(summary));
process.exit(summary.releaseReady ? 0 : 1);
