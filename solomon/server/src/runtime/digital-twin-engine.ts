import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { getProjectTwinsDir } from '../utils/runtime-paths.js';

export const DEFERRED_TWIN_TYPE = 'DEFERRED_TWIN_TYPE' as const;

export type DigitalTwinLifecycleState =
  | 'DRAFT'
  | 'PLANNING'
  | 'RESEARCHING'
  | 'ARCHITECTING'
  | 'BUILDING'
  | 'TESTING'
  | 'READY_FOR_REVIEW'
  | 'DEPLOYED'
  | 'MAINTENANCE'
  | 'ARCHIVED'
  | 'QUARANTINED';

export type DigitalTwinType = 'PROJECT' | typeof DEFERRED_TWIN_TYPE;

export interface DigitalTwinEvidence {
  id: string;
  summary: string;
  kind: string;
  recordedAt: string;
  sourceUrl?: string;
}

export interface DigitalTwinScreenshotMetadata {
  id: string;
  source: string;
  status: 'CAPTURED' | 'NOT_CAPTURED' | 'FAILED' | 'UNSUPPORTED';
  previewUrl?: string;
  path?: string;
  capturedAt?: string;
}

export interface DigitalTwinBuildTreeNode {
  id: string;
  label: string;
  status: string;
  children?: DigitalTwinBuildTreeNode[];
}

export interface DigitalTwinRequirement {
  id: string;
  text: string;
}

export interface DigitalTwinArtifact {
  id: string;
  label: string;
  kind: string;
  path?: string;
}

export interface DigitalTwinActivity {
  id: string;
  action: string;
  detail: string;
  createdAt: string;
}

export type ProjectTwinGovernanceStatus = 'LOCAL_GOVERNED_PLANNING' | 'AWAITING_OPERATOR_REVIEW' | 'REJECTED' | 'DEFERRED';
export type ProjectTwinTruthState = 'LOCAL_SUMMARY_ONLY' | 'PLANNING_DRAFT' | 'STAGED' | 'COMPLETED_LOCAL_ONLY' | 'BLOCKED';
export type ProjectTwinRuntimeSource = 'runtime-local-project-twin-storage' | 'local-session' | 'governed-response';

export interface ProjectTwinSafePersistenceMeta {
  twinId: string;
  source: ProjectTwinRuntimeSource;
  createdAt: string;
  updatedAt: string;
  governanceStatus: ProjectTwinGovernanceStatus;
  truthState: ProjectTwinTruthState;
  noExternalSideEffect: true;
}

export interface ProjectTwinBackBurnerTaskRecord extends ProjectTwinSafePersistenceMeta {
  id: string;
  category: string;
  state: string;
  title: string;
  detail: string;
  output: string;
  reversible: boolean;
  operatorReviewState?: 'AWAITING_REVIEW' | 'APPROVED_FOR_GOVERNED_NEXT_STEP' | 'EDITED' | 'REJECTED' | 'DEFERRED';
}

export interface ProjectTwinBackBurnerRunRecord extends ProjectTwinSafePersistenceMeta {
  id: string;
  status: string;
  trigger: string;
  taskIds: string[];
  decisionGateIds: string[];
}

export interface ProjectTwinDecisionGateRecord extends ProjectTwinSafePersistenceMeta {
  id: string;
  reason: string;
  title: string;
  detail: string;
}

export interface ProjectTwinReviewPacketRecord extends ProjectTwinSafePersistenceMeta {
  id: string;
  status: string;
  preparedWhileAway: string[];
  stagedDrafts: string[];
  buildTreeUpdates: string[];
  evidenceOrganized: string[];
  decisionsNeeded: string[];
  blockers: string[];
  recommendedNextAction: string;
  taskIds: string[];
  decisionGateIds: string[];
  presentedAt?: string;
}

export interface ProjectTwinBuildTreeDraftUpdateRecord extends ProjectTwinSafePersistenceMeta {
  id: string;
  title: string;
  detail: string;
  status: 'PLANNING_DRAFT' | 'STAGED';
}

export interface ProjectTwinExportSummaryRecord extends ProjectTwinSafePersistenceMeta {
  id: string;
  generatedAt: string;
  exportTruthState: 'LOCAL_SUMMARY_ONLY';
  summary: Record<string, unknown>;
}

export interface ProjectTwinBackBurnerState {
  tasks: ProjectTwinBackBurnerTaskRecord[];
  runs: ProjectTwinBackBurnerRunRecord[];
  decisionGates: ProjectTwinDecisionGateRecord[];
  reviewPackets: ProjectTwinReviewPacketRecord[];
  buildTreeDraftUpdates: ProjectTwinBuildTreeDraftUpdateRecord[];
  exportSummaries: ProjectTwinExportSummaryRecord[];
  restoreMetadata?: { restoredAt: string; source: ProjectTwinRuntimeSource; researchGovernanceRerun: false; detail: string };
}

export interface ProjectTwinRecord {
  id: string;
  type: 'PROJECT';
  tenantId: string;
  userId: string;
  displayName: string;
  sourceId: string;
  sourceType: string;
  lifecycleState: DigitalTwinLifecycleState;
  evidence: DigitalTwinEvidence[];
  screenshotMetadata: DigitalTwinScreenshotMetadata[];
  buildTree: DigitalTwinBuildTreeNode[];
  requirements: DigitalTwinRequirement[];
  artifacts: DigitalTwinArtifact[];
  activityTimeline: DigitalTwinActivity[];
  backBurner: ProjectTwinBackBurnerState;
  createdAt: string;
  updatedAt: string;
}

export interface DigitalTwinRouteResult {
  twinType: DigitalTwinType;
  deferred: boolean;
  reason: string;
}

export interface ProjectTwinExportSummary {
  id: string;
  type: 'PROJECT';
  lifecycleState: DigitalTwinLifecycleState;
  evidenceCount: number;
  screenshotCount: number;
  requirementCount: number;
  artifactCount: number;
  activityCount: number;
  backBurnerReviewPacketCount: number;
  decisionGateCount: number;
  exportTruthState: 'LOCAL_SUMMARY_ONLY';
  updatedAt: string;
}

export interface DigitalTwinProjectCommandRoute {
  recognized: boolean;
  operation: 'CREATE' | 'RESTORE' | 'EXPORT' | 'TIMELINE' | 'UNKNOWN';
  twinType: DigitalTwinType;
  lifecycleState?: DigitalTwinLifecycleState;
  nextAction: string;
  target?: string;
}

const RESERVED_TWIN_TYPES = [
  'MERCHANT',
  'ORGANIZATION',
  'COMMUNICATION',
  'MEETING',
  'DECISION',
  'TASK',
  'CREDENTIAL',
  'FINANCIAL',
  'FABRICATION',
  'DEPLOYMENT',
] as const;

const digitalTwinEngineRegistry = new Map<string, ReturnType<typeof createDigitalTwinEngine>>();

function getDigitalTwinEngineKey(tenantId: string, userId: string): string {
  return `${tenantId}::${userId}`;
}

function getDigitalTwinEngine(tenantId: string, userId: string): ReturnType<typeof createDigitalTwinEngine> {
  const key = getDigitalTwinEngineKey(tenantId, userId);
  if (!digitalTwinEngineRegistry.has(key)) {
    digitalTwinEngineRegistry.set(key, createDigitalTwinEngine({ tenantId, userId }));
  }
  return digitalTwinEngineRegistry.get(key)!;
}

function nowIso(): string {
  return new Date().toISOString();
}

function safeSegment(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80) || 'unknown';
}

function twinPath(tenantId: string, twinId: string): string {
  return join(getProjectTwinsDir(), safeSegment(tenantId), `${safeSegment(twinId)}.json`);
}

function createActivity(action: string, detail: string): DigitalTwinActivity {
  return {
    id: `activity-${Math.random().toString(36).slice(2, 10)}`,
    action,
    detail,
    createdAt: nowIso(),
  };
}

function findPersistedTwinRecord(twinId: string): ProjectTwinRecord | null {
  const root = getProjectTwinsDir();
  if (!existsSync(root)) return null;
  const targetName = `${safeSegment(twinId)}.json`;
  const candidates: string[] = [];
  const walk = (current: string): void => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const fullPath = join(current, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
      } else if (entry.isFile() && entry.name === targetName) {
        candidates.push(fullPath);
      }
    }
  };
  walk(root);
  if (candidates.length === 0) return null;
  const content = readFileSync(candidates[0], 'utf8');
  return JSON.parse(content) as ProjectTwinRecord;
}

function readTwinRecord(twinId: string): ProjectTwinRecord | null {
  return findPersistedTwinRecord(twinId);
}

function persistTwinRecord(record: ProjectTwinRecord): ProjectTwinRecord {
  const path = twinPath(record.tenantId, record.id);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(record, null, 2)}\n`, 'utf8');
  return record;
}

function normalizeLifecycleState(state: string): DigitalTwinLifecycleState {
  const allowed = [
    'DRAFT',
    'PLANNING',
    'RESEARCHING',
    'ARCHITECTING',
    'BUILDING',
    'TESTING',
    'READY_FOR_REVIEW',
    'DEPLOYED',
    'MAINTENANCE',
    'ARCHIVED',
    'QUARANTINED',
  ] as const;
  return allowed.includes(state as DigitalTwinLifecycleState) ? (state as DigitalTwinLifecycleState) : 'DRAFT';
}

export function createDigitalTwinEngine(params: { tenantId: string; userId: string }) {
  const state = new Map<string, ProjectTwinRecord>();

  function createProjectTwin(input: {
    twinId?: string;
    displayName: string;
    sourceId: string;
    sourceType: string;
  }): ProjectTwinRecord {
    const id = input.twinId ?? `project-${safeSegment(input.displayName)}-${Math.random().toString(36).slice(2, 8)}`;
    const record: ProjectTwinRecord = {
      id,
      type: 'PROJECT',
      tenantId: params.tenantId,
      userId: params.userId,
      displayName: input.displayName,
      sourceId: input.sourceId,
      sourceType: input.sourceType,
      lifecycleState: 'DRAFT',
      evidence: [],
      screenshotMetadata: [],
      buildTree: [],
      requirements: [],
      artifacts: [],
      activityTimeline: [createActivity('created', 'Project twin created')],
      backBurner: { tasks: [], runs: [], decisionGates: [], reviewPackets: [], buildTreeDraftUpdates: [], exportSummaries: [] },
      createdAt: nowIso(),
      updatedAt: nowIso(),
    };
    state.set(id, record);
    persistTwinRecord(record);
    return record;
  }

  function saveProjectTwin(twinId: string): ProjectTwinRecord | null {
    const record = state.get(twinId) ?? readTwinRecord(twinId);
    if (!record) return null;
    record.updatedAt = nowIso();
    state.set(twinId, record);
    return persistTwinRecord(record);
  }

  function restoreProjectTwin(twinId: string): ProjectTwinRecord | null {
    const record = state.get(twinId) ?? readTwinRecord(twinId);
    if (!record) return null;
    record.backBurner ??= { tasks: [], runs: [], decisionGates: [], reviewPackets: [], buildTreeDraftUpdates: [], exportSummaries: [] };
    record.backBurner.restoreMetadata = { restoredAt: nowIso(), source: 'runtime-local-project-twin-storage', researchGovernanceRerun: false, detail: 'Project Twin loaded from stored snapshot. Research/governance were not re-run.' };
    record.activityTimeline.push(createActivity('PROJECT_TWIN_RESTORED_FROM_STORAGE', 'Project Twin loaded from stored snapshot. Research/governance were not re-run.'));
    record.updatedAt = nowIso();
    state.set(twinId, persistTwinRecord(record));
    return record;
  }

  function updateProjectTwinLifecycle(input: { twinId: string; lifecycleState: string }): ProjectTwinRecord | null {
    const record = state.get(input.twinId) ?? readTwinRecord(input.twinId);
    if (!record) return null;
    record.lifecycleState = normalizeLifecycleState(input.lifecycleState);
    record.updatedAt = nowIso();
    record.activityTimeline.push(createActivity('lifecycle-updated', `Lifecycle set to ${record.lifecycleState}`));
    state.set(record.id, record);
    return persistTwinRecord(record);
  }

  function attachProjectTwinEvidence(input: { twinId: string; evidence: DigitalTwinEvidence }): ProjectTwinRecord | null {
    const record = state.get(input.twinId) ?? readTwinRecord(input.twinId);
    if (!record) return null;
    record.evidence.push(input.evidence);
    record.updatedAt = nowIso();
    record.activityTimeline.push(createActivity('evidence-attached', input.evidence.summary));
    state.set(record.id, record);
    return persistTwinRecord(record);
  }

  function attachProjectTwinScreenshotMetadata(input: { twinId: string; screenshot: DigitalTwinScreenshotMetadata }): ProjectTwinRecord | null {
    const record = state.get(input.twinId) ?? readTwinRecord(input.twinId);
    if (!record) return null;
    record.screenshotMetadata.push(input.screenshot);
    record.updatedAt = nowIso();
    record.activityTimeline.push(createActivity('screenshot-attached', input.screenshot.source));
    state.set(record.id, record);
    return persistTwinRecord(record);
  }

  function attachProjectTwinBuildTree(input: { twinId: string; buildTree: DigitalTwinBuildTreeNode[] }): ProjectTwinRecord | null {
    const record = state.get(input.twinId) ?? readTwinRecord(input.twinId);
    if (!record) return null;
    record.buildTree = input.buildTree;
    record.updatedAt = nowIso();
    record.activityTimeline.push(createActivity('build-tree-attached', `${input.buildTree.length} build tree node(s)`));
    state.set(record.id, record);
    return persistTwinRecord(record);
  }

  function attachProjectTwinRequirements(input: { twinId: string; requirements: DigitalTwinRequirement[] }): ProjectTwinRecord | null {
    const record = state.get(input.twinId) ?? readTwinRecord(input.twinId);
    if (!record) return null;
    record.requirements = input.requirements;
    record.updatedAt = nowIso();
    record.activityTimeline.push(createActivity('requirements-attached', `${input.requirements.length} requirement(s)`));
    state.set(record.id, record);
    return persistTwinRecord(record);
  }

  function attachProjectTwinArtifacts(input: { twinId: string; artifacts: DigitalTwinArtifact[] }): ProjectTwinRecord | null {
    const record = state.get(input.twinId) ?? readTwinRecord(input.twinId);
    if (!record) return null;
    record.artifacts = input.artifacts;
    record.updatedAt = nowIso();
    record.activityTimeline.push(createActivity('artifacts-attached', `${input.artifacts.length} artifact(s)`));
    state.set(record.id, record);
    return persistTwinRecord(record);
  }

  function recordProjectTwinActivity(input: { twinId: string; action: string; detail: string }): ProjectTwinRecord | null {
    const record = state.get(input.twinId) ?? readTwinRecord(input.twinId);
    if (!record) return null;
    record.activityTimeline.push(createActivity(input.action, input.detail));
    record.updatedAt = nowIso();
    state.set(record.id, record);
    return persistTwinRecord(record);
  }

  function exportProjectTwinSummary(twinId: string): ProjectTwinExportSummary | null {
    const record = state.get(twinId) ?? readTwinRecord(twinId);
    if (!record) return null;
    return {
      id: record.id,
      type: 'PROJECT',
      lifecycleState: record.lifecycleState,
      evidenceCount: record.evidence.length,
      screenshotCount: record.screenshotMetadata.length,
      requirementCount: record.requirements.length,
      artifactCount: record.artifacts.length,
      activityCount: record.activityTimeline.length,
      backBurnerReviewPacketCount: record.backBurner?.reviewPackets?.length ?? 0,
      decisionGateCount: record.backBurner?.decisionGates?.length ?? 0,
      exportTruthState: 'LOCAL_SUMMARY_ONLY',
      updatedAt: record.updatedAt,
    };
  }



  function persistBackBurnerReview(input: {
    twinId: string;
    trigger: string;
    tasks: Array<{ id: string; category: string; state: string; title: string; detail: string; output: string; reversible?: boolean }>;
    decisionGates: Array<{ id: string; reason: string; title: string; detail: string }>;
    reviewPacket: {
      status: string;
      preparedWhileAway: string[];
      stagedDrafts: string[];
      buildTreeUpdates: string[];
      evidenceOrganized: string[];
      decisionsNeeded: string[];
      blockers: string[];
      recommendedNextAction: string;
    };
  }): ProjectTwinRecord | null {
    const record = state.get(input.twinId) ?? readTwinRecord(input.twinId);
    if (!record) return null;
    record.backBurner ??= { tasks: [], runs: [], decisionGates: [], reviewPackets: [], buildTreeDraftUpdates: [], exportSummaries: [] };
    const now = nowIso();
    const meta = { twinId: record.id, source: 'runtime-local-project-twin-storage' as const, createdAt: now, updatedAt: now, governanceStatus: 'AWAITING_OPERATOR_REVIEW' as const, noExternalSideEffect: true as const };
    const taskRecords = input.tasks.map((entry) => ({
      ...meta,
      id: entry.id,
      category: entry.category,
      state: entry.state,
      title: entry.title,
      detail: entry.detail,
      output: entry.output,
      reversible: entry.reversible !== false,
      truthState: entry.state === 'COMPLETED_LOCAL_ONLY' ? 'COMPLETED_LOCAL_ONLY' as const : entry.state.startsWith('BLOCKED') ? 'BLOCKED' as const : 'STAGED' as const,
      operatorReviewState: 'AWAITING_REVIEW' as const,
    }));
    const gateRecords = input.decisionGates.map((entry) => ({
      ...meta,
      id: entry.id,
      reason: entry.reason,
      title: entry.title,
      detail: entry.detail,
      truthState: 'BLOCKED' as const,
    }));
    const reviewPacket: ProjectTwinReviewPacketRecord = {
      ...meta,
      id: `review-${record.id}-${Date.now()}`,
      status: input.reviewPacket.status,
      preparedWhileAway: input.reviewPacket.preparedWhileAway,
      stagedDrafts: input.reviewPacket.stagedDrafts,
      buildTreeUpdates: input.reviewPacket.buildTreeUpdates,
      evidenceOrganized: input.reviewPacket.evidenceOrganized,
      decisionsNeeded: input.reviewPacket.decisionsNeeded,
      blockers: input.reviewPacket.blockers,
      recommendedNextAction: input.reviewPacket.recommendedNextAction,
      taskIds: taskRecords.map((entry) => entry.id),
      decisionGateIds: gateRecords.map((entry) => entry.id),
      truthState: 'LOCAL_SUMMARY_ONLY',
    };
    const run: ProjectTwinBackBurnerRunRecord = {
      ...meta,
      id: `run-${record.id}-${Date.now()}`,
      status: input.reviewPacket.status,
      trigger: input.trigger,
      taskIds: taskRecords.map((entry) => entry.id),
      decisionGateIds: gateRecords.map((entry) => entry.id),
      truthState: 'LOCAL_SUMMARY_ONLY',
    };
    const draftUpdates = input.reviewPacket.buildTreeUpdates.map((detail, index) => ({
      ...meta,
      id: `build-tree-draft-${record.id}-${Date.now()}-${index}`,
      title: 'Back Burner Build Tree planning draft',
      detail,
      status: 'PLANNING_DRAFT' as const,
      truthState: 'PLANNING_DRAFT' as const,
    }));
    record.backBurner.tasks.push(...taskRecords);
    record.backBurner.decisionGates.push(...gateRecords);
    record.backBurner.reviewPackets.push(reviewPacket);
    record.backBurner.runs.push(run);
    record.backBurner.buildTreeDraftUpdates.push(...draftUpdates);
    record.activityTimeline.push(createActivity('BACK_BURNER_RUN_STARTED', `Back Burner ${input.trigger} run started for ${record.id}`));
    taskRecords.forEach((entry) => record.activityTimeline.push(createActivity(entry.state === 'COMPLETED_LOCAL_ONLY' ? 'BACK_BURNER_LOCAL_WORK_COMPLETED' : 'BACK_BURNER_TASK_STAGED', `${entry.title}: ${entry.truthState}`)));
    gateRecords.forEach((entry) => record.activityTimeline.push(createActivity('BACK_BURNER_DECISION_GATE_CREATED', `${entry.reason}: ${entry.title}`)));
    record.activityTimeline.push(createActivity('BACK_BURNER_RUN_STOPPED', 'Back Burner stopped before external side effects.'));
    record.activityTimeline.push(createActivity('BACK_BURNER_REVIEW_PRESENTED', 'Review packet attached to active Project Twin.'));
    record.updatedAt = now;
    state.set(record.id, record);
    return persistTwinRecord(record);
  }

  function updateBackBurnerTask(input: { twinId: string; taskId: string; action: 'approve' | 'edit' | 'reject' | 'defer' | 'continue'; draftText?: string }): ProjectTwinRecord | null {
    const record = state.get(input.twinId) ?? readTwinRecord(input.twinId);
    if (!record?.backBurner) return null;
    const task = record.backBurner.tasks.find((entry) => entry.id === input.taskId);
    if (!task) return null;
    task.updatedAt = nowIso();
    task.noExternalSideEffect = true;
    if (input.action === 'approve') {
      task.operatorReviewState = 'APPROVED_FOR_GOVERNED_NEXT_STEP';
      task.governanceStatus = 'LOCAL_GOVERNED_PLANNING';
      record.activityTimeline.push(createActivity('BACK_BURNER_TASK_APPROVED', `${task.title} approved for next governed planning step only; no underlying action executed.`));
    } else if (input.action === 'edit') {
      task.output = input.draftText ?? task.output;
      task.operatorReviewState = 'EDITED';
      record.activityTimeline.push(createActivity('BACK_BURNER_TASK_EDITED', `${task.title} draft edited in local Project Twin state.`));
    } else if (input.action === 'reject') {
      task.operatorReviewState = 'REJECTED';
      task.governanceStatus = 'REJECTED';
      record.activityTimeline.push(createActivity('BACK_BURNER_TASK_REJECTED', `${task.title} rejected; no action executed.`));
    } else if (input.action === 'defer') {
      task.operatorReviewState = 'DEFERRED';
      task.governanceStatus = 'DEFERRED';
      record.activityTimeline.push(createActivity('BACK_BURNER_TASK_DEFERRED', `${task.title} deferred; no action executed.`));
    } else {
      task.governanceStatus = 'AWAITING_OPERATOR_REVIEW';
      record.activityTimeline.push(createActivity('BACK_BURNER_DECISION_GATE_CREATED', `${task.title} remains gated; continuation did not bypass governance.`));
    }
    record.updatedAt = nowIso();
    state.set(record.id, record);
    return persistTwinRecord(record);
  }

  function markReviewPacketPresented(input: { twinId: string; reviewPacketId: string }): ProjectTwinRecord | null {
    const record = state.get(input.twinId) ?? readTwinRecord(input.twinId);
    const packet = record?.backBurner?.reviewPackets.find((entry) => entry.id === input.reviewPacketId);
    if (!record || !packet) return null;
    packet.presentedAt = nowIso();
    packet.updatedAt = packet.presentedAt;
    record.activityTimeline.push(createActivity('BACK_BURNER_REVIEW_PRESENTED', `Review packet ${packet.id} presented from persisted Project Twin state.`));
    record.updatedAt = packet.presentedAt;
    state.set(record.id, record);
    return persistTwinRecord(record);
  }

  function createProjectTwinExportSummary(twinId: string): ProjectTwinExportSummaryRecord | null {
    const record = state.get(twinId) ?? readTwinRecord(twinId);
    if (!record) return null;
    record.backBurner ??= { tasks: [], runs: [], decisionGates: [], reviewPackets: [], buildTreeDraftUpdates: [], exportSummaries: [] };
    const now = nowIso();
    const summary: ProjectTwinExportSummaryRecord = {
      id: `export-summary-${record.id}-${Date.now()}`,
      twinId: record.id,
      source: 'runtime-local-project-twin-storage',
      createdAt: now,
      updatedAt: now,
      governanceStatus: 'LOCAL_GOVERNED_PLANNING',
      truthState: 'LOCAL_SUMMARY_ONLY',
      noExternalSideEffect: true,
      generatedAt: now,
      exportTruthState: 'LOCAL_SUMMARY_ONLY',
      summary: {
        twinId: record.id,
        title: record.displayName,
        lifecycleState: record.lifecycleState,
        requirements: record.requirements,
        unknowns: [],
        constraints: [],
        buildTreeSummary: record.buildTree,
        evidenceAttachmentSummary: record.evidence.map((entry) => entry.summary),
        screenshotMetadataState: record.screenshotMetadata.map((entry) => entry.status),
        backBurnerReviewPacketSummary: record.backBurner.reviewPackets.at(-1) ?? null,
        decisionGates: record.backBurner.decisionGates,
        activityTimelineSummary: record.activityTimeline.slice(-20),
        truthBoundaries: ['LOCAL_SUMMARY_ONLY', 'No publish/deploy/send/pay/install/delete/connector-auth/internet/Titan/Fabrication action is executed by this export.'],
      },
    };
    record.backBurner.exportSummaries.push(summary);
    record.activityTimeline.push(createActivity('BACK_BURNER_EXPORT_SUMMARY_CREATED', 'Local Project Twin summary prepared as LOCAL_SUMMARY_ONLY; no file or public artifact published.'));
    record.updatedAt = now;
    state.set(record.id, record);
    persistTwinRecord(record);
    return summary;
  }

  return {
    createProjectTwin,
    saveProjectTwin,
    restoreProjectTwin,
    updateProjectTwinLifecycle,
    attachProjectTwinEvidence,
    attachProjectTwinScreenshotMetadata,
    attachProjectTwinBuildTree,
    attachProjectTwinRequirements,
    attachProjectTwinArtifacts,
    recordProjectTwinActivity,
    exportProjectTwinSummary,
    persistBackBurnerReview,
    updateBackBurnerTask,
    markReviewPacketPresented,
    createProjectTwinExportSummary,
  };
}

export function routeDigitalTwinIntent(intent: string, options: { preferredType?: string } = {}): DigitalTwinRouteResult {
  const normalized = `${intent} ${options.preferredType ?? ''}`.toLowerCase();
  if (normalized.includes('project') || options.preferredType === 'PROJECT') {
    return { twinType: 'PROJECT', deferred: false, reason: 'Project Twin is the first supported digital twin implementation.' };
  }

  for (const reservedType of RESERVED_TWIN_TYPES) {
    if (normalized.includes(reservedType.toLowerCase())) {
      return {
        twinType: DEFERRED_TWIN_TYPE,
        deferred: true,
        reason: `${reservedType} Twin is reserved for future implementation.`,
      };
    }
  }

  return {
    twinType: 'PROJECT',
    deferred: false,
    reason: 'Defaulting to Project Twin for current supported workflows.',
  };
}

export function routeDigitalTwinProjectCommand(intent: string): DigitalTwinProjectCommandRoute {
  const normalized = intent.trim().toLowerCase();
  if (/^(begin|start|create) project\b/.test(normalized)) {
    const goal = normalized.replace(/^(begin|start|create) project\s*/, '').trim();
    return {
      recognized: true,
      operation: 'CREATE',
      twinType: 'PROJECT',
      lifecycleState: 'PLANNING',
      nextAction: goal ? `Create a Project Twin for ${goal}.` : 'Create a Project Twin and capture the initial plan.',
      target: goal || undefined,
    };
  }

  if (/^continue project\b/.test(normalized)) {
    return {
      recognized: true,
      operation: 'RESTORE',
      twinType: 'PROJECT',
      lifecycleState: 'PLANNING',
      nextAction: 'Restore the most recent Project Twin and continue the timeline.',
    };
  }

  if (/^open project\b/.test(normalized)) {
    return {
      recognized: true,
      operation: 'RESTORE',
      twinType: 'PROJECT',
      lifecycleState: 'PLANNING',
      nextAction: 'Open the referenced Project Twin and restore its latest state.',
      target: normalized.replace(/^open project\s*/, '').trim() || undefined,
    };
  }

  if (/^show project timeline\b/.test(normalized)) {
    return {
      recognized: true,
      operation: 'TIMELINE',
      twinType: 'PROJECT',
      lifecycleState: 'PLANNING',
      nextAction: 'Show the Project Twin activity timeline.',
    };
  }

  if (/^export project summary\b/.test(normalized)) {
    return {
      recognized: true,
      operation: 'EXPORT',
      twinType: 'PROJECT',
      lifecycleState: 'PLANNING',
      nextAction: 'Export the current Project Twin summary.',
    };
  }

  return {
    recognized: false,
    operation: 'UNKNOWN',
    twinType: 'PROJECT',
    nextAction: 'No deterministic Project Twin command was recognized; continue with the existing evaluate path.',
  };
}

export function createDigitalTwinProjectRecord(params: {
  tenantId: string;
  userId: string;
  twinId: string;
  displayName: string;
  sourceId: string;
  sourceType: string;
  lifecycleState?: string;
}): ProjectTwinRecord {
  const engine = getDigitalTwinEngine(params.tenantId, params.userId);
  const record = engine.createProjectTwin({
    twinId: params.twinId,
    displayName: params.displayName,
    sourceId: params.sourceId,
    sourceType: params.sourceType,
  });
  if (params.lifecycleState) {
    engine.updateProjectTwinLifecycle({ twinId: record.id, lifecycleState: params.lifecycleState });
  }
  return record;
}

export function readDigitalTwinProjectRecord(params: { tenantId: string; twinId: string; userId?: string }): ProjectTwinRecord | null {
  const record = readTwinRecord(params.twinId);
  if (!record || record.tenantId !== params.tenantId) return null;
  if (params.userId && record.userId !== params.userId) return null;
  record.backBurner ??= { tasks: [], runs: [], decisionGates: [], reviewPackets: [], buildTreeDraftUpdates: [], exportSummaries: [] };
  return record;
}

export function restoreDigitalTwinProjectRecord(params: { tenantId: string; userId: string; twinId: string }): ProjectTwinRecord | null {
  return getDigitalTwinEngine(params.tenantId, params.userId).restoreProjectTwin(params.twinId);
}

export function updateDigitalTwinProjectLifecycle(params: { tenantId: string; userId: string; twinId: string; lifecycleState: string }): ProjectTwinRecord | null {
  return getDigitalTwinEngine(params.tenantId, params.userId).updateProjectTwinLifecycle({ twinId: params.twinId, lifecycleState: params.lifecycleState });
}

export function attachDigitalTwinProjectEvidence(params: { tenantId: string; userId: string; twinId: string; evidence: DigitalTwinEvidence }): ProjectTwinRecord | null {
  return getDigitalTwinEngine(params.tenantId, params.userId).attachProjectTwinEvidence({ twinId: params.twinId, evidence: params.evidence });
}

export function attachDigitalTwinProjectScreenshotMetadata(params: { tenantId: string; userId: string; twinId: string; screenshot: DigitalTwinScreenshotMetadata }): ProjectTwinRecord | null {
  return getDigitalTwinEngine(params.tenantId, params.userId).attachProjectTwinScreenshotMetadata({ twinId: params.twinId, screenshot: params.screenshot });
}

export function recordDigitalTwinProjectActivity(params: { tenantId: string; userId: string; twinId: string; action: string; detail: string }): ProjectTwinRecord | null {
  return getDigitalTwinEngine(params.tenantId, params.userId).recordProjectTwinActivity({ twinId: params.twinId, action: params.action, detail: params.detail });
}

export function exportDigitalTwinProjectSummary(params: { tenantId: string; userId: string; twinId: string }) {
  return getDigitalTwinEngine(params.tenantId, params.userId).exportProjectTwinSummary(params.twinId);
}

export function persistDigitalTwinProjectBackBurnerReview(params: { tenantId: string; userId: string; twinId: string; trigger: string; tasks: Array<{ id: string; category: string; state: string; title: string; detail: string; output: string; reversible?: boolean }>; decisionGates: Array<{ id: string; reason: string; title: string; detail: string }>; reviewPacket: { status: string; preparedWhileAway: string[]; stagedDrafts: string[]; buildTreeUpdates: string[]; evidenceOrganized: string[]; decisionsNeeded: string[]; blockers: string[]; recommendedNextAction: string } }) {
  return getDigitalTwinEngine(params.tenantId, params.userId).persistBackBurnerReview(params);
}

export function updateDigitalTwinProjectBackBurnerTask(params: { tenantId: string; userId: string; twinId: string; taskId: string; action: 'approve' | 'edit' | 'reject' | 'defer' | 'continue'; draftText?: string }) {
  return getDigitalTwinEngine(params.tenantId, params.userId).updateBackBurnerTask(params);
}

export function markDigitalTwinProjectReviewPacketPresented(params: { tenantId: string; userId: string; twinId: string; reviewPacketId: string }) {
  return getDigitalTwinEngine(params.tenantId, params.userId).markReviewPacketPresented(params);
}

export function createDigitalTwinProjectExportSummary(params: { tenantId: string; userId: string; twinId: string }) {
  return getDigitalTwinEngine(params.tenantId, params.userId).createProjectTwinExportSummary(params.twinId);
}
