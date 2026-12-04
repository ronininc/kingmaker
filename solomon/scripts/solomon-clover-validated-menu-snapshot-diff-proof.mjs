#!/usr/bin/env node
import { readFileSync, existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

const required = [
  'server/src/connectors/clover-menu-snapshot-diff.ts',
  'server/src/connectors/clover-readonly-connector.ts',
  'server/src/routes/merchant-ops.ts',
  'tests/clover-validated-menu-snapshot-diff-runtime/run.ts',
  'scripts/solomon-clover-validated-menu-snapshot-diff-proof.mjs',
  'app/src/dashboard/merchantOperationsCommand.ts',
  'app/src/dashboard/governedActionRegistry.ts',
  'app/src/dashboard/solomonActionManifest.ts',
  'app/src/dashboard/components/SolomonDashboardContent.tsx',
  'app/src/lib/api.ts',
  'package.json'
];
for (const file of required) {
  if (!existsSync(file)) throw new Error(`required file missing: ${file}`);
}
const source = Object.fromEntries(required.map((file) => [file, readFileSync(file, 'utf8')]));
function assertContains(file, text, message) {
  if (!source[file].includes(text)) throw new Error(`${message}: ${text}`);
}
assertContains('server/src/connectors/clover-readonly-connector.ts', 'interface CloverValidatedMenuTarget', 'validated target model exists');
assertContains('server/src/connectors/clover-readonly-connector.ts', 'interface CloverValidatedDryRunDiff', 'dry-run diff model exists');
for (const fn of ['normalizeMenuLabel', 'findMenuItemInSnapshot', 'findModifierGroupForItem', 'buildValidatedMenuTarget', 'buildValidatedDryRunDiff', 'buildDonatitaCloverSnapshotFixture']) assertContains('server/src/connectors/clover-menu-snapshot-diff.ts', fn, 'snapshot diff resolver exists');
for (const marker of ['fixture-clover-item-chilaquiles', 'fixture-clover-modifier-group-proteins', 'rawConnectorPayloadStored: false', 'liveCloverIngestionClaimed: false']) assertContains('server/src/connectors/clover-menu-snapshot-diff.ts', marker, 'fixture normalized snapshot exists');
for (const route of ['/clover/validate-target', '/clover/validated-dry-run-diff', '/clover/apply']) assertContains('server/src/routes/merchant-ops.ts', route, 'routes exist');
for (const marker of ['googleEvidenceValidatedCloverState: false', 'fabricatedTargetIds: false', 'applyEnabled: false', 'executionAllowed: false', 'confirmationRequired: true', 'auditRequired: true', 'controlledValidationReadinessClaimed: false']) assertContains('server/src/connectors/clover-menu-snapshot-diff.ts', marker, 'truth boundary exists');
for (const action of ['validateCloverMenuTargetFromSnapshot', 'buildCloverValidatedDryRunDiff', 'inspectCloverDryRunRollbackPlan', 'applyCloverValidatedDryRunDiff', 'bypassCloverSnapshotValidation', 'validateCloverStateFromGoogleEvidence', 'fabricateCloverTargetIds']) assertContains('app/src/dashboard/governedActionRegistry.ts', action, 'governed registry action exists');
for (const copy of ['Google evidence can support merchant context, but Clover target state is validated only from a Clover snapshot.', 'Validated dry-run diffs do not write to Clover and do not enable apply.', 'Fixture snapshot validation proves resolver behavior only; live connector validation requires a real normalized Clover snapshot.']) assertContains('app/src/dashboard/components/SolomonDashboardContent.tsx', copy, 'UI copy exists');
for (const script of ['solomon:clover-validated-menu-snapshot-diff-proof', 'test:clover-validated-menu-snapshot-diff-runtime']) assertContains('package.json', script, 'package scripts registered');
const result = spawnSync(process.execPath, ['--experimental-sqlite', './server/node_modules/tsx/dist/cli.mjs', 'tests/clover-validated-menu-snapshot-diff-runtime/run.ts'], { stdio: 'inherit', env: { ...process.env, OPENAI_API_KEY: '', ANTHROPIC_API_KEY: '', GOOGLE_API_KEY: '', GEMINI_API_KEY: '', AZURE_OPENAI_API_KEY: '' } });
if (result.status !== 0) process.exit(result.status ?? 1);
console.log('clover validated menu snapshot diff proof passed');
