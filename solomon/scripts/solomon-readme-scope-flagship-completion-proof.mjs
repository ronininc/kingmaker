/**
 * README-SCOPE FLAGSHIP WIRING CHECK
 *
 * Scope: this script verifies that the files, lane identifiers, and governance
 * markers the README-scope plan calls for are PRESENT, and that a list of unsafe
 * claims is ABSENT. That is a wiring and drift check.
 *
 * It is not a capability proof, and its output must not be read as one. Every
 * check below is `existsSync` or `String.includes` — a lane can be listed, its
 * module can exist, and the capability behind it can still do nothing. The
 * per-capability functional suites under tests/ are what establish behaviour;
 * this script only establishes that the scope surface has not drifted.
 *
 * The name it prints was previously README_SCOPE_FLAGSHIP_COMPLETION_PROOF PASS,
 * which read as a completion claim for the 18 lanes it merely name-checked.
 */
import { readFileSync, existsSync } from 'node:fs';
const read=(p)=>readFileSync(p,'utf8'); const assert=(c,m)=>{if(!c) throw new Error(m)};
const files=['app/src/dashboard/readmeScopeFlagshipCompletion.ts','app/src/dashboard/components/SolomonDashboardContent.tsx','server/src/routes/readme-scope-flagship.ts','app/src/lib/api.ts','app/src/dashboard/governedActionRegistry.ts','app/src/dashboard/solomonActionManifest.ts','tests/readme-scope-flagship-completion/run.ts','package.json'];
for (const f of files) assert(existsSync(f),`missing ${f}`);
const all=files.map(read).join('\n');
for (const lane of ['FOUNDATION_REPOSITORY_INTEGRITY','SOLOMON_RUNTIME','GOVERNANCE_ENGINE','DECISION_ENGINE','TRUTH_ENVELOPES','AUDIT_LOGGING','OFFLINE_FIRST_OPERATION','DIGITAL_TWIN_ENGINE','PROJECT_TWIN_PRODUCTION','BUILD_TREE_RUNTIME','VOICE_TYPED_SHARED_GOVERNANCE','CODEGEN_PROJECT_TWIN','FABRICATION_BUILD_TREE','CRM_GOVERNANCE','MERCHANT_DEMONSTRATION','TITAN_RUNTIME_STATUS','KINGMAKER_RUNTIME_STATUS','RELEASE_GATES']) assert(all.includes(lane),`missing lane ${lane}`);
for (const marker of ['ReadmeScopeLaneStatus','visible:true','README-Scope Flagship Completion Command Center','readme-scope-flagship-completion','readme-scope-lane-table','project-twin-flagship-runtime','build-tree-flagship-runtime','truth-envelope-flagship','decision-engine-flagship','voice-flagship-workflow','codegen-flagship-workflow','fabrication-flagship-workflow','crm-flagship-workflow','merchant-flagship-workflow','evidence-source-flagship-workflow','runtime-profiles-flagship','node-ecosystem-status','release-flagship-readiness','readmeScopeFlagshipRouter','/status','/lanes','/project-twin','getReadmeScopeFlagshipStatus','inspectReadmeScopeFlagshipStatus','autonomousExecutionReady:false','signedPublicInstallerReady:false','externalSideEffectAllowed:false','autoExecutionAllowed:false','writeEnabled:false','applyCloverChanges','sendSmsFromRuntime','sendGmailFromRuntime','autoCommitCodeGenOutput','autoPushCodeGenOutput','claimManufacturingReadiness','markPublicSaasReady','fabricateEvidencePacket','Solomon is not a chatbot. Conversation is the interface; governance is the product.','Planning is never represented as execution.','Generated code is never represented as deployed software.','No CAD, render, or physical fabrication readiness is claimed without proof.']) assert(all.includes(marker),`missing marker ${marker}`);
for (const f of ['projectTwinFlagshipState','buildTreeFlagshipState','truthEnvelopeFlagship','decisionEngineFlagship','voiceFlagshipWorkflow','codegenFlagshipWorkflow','fabricationFlagshipWorkflow','crmFlagshipWorkflow','merchantFlagshipWorkflow','evidenceSourceFlagshipWorkflow','runtimeProfilesFlagship','nodeEcosystemStatus','releaseFlagshipReadiness']) assert(existsSync(`app/src/dashboard/${f}.ts`),`missing ${f}`);
for (const d of ['docs/AUG2_README_SCOPE_FLAGSHIP_COMPLETION_PLAN.md','docs/RELEASE_GATES.md']) assert(existsSync(d),`missing doc ${d}`);
for (const bad of ['publicSaasReady: true','controlledValidationReady: true','manufacturingReadiness:true','rawAudioStored:true','rawTranscriptStoredByDefault:true','applyEnabled:true','autoCommitAllowed:true','autoPushAllowed:true','shellAutoRunAllowed:true','Titan export complete true','Kingmaker complete true']) assert(!all.includes(bad),`unsafe marker ${bad}`);

for (const marker of ['app/src/dashboard/flagshipProofLedger.ts','server/src/routes/flagship-proof-ledger.ts','app/src/dashboard/flagshipDemoWalkthrough.ts','scripts/solomon-flagship-functional-closure-proof.mjs','tests/project-twin-flagship-functional/run.ts','tests/evidence-source-flagship-functional/run.ts']) assert(existsSync(marker), `missing functional closure marker ${marker}`);
for (const marker of ['flagship-proof-ledger-board','aug2-release-gate-summary','next-fastest-closure-action','flagship-demo-walkthrough','solomon:aug2-flagship-gate-runner','solomon:flagship-functional-closure-proof']) assert(all.includes(marker) || read('app/src/dashboard/components/SolomonDashboardContent.tsx').includes(marker) || read('package.json').includes(marker), `missing functional closure marker ${marker}`);

console.log('README_SCOPE_FLAGSHIP_WIRING_CHECK PASS: required files, lanes, and markers present; unsafe claims absent.');
console.log('README_SCOPE_FLAGSHIP_WIRING_CHECK SCOPE: file/marker presence only. This is NOT a capability proof — no lane behaviour was executed.');
