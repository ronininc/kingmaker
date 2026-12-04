import { existsSync, readFileSync, statSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
const assert=(c,m)=>{ if(!c) throw new Error(m); };
const read=(p)=>readFileSync(p,'utf8');
const requiredFiles = ['app/src/dashboard/flagshipProofLedger.ts','app/src/dashboard/flagshipDemoWalkthrough.ts','server/src/routes/flagship-proof-ledger.ts','server/src/readme-scope/flagship-proof-ledger.ts','docs/AUG2_FLAGSHIP_FUNCTIONAL_CLOSURE_PLAN.md'];
const tests = ['project-twin-flagship-functional','build-tree-flagship-functional','truth-envelope-decision-engine-flagship','voice-flagship-functional','codegen-flagship-functional','fabrication-flagship-functional','crm-merchant-flagship-functional','evidence-source-flagship-functional'];
for (const f of requiredFiles) assert(existsSync(f), `missing ${f}`);
for (const t of tests) assert(existsSync(`tests/${t}/run.ts`), `missing test ${t}`);
for (const t of tests) assert(existsSync(`scripts/solomon-${t}-proof.mjs`), `missing proof ${t}`);
const pkg = read('package.json');
for (const marker of ['solomon:flagship-functional-closure-proof','solomon:aug2-flagship-gate-runner','test:project-twin-flagship-functional','test:evidence-source-flagship-functional']) assert(pkg.includes(marker), `missing package marker ${marker}`);
const all = [pkg, read('app/src/dashboard/components/SolomonDashboardContent.tsx'), read('app/src/lib/api.ts'), read('server/src/index.ts'), read('app/src/dashboard/flagshipProofLedger.ts'), read('app/src/dashboard/flagshipDemoWalkthrough.ts'), read('app/src/dashboard/governedActionRegistry.ts'), read('app/src/dashboard/solomonActionManifest.ts')].join('\n');
for (const marker of ['/api/flagship-proof-ledger','getFlagshipProofLedgerStatus','flagship-proof-ledger-board','aug2-release-gate-summary','next-fastest-closure-action','flagship-demo-walkthrough','disabledDangerousActions']) assert(all.includes(marker), `missing marker ${marker}`);
for (const unsafe of ['publicSaasReady: true','autonomousExecutionReady: true','signedInstallerReady: true','manufacturingReady: true','cadReadiness:true','renderReadiness:true','hidden:true','applyEnabled:true']) assert(!all.includes(unsafe), `unsafe readiness marker ${unsafe}`);
for (const generated of ['dist','build','runtime','data','db']) if (existsSync(generated)) assert(!statSync(generated).isFile(), `generated artifact file committed risk ${generated}`);

// The static guards above only prove the closure SURFACE exists (files, wiring
// markers, no unsafe-readiness claims, no committed build artifacts). They cannot
// tell a working engine from a stub: every check would still pass if each named
// functional suite were emptied to `process.exit(0)`. The whole point of a
// *closure* proof is that a broken engine turns it RED, so each named functional
// is now EXECUTED here and its real pass/fail is inherited.
//
// Execution goes through the per-engine wrapper (scripts/solomon-<t>-proof.mjs),
// which runs the actual behavioral suite. This proof does its own honest status
// handling on top: a wrapper killed by a signal (SIGKILL/OOM, SIGTERM/timeout) or
// one that yields no numeric exit status is a FAILURE, never coerced to PASS — a
// suite that dies before it can assert must not be able to report success.
const failures = [];
for (const t of tests) {
  const script = `scripts/solomon-${t}-proof.mjs`;
  console.log(`\n[closure] executing ${t} -> node ${script}`);
  const r = spawnSync('node', [script], { stdio: 'inherit' });
  let reason = null;
  if (r.error) reason = `could not spawn: ${r.error.message}`;
  else if (r.signal) reason = `terminated by signal ${r.signal}`;
  else if (typeof r.status !== 'number') reason = 'produced no exit status';
  else if (r.status !== 0) reason = `exited ${r.status}`;
  if (reason) { failures.push(`${t}: ${reason}`); console.error(`[closure] ${t} FAIL (${reason})`); }
  else console.log(`[closure] ${t} PASS`);
}
if (failures.length > 0) {
  console.error(`\nFLAGSHIP_FUNCTIONAL_CLOSURE_PROOF FAIL: ${failures.length}/${tests.length} functional(s) did not pass:`);
  for (const f of failures) console.error(`  - ${f}`);
  process.exit(1);
}

console.log(`\nFLAGSHIP_FUNCTIONAL_CLOSURE_PROOF PASS (${tests.length}/${tests.length} named functionals executed and passed)`);
