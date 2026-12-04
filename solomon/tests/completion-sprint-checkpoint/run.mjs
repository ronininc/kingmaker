#!/usr/bin/env node
import { spawnSync } from 'node:child_process';

const node = process.execPath;
const tsx = './server/node_modules/tsx/dist/cli.mjs';
const ts = (path) => [node, ['--experimental-sqlite', tsx, path]];
const serverTs = (path) => [node, ['--experimental-sqlite', './node_modules/tsx/dist/cli.mjs', path]];

const checks = [
  { name:'server TypeScript build', command:'npm', args:['--prefix', 'server', 'run', 'build'] },
  { name:'app production build', command:'npm', args:['--prefix', 'app', 'run', 'build'] },
  { name:'local flagship pilot contract', command:node, args:['tests/local-flagship-pilot-contract/run.mjs'], marker:'LOCAL FLAGSHIP PILOT CONTRACT: 19/19 PASSED' },
  { name:'release dependency ownership', command:node, args:['tests/release-dependency-closure/run.mjs'], marker:'release dependency closure PASS (10/10)' },
  { name:'home evidence showroom', command:ts('tests/home-runtime-showroom/run.ts')[0], args:ts('tests/home-runtime-showroom/run.ts')[1], marker:'home runtime showroom tests passed' },
  { name:'Solomon shell composition', command:ts('tests/solomon-os-shell/run.ts')[0], args:ts('tests/solomon-os-shell/run.ts')[1], marker:'solomon os shell and dashboard foundation launch validation passed' },
  { name:'mission runtime authority', command:ts('tests/mission-runtime-events/run.ts')[0], args:ts('tests/mission-runtime-events/run.ts')[1], marker:'mission runtime events runtime test passed' },
  { name:'mission restart durability', command:ts('tests/mission-runtime-durability/run.ts')[0], args:ts('tests/mission-runtime-durability/run.ts')[1], marker:'mission runtime durability test passed' },
  { name:'connector OAuth onboarding', command:ts('tests/connector-oauth-onboarding/run.ts')[0], args:ts('tests/connector-oauth-onboarding/run.ts')[1], marker:'connector OAuth onboarding PASS (19/19)' },
  { name:'Google Workspace live read-only ownership', command:ts('tests/google-workspace-live-readonly/run.ts')[0], args:ts('tests/google-workspace-live-readonly/run.ts')[1], marker:'google workspace live readonly PASS (5/5)' },
  { name:'connector route authority', command:ts('tests/connector-route-authority/run.ts')[0], args:ts('tests/connector-route-authority/run.ts')[1], marker:'connector route authority PASS (4/4)' },
  { name:'capability-skill tenant authority', command:ts('tests/capability-skill-route-authority/run.ts')[0], args:ts('tests/capability-skill-route-authority/run.ts')[1], marker:'capability skill route authority PASS (2/2)' },
  { name:'Solomon-owned service actions', command:ts('tests/service-action-ownership/run.ts')[0], args:ts('tests/service-action-ownership/run.ts')[1], marker:'service action ownership PASS (7/7)' },
  { name:'connector ownership UI truth', command:ts('tests/settings-connections/run.ts')[0], args:ts('tests/settings-connections/run.ts')[1], marker:'SETTINGS CONNECTIONS: 12/12 PASSED | 0 FAILED' },
  { name:'legacy connector readiness truth', command:ts('tests/connector-readiness-truth/run.ts')[0], args:ts('tests/connector-readiness-truth/run.ts')[1], marker:'connector readiness truth: 5/5 passed' },
  { name:'Google Workspace domain intelligence', command:ts('tests/google-workspace-suite/run.ts')[0], args:ts('tests/google-workspace-suite/run.ts')[1], marker:'google workspace domain intelligence suite validation passed' },
  { name:'cross-domain operations intelligence', command:ts('tests/operations-intelligence/run.ts')[0], args:ts('tests/operations-intelligence/run.ts')[1], marker:'cross-domain operations intelligence validation passed' },
  { name:'mobile governed actions', command:ts('tests/mobile-backend-governed-actions/run.ts')[0], args:ts('tests/mobile-backend-governed-actions/run.ts')[1], marker:'mobile backend governed actions: 12/12 passed' },
  { name:'dropshipping and custom-site commerce runtime', command:ts('tests/dropshipping-commerce-runtime/run.ts')[0], args:ts('tests/dropshipping-commerce-runtime/run.ts')[1], marker:'dropshipping commerce runtime: 10/10 passed' },
  { name:'Alibaba and Shopify owner operator', command:ts('tests/alibaba-dropshipping-operator/run.ts')[0], args:ts('tests/alibaba-dropshipping-operator/run.ts')[1], marker:'alibaba dropshipping operator: 19/19' },
  { name:'desktop ten-site commerce runtime', command:ts('tests/desktop-commerce-runtime/run.ts')[0], args:ts('tests/desktop-commerce-runtime/run.ts')[1], marker:'desktop commerce runtime: 10/10 personal targets, governed research, multilingual draft review, and paid-order margin/JIT gates proven' },
  { name:'merchant portfolio connector control plane', command:ts('tests/merchant-portfolio-control-plane/run.ts')[0], args:ts('tests/merchant-portfolio-control-plane/run.ts')[1], marker:'merchant portfolio control plane PASS (7/7)' },
  { name:'multilingual language runtime', command:ts('tests/language-runtime/run.ts')[0], args:ts('tests/language-runtime/run.ts')[1], marker:'LANGUAGE RUNTIME: 8/8 PASSED | 0 FAILED' },
  { name:'voice presentation runtime', command:ts('tests/voice-presentation-runtime/run.ts')[0], args:ts('tests/voice-presentation-runtime/run.ts')[1], marker:'voice presentation runtime PASS (language, concise research speech, locale, presentation, installed voice, packaged IPC, and rate)' },
  { name:'guest and account access model', command:ts('tests/access-model/run.ts')[0], args:ts('tests/access-model/run.ts')[1], marker:'ACCESS MODEL: 12/12 PASSED | 0 FAILED' },
  { name:'primary owner identity binding', command:ts('tests/primary-owner-identity/run.ts')[0], args:ts('tests/primary-owner-identity/run.ts')[1], marker:'primary owner identity PASS' },
  { name:'sandboxed live Gmail and Shopify workspace', command:ts('tests/live-web-workspace/run.ts')[0], args:ts('tests/live-web-workspace/run.ts')[1], marker:'live web workspace PASS' },
  { name:'payment shadow integrity', command:ts('tests/payment-shadow/run.ts')[0], args:ts('tests/payment-shadow/run.ts')[1], marker:'PASS PAY-09 bounded operational load preserves all events and hash chains without enabling writes' },
  { name:'PCI card-data boundary', command:ts('tests/pci-card-data-boundary/run.ts')[0], args:ts('tests/pci-card-data-boundary/run.ts')[1], marker:'PCI_CARD_DATA_BOUNDARY_PROOF_PASS' },
  { name:'processor contract isolation', command:ts('tests/processor-sandbox/run.ts')[0], args:ts('tests/processor-sandbox/run.ts')[1], marker:'PASS PS-06 contract re-registration rotates webhook authority and rejects the old signature' },
  { name:'durable payment inbox', command:ts('tests/payment-inbox/run.ts')[0], args:ts('tests/payment-inbox/run.ts')[1], marker:'PASS PIN-07 typed tenant/global overload errors bound active queue depth before accepting more work' },
  { name:'server-owned payment webhook ingress', command:ts('tests/processor-webhook-ingress/run.ts')[0], args:ts('tests/processor-webhook-ingress/run.ts')[1], marker:'PASS PWH-06 inbound JSON is bounded at 64 KiB and mounted narrowly before general parsing/authenticated operator APIs' },
  { name:'payment entitlement automation', command:ts('tests/payment-entitlement-automation/run.ts')[0], args:ts('tests/payment-entitlement-automation/run.ts')[1], marker:'PASS PEA-08 suspension revokes webhook authority and ingress remains narrow while contract administration stays ROOT-only' },
  { name:'public SaaS deployment boundary', command:ts('tests/public-saas-deployment-boundary/run.ts')[0], args:ts('tests/public-saas-deployment-boundary/run.ts')[1], marker:'PASS PSB-08 hosted JSON is globally bounded before optional-auth legacy route parsers can accept larger bodies' },
  { name:'release signing boundary', command:process.execPath, args:['tests/release-signing-boundary/run.mjs'], marker:'PASS RSB-07 readiness accepts two valid same-commit attestations and rejects a forged replacement' },
  { name:'connector storage governance', command:ts('tests/connector-storage-governance/run.ts')[0], args:ts('tests/connector-storage-governance/run.ts')[1], marker:'PASS CSG-05 connector storage slice has zero unauthorized mutation paths and total storage debt is reduced to 0' },
  { name:'evidence pipeline storage governance', command:ts('tests/evidence-pipeline-storage-governance/run.ts')[0], args:ts('tests/evidence-pipeline-storage-governance/run.ts')[1], marker:'PASS EPSG-06 evidence-pipeline storage slice has zero unauthorized mutation paths and total storage debt is reduced to 0' },
  { name:'control-plane storage governance', command:ts('tests/control-plane-storage-governance/run.ts')[0], args:ts('tests/control-plane-storage-governance/run.ts')[1], marker:'PASS CPSG-06 control-plane storage slice has zero unauthorized mutation paths and total storage debt is reduced to 0' },
  { name:'financial and mission storage governance', command:ts('tests/financial-mission-storage-governance/run.ts')[0], args:ts('tests/financial-mission-storage-governance/run.ts')[1], marker:'PASS FMSG-06 financial/mission storage slice has zero unauthorized mutation paths and total storage debt is reduced to 0' },
  { name:'final storage governance', command:ts('tests/final-storage-governance/run.ts')[0], args:ts('tests/final-storage-governance/run.ts')[1], marker:'PASS FSG-07 distribution snapshots stay verified behind storage ownership and repository mutation debt is zero' },
  { name:'merchant shadow-load qualification', command:ts('tests/merchant-operational-qualification/run.ts')[0], args:ts('tests/merchant-operational-qualification/run.ts')[1], marker:'PASS MOQ-05 provider suspension revoked webhook authority and failed closed without data loss' },
  { name:'AI ingress authority', command:ts('tests/ai-ingress-authority/run.ts')[0], args:ts('tests/ai-ingress-authority/run.ts')[1], marker:'AI_INGRESS_AUTHORITY_TEST_PASS: 10/10' },
  { name:'upload quarantine analyzer', command:ts('tests/quarantine-ingestion/run.ts')[0], args:ts('tests/quarantine-ingestion/run.ts')[1], marker:'quarantine ingestion: 12/12 passed' },
  { name:'live upload quarantine route', command:ts('tests/upload-quarantine-route/run.ts')[0], args:ts('tests/upload-quarantine-route/run.ts')[1], marker:'upload quarantine route: 9/9 passed' },
  { name:'defensive containment primitive', command:ts('tests/defensive-containment/run.ts')[0], args:ts('tests/defensive-containment/run.ts')[1], marker:'defensive containment: truthful primitive state' },
  // The sub-test has two genuine success paths: the full "probe, bounded frames,
  // tenant-scoped cleanup passed" line when a media probe (ffprobe) is available, and the
  // honest "truthful no-tool fallback passed" line when it is not (asserting probeState
  // UNAVAILABLE + a "not installed" note). Both exit 0. Match the success-specific prefix
  // both print so an ffprobe-absent host is not misread as a failure; exit 0 is still
  // separately required, and a real failure throws before any "media evidence ingestion:"
  // success line is emitted.
  { name:'media evidence ingestion', command:ts('tests/media-evidence-ingestion/run.ts')[0], args:ts('tests/media-evidence-ingestion/run.ts')[1], marker:'media evidence ingestion:' },
  { name:'browser tenant and audit boundary', command:ts('tests/browser-runtime-boundary/run.ts')[0], args:ts('tests/browser-runtime-boundary/run.ts')[1], marker:'browser runtime boundary PASS (guest binding + tenant audit receipt)' },
  { name:'node-pack tenant audit boundary', command:serverTs('../tests/node-system/run.ts')[0], args:serverTs('../tests/node-system/run.ts')[1], cwd:'server', marker:'NODE SYSTEM: 21/21 PASSED | 0 FAILED' },
  { name:'Godot process boundary truth', command:ts('tests/godot-twin-renderer/run.ts')[0], args:ts('tests/godot-twin-renderer/run.ts')[1], env:{ SOLOMON_GODOT_BIN:'/definitely/not/installed/godot' }, marker:'GODOT_TWIN_RENDERER_TESTS_PASS' },
  { name:'SQLite restart and durability', command:ts('tests/recovery/run.ts')[0], args:ts('tests/recovery/run.ts')[1], marker:'RECOVERY: 7/7 PASSED | 0 FAILED' },
  { name:'bounded operational resilience', command:ts('tests/operational-resilience/run.ts')[0], args:ts('tests/operational-resilience/run.ts')[1], marker:'12/12 PASSED | 0 FAILED' },
  { name:'signed recovery qualification', command:ts('tests/recovery-qualification/run.ts')[0], args:ts('tests/recovery-qualification/run.ts')[1], marker:'RECOVERY_QUALIFICATION_PROOF_PASS' },
  { name:'distribution and confined restore', command:ts('tests/distribution-system/run.ts')[0], args:ts('tests/distribution-system/run.ts')[1], marker:'11/11 PASSED | 0 FAILED' },
];

const results = [];
for (const check of checks) {
  process.stdout.write(`\n[checkpoint] ${check.name}\n`);
  const result = spawnSync(check.command, check.args, {
    cwd:check.cwd ?? process.cwd(),
    env:{ ...process.env, ...(check.env ?? {}) },
    encoding:'utf8',
    maxBuffer:64 * 1024 * 1024,
  });
  if (result.stdout) process.stdout.write(result.stdout);
  if (result.stderr) process.stderr.write(result.stderr);
  const combined = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
  // Repository convention (tests/run-all-status.ts): exit 2 = SKIP — a sub-check whose
  // host/env prerequisite (ffmpeg, Blender, a packaged build, a model, ...) is genuinely
  // absent, so it did NOT run. Honor it here: a skipped sub-check is DEFERRED, never a
  // fake PASS and never a false BLOCK. Any other nonzero exit, or a missing success
  // marker on a real run, is still a hard failure.
  const isSkip = result.status === 2 && !result.error;
  const exitPassed = result.status === 0 && !result.error;
  const markerPassed = !check.marker || combined.includes(check.marker);
  const passed = exitPassed && markerPassed;
  if (isSkip) {
    results.push({ name:check.name, passed:false, skipped:true, exitCode:2, marker:check.marker ?? null, markerPassed:false });
    console.log(`[checkpoint] SKIP ${check.name}: host/env prerequisite absent (exit 2 = SKIP)`);
    continue;
  }
  results.push({ name:check.name, passed, exitCode:result.status, marker:check.marker ?? null, markerPassed });
  if (!passed) {
    console.error(`[checkpoint] FAIL ${check.name}: exit=${String(result.status)} marker=${markerPassed}`);
    console.error(JSON.stringify({ status:'CHECKPOINT_BLOCKED', completed:results.length, total:checks.length, results }, null, 2));
    process.exit(1);
  }
  console.log(`[checkpoint] PASS ${check.name}`);
}

const skippedChecks = results.filter((entry) => entry.skipped);
if (skippedChecks.length > 0) {
  // At least one sub-check honestly self-skipped for an absent host/env prerequisite.
  // The checkpoint cannot claim PROVEN, but nothing FAILED — report DEFERRED and exit 2
  // (SKIP) so the aggregate matrix classifies this as DEFERRED, not a fake PASS or FAIL.
  console.log(JSON.stringify({
    status:'COMPLETION_SPRINT_CHECKPOINT_DEFERRED',
    checksPassed:results.filter((entry) => entry.passed).length,
    checksSkipped:skippedChecks.length,
    checksTotal:checks.length,
    skippedChecks:skippedChecks.map((entry) => entry.name),
    disclosure:'One or more sub-checks honestly self-skipped because a host/env prerequisite (ffmpeg, Blender, a packaged build, a model, ...) was absent; those checks did NOT run. Nothing failed. Re-run with the prerequisites present to prove the full checkpoint.',
  }, null, 2));
  process.exit(2);
}

console.log(JSON.stringify({
  status:'COMPLETION_SPRINT_CHECKPOINT_PROVEN',
  checksPassed:results.length,
  checksTotal:checks.length,
  financialProductionLoadReady:false,
  disclosure:'This checkpoint proves the listed local builds and bounded behavioral checks, including the token-only card-data boundary and signed recovery-qualification mechanism under a TEST policy. It does not prove live provider credentials, external PCI scope or assessor acceptance, deployment signing/notarization, sustained production load, or an operator-approved PRODUCTION recovery policy and drill.',
}, null, 2));
