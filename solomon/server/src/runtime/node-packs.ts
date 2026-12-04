import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import type {
  GovernedNodeExecutionResult,
  GovernedNodeManifest,
  InstalledNodeSummary,
  NodeInstallResult,
} from '../../../contracts/types.js';
import { appendLedger } from '../storage/ledger.js';
import { getGovernanceStorage } from '../storage/db.js';
import { getNodesDir } from '../utils/runtime-paths.js';
import { logger } from '../utils/logging.js';
import { RUNTIME_VERSION } from '../config/constants.js';
import { createInquiryPipelineState, recordInquiryPipelineStage } from './governed-inquiry-pipeline.js';
import { getRuntimePreferences } from './runtime-preferences.js';
import { buildSharedContext } from '../intelligence/shared-context.js';
import { assertOutboundChannelAllowed } from './network-policy.js';
import { evaluateMetaPolicy } from './control-plane/meta-policy.js';
import { evaluateCapabilityPermission } from './control-plane/permission-matrix.js';
import { publishSystemEvent } from './control-plane/event-bus.js';
import { recordBoundaryAction } from './control-plane/boundary-layer.js';
import { startDeterministicWorkflow, advanceDeterministicWorkflow, completeDeterministicWorkflow } from './control-plane/workflow-engine.js';
import { transitionDeterministicState } from './control-plane/state-machine.js';
import { describeScreening, runNodePackContained, screenNodePackSource } from './node-pack-containment.js';

type NodeInstallSource = 'local_file' | 'website_download';

interface InstalledNodeRow {
  nodeId: string;
  version: string;
  displayName: string;
  capabilitiesJson: string;
  permissionsJson: string;
  compatibilityVersion: string;
  runtimeHash: string;
  installSource: NodeInstallSource;
  manifestPath: string;
  enabled: number;
  installedAt: string;
}

const FORBIDDEN_PERMISSIONS = new Set(['database', 'db_access', 'internet', 'network', 'filesystem_write']);
function nowIso(): string {
  return new Date().toISOString();
}

function sha256Buffer(buffer: Buffer): string {
  return createHash('sha256').update(buffer).digest('hex');
}

function readUtf8(path: string): string {
  return readFileSync(path, 'utf8');
}

function hashFile(path: string): string {
  return sha256Buffer(readFileSync(path));
}

function normalizeManifest(manifest: Record<string, unknown>): GovernedNodeManifest {
  const requiredString = (key: keyof GovernedNodeManifest): string => {
    const value = manifest[key];
    if (typeof value !== 'string' || value.trim().length === 0) {
      throw new Error(`FAIL_CLOSED: Node manifest is missing "${String(key)}".`);
    }
    return value.trim();
  };
  const requiredArray = (key: keyof GovernedNodeManifest): string[] => {
    const value = manifest[key];
    if (!Array.isArray(value) || value.some((entry) => typeof entry !== 'string' || entry.trim().length === 0)) {
      throw new Error(`FAIL_CLOSED: Node manifest field "${String(key)}" must be a string array.`);
    }
    return value.map((entry) => String(entry).trim());
  };

  const priceModel = requiredString('priceModel');
  const executionKind = requiredString('executionKind');
  if (!['FREE', 'PAID'].includes(priceModel)) {
    throw new Error(`FAIL_CLOSED: Node manifest has unsupported price model "${priceModel}".`);
  }
  if (!['projection', 'business_extension', 'decision'].includes(executionKind)) {
    throw new Error(`FAIL_CLOSED: Node manifest has unsupported execution kind "${executionKind}".`);
  }

  return {
    nodeId: requiredString('nodeId'),
    version: requiredString('version'),
    displayName: requiredString('displayName'),
    capabilities: requiredArray('capabilities'),
    permissions: requiredArray('permissions'),
    compatibilityVersion: requiredString('compatibilityVersion'),
    runtimeHash: requiredString('runtimeHash'),
    priceModel: priceModel as GovernedNodeManifest['priceModel'],
    executionKind: executionKind as GovernedNodeManifest['executionKind'],
  };
}

function manifestPathFromInput(inputPath: string): string {
  const absolute = resolve(inputPath);
  if (!existsSync(absolute)) {
    throw new Error(`FAIL_CLOSED: Node manifest path does not exist: ${absolute}`);
  }
  if (statSync(absolute).isDirectory()) {
    const candidate = join(absolute, 'solomon-node-manifest.json');
    if (!existsSync(candidate)) {
      throw new Error(`FAIL_CLOSED: Node manifest file is missing from ${absolute}`);
    }
    return candidate;
  }
  return absolute;
}

async function resolveWebsiteManifest(downloadUrl: string): Promise<{ manifest: GovernedNodeManifest; manifestText: string; entryText: string }> {
  assertOutboundChannelAllowed('update', downloadUrl);
  const manifestResponse = await fetch(downloadUrl);
  if (!manifestResponse.ok) {
    throw new Error(`FAIL_CLOSED: Node manifest download failed with status ${manifestResponse.status}.`);
  }
  const manifestText = await manifestResponse.text();
  const manifest = normalizeManifest(JSON.parse(manifestText) as Record<string, unknown>);
  const entryUrl = new URL('./index.mjs', downloadUrl).toString();
  assertOutboundChannelAllowed('update', entryUrl);
  const entryResponse = await fetch(entryUrl);
  if (!entryResponse.ok) {
    throw new Error(`FAIL_CLOSED: Node runtime download failed with status ${entryResponse.status}.`);
  }
  const entryText = await entryResponse.text();
  return { manifest, manifestText, entryText };
}

function runtimeEntryPath(manifestPath: string): string {
  const entryPath = join(dirname(manifestPath), 'index.mjs');
  if (!existsSync(entryPath)) {
    throw new Error(`FAIL_CLOSED: Node runtime entry is missing at ${entryPath}.`);
  }
  return entryPath;
}

function verifyManifest(manifest: GovernedNodeManifest, runtimeHash: string): NodeInstallResult['verification'] {
  const manifestValid = true;
  const compatibilityValid = manifest.compatibilityVersion === RUNTIME_VERSION;
  const hashValid = manifest.runtimeHash === runtimeHash;
  return {
    manifestValid,
    compatibilityValid,
    hashValid,
  };
}

function loadManifestFromPath(manifestPath: string): GovernedNodeManifest {
  if (!existsSync(manifestPath)) {
    throw new Error(`FAIL_CLOSED: Installed node manifest is missing at ${manifestPath}.`);
  }
  return normalizeManifest(JSON.parse(readUtf8(manifestPath)) as Record<string, unknown>);
}

function installedSummaryFromRow(row: InstalledNodeRow, manifest: GovernedNodeManifest): InstalledNodeSummary {
  return {
    nodeId: row.nodeId,
    version: row.version,
    displayName: row.displayName,
    capabilities: JSON.parse(row.capabilitiesJson) as string[],
    permissions: JSON.parse(row.permissionsJson) as string[],
    executionKind: manifest.executionKind,
    compatibilityVersion: row.compatibilityVersion,
    runtimeHash: row.runtimeHash,
    installSource: row.installSource,
    installedAt: row.installedAt,
    enabled: row.enabled === 1,
  };
}

function manifestRow(nodeId: string): InstalledNodeRow | null {
  return getGovernanceStorage().read('manifestRow', (db) => {
    const row = db.prepare(`
      SELECT *
      FROM installed_nodes
      WHERE nodeId = ?
      LIMIT 1
    `).get(nodeId) as InstalledNodeRow | undefined;
    return row ?? null;
  });
}

function disableInstalledNode(nodeId: string): void {
  getGovernanceStorage().transaction('disableInstalledNode', (db) => {
    db.prepare(`
      UPDATE installed_nodes
      SET enabled = 0
      WHERE nodeId = ?
    `).run(nodeId);
  });
}

function loadInstalledManifest(nodeId: string): { manifest: GovernedNodeManifest; entryPath: string; summary: InstalledNodeSummary; manifestPath: string } {
  const row = manifestRow(nodeId);
  if (!row) {
    throw new Error(`FAIL_CLOSED: Node "${nodeId}" is not installed.`);
  }
  const manifestPath = row.manifestPath;
  const manifest = loadManifestFromPath(manifestPath);
  const entryPath = runtimeEntryPath(manifestPath);
  return {
    manifest,
    entryPath,
    summary: installedSummaryFromRow(row, manifest),
    manifestPath,
  };
}

function auditNodeAction(
  actor: { tenantId: string; userId: string },
  action: string,
  requestPayload: Record<string, unknown>,
  responsePayload: Record<string, unknown>,
): string {
  return appendLedger({
    tenantId: actor.tenantId,
    userId: actor.userId,
    requestPayload: { action, ...requestPayload },
    responsePayload,
    recordType: 'ACTION',
  }).hash;
}

export function listInstalledNodes(): InstalledNodeSummary[] {
  const rows = getGovernanceStorage().read('listInstalledNodes', (db) => (
    db.prepare(`SELECT * FROM installed_nodes ORDER BY installedAt DESC, nodeId ASC`).all() as unknown as InstalledNodeRow[]
  ));
  const installed: InstalledNodeSummary[] = [];
  for (const row of rows) {
    try {
      const manifest = loadManifestFromPath(row.manifestPath);
      installed.push(installedSummaryFromRow(row, manifest));
    } catch (error) {
      logger.warn('nodes', 'Installed node was quarantined after failing manifest verification', {
        nodeId: row.nodeId,
        manifestPath: row.manifestPath,
        reason: error instanceof Error ? error.message : String(error),
      });
      disableInstalledNode(row.nodeId);
    }
  }
  return installed;
}

export async function installNodePack(input: { manifestPath?: string; downloadUrl?: string; tenantId: string; userId: string; role?: 'ROOT' | 'OWNER' | 'ADMIN' | 'OPERATOR' | 'SUPPORT' | 'CUSTOMER' | 'MERCHANT' | null }): Promise<NodeInstallResult> {
  const hasLocal = typeof input.manifestPath === 'string' && input.manifestPath.trim().length > 0;
  const hasDownload = typeof input.downloadUrl === 'string' && input.downloadUrl.trim().length > 0;
  if (Number(hasLocal) + Number(hasDownload) !== 1) {
    throw new Error('FAIL_CLOSED: Provide exactly one node install source: manifestPath or downloadUrl.');
  }
  const tenantId = typeof input.tenantId === 'string' ? input.tenantId.trim() : '';
  const userId = typeof input.userId === 'string' ? input.userId.trim() : '';
  if (!tenantId || !userId) {
    throw new Error('FAIL_CLOSED: Node installation requires an explicit tenant and user audit identity.');
  }
  const permissionDecision = evaluateCapabilityPermission({
    tenantId,
    userId,
    capabilityKey: 'node.install',
    role: input.role ?? null,
  });
  if (permissionDecision.outcome === 'BLOCKED') {
    throw new Error(`FAIL_CLOSED: ${permissionDecision.reasonCode}`);
  }
  const policyDecision = evaluateMetaPolicy({
    tenantId,
    userId,
    subjectType: 'node_install',
    subjectId: input.manifestPath?.trim() || input.downloadUrl?.trim() || 'node-install',
    policyDomain: 'node_install',
    input: {
      hasManifest: hasLocal || hasDownload,
      hasRuntimeHash: true,
    },
  });
  if (policyDecision.outcome === 'BLOCKED') {
    throw new Error(`FAIL_CLOSED: ${policyDecision.detailPlain}`);
  }
  const workflow = startDeterministicWorkflow({
    tenantId,
    workflowType: 'node_install',
    subjectType: 'node_install',
    subjectId: input.manifestPath?.trim() || input.downloadUrl?.trim() || 'node-install',
  });
  const event = await publishSystemEvent({
    tenantId,
    userId,
    eventType: 'node.install.requested',
    workflowId: workflow.id,
    payload: {
      hasLocal,
      hasDownload,
    },
    idempotencyKey: `node-install:${tenantId}:${input.manifestPath ?? input.downloadUrl ?? 'unknown'}`,
  });
  transitionDeterministicState({
    tenantId,
    actorId: userId,
    authorityMode: input.role === 'ROOT' ? 'LOCAL_OWNER' : 'CLIENT',
    stateMachine: 'node_install',
    entityType: 'node_install',
    entityId: workflow.subjectId,
    previousState: 'NONE',
    nextState: 'REQUESTED',
    reason: 'Node installation request entered the control plane.',
    workflowId: workflow.id,
    eventId: event.event.id,
    policyDecisionId: policyDecision.id,
    permissionDecisionId: permissionDecision.id,
  });
  transitionDeterministicState({
    tenantId,
    actorId: userId,
    authorityMode: input.role === 'ROOT' ? 'LOCAL_OWNER' : 'CLIENT',
    stateMachine: 'node_install',
    entityType: 'node_install',
    entityId: workflow.subjectId,
    previousState: 'REQUESTED',
    nextState: 'GOVERNANCE_PASSED',
    reason: 'Node installation request passed control-plane governance.',
    workflowId: workflow.id,
    eventId: event.event.id,
    policyDecisionId: policyDecision.id,
    permissionDecisionId: permissionDecision.id,
  });

  let manifest: GovernedNodeManifest;
  let manifestText: string;
  let entryPath: string | null = null;
  let entryText: string | null = null;
  let installSource: NodeInstallSource = hasLocal ? 'local_file' : 'website_download';
  let manifestPath = '';

  if (hasLocal) {
    manifestPath = manifestPathFromInput(input.manifestPath!.trim());
    manifestText = readUtf8(manifestPath);
    manifest = normalizeManifest(JSON.parse(manifestText) as Record<string, unknown>);
    entryPath = runtimeEntryPath(manifestPath);
  } else {
    const websiteManifest = await resolveWebsiteManifest(input.downloadUrl!.trim());
    manifest = websiteManifest.manifest;
    manifestText = websiteManifest.manifestText;
    entryText = websiteManifest.entryText;
    recordBoundaryAction({
      tenantId,
      userId,
      boundaryType: 'node_download',
      boundaryClass: 'READ_ONLY',
      direction: 'INGRESS',
      targetLabel: input.downloadUrl!.trim(),
      request: {
        downloadUrl: input.downloadUrl!.trim(),
      },
      result: {
        nodeId: manifest.nodeId,
      },
      outcome: 'DOWNLOADED',
    });
  }

  if (manifest.permissions.some((permission) => FORBIDDEN_PERMISSIONS.has(permission))) {
    throw new Error('FAIL_CLOSED: Node manifest requests forbidden permissions.');
  }

  // Screen the source before it is copied into the managed nodes directory, so a pack that
  // reaches for a dangerous API never lands on disk in the first place. The manifest already
  // forbids database/network/filesystem-write permissions; this enforces that in the code.
  const installScreening = screenNodePackSource(entryPath ? readUtf8(entryPath) : entryText!);
  if (installScreening.refused) {
    throw new Error(`FAIL_CLOSED: Node "${manifest.nodeId}" runtime uses dangerous APIs and was refused: ${describeScreening(installScreening)}.`);
  }

  const computedRuntimeHash = entryPath ? hashFile(entryPath) : sha256Buffer(Buffer.from(entryText!, 'utf8'));
  const verification = verifyManifest(manifest, computedRuntimeHash);
  if (!verification.compatibilityValid) {
    throw new Error(`FAIL_CLOSED: Node "${manifest.nodeId}" is not compatible with runtime ${RUNTIME_VERSION}.`);
  }
  if (!verification.hashValid) {
    throw new Error(`FAIL_CLOSED: Node "${manifest.nodeId}" runtime hash does not match its manifest.`);
  }
  transitionDeterministicState({
    tenantId,
    actorId: userId,
    authorityMode: input.role === 'ROOT' ? 'LOCAL_OWNER' : 'CLIENT',
    stateMachine: 'node_install',
    entityType: 'node_install',
    entityId: workflow.subjectId,
    previousState: 'GOVERNANCE_PASSED',
    nextState: 'VALIDATED',
    reason: 'Node manifest and runtime hash validated.',
    workflowId: workflow.id,
    eventId: event.event.id,
    policyDecisionId: policyDecision.id,
    permissionDecisionId: permissionDecision.id,
  });
  advanceDeterministicWorkflow({
    workflowId: workflow.id,
    stepKey: 'manifest_validation',
    status: 'COMPLETED',
    result: {
      nodeId: manifest.nodeId,
      compatibilityValid: verification.compatibilityValid,
    },
  });
  advanceDeterministicWorkflow({
    workflowId: workflow.id,
    stepKey: 'runtime_hash_validation',
    status: 'COMPLETED',
    result: {
      hashValid: verification.hashValid,
      runtimeHash: computedRuntimeHash,
    },
  });

  const targetDir = join(getNodesDir(), manifest.nodeId);
  rmSync(targetDir, { recursive: true, force: true });
  mkdirSync(targetDir, { recursive: true });
  const targetManifestPath = join(targetDir, 'solomon-node-manifest.json');
  const targetEntryPath = join(targetDir, 'index.mjs');

  readFileSync; // keep import usage explicit for TypeScript bundling
  if (entryPath) {
    cpSync(manifestPath, targetManifestPath);
    cpSync(entryPath, targetEntryPath);
  } else {
    writeFileSync(targetManifestPath, manifestText, 'utf8');
    writeFileSync(targetEntryPath, entryText!, 'utf8');
  }

  const installedAt = nowIso();
  getGovernanceStorage().transaction('installNodePack', (db) => {
    db.prepare(`
      INSERT OR REPLACE INTO installed_nodes (
        nodeId, version, displayName, capabilitiesJson, permissionsJson, compatibilityVersion,
        runtimeHash, installSource, manifestPath, enabled, installedAt
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)
    `).run(
      manifest.nodeId,
      manifest.version,
      manifest.displayName,
      JSON.stringify(manifest.capabilities),
      JSON.stringify(manifest.permissions),
      manifest.compatibilityVersion,
      manifest.runtimeHash,
      installSource,
      targetManifestPath,
      installedAt,
    );
  });

  const node = listInstalledNodes().find((entry) => entry.nodeId === manifest.nodeId);
  if (!node) {
    throw new Error(`FAIL_CLOSED: Node "${manifest.nodeId}" could not be read after installation.`);
  }
  const finalTransition = transitionDeterministicState({
    tenantId,
    actorId: userId,
    authorityMode: input.role === 'ROOT' ? 'LOCAL_OWNER' : 'CLIENT',
    stateMachine: 'node_install',
    entityType: 'node_install',
    entityId: workflow.subjectId,
    previousState: 'VALIDATED',
    nextState: 'COMPLETED',
    reason: 'Node installation completed.',
    workflowId: workflow.id,
    eventId: event.event.id,
    policyDecisionId: policyDecision.id,
    permissionDecisionId: permissionDecision.id,
  });
  advanceDeterministicWorkflow({
    workflowId: workflow.id,
    stepKey: 'install',
    status: 'COMPLETED',
    result: {
      manifestPath: targetManifestPath,
      nodeId: manifest.nodeId,
    },
  });
  completeDeterministicWorkflow(workflow.id, { nodeId: manifest.nodeId });
  const auditHash = auditNodeAction({ tenantId, userId }, 'node.install', { source: input, manifest: manifest.nodeId }, {
    node,
    verification,
    policyDecisionId: policyDecision.id,
    permissionDecisionId: permissionDecision.id,
    workflowId: workflow.id,
    eventId: event.event.id,
    stateTransitionId: finalTransition.id,
  });
  logger.audit('nodes', 'Node installed', { nodeId: manifest.nodeId, auditHash });
  return {
    node,
    verification,
    message: `Node "${manifest.displayName}" installed and verified.`,
  };
}

export async function executeNodePack(params: {
  tenantId: string;
  userId: string;
  nodeId: string;
  capability: string;
  input: Record<string, unknown>;
  promptOrigin?: 'typed' | 'voice';
  surfaceOrigin?: string;
  role?: 'ROOT' | 'OWNER' | 'ADMIN' | 'OPERATOR' | 'SUPPORT' | 'CUSTOMER' | 'MERCHANT' | null;
}): Promise<GovernedNodeExecutionResult> {
  const permissionDecision = evaluateCapabilityPermission({
    tenantId: params.tenantId,
    userId: params.userId,
    capabilityKey: `node.execute:${params.nodeId}`,
    role: params.role ?? null,
  });
  if (permissionDecision.outcome === 'BLOCKED') {
    throw new Error(`FAIL_CLOSED: ${permissionDecision.reasonCode}`);
  }
  const loaded = loadInstalledManifest(params.nodeId);
  if (!loaded.summary.enabled) {
    throw new Error(`FAIL_CLOSED: Node "${params.nodeId}" is installed but disabled.`);
  }
  if (!loaded.manifest.capabilities.includes(params.capability)) {
    throw new Error(`FAIL_CLOSED: Node "${params.nodeId}" does not allow capability "${params.capability}".`);
  }
  if (loaded.manifest.permissions.some((permission) => FORBIDDEN_PERMISSIONS.has(permission))) {
    throw new Error(`FAIL_CLOSED: Node "${params.nodeId}" requests forbidden runtime permissions.`);
  }
  const policyDecision = evaluateMetaPolicy({
    tenantId: params.tenantId,
    userId: params.userId,
    subjectType: 'node_execution',
    subjectId: `${params.nodeId}:${params.capability}`,
    policyDomain: 'node_execution',
    input: {
      capabilityAllowed: loaded.manifest.capabilities.includes(params.capability),
    },
  });
  if (policyDecision.outcome === 'BLOCKED') {
    throw new Error(`FAIL_CLOSED: ${policyDecision.detailPlain}`);
  }
  const workflow = startDeterministicWorkflow({
    tenantId: params.tenantId,
    workflowType: 'node_execution',
    subjectType: 'node_execution',
    subjectId: `${params.nodeId}:${params.capability}`,
  });
  const event = await publishSystemEvent({
    tenantId: params.tenantId,
    userId: params.userId,
    eventType: 'node.execution.requested',
    workflowId: workflow.id,
    payload: {
      nodeId: params.nodeId,
      capability: params.capability,
      promptOrigin: params.promptOrigin ?? 'typed',
    },
    idempotencyKey: `node-execute:${params.tenantId}:${params.userId}:${params.nodeId}:${params.capability}:${JSON.stringify(params.input ?? {})}`,
  });
  transitionDeterministicState({
    tenantId: params.tenantId,
    actorId: params.userId,
    authorityMode: params.role === 'ROOT' ? 'LOCAL_OWNER' : 'CLIENT',
    stateMachine: 'node_execution',
    entityType: 'node_execution',
    entityId: workflow.id,
    previousState: 'NONE',
    nextState: 'REQUESTED',
    reason: 'Node execution request entered the control plane.',
    workflowId: workflow.id,
    eventId: event.event.id,
    policyDecisionId: policyDecision.id,
    permissionDecisionId: permissionDecision.id,
  });
  transitionDeterministicState({
    tenantId: params.tenantId,
    actorId: params.userId,
    authorityMode: params.role === 'ROOT' ? 'LOCAL_OWNER' : 'CLIENT',
    stateMachine: 'node_execution',
    entityType: 'node_execution',
    entityId: workflow.id,
    previousState: 'REQUESTED',
    nextState: 'GOVERNANCE_PASSED',
    reason: 'Node execution passed governance checks.',
    workflowId: workflow.id,
    eventId: event.event.id,
    policyDecisionId: policyDecision.id,
    permissionDecisionId: permissionDecision.id,
  });

  const uploadedContext = buildSharedContext(params.tenantId);
  const internetMode = getRuntimePreferences().internetMode;
  let pipeline = createInquiryPipelineState(uploadedContext.files.length > 0 ? 'LOCAL_PLUS_UPLOAD' : 'LOCAL_ONLY');
  pipeline = recordInquiryPipelineStage(pipeline, 'INQUIRY_INTAKE', `Governed node execution requested for ${params.nodeId}/${params.capability}.`);
  pipeline = {
    ...recordInquiryPipelineStage(pipeline, 'GOVERNANCE_PASS', 'Core governance approved node execution before runtime handoff.'),
    internetMode,
  };
  pipeline = {
    ...recordInquiryPipelineStage(
      pipeline,
      'UPLOADED_CONTEXT_VALIDATED',
      uploadedContext.files.length > 0
        ? `Validated ${uploadedContext.files.length} uploaded file(s) before node execution.`
        : 'No uploaded files were present for this node execution.',
    ),
    uploadContextValidated: true,
    uploadContextUsed: uploadedContext.files.length > 0,
  };
  transitionDeterministicState({
    tenantId: params.tenantId,
    actorId: params.userId,
    authorityMode: params.role === 'ROOT' ? 'LOCAL_OWNER' : 'CLIENT',
    stateMachine: 'node_execution',
    entityType: 'node_execution',
    entityId: workflow.id,
    previousState: 'GOVERNANCE_PASSED',
    nextState: 'UPLOAD_CONTEXT_VALIDATED',
    reason: 'Node execution validated uploaded context.',
    workflowId: workflow.id,
    eventId: event.event.id,
    policyDecisionId: policyDecision.id,
    permissionDecisionId: permissionDecision.id,
  });
  advanceDeterministicWorkflow({
    workflowId: workflow.id,
    stepKey: 'request_intake',
    status: 'COMPLETED',
    result: {
      uploadedContextCount: uploadedContext.files.length,
    },
  });
  advanceDeterministicWorkflow({
    workflowId: workflow.id,
    stepKey: 'governance',
    status: 'COMPLETED',
    result: {
      policyDecisionId: policyDecision.id,
      permissionDecisionId: permissionDecision.id,
    },
  });

  // Re-screen the installed bytes rather than trusting the install-time verdict: the pack
  // directory stays writable after install, so this is the check that sees what will actually
  // be loaded now.
  const executionScreening = screenNodePackSource(readUtf8(loaded.entryPath));
  if (executionScreening.refused) {
    throw new Error(`FAIL_CLOSED: Node "${params.nodeId}" runtime uses dangerous APIs and was refused before execution: ${describeScreening(executionScreening)}.`);
  }

  const contained = await runNodePackContained({
    entryPath: loaded.entryPath,
    payload: {
      capability: params.capability,
      input: params.input,
      uploadedContext,
      internetMode,
    },
    screening: executionScreening,
  });
  const raw = contained.value as Record<string, unknown> | null;
  if (!raw || typeof raw !== 'object') {
    throw new Error(`FAIL_CLOSED: Node "${params.nodeId}" returned a malformed execution payload.`);
  }

  const summary = typeof raw.summary === 'string' && raw.summary.trim().length > 0 ? raw.summary.trim() : null;
  const detail = typeof raw.detail === 'string' && raw.detail.trim().length > 0 ? raw.detail.trim() : null;
  const dataSources = Array.isArray(raw.dataSources) && raw.dataSources.every((entry: unknown) => typeof entry === 'string' && entry.trim().length > 0)
    ? raw.dataSources as string[]
    : null;
  if (!summary || !detail || !dataSources) {
    throw new Error(`FAIL_CLOSED: Node "${params.nodeId}" returned a response that failed post-node governance validation.`);
  }

  pipeline = recordInquiryPipelineStage(pipeline, 'ANSWER_RETURNED', `Governed node result returned for ${params.nodeId}/${params.capability}.`);
  const finalTransition = transitionDeterministicState({
    tenantId: params.tenantId,
    actorId: params.userId,
    authorityMode: params.role === 'ROOT' ? 'LOCAL_OWNER' : 'CLIENT',
    stateMachine: 'node_execution',
    entityType: 'node_execution',
    entityId: workflow.id,
    previousState: 'UPLOAD_CONTEXT_VALIDATED',
    nextState: 'COMPLETED',
    reason: 'Node execution returned a governed result.',
    workflowId: workflow.id,
    eventId: event.event.id,
    policyDecisionId: policyDecision.id,
    permissionDecisionId: permissionDecision.id,
  });
  advanceDeterministicWorkflow({
    workflowId: workflow.id,
    stepKey: 'node_runtime',
    status: 'COMPLETED',
    result: {
      summary,
      dataSources,
    },
  });
  completeDeterministicWorkflow(workflow.id, {
    summary,
  });
  const auditHash = auditNodeAction({ tenantId: params.tenantId, userId: params.userId }, 'node.execute', {
    tenantId: params.tenantId,
    nodeId: params.nodeId,
    capability: params.capability,
    promptOrigin: params.promptOrigin ?? 'typed',
    surfaceOrigin: params.surfaceOrigin ?? 'node_capability_surface',
  }, {
    summary,
    detail,
    dataSources,
    inquiryPipeline: pipeline,
    containment: contained.containment,
    policyDecisionId: policyDecision.id,
    permissionDecisionId: permissionDecision.id,
    workflowId: workflow.id,
    eventId: event.event.id,
    stateTransitionId: finalTransition.id,
  });

  return {
    nodeId: params.nodeId,
    capability: params.capability,
    sourcePath: uploadedContext.files.length > 0 ? 'LOCAL_PLUS_UPLOAD' : 'LOCAL_ONLY',
    internetMode,
    dataSources,
    summary,
    detail,
    auditHash,
    containment: contained.containment,
    inquiryPipeline: pipeline,
    policyDecisionId: policyDecision.id,
    permissionDecisionId: permissionDecision.id,
    workflowId: workflow.id,
    eventId: event.event.id,
    stateTransitionId: finalTransition.id,
    blockedReasonCodes: [],
  };
}
