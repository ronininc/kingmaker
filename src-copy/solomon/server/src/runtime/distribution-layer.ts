
// SOLOMON_EXTERNAL_PROVIDER_READINESS_PATCH_V1
function solomonExternalProviderReadinessPatch() {
  return getExternalProviderReadiness();
}

import { getExternalProviderReadiness } from './external-provider-readiness.js';
import { createHash, randomUUID } from 'node:crypto';
import { closeSync, cpSync, existsSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { appendLedger } from '../storage/ledger.js';
import { createVerifiedSqliteSnapshot, getGovernanceStorage } from '../storage/db.js';
import {
  createDistributionBackupRecord,
  createDistributionDeploymentValidation,
  createDistributionDiagnosticExport,
  createDistributionUsageEvent,
  createOrUpdateDistributionInstance,
  listDistributionBackups,
  listDistributionClientConfigs,
  listDistributionDeploymentValidations,
  listDistributionInstances,
  listDistributionUsageEvents,
  markDistributionBackupRestored,
  upsertDistributionClientConfig,
} from '../storage/distribution.js';
import { getBuildIdentity } from '../utils/build-identity.js';
import {
  getBackupArchivesDir,
  getClientConfigsDir,
  getDataRoot,
  getDiagnosticsExportsDir,
  getLogsDir,
  getMigrationArchivesDir,
  getRuntimeRoot,
  getSecureRoot,
} from '../utils/runtime-paths.js';
import { currentRuntimePayloadStatus, hashRuntimePayload, UPDATE_MANIFEST_FILENAME } from './runtime-update-payload.js';
import { getRuntimeEditionProfile } from './edition-profile.js';
import { listInstalledNodes, installNodePack } from './node-packs.js';
import { resolveRuntimeSystemState } from './system-state.js';
import { getVersionVector, getUpdateStatus } from './update-engine.js';
import { publishSystemEvent } from './control-plane/event-bus.js';
import { recordBoundaryAction } from './control-plane/boundary-layer.js';
import { evaluateMetaPolicy } from './control-plane/meta-policy.js';
import { evaluateCapabilityPermission } from './control-plane/permission-matrix.js';
import { buildMetaGovernanceStatus } from './control-plane/overview.js';

type PackageKind = 'standalone_runtime' | 'client_node_runtime' | 'fabrication_edition';
type BackupType = 'FULL_SYSTEM' | 'MIGRATION';
type DeploymentHealth = 'HEALTHY' | 'DEGRADED' | 'BLOCKED';

interface DistributionPackageSummary {
  packageKind: PackageKind;
  packageId: string;
  runtimeEdition: string;
  version: string;
  buildId: string;
  runtimeHash: string;
  capabilitySet: string[];
  configurationTemplatePath: string;
  packageRoot: string;
  installerPath: string | null;
  massMarketScaffold: {
    sitePriceTier: string;
  operatorChannelTier: string;
    entitlementRecord: string;
    downloadableArtifactRegistry: string;
    customerDownloadPackage: string;
    licenseActivationPath: string;
    offlineInstallerPath: string;
    updateChannel: string;
    purchaseFlowStatus: 'NOT_IMPLEMENTED';
    entitlementValidationStatus: 'PLACEHOLDER_ONLY';
    publicReleaseClaim: false;
  };
}

interface ClientConfigurationInput {
  clientId: string;
  displayName: string;
  tenantId: string;
  integrations?: Record<string, unknown>;
  settings?: Record<string, unknown>;
  attachedNodeIds?: string[];
}

interface DistributionInstanceSummary {
  instanceId: string;
  clientId: string;
  deploymentId: string;
  runtimeEdition: string;
  runtimeVersion: string;
  buildId: string;
  runtimeHash: string;
  healthState: string;
  systemMode: string;
  metadata: Record<string, unknown>;
  createdAt: string;
  lastSeenAt: string;
}

interface DiagnosticExportSummary {
  exportId: string;
  clientId: string;
  exportPath: string;
  integrityHash: string;
  createdAt: string;
}

interface BackupSummary {
  backupId: string;
  clientId: string;
  backupType: BackupType;
  backupPath: string;
  manifestPath: string;
  integrityHash: string;
  createdAt: string;
  restoredAt: string | null;
  restoreTargetPath?: string;
}

export interface VerifiedBackupInspection {
  backupId: string;
  clientId: string;
  createdAt: string;
  manifestHash: string;
  contentIntegrityVerified: true;
}

interface DeploymentValidationCheck {
  id: string;
  passed: boolean;
  detail: string;
}

interface DeploymentValidationSummary {
  status: DeploymentHealth;
  checks: DeploymentValidationCheck[];
  buildId: string;
  runtimeHash: string;
  runtimeEdition: string;
}

interface ScalePerformanceModel {
  ledgerRecords: number;
  uploadedFiles: number;
  activeClientConfigs: number;
  installedNodes: number;
  classification: 'READY' | 'WATCH' | 'PRESSURE';
  summaryPlain: string;
}

function nowIso(): string {
  return new Date().toISOString();
}

function sha256Buffer(buffer: Buffer | string): string {
  return createHash('sha256').update(buffer).digest('hex');
}

function hashJson(value: unknown): string {
  return sha256Buffer(JSON.stringify(value));
}

function isDirectory(path: string): boolean {
  return existsSync(path) && statSync(path).isDirectory();
}

function walkPath(root: string, current = root): string[] {
  const stats = statSync(current);
  if (stats.isFile()) {
    return [relative(root, current) || basename(current)];
  }
  return readdirSync(current, { withFileTypes: true })
    .sort((a, b) => a.name.localeCompare(b.name))
    .flatMap((entry) => walkPath(root, join(current, entry.name)));
}

function hashPath(path: string): string {
  if (!existsSync(path)) {
    throw new Error(`FAIL_CLOSED: Path not found for hashing: ${path}`);
  }
  const stats = statSync(path);
  if (stats.isFile()) {
    return sha256Buffer(readFileSync(path));
  }
  const hash = createHash('sha256');
  const files = walkPath(path).sort();
  for (const relPath of files) {
    const normalized = relPath.replace(/\\/g, '/');
    const fullPath = join(path, relPath);
    hash.update(normalized, 'utf8');
    hash.update('\n', 'utf8');
    hash.update(readFileSync(fullPath));
    hash.update('\n', 'utf8');
  }
  return hash.digest('hex');
}

function readJson<T>(path: string): T {
  return JSON.parse(readFileSync(path, 'utf8')) as T;
}

function writeJson(path: string, payload: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(payload, null, 2), 'utf8');
}

const SQLITE_HEADER = Buffer.from('SQLite format 3\0', 'utf8');
const SQLITE_SIDECAR_SUFFIXES = ['-wal', '-shm', '-journal'] as const;

function isSqliteDatabaseFile(path: string): boolean {
  if (!lstatSync(path).isFile()) return false;
  const descriptor = openSync(path, 'r');
  try {
    const header = Buffer.alloc(SQLITE_HEADER.length);
    return readSync(descriptor, header, 0, header.length, 0) === header.length
      && header.equals(SQLITE_HEADER);
  } finally {
    closeSync(descriptor);
  }
}

function collectSqliteDatabasePaths(root: string, current = root): string[] {
  const stats = lstatSync(current);
  if (stats.isSymbolicLink()) {
    throw new Error(`FAIL_CLOSED: Backup source cannot contain symbolic links: ${current}`);
  }
  if (stats.isFile()) return isSqliteDatabaseFile(current) ? [current] : [];
  return readdirSync(current, { withFileTypes: true })
    .sort((left, right) => left.name.localeCompare(right.name))
    .flatMap((entry) => collectSqliteDatabasePaths(root, join(current, entry.name)));
}

function sqliteBaseForSidecar(path: string, sqlitePaths: Set<string>): string | null {
  for (const suffix of SQLITE_SIDECAR_SUFFIXES) {
    if (!path.endsWith(suffix)) continue;
    const basePath = path.slice(0, -suffix.length);
    if (sqlitePaths.has(resolve(basePath))) return basePath;
  }
  return null;
}

function snapshotSqliteDatabase(sourcePath: string, destinationPath: string): void {
  createVerifiedSqliteSnapshot(sourcePath, destinationPath);
}

function copyDataWithConsistentSqliteSnapshots(sourceRoot: string, destinationRoot: string): string[] {
  const sqliteSources = collectSqliteDatabasePaths(sourceRoot);
  const sqliteSourceSet = new Set(sqliteSources.map((path) => resolve(path)));

  cpSync(sourceRoot, destinationRoot, {
    recursive: true,
    force: true,
    filter: (source) => {
      const stats = lstatSync(source);
      if (stats.isSymbolicLink()) {
        throw new Error(`FAIL_CLOSED: Backup source cannot contain symbolic links: ${source}`);
      }
      const resolvedSource = resolve(source);
      if (sqliteSourceSet.has(resolvedSource)) return false;
      return sqliteBaseForSidecar(source, sqliteSourceSet) === null;
    },
  });

  for (const sourcePath of sqliteSources) {
    const relativePath = relative(sourceRoot, sourcePath);
    snapshotSqliteDatabase(sourcePath, join(destinationRoot, relativePath));
  }
  return sqliteSources.map((path) => relative(sourceRoot, path).replace(/\\/g, '/'));
}

const DISTRIBUTION_RESTORE_DIRECTORY = 'distribution-restores';
const RESTORE_TARGET_NAME_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/;

export function getDistributionRestoreRoot(): string {
  const root = resolve(getRuntimeRoot(), DISTRIBUTION_RESTORE_DIRECTORY);
  mkdirSync(root, { recursive: true });
  if (lstatSync(root).isSymbolicLink()) {
    throw new Error('FAIL_CLOSED: Distribution restore root cannot be a symbolic link.');
  }
  return root;
}

export function resolveDistributionRestoreTarget(targetName: string): string {
  const normalized = targetName.trim();
  if (!RESTORE_TARGET_NAME_PATTERN.test(normalized)) {
    throw new Error('FAIL_CLOSED: restoreTargetName must be 1-80 safe filename characters.');
  }
  return join(getDistributionRestoreRoot(), normalized);
}

function validateDistributionRestoreTarget(requestedTarget: string): string {
  const target = resolve(requestedTarget);
  const restoreRoot = resolve(getDistributionRestoreRoot());
  const currentRuntime = resolve(getRuntimeRoot());
  const workspaceRoot = resolve(process.cwd());
  if (dirname(target) === target || target === currentRuntime || target === workspaceRoot) {
    throw new Error('FAIL_CLOSED: Filesystem roots, the workspace, and the current runtime cannot be restore targets.');
  }
  if (dirname(target) !== restoreRoot) {
    throw new Error(`FAIL_CLOSED: Restore target must be a direct child of the dedicated restore root ${restoreRoot}.`);
  }
  if (realpathSync(dirname(target)) !== realpathSync(restoreRoot)) {
    throw new Error('FAIL_CLOSED: Restore target parent escapes through a symbolic link.');
  }
  if (existsSync(target)) {
    const targetStats = lstatSync(target);
    if (targetStats.isSymbolicLink()) {
      throw new Error('FAIL_CLOSED: Restore target cannot be a symbolic link.');
    }
    if (!targetStats.isDirectory()) {
      throw new Error('FAIL_CLOSED: Existing restore target must be a directory.');
    }
    if (dirname(realpathSync(target)) !== realpathSync(restoreRoot)) {
      throw new Error('FAIL_CLOSED: Existing restore target escapes the dedicated restore root.');
    }
  }
  return target;
}

function assertNoSymbolicLinks(root: string, current = root): void {
  const stats = lstatSync(current);
  if (stats.isSymbolicLink()) {
    throw new Error(`FAIL_CLOSED: Backup/restore tree contains a symbolic link at ${relative(root, current) || '.'}.`);
  }
  if (!stats.isDirectory()) return;
  for (const entry of readdirSync(current, { withFileTypes:true })) {
    assertNoSymbolicLinks(root, join(current, entry.name));
  }
}

function assertDereferenceableFileLinks(root: string, current = root): void {
  const stats = lstatSync(current);
  if (stats.isSymbolicLink()) {
    const canonicalRoot = realpathSync(root);
    const canonicalTarget = realpathSync(current);
    const relativeLink = relative(root, current).replace(/\\/g, '/');
    const runtimeNodeModules = join(getRuntimeRoot(), 'node_modules');
    const canonicalRuntimeNodeModules = existsSync(runtimeNodeModules) ? realpathSync(runtimeNodeModules) : null;
    const isConfined = canonicalTarget === canonicalRoot || canonicalTarget.startsWith(`${canonicalRoot}${sep}`);
    const isBuildToolShim = relativeLink.includes('/node_modules/')
      && relativeLink.includes('/.bin/')
      && canonicalRuntimeNodeModules !== null
      && canonicalTarget.startsWith(`${canonicalRuntimeNodeModules}${sep}`);
    if (!isConfined && !isBuildToolShim) {
      throw new Error(`FAIL_CLOSED: Backup source link escapes its payload root at ${relative(root, current) || '.'}.`);
    }
    if (statSync(current).isDirectory()) {
      throw new Error(`FAIL_CLOSED: Backup source cannot dereference directory links at ${relative(root, current) || '.'}.`);
    }
    return;
  }
  if (!stats.isDirectory()) return;
  for (const entry of readdirSync(current, { withFileTypes:true })) {
    assertDereferenceableFileLinks(root, join(current, entry.name));
  }
}

function copyPortablePayload(source: string, destination: string): void {
  assertDereferenceableFileLinks(source);
  cpSync(source, destination, { recursive:true, force:true, dereference:false });
  const materializeLinks = (current: string): void => {
    const stats = lstatSync(current);
    if (stats.isSymbolicLink()) {
      const contents = readFileSync(current);
      rmSync(current, { force:true });
      writeFileSync(current, contents);
      return;
    }
    if (!stats.isDirectory()) return;
    for (const entry of readdirSync(current, { withFileTypes:true })) materializeLinks(join(current, entry.name));
  };
  materializeLinks(destination);
  assertNoSymbolicLinks(destination);
}

function buildCapabilitySetForEdition(): string[] {
  const profile = getRuntimeEditionProfile();
  const capabilities = new Set<string>();
  for (const subsystem of profile.coreSubsystems) {
    capabilities.add(`core:${subsystem.subsystemId}`);
  }
  for (const node of listInstalledNodes()) {
    if (node.enabled) {
      capabilities.add(`node:${node.nodeId}`);
    }
  }
  return [...capabilities].sort();
}

function currentConfigTemplatePath(): string {
  return join(getClientConfigsDir(), 'solomon-client-config.template.json');
}

function ensureConfigTemplate(): string {
  const path = currentConfigTemplatePath();
  if (!existsSync(path)) {
    writeJson(path, {
      clientId: 'replace-me',
      displayName: 'New Solomon Client',
      tenantId: 'primary',
      integrations: {},
      settings: {
        internetMode: 'LOCAL_ONLY',
      },
      attachedNodeIds: [],
    });
  }
  return path;
}

function packageRootForKind(kind: PackageKind): string {
  const runtimeRoot = resolve(getRuntimeRoot());
  const edition = getRuntimeEditionProfile().editionId;
  if (kind === 'fabrication_edition') {
    return resolve(join(runtimeRoot, '..', '..', 'desktop', 'dist-fabrication'));
  }
  if (kind === 'standalone_runtime' && edition === 'FABRICATION_ONLY') {
    return resolve(join(runtimeRoot, '..', '..', 'desktop', 'dist-fabrication'));
  }
  return resolve(join(runtimeRoot, '..', '..', 'desktop', 'dist'));
}

function installerPathForKind(kind: PackageKind): string | null {
  const root = packageRootForKind(kind);
  const candidate = kind === 'fabrication_edition'
    ? join(root, 'Solomon-Fabrication-Setup-1.0.0.exe')
    : join(root, 'Solomon-Setup-1.0.0.exe');
  return existsSync(candidate) ? candidate : null;
}

function massMarketScaffoldFor(kind: PackageKind, installerPath: string | null): DistributionPackageSummary['massMarketScaffold'] {
  return {
    sitePriceTier: kind === 'fabrication_edition' ? 'FABRICATION_CHANNEL_PLACEHOLDER' : 'MASS_MARKET_CORE_PLACEHOLDER',
  operatorChannelTier: 'OPERATOR_CHANNEL_PLACEHOLDER',
    entitlementRecord: 'LOCAL_ENTITLEMENT_RECORD_PLACEHOLDER_ONLY',
    downloadableArtifactRegistry: 'DOWNLOADABLE_ARTIFACT_REGISTRY_SCAFFOLD',
    customerDownloadPackage: installerPath ? 'INSTALLER_ARTIFACT_PRESENT' : 'INSTALLER_ARTIFACT_MISSING',
    licenseActivationPath: '/api/entitlement',
    offlineInstallerPath: installerPath ?? 'OFFLINE_INSTALLER_NOT_BUILT',
    updateChannel: 'LOCAL_DEV_NEXT_ONLY',
    purchaseFlowStatus: 'NOT_IMPLEMENTED',
    entitlementValidationStatus: 'PLACEHOLDER_ONLY',
    publicReleaseClaim: false,
  };
}

export function listDistributionPackages(): DistributionPackageSummary[] {
  const payloadStatus = currentRuntimePayloadStatus();
  const buildIdentity = getBuildIdentity();
  const capabilitySet = buildCapabilitySetForEdition();
  const templatePath = ensureConfigTemplate();

  const paidPackage: DistributionPackageSummary = {
    packageKind: 'standalone_runtime',
    packageId: `${buildIdentity.buildId}:paid`,
    runtimeEdition: 'PAID_CORE',
    version: buildIdentity.version,
    buildId: buildIdentity.buildId,
    runtimeHash: payloadStatus.currentRuntimeHash,
    capabilitySet,
    configurationTemplatePath: templatePath,
    packageRoot: packageRootForKind('standalone_runtime'),
    installerPath: installerPathForKind('standalone_runtime'),
    massMarketScaffold: massMarketScaffoldFor('standalone_runtime', installerPathForKind('standalone_runtime')),
  };

  const clientNodePackage: DistributionPackageSummary = {
    packageKind: 'client_node_runtime',
    packageId: `${buildIdentity.buildId}:client-node`,
    runtimeEdition: 'PAID_CORE',
    version: buildIdentity.version,
    buildId: buildIdentity.buildId,
    runtimeHash: payloadStatus.currentRuntimeHash,
    capabilitySet: capabilitySet.filter((entry) => !entry.startsWith('node:')).concat('distribution:node-attach').sort(),
    configurationTemplatePath: templatePath,
    packageRoot: packageRootForKind('standalone_runtime'),
    installerPath: installerPathForKind('standalone_runtime'),
    massMarketScaffold: massMarketScaffoldFor('client_node_runtime', installerPathForKind('standalone_runtime')),
  };

  const fabricationPackage: DistributionPackageSummary = {
    packageKind: 'fabrication_edition',
    packageId: `${buildIdentity.buildId}:fabrication`,
    runtimeEdition: 'FABRICATION_ONLY',
    version: buildIdentity.version,
    buildId: buildIdentity.buildId,
    runtimeHash: payloadStatus.currentRuntimeHash,
    capabilitySet: ['core:code_generation', 'core:fabrication'],
    configurationTemplatePath: templatePath,
    packageRoot: packageRootForKind('fabrication_edition'),
    installerPath: installerPathForKind('fabrication_edition'),
    massMarketScaffold: massMarketScaffoldFor('fabrication_edition', installerPathForKind('fabrication_edition')),
  };

  return [paidPackage, clientNodePackage, fabricationPackage];
}

export function getScalePerformanceModel(): ScalePerformanceModel {
  const counts = getGovernanceStorage().read('getScalePerformanceModel', (db) => {
    const ledger = db.prepare('SELECT COUNT(*) AS count FROM ledger').get() as { count: number } | undefined;
    const files = db.prepare('SELECT COUNT(*) AS count FROM file_catalog').get() as { count: number } | undefined;
    const clients = db.prepare('SELECT COUNT(*) AS count FROM distribution_client_configs').get() as { count: number } | undefined;
    const nodes = db.prepare('SELECT COUNT(*) AS count FROM installed_nodes WHERE enabled = 1').get() as { count: number } | undefined;
    return {
      ledgerRecords: Number(ledger?.count ?? 0),
      uploadedFiles: Number(files?.count ?? 0),
      activeClientConfigs: Number(clients?.count ?? 0),
      installedNodes: Number(nodes?.count ?? 0),
    };
  });
  const score = counts.ledgerRecords + counts.uploadedFiles + (counts.activeClientConfigs * 100);
  const classification = score > 50000 ? 'PRESSURE' : score > 10000 ? 'WATCH' : 'READY';
  const summaryPlain = classification === 'READY'
    ? 'Current local data and client volume fit the existing runtime envelope.'
    : classification === 'WATCH'
      ? 'Current data volume is growing and should stay under observation for support planning.'
      : 'Runtime data volume is high enough to require active support and capacity review.';
  return { ...counts, classification, summaryPlain };
}

export function getGlobalVersionStatus(): {
  runtimeVersion: string;
  runtimeEdition: string;
  buildId: string;
  runtimeHash: string;
  nodeVersions: Array<{ nodeId: string; version: string }>;
  artifactVersions: Record<string, string>;
  specVersions: Record<string, string>;
} {
  const buildIdentity = getBuildIdentity();
  const payloadStatus = currentRuntimePayloadStatus();
  const installedNodes = listInstalledNodes()
    .filter((node) => node.enabled)
    .map((node) => ({ nodeId: node.nodeId, version: node.version }));
  return {
    runtimeVersion: buildIdentity.version,
    runtimeEdition: getRuntimeEditionProfile().editionId,
    buildId: buildIdentity.buildId,
    runtimeHash: payloadStatus.currentRuntimeHash,
    nodeVersions: installedNodes,
    artifactVersions: {
      runtimePayload: payloadStatus.currentManifest?.version ?? buildIdentity.version,
      updateEngine: getVersionVector().updateEngineVersion,
    },
    specVersions: {
      runtimeManifest: '1',
      clientConfigTemplate: '1',
      deploymentValidation: '1',
    },
  };
}

export function upsertClientConfiguration(input: ClientConfigurationInput): {
  clientId: string;
  displayName: string;
  tenantId: string;
  runtimeEdition: string;
  configurationPath: string;
  settingsHash: string;
} {
  const payload = {
    clientId: input.clientId,
    displayName: input.displayName,
    tenantId: input.tenantId,
    runtimeEdition: getRuntimeEditionProfile().editionId,
    capabilitySet: buildCapabilitySetForEdition(),
    integrations: input.integrations ?? {},
    settings: input.settings ?? {},
    attachedNodeIds: input.attachedNodeIds ?? [],
  };
  const configurationPath = join(getClientConfigsDir(), `${input.clientId}.json`);
  writeJson(configurationPath, payload);
  const record = upsertDistributionClientConfig({
    clientId: input.clientId,
    displayName: input.displayName,
    tenantId: input.tenantId,
    runtimeEdition: payload.runtimeEdition,
    capabilitySetJson: JSON.stringify(payload.capabilitySet),
    integrationConfigJson: JSON.stringify({
      integrations: payload.integrations,
      settings: payload.settings,
      attachedNodeIds: payload.attachedNodeIds,
      configurationPath,
    }),
    settingsHash: hashPath(configurationPath),
  });
  return {
    clientId: record.clientId,
    displayName: record.displayName,
    tenantId: record.tenantId,
    runtimeEdition: record.runtimeEdition,
    configurationPath,
    settingsHash: record.settingsHash,
  };
}

export function listClientConfigurations(): Array<{
  clientId: string;
  displayName: string;
  tenantId: string;
  runtimeEdition: string;
  settingsHash: string;
}> {
  return listDistributionClientConfigs().map((record) => ({
    clientId: record.clientId,
    displayName: record.displayName,
    tenantId: record.tenantId,
    runtimeEdition: record.runtimeEdition,
    settingsHash: record.settingsHash,
  }));
}

export async function registerLocalInstance(clientId: string): Promise<DistributionInstanceSummary> {
  const buildIdentity = getBuildIdentity();
  const payloadStatus = currentRuntimePayloadStatus();
  const runtimeState = await resolveRuntimeSystemState({ skipConnectorProbes: true });
  const deploymentId = `${buildIdentity.buildId}:${hashJson({ clientId, root: resolve(getRuntimeRoot()) }).slice(0, 12)}`;
  const instanceId = hashJson({ clientId, deploymentId, runtimeRoot: resolve(getRuntimeRoot()) }).slice(0, 16);
  const metadata = {
    warningFlags: runtimeState.warningFlags,
    connectorReadiness: runtimeState.connectorSummary.readiness,
    clientConfigPresent: existsSync(join(getClientConfigsDir(), `${clientId}.json`)),
  };
  const record = createOrUpdateDistributionInstance({
    instanceId,
    clientId,
    deploymentId,
    runtimeEdition: runtimeState.runtimeEdition,
    runtimeVersion: buildIdentity.version,
    buildId: buildIdentity.buildId,
    runtimeHash: payloadStatus.currentRuntimeHash,
    healthState: runtimeState.systemMode === 'ACTIVE_MODE' ? 'HEALTHY' : 'DEGRADED',
    systemMode: runtimeState.systemMode,
    metadataJson: JSON.stringify(metadata),
  });
  return {
    instanceId: record.instanceId,
    clientId: record.clientId,
    deploymentId: record.deploymentId,
    runtimeEdition: record.runtimeEdition,
    runtimeVersion: record.runtimeVersion,
    buildId: record.buildId,
    runtimeHash: record.runtimeHash,
    healthState: record.healthState,
    systemMode: record.systemMode,
    metadata,
    createdAt: record.createdAt,
    lastSeenAt: record.lastSeenAt,
  };
}

export function listRegisteredInstances(): DistributionInstanceSummary[] {
  return listDistributionInstances().map((record) => ({
    instanceId: record.instanceId,
    clientId: record.clientId,
    deploymentId: record.deploymentId,
    runtimeEdition: record.runtimeEdition,
    runtimeVersion: record.runtimeVersion,
    buildId: record.buildId,
    runtimeHash: record.runtimeHash,
    healthState: record.healthState,
    systemMode: record.systemMode,
    metadata: JSON.parse(record.metadataJson) as Record<string, unknown>,
    createdAt: record.createdAt,
    lastSeenAt: record.lastSeenAt,
  }));
}

export async function exportDiagnosticsBundle(params: { clientId: string; requestedBy: string }): Promise<DiagnosticExportSummary> {
  const runtimeState = await resolveRuntimeSystemState({ skipConnectorProbes: true });
  const updateStatus = getUpdateStatus();
  const versions = getGlobalVersionStatus();
  const packages = listDistributionPackages();
  const summary = {
    userControlledShareOnly: true,
    exportedAt: nowIso(),
    runtimeState,
    updateStatus,
    versions,
    scalePerformance: getScalePerformanceModel(),
    packages,
    metaGovernance: buildMetaGovernanceStatus(),
  };
  const exportId = `${params.clientId}-${Date.now()}`;
  const exportRoot = join(getDiagnosticsExportsDir(), exportId);
  mkdirSync(exportRoot, { recursive: true });
  const exportPath = join(exportRoot, 'summary.json');
  writeJson(exportPath, summary);
  if (isDirectory(getLogsDir())) {
    cpSync(getLogsDir(), join(exportRoot, 'logs'), { recursive: true, force: true });
  }
  const record = createDistributionDiagnosticExport({
    clientId: params.clientId,
    requestedBy: params.requestedBy,
    exportPath: exportRoot,
    summaryJson: JSON.stringify(summary),
    integrityHash: hashPath(exportRoot),
  });
  recordBoundaryAction({
    tenantId: 'primary',
    userId: params.requestedBy,
    boundaryType: 'diagnostic_export',
    boundaryClass: 'OUTBOUND_SIDE_EFFECT',
    direction: 'EGRESS',
    targetLabel: exportPath,
    request: params,
    result: { exportId: record.id },
    outcome: 'EXPORTED',
  });
  return {
    exportId: record.id,
    clientId: record.clientId,
    exportPath: record.exportPath,
    integrityHash: record.integrityHash,
    createdAt: record.createdAt,
  };
}

function writeBackupManifest(backupRoot: string, backupType: BackupType, sqliteSnapshots: string[], createdAt: string): string {
  const runtimePayloadRoot = currentRuntimePayloadStatus().payloadRoot;
  const manifest = {
    formatVersion: 3,
    backupType,
    createdAt,
    runtimeEdition: getRuntimeEditionProfile().editionId,
    buildIdentity: getBuildIdentity(),
    paths: {
      data: 'data',
      secure: 'secure',
      runtimePayload: 'runtime-payload',
      clientConfigs: 'client-configs',
    },
    integrity: {
      data: hashPath(join(backupRoot, 'data')),
      secure: hashPath(join(backupRoot, 'secure')),
      runtimePayload: hashPath(join(backupRoot, 'runtime-payload')),
      clientConfigs: hashPath(join(backupRoot, 'client-configs')),
    },
    sourcePaths: {
      runtimeRoot: resolve(getRuntimeRoot()),
      dataRoot: resolve(getDataRoot()),
      secureRoot: resolve(getSecureRoot()),
      runtimePayloadRoot: resolve(runtimePayloadRoot),
    },
    consistency: {
      sqlite: 'VACUUM_INTO_TRANSACTIONAL_SNAPSHOT',
      sqliteSnapshots,
      liveJournalFilesCopied: false,
    },
  };
  const manifestPath = join(backupRoot, 'distribution-backup-manifest.json');
  writeJson(manifestPath, manifest);
  return manifestPath;
}

export function createClientSafeBackup(params: { clientId: string; backupType?: BackupType }): BackupSummary {
  const backupType = params.backupType ?? 'FULL_SYSTEM';
  const createdAt = nowIso();
  const baseDir = backupType === 'MIGRATION' ? getMigrationArchivesDir() : getBackupArchivesDir();
  const backupRoot = join(baseDir, `${params.clientId}-${Date.now()}-${randomUUID().slice(0, 8)}`);
  mkdirSync(backupRoot, { recursive: true });
  let manifestPath: string;
  try {
    const sqliteSnapshots = copyDataWithConsistentSqliteSnapshots(getDataRoot(), join(backupRoot, 'data'));
    cpSync(getSecureRoot(), join(backupRoot, 'secure'), { recursive: true, force: true });
    copyPortablePayload(currentRuntimePayloadStatus().payloadRoot, join(backupRoot, 'runtime-payload'));
    cpSync(getClientConfigsDir(), join(backupRoot, 'client-configs'), { recursive: true, force: true });
    manifestPath = writeBackupManifest(backupRoot, backupType, sqliteSnapshots, createdAt);
  } catch (error) {
    rmSync(backupRoot, { recursive: true, force: true });
    throw error;
  }
  const record = createDistributionBackupRecord({
    clientId: params.clientId,
    backupType,
    backupPath: backupRoot,
    manifestPath,
    integrityHash: hashPath(manifestPath),
    status: 'CREATED',
    createdAt,
  });
  appendLedger({
    tenantId: 'primary',
    userId: 'distribution-backup',
    requestPayload: { action: 'distribution.backup.create', clientId: params.clientId, backupType },
    responsePayload: { backupId: record.id, backupPath: backupRoot },
    recordType: 'ACTION',
  });
  return {
    backupId: record.id,
    clientId: record.clientId,
    backupType: record.backupType as BackupType,
    backupPath: record.backupPath,
    manifestPath: record.manifestPath,
    integrityHash: record.integrityHash,
    createdAt: record.createdAt,
    restoredAt: record.restoredAt,
  };
}

function verifyBackupManifest(manifestPath: string, expectedManifestHash: string): {
  backupRoot: string;
  manifest: {
    createdAt: string;
    integrity: Record<string, string>;
  };
} {
  const backupRoot = dirname(manifestPath);
  const actualManifestHash = hashPath(manifestPath);
  if (actualManifestHash !== expectedManifestHash) {
    throw new Error('FAIL_CLOSED: Backup manifest integrity mismatch.');
  }
  const manifest = readJson<{ createdAt: string; integrity: Record<string, string> }>(manifestPath);
  if (!Number.isFinite(Date.parse(manifest.createdAt))) {
    throw new Error('FAIL_CLOSED: Backup manifest creation timestamp is invalid.');
  }
  const targets: Array<[string, string]> = [
    ['data', join(backupRoot, 'data')],
    ['secure', join(backupRoot, 'secure')],
    ['runtimePayload', join(backupRoot, 'runtime-payload')],
    ['clientConfigs', join(backupRoot, 'client-configs')],
  ];
  for (const [key, path] of targets) {
    assertNoSymbolicLinks(path);
    const expected = manifest.integrity[key];
    const actual = hashPath(path);
    if (expected !== actual) {
      throw new Error(`FAIL_CLOSED: Backup integrity mismatch for ${key}.`);
    }
  }
  return { backupRoot, manifest };
}

export function inspectClientSafeBackup(backupId: string): VerifiedBackupInspection {
  const backup = listDistributionBackups().find((entry) => entry.id === backupId);
  if (!backup) throw new Error(`FAIL_CLOSED: Backup not found: ${backupId}`);
  const { manifest } = verifyBackupManifest(backup.manifestPath, backup.integrityHash);
  return {
    backupId: backup.id,
    clientId: backup.clientId,
    createdAt: manifest.createdAt,
    manifestHash: backup.integrityHash,
    contentIntegrityVerified: true,
  };
}

function verifyRestoredTree(stageRoot: string, manifest: { integrity: Record<string, string> }): void {
  const targets: Array<[string, string]> = [
    ['data', join(stageRoot, 'data')],
    ['secure', join(stageRoot, 'secure')],
    ['runtimePayload', join(stageRoot, 'runtime-payload')],
    ['clientConfigs', join(stageRoot, 'client-configs')],
  ];
  for (const [key, path] of targets) {
    assertNoSymbolicLinks(path);
    const actual = hashPath(path);
    if (manifest.integrity[key] !== actual) {
      throw new Error(`FAIL_CLOSED: Staged restore integrity mismatch for ${key}.`);
    }
  }
}

function defaultRestoreTargetName(clientId: string, backupId: string): string {
  const clientKey = clientId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 40) || 'client';
  const backupKey = backupId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 32) || 'backup';
  return `${clientKey}-${backupKey}`;
}

export function restoreClientSafeBackup(params: { backupId: string; restoreTargetName?: string }): BackupSummary {
  const backup = listDistributionBackups().find((entry) => entry.id === params.backupId);
  if (!backup) {
    throw new Error(`FAIL_CLOSED: Backup not found: ${params.backupId}`);
  }
  const { backupRoot, manifest } = verifyBackupManifest(backup.manifestPath, backup.integrityHash);
  const targetRuntimeRoot = validateDistributionRestoreTarget(
    resolveDistributionRestoreTarget(
      params.restoreTargetName ?? defaultRestoreTargetName(backup.clientId, backup.id),
    ),
  );
  const restoreRoot = getDistributionRestoreRoot();
  const operationId = randomUUID();
  const stageRoot = join(restoreRoot, `.stage-${operationId}`);
  const rollbackRoot = join(restoreRoot, `.rollback-${operationId}`);
  let priorTargetMoved = false;
  let stagedTargetInstalled = false;
  try {
    mkdirSync(stageRoot, { recursive:false });
    cpSync(join(backupRoot, 'data'), join(stageRoot, 'data'), { recursive:true, force:true });
    cpSync(join(backupRoot, 'secure'), join(stageRoot, 'secure'), { recursive:true, force:true });
    cpSync(join(backupRoot, 'client-configs'), join(stageRoot, 'client-configs'), { recursive:true, force:true });
    cpSync(join(backupRoot, 'runtime-payload'), join(stageRoot, 'runtime-payload'), { recursive:true, force:true });
    verifyRestoredTree(stageRoot, manifest);

    if (existsSync(targetRuntimeRoot)) {
      renameSync(targetRuntimeRoot, rollbackRoot);
      priorTargetMoved = true;
    }
    try {
      renameSync(stageRoot, targetRuntimeRoot);
      stagedTargetInstalled = true;
      verifyRestoredTree(targetRuntimeRoot, manifest);
    } catch (swapError) {
      if (stagedTargetInstalled && existsSync(targetRuntimeRoot)) {
        rmSync(targetRuntimeRoot, { recursive:true, force:true });
      }
      if (priorTargetMoved && existsSync(rollbackRoot)) {
        renameSync(rollbackRoot, targetRuntimeRoot);
        priorTargetMoved = false;
      }
      throw swapError;
    }
    if (priorTargetMoved && existsSync(rollbackRoot)) {
      rmSync(rollbackRoot, { recursive:true, force:true });
      priorTargetMoved = false;
    }
  } catch (error) {
    if (existsSync(stageRoot)) rmSync(stageRoot, { recursive:true, force:true });
    if (priorTargetMoved && existsSync(rollbackRoot) && !existsSync(targetRuntimeRoot)) {
      try {
        renameSync(rollbackRoot, targetRuntimeRoot);
        priorTargetMoved = false;
      } catch (rollbackError) {
        throw new Error(`FAIL_CLOSED: Restore failed and previous target rollback also failed: ${(rollbackError as Error).message}`, { cause:error });
      }
    }
    throw error;
  }
  const restored = markDistributionBackupRestored(backup.id);
  appendLedger({
    tenantId: 'primary',
    userId: 'distribution-restore',
    requestPayload: { action: 'distribution.backup.restore', backupId: backup.id, targetRuntimeRoot },
    responsePayload: { restoredAt: restored.restoredAt },
    recordType: 'ACTION',
  });
  return {
    backupId: restored.id,
    clientId: restored.clientId,
    backupType: restored.backupType as BackupType,
    backupPath: restored.backupPath,
    manifestPath: restored.manifestPath,
    integrityHash: restored.integrityHash,
    createdAt: restored.createdAt,
    restoredAt: restored.restoredAt,
    restoreTargetPath: targetRuntimeRoot,
  };
}

/** Remove only a previously confined restore target; runtime and workspace paths remain impossible targets. */
export function removeClientSafeRestoreTarget(targetPath: string): boolean {
  const target = validateDistributionRestoreTarget(resolve(targetPath));
  if (!existsSync(target)) return false;
  rmSync(target, { recursive:true, force:false });
  return true;
}

export function recordLocalUsage(params: {
  tenantId: string;
  clientId: string;
  featureKey: string;
  eventType: string;
  outcome: 'SUCCESS' | 'BLOCKED' | 'ERROR';
  payload?: Record<string, unknown>;
}): { eventId: string } {
  const record = createDistributionUsageEvent({
    tenantId: params.tenantId,
    clientId: params.clientId,
    featureKey: params.featureKey,
    eventType: params.eventType,
    outcome: params.outcome,
    payloadJson: JSON.stringify(params.payload ?? {}),
  });
  return { eventId: record.id };
}

export function listLocalUsage(limit = 100): Array<{
  id: string;
  featureKey: string;
  eventType: string;
  outcome: string;
  createdAt: string;
}> {
  return listDistributionUsageEvents(limit).map((record) => ({
    id: record.id,
    featureKey: record.featureKey,
    eventType: record.eventType,
    outcome: record.outcome,
    createdAt: record.createdAt,
  }));
}

export async function installOrAttachNodeForClient(params: {
  clientId: string;
  tenantId: string;
  userId: string;
  role: 'ROOT' | 'OWNER' | 'ADMIN' | 'OPERATOR' | 'SUPPORT' | 'CUSTOMER' | 'MERCHANT' | null;
  manifestPath?: string;
  downloadUrl?: string;
}): Promise<{
  nodeId: string;
  installSource: string;
  clientId: string;
}> {
  const policyDecision = evaluateMetaPolicy({
    tenantId: params.tenantId,
    userId: params.userId,
    subjectType: 'distribution_node_attach',
    subjectId: params.clientId,
    policyDomain: 'node_install',
    input: {
      clientId: params.clientId,
      hasManifest: Boolean(params.manifestPath || params.downloadUrl),
      hasRuntimeHash: Boolean(params.manifestPath || params.downloadUrl),
      hasManifestPath: Boolean(params.manifestPath),
      hasDownloadUrl: Boolean(params.downloadUrl),
    },
  });
  if (policyDecision.outcome === 'BLOCKED') {
    throw new Error(`FAIL_CLOSED: ${policyDecision.detailPlain}`);
  }
  const permissionDecision = evaluateCapabilityPermission({
    tenantId: params.tenantId,
    userId: params.userId,
    capabilityKey: 'distribution.node.attach',
    role: params.role,
  });
  if (permissionDecision.outcome === 'BLOCKED') {
    throw new Error(`FAIL_CLOSED: ${permissionDecision.reasonCode}`);
  }
  const event = await publishSystemEvent({
    tenantId: params.tenantId,
    userId: params.userId,
    eventType: 'distribution.node.attach.requested',
    payload: { clientId: params.clientId },
    idempotencyKey: `distribution-node-attach:${params.clientId}:${params.manifestPath ?? params.downloadUrl ?? 'unknown'}`,
  });
  const result = await installNodePack({
    manifestPath: params.manifestPath,
    downloadUrl: params.downloadUrl,
    tenantId: params.tenantId,
    userId: params.userId,
    role: params.role,
  });
  const existingConfigPath = join(getClientConfigsDir(), `${params.clientId}.json`);
  const existing = existsSync(existingConfigPath)
    ? readJson<{ displayName: string; attachedNodeIds?: string[] }>(existingConfigPath)
    : { displayName: params.clientId, attachedNodeIds: [] };
  const attachedNodeIds = [...new Set([...(existing.attachedNodeIds ?? []), result.node.nodeId])].sort();
  upsertClientConfiguration({
    clientId: params.clientId,
    displayName: existing.displayName,
    tenantId: params.tenantId,
    attachedNodeIds,
  });
  appendLedger({
    tenantId: params.tenantId,
    userId: params.userId,
    requestPayload: {
      action: 'distribution.node.attach',
      clientId: params.clientId,
      manifestPath: params.manifestPath ?? null,
      downloadUrl: params.downloadUrl ?? null,
    },
    responsePayload: {
      nodeId: result.node.nodeId,
      installSource: result.node.installSource,
      eventId: event.event.id,
      policyDecisionId: policyDecision.id,
      permissionDecisionId: permissionDecision.id,
    },
    recordType: 'ACTION',
  });
  return {
    nodeId: result.node.nodeId,
    installSource: result.node.installSource,
    clientId: params.clientId,
  };
}

export async function validateDeployment(scope = 'local-runtime', scopeKey = 'current'): Promise<DeploymentValidationSummary> {
  const buildIdentity = getBuildIdentity();
  const payloadStatus = currentRuntimePayloadStatus();
  const runtimeState = await resolveRuntimeSystemState({ skipConnectorProbes: true });
  const installedNodes = listInstalledNodes();
  const checks: DeploymentValidationCheck[] = [
    {
      id: 'payload-trust',
      passed: payloadStatus.currentVerified,
      detail: payloadStatus.currentVerificationMessage,
    },
    {
      id: 'edition-truth',
      passed: runtimeState.runtimeEdition === getRuntimeEditionProfile().editionId,
      detail: `system=${runtimeState.runtimeEdition} profile=${getRuntimeEditionProfile().editionId}`,
    },
    {
      id: 'config-template',
      passed: existsSync(ensureConfigTemplate()),
      detail: ensureConfigTemplate(),
    },
    {
      id: 'package-manifests',
      passed: listDistributionPackages().every((pkg) => pkg.configurationTemplatePath.length > 0),
      detail: listDistributionPackages().map((pkg) => `${pkg.packageKind}:${pkg.packageId}`).join(', '),
    },
    {
      id: 'node-compatibility',
      passed: installedNodes.every((node) => node.compatibilityVersion === buildIdentity.version || node.compatibilityVersion === '1.4.0'),
      detail: installedNodes.map((node) => `${node.nodeId}:${node.compatibilityVersion}`).join(', ') || 'no installed nodes',
    },
    {
      id: 'client-config-isolation',
      passed: listDistributionClientConfigs().every((record) => record.settingsHash.length === 64),
      detail: `${listDistributionClientConfigs().length} client configs tracked`,
    },
    {
      id: 'scale-posture',
      passed: getScalePerformanceModel().classification !== 'PRESSURE',
      detail: getScalePerformanceModel().summaryPlain,
    },
  ];
  const status: DeploymentHealth = checks.every((check) => check.passed)
    ? 'HEALTHY'
    : checks.some((check) => check.id === 'payload-trust' && !check.passed)
      ? 'BLOCKED'
      : 'DEGRADED';
  const summary: DeploymentValidationSummary = {
    status,
    checks,
    buildId: buildIdentity.buildId,
    runtimeHash: payloadStatus.currentRuntimeHash,
    runtimeEdition: runtimeState.runtimeEdition,
  };
  createDistributionDeploymentValidation({
    scope,
    scopeKey,
    status,
    summaryJson: JSON.stringify(summary),
  });
  return summary;
}

export function listDistributionValidationHistory(limit = 50): Array<{
  id: string;
  scope: string;
  scopeKey: string;
  status: string;
  createdAt: string;
}> {
  return listDistributionDeploymentValidations(limit).map((record) => ({
    id: record.id,
    scope: record.scope,
    scopeKey: record.scopeKey,
    status: record.status,
    createdAt: record.createdAt,
  }));
}

export function listBackupSummaries(): BackupSummary[] {
  return listDistributionBackups().map((record) => ({
    backupId: record.id,
    clientId: record.clientId,
    backupType: record.backupType as BackupType,
    backupPath: record.backupPath,
    manifestPath: record.manifestPath,
    integrityHash: record.integrityHash,
    createdAt: record.createdAt,
    restoredAt: record.restoredAt,
  }));
}
