#!/usr/bin/env node
import { existsSync, readFileSync } from 'node:fs';
const read = (path) => readFileSync(path, 'utf8');
const assert = (condition, message) => { if (!condition) throw new Error(message); };
const includes = (path, marker) => assert(read(path).includes(marker), `${path} missing ${marker}`);
const files = {
  model: 'app/src/dashboard/personalConsoleRuntimeBridge.ts',
  route: 'server/src/routes/personal-console.ts',
  index: 'server/src/index.ts',
  api: 'app/src/lib/api.ts',
  ui: 'app/src/dashboard/components/SolomonDashboardContent.tsx',
  registry: 'app/src/dashboard/governedActionRegistry.ts',
  manifest: 'app/src/dashboard/solomonActionManifest.ts',
  test: 'tests/personal-console-runtime-bridge/run.ts',
  packageJson: 'package.json',
};
for (const path of Object.values(files)) assert(existsSync(path), `missing required file ${path}`);
for (const marker of ['PersonalConsoleRuntimeSource', 'PersonalConsoleRuntimeBridgeState', 'readOnlyBridge: true', 'noAutoExecution: true', 'noConnectorWrites: true', 'noRawAudioStorage: true', 'noRawTranscriptStorageByDefault: true']) includes(files.model, marker);
for (const marker of ['personalConsoleRouter', "get('/runtime-bridge'", 'readOnlyBridge: true', 'noAutoExecution: true', 'noConnectorWrites: true', 'does not call live Google connectors', 'writeEnabled: false', 'applyEnabled: false', 'autoExecutionAllowed: false']) includes(files.route, marker);
includes(files.index, "app.use('/api/personal-console'");
for (const marker of ['getPersonalConsoleRuntimeBridge', 'getVoiceRuntimeDiagnostics', 'getGoogleWorkspaceConnectorBridgeStatus', 'getMerchantOpsValidatedDryRunFixture', 'getScreenshotGalleryManifestStatus', 'FAILED_CLOSED']) includes(files.api, marker);
for (const marker of ['Personal Console Runtime Bridge', 'runtime-bridge-source-cards', 'Runtime bridge reads bounded local summaries only; it does not execute actions.', 'Unavailable sources are shown as unavailable/config-held instead of fabricated.', 'Live connector state is not claimed unless a governed connector read proves it.', 'writeEnabled=${source.writeEnabled}', 'applyEnabled=${source.applyEnabled}', 'autoExecutionAllowed=${source.autoExecutionAllowed}']) includes(files.ui, marker);
for (const marker of ['refreshPersonalConsoleRuntimeBridge', 'inspectPersonalConsoleRuntimeSource', 'attachRuntimeSourceToDecisionTwin', 'reviewRuntimeBridgeTruthBoundaries', 'autoExecuteRuntimeBridgeQueue', 'mutateRuntimeSourceFromConsole', 'claimLiveRuntimeStateWithoutEvidence', 'bypassRuntimeBridgeTruthBoundaries', 'writeAllowed: false', 'autoExecute: false', 'providerTokenRequired: false', 'hiddenInternetAllowed: false']) includes(files.registry, marker);
for (const marker of ['test:personal-console-runtime-bridge', 'solomon:personal-console-runtime-bridge-proof']) includes(files.packageJson, marker);
const bridgeSurface = [files.model, files.route, files.test].map(read).join('\n');
assert(!/writeEnabled:\s*true|applyEnabled:\s*true|autoExecutionAllowed:\s*true|rawContentStored:\s*true|rawSecretsStored:\s*true|controlledValidationReadinessClaimed:\s*true|hiddenInternetAllowed:\s*true|providerTokenRequired:\s*true/.test(bridgeSurface), 'personal console bridge contains a dangerous true flag');
assert(!/EXECUTION_SUCCEEDED|sendSMS:\s*true|sendGmail:\s*true|controlled-validation ready/i.test(bridgeSurface), 'personal console bridge contains a forbidden execution/readiness claim');
const registry = read(files.registry);
for (const action of ['autoExecuteRuntimeBridgeQueue','mutateRuntimeSourceFromConsole','claimLiveRuntimeStateWithoutEvidence','bypassRuntimeBridgeTruthBoundaries']) {
  const entry = registry.match(new RegExp(`${action}:\\s*\\{[^\\n]+`))?.[0] ?? '';
  assert(/mode:\s*'disabled'/.test(entry) && /writeAllowed:\s*false/.test(entry) && /autoExecute:\s*false/.test(entry), `runtime bridge bypass action ${action} is not disabled`);
}
console.log('personal console runtime bridge proof passed');
