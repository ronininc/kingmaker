#!/usr/bin/env tsx
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { createResultsHarness, initMetaGovernanceTestRuntime, bootstrapMetaGovernanceStorage } from '../meta-governance/setup.ts';

function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

function listFiles(root: string, current = root): string[] {
  return readdirSync(current, { withFileTypes: true }).flatMap((entry) => {
    const fullPath = join(current, entry.name);
    return entry.isDirectory() ? listFiles(root, fullPath) : [fullPath.slice(root.length + 1)];
  });
}

async function main(): Promise<void> {
  const harness = createResultsHarness('SOLOMON DISTRIBUTION SYSTEM VALIDATION');
  harness.start();

  const runtimeRoot = initMetaGovernanceTestRuntime('solomon-distribution-');
  const currentPayloadRoot = process.env.SOLOMON_UPDATE_PAYLOAD_ROOT as string;

  await bootstrapMetaGovernanceStorage();

  const [
    { createTenant },
    { RUNTIME_VERSION },
    { generateRuntimeUpdateManifest },
    distribution,
  ] = await Promise.all([
    import('../../server/src/storage/tenants.js'),
    import('../../server/src/config/constants.js'),
    import('../../server/src/runtime/runtime-update-payload.js'),
    import('../../server/src/runtime/distribution-layer.js'),
  ]);

  createTenant('primary', 'Primary Distribution Tenant');
  const targetRestoreRoot = distribution.resolveDistributionRestoreTarget('restored-runtime');
  mkdirSync(join(currentPayloadRoot, 'server'), { recursive: true });
  writeFileSync(join(currentPayloadRoot, 'server', 'index.mjs'), 'export const runtime = "distribution-test";\n', 'utf8');
  generateRuntimeUpdateManifest(currentPayloadRoot, join(currentPayloadRoot, 'solomon-update-manifest.json'));

  const clientA = distribution.upsertClientConfiguration({
    clientId: 'client-a',
    displayName: 'Client A',
    tenantId: 'tenant-a',
    integrations: { sms: 'enabled' },
    settings: { theme: 'crm-first' },
  });
  const clientB = distribution.upsertClientConfiguration({
    clientId: 'client-b',
    displayName: 'Client B',
    tenantId: 'tenant-b',
    integrations: { email: 'enabled' },
    settings: { theme: 'fabrication-first' },
  });
  const configs = distribution.listClientConfigurations();
  harness.check(
    'DST-01 per-client configuration is isolated with unique persisted hashes',
    clientA.settingsHash !== clientB.settingsHash
      && configs.some((entry) => entry.clientId === 'client-a' && entry.tenantId === 'tenant-a')
      && configs.some((entry) => entry.clientId === 'client-b' && entry.tenantId === 'tenant-b'),
    `configs=${configs.map((entry) => `${entry.clientId}:${entry.tenantId}`).join(',')}`,
  );

  const instanceA = await distribution.registerLocalInstance('client-a');
  const instanceB = await distribution.registerLocalInstance('client-b');
  const instances = distribution.listRegisteredInstances();
  harness.check(
    'DST-02 multi-instance registry tracks distinct client deployments',
    instanceA.instanceId !== instanceB.instanceId && instances.length >= 2,
    `instances=${instances.map((entry) => `${entry.clientId}:${entry.instanceId}`).join(',')}`,
  );

  const diagnostics = await distribution.exportDiagnosticsBundle({ clientId: 'client-a', requestedBy: 'root-support' });
  const diagnosticPayload = JSON.parse(readFileSync(join(diagnostics.exportPath, 'summary.json'), 'utf8')) as { userControlledShareOnly?: boolean; runtimeState?: { runtimeEdition?: string } };
  harness.check(
    'DST-03 diagnostics export is user-controlled and includes runtime health snapshot truth',
    diagnostics.integrityHash.length === 64
      && diagnosticPayload.userControlledShareOnly === true
      && typeof diagnosticPayload.runtimeState?.runtimeEdition === 'string',
    diagnostics.exportPath,
  );

  const usageEvent = distribution.recordLocalUsage({
    tenantId: 'tenant-a',
    clientId: 'client-a',
    featureKey: 'crm.waitlist',
    eventType: 'enqueue',
    outcome: 'SUCCESS',
    payload: { partySize: 4 },
  });
  const usage = distribution.listLocalUsage();
  harness.check(
    'DST-04 local-first usage tracking records features without external telemetry',
    usage.some((entry) => entry.id === usageEvent.eventId && entry.featureKey === 'crm.waitlist'),
    `usage=${usage.length}`,
  );

  const fixtureRoot = join(runtimeRoot, 'node-fixture');
  mkdirSync(fixtureRoot, { recursive: true });
  const entryText = `export async function execute() {
  return { summary: 'Distribution decision node executed', detail: 'ok', dataSources: ['request'] };
}
`;
  const manifest = {
    nodeId: 'distribution-decision-node',
    version: '1.0.0',
    displayName: 'Distribution Decision Node',
    capabilities: ['decision-summary'],
    permissions: ['request_read'],
    compatibilityVersion: RUNTIME_VERSION,
    runtimeHash: sha256(entryText),
    priceModel: 'PAID',
    executionKind: 'decision',
  };
  writeFileSync(join(fixtureRoot, 'index.mjs'), entryText, 'utf8');
  writeFileSync(join(fixtureRoot, 'solomon-node-manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');
  const attachResult = await distribution.installOrAttachNodeForClient({
    clientId: 'client-a',
    tenantId: 'tenant-a',
    userId: 'root-support',
    role: 'ROOT',
    manifestPath: join(fixtureRoot, 'solomon-node-manifest.json'),
  });
  const clientConfigPayload = JSON.parse(readFileSync(clientA.configurationPath, 'utf8')) as { attachedNodeIds?: string[] };
  harness.check(
    'DST-05 one-click client node attach validates and persists attachment without manual permission setup',
    attachResult.nodeId === 'distribution-decision-node'
      && clientConfigPayload.attachedNodeIds?.includes('distribution-decision-node') === true,
    `attached=${JSON.stringify(clientConfigPayload.attachedNodeIds ?? [])}`,
  );

  writeFileSync(join(process.env.SOLOMON_DATA_DIR as string, 'distribution-proof.txt'), 'before-backup', 'utf8');
  const liveWalPath = join(process.env.SOLOMON_DATA_DIR as string, 'sqlite', 'solomon.db-wal');
  const liveWalWasPresent = existsSync(liveWalPath);
  const backup = distribution.createClientSafeBackup({ clientId: 'client-a' });
  const backupFiles = listFiles(join(backup.backupPath, 'data'));
  const backupDbPath = join(backup.backupPath, 'data', 'sqlite', 'solomon.db');
  const backupDb = new DatabaseSync(backupDbPath, { readOnly: true });
  const backupDbCheck = backupDb.prepare('PRAGMA quick_check').get() as Record<string, unknown>;
  const backedUpClient = backupDb.prepare('SELECT clientId FROM distribution_client_configs WHERE clientId = ?').get('client-a') as { clientId?: string } | undefined;
  backupDb.close();
  const backupManifest = JSON.parse(readFileSync(backup.manifestPath, 'utf8')) as {
    consistency?: { sqlite?: string; sqliteSnapshots?: string[]; liveJournalFilesCopied?: boolean };
  };
  writeFileSync(join(process.env.SOLOMON_DATA_DIR as string, 'distribution-proof.txt'), 'after-backup-mutation', 'utf8');
  const restored = distribution.restoreClientSafeBackup({ backupId: backup.backupId, restoreTargetName: 'restored-runtime' });
  const restoredProof = readFileSync(join(targetRestoreRoot, 'data', 'distribution-proof.txt'), 'utf8');
  const restoredRuntimeManifest = readFileSync(join(targetRestoreRoot, 'runtime-payload', 'solomon-update-manifest.json'), 'utf8');
  harness.check(
    'DST-06 client-safe backup and restore preserve data and runtime payload for machine transfer',
    restored.restoredAt !== null
      && restoredProof === 'before-backup'
      && restoredRuntimeManifest.includes('"runtimeHash"'),
    `restoredAt=${restored.restoredAt}`,
  );
  harness.check(
    'DST-06B backup uses verified SQLite snapshots and excludes live journal sidecars',
    existsSync(backupDbPath)
      && liveWalWasPresent
      && Object.values(backupDbCheck).some((value) => value === 'ok')
      && backedUpClient?.clientId === 'client-a'
      && backupFiles.every((path) => !/-wal$|-shm$|-journal$/.test(path))
      && backupManifest.consistency?.sqlite === 'VACUUM_INTO_TRANSACTIONAL_SNAPSHOT'
      && backupManifest.consistency.liveJournalFilesCopied === false
      && backupManifest.consistency.sqliteSnapshots?.includes('sqlite/solomon.db') === true,
    `liveWal=${liveWalWasPresent} sqliteSnapshots=${JSON.stringify(backupManifest.consistency?.sqliteSnapshots ?? [])}`,
  );

  const migrationBackup = distribution.createClientSafeBackup({ clientId: 'client-b', backupType: 'MIGRATION' });
  const migratedRoot = distribution.resolveDistributionRestoreTarget('migrated-runtime');
  const migrated = distribution.restoreClientSafeBackup({ backupId: migrationBackup.backupId, restoreTargetName: 'migrated-runtime' });
  harness.check(
    'DST-07 migration bundles restore cleanly into a new runtime root',
    migrated.restoredAt !== null
      && readFileSync(join(migratedRoot, 'runtime-payload', 'runtime-manifest.json'), 'utf8').includes('"ok": true'),
    `migrated=${migrated.backupPath}`,
  );

  const packages = distribution.listDistributionPackages();
  harness.check(
    'DST-08 deployment packaging system exposes standalone, client-node, and fabrication package identities',
    packages.some((entry) => entry.packageKind === 'standalone_runtime')
      && packages.some((entry) => entry.packageKind === 'client_node_runtime')
      && packages.some((entry) => entry.packageKind === 'fabrication_edition'),
    `packages=${packages.map((entry) => entry.packageKind).join(',')}`,
  );

  const versions = distribution.getGlobalVersionStatus();
  harness.check(
    'DST-09 global versioning reports runtime, artifact, and node versions without ambiguity',
    versions.buildId.length > 0
      && versions.runtimeHash.length === 64
      && versions.nodeVersions.some((entry) => entry.nodeId === 'distribution-decision-node'),
    JSON.stringify(versions),
  );

  const validation = await distribution.validateDeployment('distribution-test', 'local');
  const validationHistory = distribution.listDistributionValidationHistory();
  harness.check(
    'DST-10 deployment validation records health, capability, and payload-trust checks fail-closed',
    validation.status === 'HEALTHY'
      && validation.checks.every((entry) => entry.passed)
      && validationHistory.length > 0,
    `${validation.status} checks=${validation.checks.length}`,
  );

  harness.finish();
}

main().catch((error) => {
  console.error('Fatal:', error);
  process.exit(1);
});
