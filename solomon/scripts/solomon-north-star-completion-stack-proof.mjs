#!/usr/bin/env node
import { existsSync, readFileSync } from 'node:fs';
const read = (path) => readFileSync(path, 'utf8');
const assert = (condition, message) => { if (!condition) throw new Error(message); };
const files = ['app/src/dashboard/decisionTwinEvidenceAttachment.ts','app/src/dashboard/hermesTranscriptReview.ts','app/src/dashboard/codegenAppCreationPipeline.ts','app/src/dashboard/controlledCommandProposal.ts','app/src/dashboard/northStarCompletionStack.ts','server/src/routes/north-star-completion.ts','tests/north-star-completion-stack/run.ts','docs/NORTH_STAR_AUG2_STATUS.md','docs/DEMO_SCRIPT.md','docs/TRUTH_BOUNDARIES.md','docs/RELEASE_GATES.md','app/src/dashboard/components/SolomonDashboardContent.tsx','app/src/dashboard/governedActionRegistry.ts','app/src/dashboard/solomonActionManifest.ts','app/src/lib/api.ts','server/src/index.ts','package.json'];
for (const file of files) assert(existsSync(file), `missing ${file}`);
const all = files.map(read).join('\n');
for (const marker of ['northStarCompletionRouter', "app.use('/api/north-star-completion'", 'North Star Completion Stack', 'north-star-completion-stack', 'decision-twin-evidence-attachments', 'hermes-transcript-review-controls', 'codegen-app-creation-pipeline', 'controlled-command-proposals', 'connector-readiness-status', 'release-demo-packet', 'North Star completion means private governed MVP completeness, not public SaaS readiness.', 'Decision Twin attachments use EvidencePacket IDs when available and show unavailable/config-held state otherwise.', 'getNorthStarCompletionStack', 'getNorthStarReleaseGates', 'getNorthStarDemoPacket', 'solomon:north-star-completion-stack-proof', 'test:north-star-completion-stack']) assert(all.includes(marker), `missing marker ${marker}`);
for (const action of ['attachRuntimeSourceToDecisionTwinEvidence','reviewDecisionTwinEvidenceAttachment','editHermesTranscriptDraft','previewHermesGovernedIntent','submitHermesTranscriptThroughGovernance','prepareCodeGenAppSpec','proposeCodeGenFilePlan','reviewCodeGenDiffPacket','prepareCodeGenPRChecklist','proposeControlledCommand','inspectControlledCommandRisk','reviewProjectTwinBackBurnerSummary','inspectConnectorReadinessStatus','openNorthStarReleaseDemoPacket','autoAttachEvidenceWithoutPacket','autoSubmitVoiceWithoutReview','autoCommitCodeGenChanges','autoPushCodeGenBranch','executeControlledCommandWithoutConfirmation','bypassCommandRiskGate','markConnectorReadyWithoutProof','markReleaseReadyWithBlockedGates']) assert(all.includes(action), `missing action ${action}`);
// Mature runtime actions may legitimately be enabled (for example a read-only
// voice query or a confirmed, audited connector write). A blanket ban on every
// `applyEnabled:true`/`writeEnabled:true` made this proof fail when those real
// paths landed. Prohibit false release claims and ungoverned outcomes instead,
// then verify the explicitly dangerous bypass actions remain disabled.
assert(!/publicReleaseReady:\s*true|controlledValidationReady:\s*true|hiddenInternetAllowed:\s*true|rawAudioStored:\s*true|rawTranscriptStoredByDefault:\s*true|EXECUTION_SUCCEEDED|sendSMS:\s*true|sendGmail:\s*true/i.test(all), 'forbidden readiness/execution marker found');
const actionRegistry = read('app/src/dashboard/governedActionRegistry.ts');
for (const action of ['autoCommitCodeGenChanges','autoPushCodeGenBranch','executeControlledCommandWithoutConfirmation','bypassCommandRiskGate','markConnectorReadyWithoutProof','markReleaseReadyWithBlockedGates']) {
  const entry = actionRegistry.match(new RegExp(`${action}:\\s*\\{[^\\n]+`))?.[0] ?? '';
  assert(/mode:\s*'disabled'/.test(entry) && /writeAllowed:\s*false/.test(entry) && /applyEnabled:\s*false/.test(entry), `dangerous action ${action} is not disabled`);
}
for (const action of ['applyCloverValidatedDryRunDiff','executeGovernedConnectorProposal']) {
  const entry = actionRegistry.match(new RegExp(`${action}:\\s*\\{[^\\n]+`))?.[0] ?? '';
  assert(/confirmationRequired:\s*true/.test(entry) && /auditRequired:\s*true/.test(entry) && /autoExecute:\s*false/.test(entry) && /scope:\s*'[^']+'/.test(entry), `mutating action ${action} lacks confirmation, audit, scope, or no-auto-execute boundary`);
}
if (!existsSync('docs/interface-snapshots/19-personal-solomon-decision-console.png')) assert(!/BROWSER_RENDERED/.test(read('docs/interface-snapshots/interface-snapshot-manifest.json')), 'browser-rendered screenshot claimed without PNGs');
console.log('north star completion stack proof passed');
