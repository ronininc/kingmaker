#!/usr/bin/env node
import { readFileSync, existsSync } from 'node:fs';

const read = (path) => readFileSync(path, 'utf8');
const assert = (condition, message) => { if (!condition) throw new Error(message); };
const includes = (path, needle) => assert(read(path).includes(needle), `${path} missing ${needle}`);

const files = {
  profile: 'app/src/dashboard/personalSolomonOperatorProfile.ts',
  hermes: 'app/src/dashboard/hermesVoiceShell.ts',
  console: 'app/src/dashboard/personalDecisionConsole.ts',
  ui: 'app/src/dashboard/components/SolomonDashboardContent.tsx',
  styles: 'app/src/styles.css',
  registry: 'app/src/dashboard/governedActionRegistry.ts',
  manifest: 'docs/interface-snapshots/interface-snapshot-manifest.json',
  screenshotProof: 'scripts/solomon-interface-screenshot-gallery-proof.mjs',
  packageJson: 'package.json',
  runtimeBridge: 'app/src/dashboard/personalConsoleRuntimeBridge.ts',
};
for (const [label, path] of Object.entries(files)) assert(existsSync(path), `${label} file missing: ${path}`);

for (const marker of ['PersonalSolomonOperatorProfile', 'DEFAULT_PERSONAL_SOLOMON_OPERATOR_PROFILE', 'rawAudioStored: false', 'rawTranscriptStoredByDefault: false', 'providerTokenRequired: false', 'openJarvisGovernanceAuthority: false', 'ollamaGovernanceAuthority: false', 'hiddenInternetAllowed: false']) includes(files.profile, marker);
for (const marker of ['HermesVoiceShellState', 'HermesVoiceInteractionPacket', "governanceAuthority: 'SOLOMON'", "governedRoute: 'ChatConsole.handleSend'", 'proposalOnly: true', 'autoExecutionAllowed: false', 'hiddenInternetAllowed: false']) includes(files.hermes, marker);
for (const marker of ['PersonalDecisionConsoleState', 'OrchestrationQueueItem', 'DigitalTwinRenderCard', 'externalSideEffectAllowed: false', 'generatedImageClaimed: false', 'fabricatedState: false', 'liveConnectorClaimed: false']) includes(files.console, marker);
for (const marker of ['Personal Solomon Decision Console', 'data-solomon-interface="personal-solomon-decision-console"', 'data-solomon-interface="hermes-voice-shell"', 'data-solomon-interface="governed-orchestration-queue"', 'data-solomon-interface="digital-twin-render-stack"', 'data-solomon-interface="solomon-action-gates"', 'Voice is an interface, not authority. Solomon governance remains the execution boundary.', 'Hermes/OpenJarvis/Ollama adapters may assist with local drafting, but they do not bypass governed routing.', 'Digital Twin render cards are UI summaries unless backed by runtime evidence.', 'Risky actions remain proposal-only until explicit confirmation and audit are available.']) includes(files.ui, marker);
for (const marker of ['solomon-personal-console-grid', '@media (max-width: 1180px)', '@media (max-width: 760px)']) includes(files.styles, marker);
for (const marker of ['openPersonalSolomonDecisionConsole', 'reviewHermesVoiceIntent', 'previewGovernedOrchestrationQueue', 'inspectDigitalTwinRenderStack', 'reviewPersonalOperatorProfile', 'preparePersonalSolomonCodexPrompt', 'autoExecuteHermesVoiceCommand', 'executeGovernedConnectorProposal', 'bypassSolomonGovernanceFromVoice', 'runOpenJarvisAutonomousLoop', 'treatOllamaDraftAsAuthority', 'claimDigitalTwinRenderWithoutEvidence', 'executeLaptopOrchestrationWithoutConfirmation', 'writeAllowed: false', 'autoExecute: false', 'providerTokenRequired: false', 'hiddenInternetAllowed: false']) includes(files.registry, marker);
for (const marker of ['Personal Solomon Decision Console', '19-personal-solomon-decision-console.png', 'personal-solomon-decision-console']) includes(files.manifest, marker);
includes(files.packageJson, 'solomon:personal-decision-console-proof');
includes(files.packageJson, 'solomon:personal-console-runtime-bridge-proof');
for (const marker of ['PersonalConsoleRuntimeBridgeState', 'readOnlyBridge: true', 'noAutoExecution: true', 'noConnectorWrites: true']) includes(files.runtimeBridge, marker);

const joined = Object.values(files).map(read).join('\n');
assert(!/autoExecutionAllowed:\s*true|hiddenInternetAllowed:\s*true|rawAudioStored:\s*true|rawTranscriptStoredByDefault:\s*true/.test(joined), 'ungoverned or hidden true flag found in personal console files');
for (const line of read(files.registry).split('\n')) {
  if (/writeAllowed:\s*true/.test(line)) assert(/confirmationRequired:\s*true/.test(line) || /LOCAL_ENCRYPTED_INTERACTION_SESSION/.test(line), 'external write capability must require confirmation');
  if (/writeAllowed:\s*true/.test(line) && /providerTokenRequired:\s*true/.test(line)) assert(/autoExecute:\s*false/.test(line), 'external connector write must never auto-execute');
}
assert(!/controlled-validation readiness claimed/i.test(joined), 'forbidden readiness claim found');
console.log('personal Solomon decision console proof passed');
