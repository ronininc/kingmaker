import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type {
  CodegenExecutionResult,
  DecisionRequest,
  DecisionResponse,
  ProjectTwinBuildTreeNode,
  ProjectTwinDependency,
  ProjectTwinMissingRequirement,
  ProjectTwinSnapshot,
  ProjectTwinVisualPlaceholder,
} from '../../../contracts/types.js';
import type { FabricationSession } from '../storage/fabrication-sessions.js';
import { appendLedger } from '../storage/ledger.js';
import { getProjectTwinsDir } from '../utils/runtime-paths.js';
import { sha256 } from '../utils/hashing.js';
import { createDigitalTwinProjectRecord, exportDigitalTwinProjectSummary, restoreDigitalTwinProjectRecord, updateDigitalTwinProjectLifecycle, attachDigitalTwinProjectEvidence, attachDigitalTwinProjectScreenshotMetadata, recordDigitalTwinProjectActivity, type ProjectTwinRecord } from './digital-twin-engine.js';

type Authority = ProjectTwinBuildTreeNode['authority'];
type NodeStatus = ProjectTwinBuildTreeNode['status'];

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

function twinId(domain: ProjectTwinSnapshot['domain'], sourceId: string): string {
  return `${domain}-${safeSegment(sourceId)}-${sha256({ domain, sourceId }).slice(0, 12)}`;
}

function twinPath(tenantId: string, id: string): string {
  return join(getProjectTwinsDir(), safeSegment(tenantId), `${safeSegment(id)}.json`);
}

function node(params: {
  id: string;
  label: string;
  kind: string;
  status: NodeStatus;
  progressPercent: number;
  authority?: Authority;
  auditRef?: string;
  children?: ProjectTwinBuildTreeNode[];
}): ProjectTwinBuildTreeNode {
  return {
    id: params.id,
    label: params.label,
    kind: params.kind,
    status: params.status,
    progressPercent: Math.max(0, Math.min(100, Math.round(params.progressPercent))),
    authority: params.authority ?? (params.status === 'BLOCKED' ? 'BLOCKED' : 'CUSTOMER_SAFE'),
    ...(params.auditRef ? { auditRef: params.auditRef } : {}),
    children: params.children ?? [],
  };
}

function flatten(root: ProjectTwinBuildTreeNode): ProjectTwinBuildTreeNode[] {
  return [root, ...root.children.flatMap((child) => flatten(child))];
}

function visualPlaceholder(id: string, label: string, status: ProjectTwinVisualPlaceholder['status'], disclosure: string, futureAdapterSlot: string): ProjectTwinVisualPlaceholder {
  return {
    id,
    label,
    status,
    disclosure,
    adapterReadyMetadata: {
      schemaVersion: 'project-twin-visual-placeholder-v1',
      platformNeutral: true,
      externalGenerationAllowed: false,
      realRenderClaimed: false,
      videoClaimed: false,
      futureAdapterSlot,
    },
  };
}

function missing(id: string, label: string, severity: ProjectTwinMissingRequirement['severity'], requiredFor: string, disclosure: string): ProjectTwinMissingRequirement {
  return { id, label, severity, requiredFor, disclosure };
}

function hashableSnapshot(snapshot: ProjectTwinSnapshot): ProjectTwinSnapshot {
  return {
    ...snapshot,
    snapshotHash: '',
    auditLink: {
      ...snapshot.auditLink,
      projectTwinAuditHash: undefined,
      projectTwinAuditEventId: undefined,
    },
  };
}

function persistProjectTwin(snapshot: ProjectTwinSnapshot): ProjectTwinSnapshot {
  const snapshotPath = twinPath(snapshot.tenantId, snapshot.twinId);
  const base: ProjectTwinSnapshot = {
    ...snapshot,
    auditLink: {
      ...snapshot.auditLink,
      snapshotPath,
    },
  };
  const snapshotHash = sha256(hashableSnapshot(base));
  const withHash: ProjectTwinSnapshot = {
    ...base,
    snapshotHash,
  };
  const audit = appendLedger({
    tenantId: withHash.tenantId,
    userId: withHash.userId,
    requestPayload: {
      action: 'project_twin.upsert',
      twinId: withHash.twinId,
      domain: withHash.domain,
      sourceId: withHash.sourceId,
    },
    responsePayload: {
      twinId: withHash.twinId,
      domain: withHash.domain,
      progressState: withHash.progressState,
      progressPercent: withHash.progressPercent,
      snapshotPath,
      snapshotHash,
      missingRequirementCount: withHash.missingRequirements.length,
      dependencyCount: withHash.dependencyMap.length,
    },
    recordType: 'ACTION',
  });
  const finalSnapshot: ProjectTwinSnapshot = {
    ...withHash,
    auditLink: {
      ...withHash.auditLink,
      projectTwinAuditHash: audit.hash,
      projectTwinAuditEventId: audit.id,
    },
  };

  mkdirSync(dirname(snapshotPath), { recursive: true });
  writeFileSync(snapshotPath, `${JSON.stringify(finalSnapshot, null, 2)}\n`, 'utf8');
  return finalSnapshot;
}

function progressFromCodegen(result: CodegenExecutionResult): number {
  if (result.outputTruth === 'TESTED') return 92;
  if (result.outputTruth === 'PARTIALLY_VALIDATED') return 74;
  if (result.outputTruth === 'BLOCKED') return 30;
  return 60;
}

export function persistCodegenProjectTwin(params: {
  result: CodegenExecutionResult;
  tenantId: string;
  userId: string;
}): ProjectTwinSnapshot | null {
  const { result } = params;
  if (!result.project) return null;

  const project = result.project;
  const visualProject = project.projectType === 'static_site' || project.projectType === 'full_stack_app';
  const previewBlocked = visualProject && result.previewStatus !== 'VALIDATED';
  const children = [
    node({ id: 'request-intake', label: 'Request intake', kind: 'governance', status: 'COMPLETED', progressPercent: 100, auditRef: result.auditHash }),
    node({ id: 'requirements', label: 'Requirements extracted', kind: 'requirements', status: 'COMPLETED', progressPercent: 100 }),
    node({ id: 'contract', label: `${project.projectType} contract selected`, kind: 'contract', status: 'COMPLETED', progressPercent: 100 }),
    node({ id: 'generation', label: 'Local artifact files generated', kind: 'artifact', status: 'COMPLETED', progressPercent: 100 }),
    node({ id: 'validation', label: `${result.outputTruth} validation proof`, kind: 'proof', status: result.validationChecks.every((check) => check.passed) ? 'COMPLETED' : 'BLOCKED', progressPercent: result.validationChecks.every((check) => check.passed) ? 100 : 50 }),
    node({ id: 'preview-validation', label: 'Preview validation', kind: 'visual-proof', status: previewBlocked ? 'BLOCKED' : visualProject ? 'IN_PROGRESS' : 'NOT_APPLICABLE', progressPercent: result.previewStatus === 'VALIDATED' ? 100 : 0, authority: previewBlocked ? 'REQUIRES_CONFIRMATION' : 'CUSTOMER_SAFE' }),
    node({ id: 'deployment', label: 'Deployment proof', kind: 'external-release', status: 'NOT_APPLICABLE', progressPercent: 0, authority: 'REQUIRES_CONFIRMATION' }),
  ];
  const root = node({
    id: `codegen-${project.projectId}`,
    label: project.projectName,
    kind: 'codegen-project',
    status: result.outputTruth === 'BLOCKED' ? 'BLOCKED' : 'IN_PROGRESS',
    progressPercent: progressFromCodegen(result),
    authority: previewBlocked ? 'REQUIRES_CONFIRMATION' : 'CUSTOMER_SAFE',
    children,
  });

  const dependencyMap: ProjectTwinDependency[] = [
    {
      id: 'uploaded-context',
      label: 'Governed uploaded context',
      status: result.usedUploadedContext ? 'SATISFIED' : 'OPTIONAL',
      requiredFor: 'requirements extraction',
      proof: result.usedUploadedContext ? 'validated upload ingestion used' : 'not used',
    },
    {
      id: 'online-research',
      label: 'Governed online research',
      status: result.researchSummary ? 'SATISFIED' : 'OPTIONAL',
      requiredFor: 'current-source-dependent code generation',
      proof: result.researchSummary ? 'governed online research summary present' : 'not used',
    },
    {
      id: 'local-validation',
      label: 'Local validation checks',
      status: result.validationChecks.every((check) => check.passed) ? 'SATISFIED' : 'BLOCKED',
      requiredFor: 'artifact proof',
      proof: result.outputTruth,
    },
    {
      id: 'preview-proof',
      label: 'Browser preview/render proof',
      status: previewBlocked ? 'MISSING' : 'OPTIONAL',
      requiredFor: 'declaring a visual project complete',
      proof: result.previewStatus ?? 'NOT_DEPLOYED',
    },
  ];

  const missingRequirements: ProjectTwinMissingRequirement[] = [
    ...(result.validationNotPerformed ?? []).map((item, index) => missing(
      `codegen-not-performed-${index + 1}`,
      item,
      item.toLowerCase().includes('security') || item.toLowerCase().includes('deployment') ? 'WARNING' : 'INFO',
      'release readiness claim',
      'This check was not performed and cannot be claimed as passed.',
    )),
    ...(previewBlocked ? [
      missing('codegen-preview-validation', 'Preview validation proof', 'WARNING', 'completion claim', 'Generated visual application files exist, but browser visual QA was not proven by this workflow.'),
    ] : []),
  ];

  const visualPlaceholders = visualProject
    ? [
        visualPlaceholder(
          'local-static-preview',
          'Local static preview metadata',
          'PLACEHOLDER_ONLY',
          'Local preview URL metadata is available. This is not a render, video, deployment, or cross-browser proof.',
          'future_visual_preview_adapter',
        ),
      ]
    : [];

  return persistProjectTwin({
    schemaVersion: 'project-twin-v1',
    twinId: twinId('codegen', project.projectId),
    domain: 'codegen',
    tenantId: params.tenantId,
    userId: params.userId,
    sourceId: project.projectId,
    sourceType: 'codegen_project',
    displayName: project.projectName,
    progressState: result.outputTruth,
    progressPercent: root.progressPercent,
    buildTree: {
      root,
      nodes: flatten(root),
    },
    dependencyMap,
    missingRequirements,
    visualPlaceholders,
    adapterReadyMetadata: {
      schemaVersion: 'project-twin-adapter-metadata-v1',
      platformNeutral: true,
      externalAdaptersImplemented: false,
      autonomousExecutionAllowed: false,
      supportedOutputClaims: ['local_files_generated', 'local_validation_checks', 'launcher_metadata'],
      futureAdapterSlots: visualPlaceholders.map((entry) => entry.adapterReadyMetadata.futureAdapterSlot),
    },
    governanceState: {
      authority: previewBlocked ? 'REQUIRES_CONFIRMATION' : 'CUSTOMER_SAFE',
      confirmationRequired: previewBlocked,
      truthClaims: [
        `Output truth: ${result.outputTruth}`,
        'Deployment was not performed.',
        'Autonomous execution was not performed.',
      ],
      limitations: [
        ...(result.validationNotPerformed ?? []),
        'No video generation or external visual adapter was invoked.',
      ],
    },
    auditLink: {
      sourceAuditHash: result.auditHash,
      workflowId: result.workflowId,
      eventId: result.eventId,
      proofManifestPath: result.proofManifestPath,
    },
    snapshotHash: '',
    updatedAt: nowIso(),
  });
}

function fabricationProgress(session: FabricationSession): number {
  switch (session.sessionState) {
    case 'DONE':
      return 100;
    case 'PLANNING':
      return 68;
    case 'PREVIEW_UNSUPPORTED':
    case 'BLOCKED_MISSING_RESOURCES':
      return 55;
    case 'EXECUTION_PENDING':
      return 52;
    case 'MARKET_SEARCH_PENDING':
      return 42;
    case 'PLANNING_READY':
      return 36;
    case 'FILES_AWAITED':
      return 25;
    case 'CONCEPT_RECEIVED':
      return 12;
    default:
      return 0;
  }
}

export function persistFabricationProjectTwin(params: {
  session: FabricationSession;
  auditHash?: string;
  auditEventId?: string;
  workflowId?: string;
  eventId?: string;
}): ProjectTwinSnapshot {
  const session = params.session;
  const hasOutputs = Boolean(session.outputs);
  const fileBlocked = session.missingFileLabels.length > 0 && session.intent === 'BUILD_READY';
  const marketStatus: NodeStatus = session.marketSearchApproved === null ? 'PENDING' : 'COMPLETED';
  const planningStatus: NodeStatus = hasOutputs ? 'COMPLETED' : fileBlocked ? 'BLOCKED' : 'PENDING';
  const executionStatus: NodeStatus = session.sessionState === 'DONE'
    ? 'COMPLETED'
    : session.executionApproved === true ? 'IN_PROGRESS' : 'BLOCKED';
  const children = [
    node({ id: 'request-intake', label: 'Concept intake', kind: 'governance', status: 'COMPLETED', progressPercent: 100, auditRef: params.auditHash }),
    node({ id: 'file-validation', label: 'Required file validation', kind: 'requirements', status: fileBlocked ? 'BLOCKED' : 'COMPLETED', progressPercent: fileBlocked ? 35 : 100, authority: fileBlocked ? 'BLOCKED' : 'CUSTOMER_SAFE' }),
    node({ id: 'market-search-decision', label: 'Market search decision', kind: 'confirmation-gate', status: marketStatus, progressPercent: marketStatus === 'COMPLETED' ? 100 : 0, authority: 'REQUIRES_CONFIRMATION' }),
    node({ id: 'planning-output', label: 'Planning outputs', kind: 'planning', status: planningStatus, progressPercent: hasOutputs ? 100 : 0, authority: planningStatus === 'BLOCKED' ? 'BLOCKED' : 'REQUIRES_CONFIRMATION' }),
    node({ id: 'execution-boundary', label: 'Execution boundary', kind: 'execution-gate', status: executionStatus, progressPercent: executionStatus === 'COMPLETED' ? 100 : 0, authority: executionStatus === 'COMPLETED' ? 'CUSTOMER_SAFE' : 'BLOCKED' }),
  ];
  const root = node({
    id: `fabrication-${session.id}`,
    label: session.concept.slice(0, 96),
    kind: 'fabrication-session',
    status: session.sessionState === 'DONE' ? 'COMPLETED' : fileBlocked ? 'BLOCKED' : 'IN_PROGRESS',
    progressPercent: fabricationProgress(session),
    authority: session.sessionState === 'DONE' ? 'CUSTOMER_SAFE' : 'REQUIRES_CONFIRMATION',
    children,
  });

  const dependencyMap: ProjectTwinDependency[] = [
    ...session.requiredFiles.map((file) => ({
      id: `required-file-${safeSegment(file.label)}`,
      label: file.label,
      status: session.missingFileLabels.includes(file.label)
        ? file.priority === 'REQUIRED' ? 'MISSING' as const : 'OPTIONAL' as const
        : 'SATISFIED' as const,
      requiredFor: file.priority === 'REQUIRED' ? 'build-ready fabrication claim' : 'higher-confidence planning',
      proof: session.missingFileLabels.includes(file.label) ? file.examples : 'linked or not required for current planning state',
    })),
    {
      id: 'cad-engine',
      label: 'CAD engine',
      status: session.outputs?.cadEngineStatus === 'SPATIAL_PREVIEW_READY' || session.outputs?.cadStatus === 'GENERATED' ? 'SATISFIED' : 'MISSING',
      requiredFor: 'true CAD claim',
      proof: session.outputs?.cadStatus ?? 'NOT_GENERATED',
    },
    {
      id: 'render-engine',
      label: 'Render engine',
      status: session.outputs?.renderEngineStatus === 'SPATIAL_PREVIEW_READY' || session.outputs?.renderStatus === 'GENERATED' ? 'SATISFIED' : 'MISSING',
      requiredFor: 'true render claim',
      proof: session.outputs?.renderStatus ?? 'NOT_GENERATED',
    },
    {
      id: 'manufacturing-proof',
      label: 'Manufacturing readiness proof',
      status: session.outputs?.executionBoundary.status === 'EXECUTION_READY' ? 'SATISFIED' : 'BLOCKED',
      requiredFor: 'manufacturing-ready claim',
      proof: session.outputs?.executionBoundary.disclosure ?? 'planning-only until verified artifacts exist',
    },
  ];

  const output = session.outputs;
  const missingRequirements: ProjectTwinMissingRequirement[] = [
    ...session.missingFileLabels.map((labelValue, index) => missing(
      `fabrication-missing-file-${index + 1}`,
      labelValue,
      session.intent === 'BUILD_READY' ? 'BLOCKER' : 'WARNING',
      session.intent === 'BUILD_READY' ? 'build-ready fabrication' : 'higher-confidence planning',
      'Required context is missing; I cannot claim fabrication readiness.',
    )),
    ...(output?.requiredSpecsForTrueCad ?? []).map((spec, index) => missing(
      `fabrication-cad-spec-${index + 1}`,
      spec,
      'WARNING',
      'true CAD output',
      'True CAD remains unavailable until this specification is provided and a CAD engine proves output.',
    )),
    ...(output?.missingCapabilities ?? []).map((capability, index) => missing(
      `fabrication-missing-capability-${index + 1}`,
      capability,
      'WARNING',
      'visual or manufacturing readiness',
      'Capability is not present in the local runtime and cannot be claimed.',
    )),
    ...(!hasOutputs ? [
      missing('fabrication-planning-output', 'Planning outputs not generated yet', 'INFO', 'planning package visibility', 'The session has not reached the explicit execute gate for planning outputs.'),
    ] : []),
  ];

  const visualPlaceholders = [
    visualPlaceholder(
      'fabrication-concept-preview',
      'Fabrication concept preview',
      output?.conceptPreview?.state === 'PREVIEW_ESTIMATED_3D' ? 'ESTIMATED_ONLY' : output ? 'PLACEHOLDER_ONLY' : 'NOT_AVAILABLE',
      output?.conceptPreview?.disclosure ?? 'No preview has been generated. CAD, render, video, and manufacturing readiness are not claimed.',
      'future_fabrication_visualization_adapter',
    ),
  ];

  return persistProjectTwin({
    schemaVersion: 'project-twin-v1',
    twinId: twinId('fabrication', session.id),
    domain: 'fabrication',
    tenantId: session.tenantId,
    userId: session.userId,
    sourceId: session.id,
    sourceType: 'fabrication_session',
    displayName: session.concept.slice(0, 96),
    progressState: session.sessionState,
    progressPercent: root.progressPercent,
    buildTree: {
      root,
      nodes: flatten(root),
    },
    dependencyMap,
    missingRequirements,
    visualPlaceholders,
    adapterReadyMetadata: {
      schemaVersion: 'project-twin-adapter-metadata-v1',
      platformNeutral: true,
      externalAdaptersImplemented: false,
      autonomousExecutionAllowed: false,
      supportedOutputClaims: ['planning_state', 'dependency_map', 'estimated_placeholder_metadata'],
      futureAdapterSlots: visualPlaceholders.map((entry) => entry.adapterReadyMetadata.futureAdapterSlot),
    },
    governanceState: {
      authority: session.sessionState === 'DONE' ? 'CUSTOMER_SAFE' : 'REQUIRES_CONFIRMATION',
      confirmationRequired: session.sessionState !== 'DONE',
      truthClaims: [
        `Fabrication session state: ${session.sessionState}`,
        'Planning-only unless verified artifacts prove otherwise.',
        'No CAD, render, video, manufacturing, or machine execution is claimed without proof.',
      ],
      limitations: [
        output?.executionBoundary.disclosure ?? 'Planning outputs are gated until explicit confirmation and required context exist.',
        'No external visual generation adapter was invoked.',
      ],
    },
    auditLink: {
      sourceAuditHash: params.auditHash,
      sourceAuditEventId: params.auditEventId,
      workflowId: params.workflowId,
      eventId: params.eventId,
    },
    snapshotHash: '',
    updatedAt: nowIso(),
  });
}

function responseRecord(response: DecisionResponse): DecisionResponse & Record<string, unknown> {
  return response as DecisionResponse & Record<string, unknown>;
}

function countResponseArray(response: DecisionResponse & Record<string, unknown>, key: string): number {
  const value = response[key];
  return Array.isArray(value) ? value.length : 0;
}

function truthEnvelopeRecord(response: DecisionResponse & Record<string, unknown>): Record<string, unknown> {
  const envelope = response.truthEnvelope;
  return envelope && typeof envelope === 'object' ? envelope as Record<string, unknown> : {};
}

function evaluationDisplayName(query: string): string {
  const clean = query.replace(/\s+/g, ' ').trim();
  return clean.length > 0 ? clean.slice(0, 96) : 'Solomon governed evaluation';
}

export function persistEvaluationProjectTwin(params: {
  request: DecisionRequest;
  response: DecisionResponse;
  traceId: string;
}): ProjectTwinSnapshot {
  const response = responseRecord(params.response);
  const envelope = truthEnvelopeRecord(response);
  const languageMetadata = response.languageMetadata && typeof response.languageMetadata === 'object'
    ? response.languageMetadata as unknown as Record<string, unknown>
    : {};
  const languageTruthClaim = typeof languageMetadata.responseLanguage === 'string'
    ? `Language: requested=${String(languageMetadata.requestedLanguage ?? 'unknown')} response=${languageMetadata.responseLanguage} translation=${String(languageMetadata.translationState ?? 'unknown')}`
    : null;
  const decisionId = String(response.decisionId ?? params.traceId);
  const internetUsed = response.internetUsed === true || response.inquiryPipeline?.internetUsed === true;
  const acceptedCount = typeof envelope.acceptedSourceCount === 'number'
    ? envelope.acceptedSourceCount
    : countResponseArray(response, 'acceptedSources') || countResponseArray(response, 'sourceMaterials');
  const rejectedCount = typeof envelope.rejectedSourceCount === 'number'
    ? envelope.rejectedSourceCount
    : countResponseArray(response, 'rejectedSources');
  const failClosed = envelope.failClosed === true || (internetUsed && acceptedCount === 0);
  const sourceTriageStatus: NodeStatus = internetUsed
    ? acceptedCount > 0 ? 'COMPLETED' : 'BLOCKED'
    : 'NOT_APPLICABLE';
  const authority: Authority = failClosed ? 'BLOCKED' : 'CUSTOMER_SAFE';
  const children = [
    node({ id: 'voice-text-intake', label: 'Voice/text intake normalized', kind: 'governance', status: 'COMPLETED', progressPercent: 100, auditRef: String(response.auditHash ?? '') }),
    node({ id: 'intent-governance', label: 'Intent detection and governance', kind: 'governance', status: 'COMPLETED', progressPercent: 100 }),
    node({ id: 'native-internet', label: 'Native internet retrieval', kind: 'evidence-retrieval', status: internetUsed ? 'COMPLETED' : 'NOT_APPLICABLE', progressPercent: internetUsed ? 100 : 0 }),
    node({ id: 'source-triage', label: 'Accepted/rejected source triage', kind: 'evidence-validation', status: sourceTriageStatus, progressPercent: acceptedCount > 0 ? 100 : 0, authority: failClosed ? 'BLOCKED' : 'CUSTOMER_SAFE' }),
    node({ id: 'local-reasoning', label: 'Local/runtime governed reasoning', kind: 'reasoning', status: 'COMPLETED', progressPercent: 100 }),
    node({ id: 'truth-envelope', label: 'Truth Envelope attached', kind: 'truth-envelope', status: response.truthEnvelope ? 'COMPLETED' : 'BLOCKED', progressPercent: response.truthEnvelope ? 100 : 0, authority: response.truthEnvelope ? 'CUSTOMER_SAFE' : 'BLOCKED' }),
    node({ id: 'audit-record', label: 'Audit record written', kind: 'audit', status: response.auditHash ? 'COMPLETED' : 'BLOCKED', progressPercent: response.auditHash ? 100 : 0, authority: response.auditHash ? 'CUSTOMER_SAFE' : 'BLOCKED' }),
  ];
  const root = node({
    id: `evaluation-${decisionId}`,
    label: evaluationDisplayName(params.request.query ?? ''),
    kind: 'governed-evaluation',
    status: failClosed ? 'BLOCKED' : 'COMPLETED',
    progressPercent: failClosed ? 65 : 100,
    authority,
    children,
  });
  const dependencyMap: ProjectTwinDependency[] = [
    {
      id: 'native-internet-retrieval',
      label: 'Native internet retrieval',
      status: internetUsed ? 'SATISFIED' : 'OPTIONAL',
      requiredFor: 'current public-web claims',
      proof: internetUsed ? `accepted=${acceptedCount} rejected=${rejectedCount}` : 'not needed for this evaluation',
    },
    {
      id: 'source-triage',
      label: 'Accepted and rejected source validation',
      status: internetUsed ? acceptedCount > 0 ? 'SATISFIED' : 'BLOCKED' : 'OPTIONAL',
      requiredFor: 'internet-backed answer confidence',
      proof: response.sourceTriage ? 'source-triage-v1 attached' : 'no source triage attached',
    },
    {
      id: 'local-governed-reasoning',
      label: 'Local/runtime governed reasoning',
      status: 'SATISFIED',
      requiredFor: 'no-provider governed recommendation',
      proof: String(response.providerUsed ?? response.providerDisplayName ?? 'local/runtime'),
    },
    {
      id: 'external-provider-reasoning',
      label: 'External provider reasoning',
      status: 'OPTIONAL',
      requiredFor: 'enhanced provider lane only',
      proof: 'CONFIG_HOLD when provider keys are absent; not required for native internet or local governed reasoning.',
    },
  ];
  const missingRequirements: ProjectTwinMissingRequirement[] = failClosed
    ? [missing('evaluation-accepted-source', 'Accepted governed evidence', 'BLOCKER', 'internet-backed answer', 'Native retrieval was required, but no retrieved source satisfied validation criteria.')]
    : [];

  return persistProjectTwin({
    schemaVersion: 'project-twin-v1',
    twinId: twinId('evaluation', decisionId),
    domain: 'evaluation',
    tenantId: params.request.tenantId,
    userId: String(params.request.userId ?? 'local-user'),
    sourceId: decisionId,
    sourceType: 'evaluation_response',
    displayName: evaluationDisplayName(params.request.query ?? ''),
    progressState: failClosed ? 'FAIL_CLOSED' : 'GOVERNED_ANSWER_RECORDED',
    progressPercent: root.progressPercent,
    buildTree: {
      root,
      nodes: flatten(root),
    },
    dependencyMap,
    missingRequirements,
    visualPlaceholders: [],
    adapterReadyMetadata: {
      schemaVersion: 'project-twin-adapter-metadata-v1',
      platformNeutral: true,
      externalAdaptersImplemented: false,
      autonomousExecutionAllowed: false,
      supportedOutputClaims: ['native_internet_retrieval', 'source_triage', 'local_governed_reasoning', 'truth_envelope', 'audit_record'],
      futureAdapterSlots: [],
    },
    governanceState: {
      authority,
      confirmationRequired: false,
      truthClaims: [
        `Source mode: ${String(envelope.sourceMode ?? (internetUsed ? 'GOVERNED_ONLINE' : 'LOCAL_ONLY'))}`,
        `Accepted sources: ${acceptedCount}`,
        `Rejected or unused sources: ${rejectedCount}`,
        ...(languageTruthClaim ? [languageTruthClaim] : []),
        'Persona rendering is presentation-only.',
      ],
      limitations: [
        'External provider reasoning is optional and does not determine native internet retrieval status.',
        ...(failClosed ? ['No internet-backed conclusion is claimed without accepted source evidence.'] : []),
      ],
    },
    auditLink: {
      sourceAuditHash: typeof response.auditHash === 'string' ? response.auditHash : undefined,
      eventId: params.traceId,
    },
    snapshotHash: '',
    updatedAt: nowIso(),
  });
}
export function projectTwinSnapshotFromDigitalTwinRecord(record: ProjectTwinRecord): ProjectTwinSnapshot {
  const root = {
    id: record.id,
    label: record.displayName,
    kind: 'project',
    status: 'PENDING' as const,
    progressPercent: 0,
    authority: 'CUSTOMER_SAFE' as const,
    children: [],
  };
  const snapshot = {
    schemaVersion: 'project-twin-v1',
    twinId: record.id,
    domain: 'codegen',
    tenantId: record.tenantId,
    userId: record.userId,
    sourceId: record.sourceId,
    sourceType: record.sourceType,
    displayName: record.displayName,
    progressState: record.lifecycleState,
    progressPercent: 0,
    buildTree: { root, nodes: [root] },
    dependencyMap: [],
    missingRequirements: [],
    visualPlaceholders: [],
    adapterReadyMetadata: {
      schemaVersion: 'project-twin-adapter-metadata-v1',
      platformNeutral: true,
      externalAdaptersImplemented: false,
      autonomousExecutionAllowed: false,
      supportedOutputClaims: ['create', 'save', 'restore', 'evidence', 'screenshot', 'timeline', 'export'],
      futureAdapterSlots: [],
    },
    governanceState: {
      authority: 'CUSTOMER_SAFE',
      confirmationRequired: false,
      truthClaims: [
        `Project Twin created via Digital Twin Engine foundation.`,
        `Timeline entries: ${record.activityTimeline.length}`,
        `Evidence attachments: ${record.evidence.length}`,
        `Screenshot attachments: ${record.screenshotMetadata.length}`,
      ],
      limitations: ['Reserved twin types remain deferred.'],
    },
    auditLink: {},
    snapshotHash: '',
    updatedAt: record.updatedAt,
    backBurner: record.backBurner ?? { tasks: [], runs: [], decisionGates: [], reviewPackets: [], buildTreeDraftUpdates: [], exportSummaries: [] },
    activityTimeline: record.activityTimeline,
    restoreMetadata: record.backBurner?.restoreMetadata,
    exportSummaries: record.backBurner?.exportSummaries ?? [],
  };
  return snapshot as unknown as ProjectTwinSnapshot;
}

export function readProjectTwin(tenantId: string, id: string): ProjectTwinSnapshot | null {
  const path = twinPath(tenantId, id);
  if (!existsSync(path)) {
    const restored = restoreDigitalTwinProjectRecord({ tenantId, userId: 'local-user', twinId: id });
    if (!restored) return null;
    return projectTwinSnapshotFromDigitalTwinRecord(restored);
  }
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as unknown;
    if (parsed && typeof parsed === 'object' && 'type' in parsed && parsed.type === 'PROJECT' && 'id' in parsed && typeof parsed.id === 'string') {
      return projectTwinSnapshotFromDigitalTwinRecord(parsed as unknown as ProjectTwinRecord);
    }
    return parsed as unknown as ProjectTwinSnapshot;
  } catch {
    return null;
  }
}

export function readProjectTwinForSource(tenantId: string, domain: ProjectTwinSnapshot['domain'], sourceId: string): ProjectTwinSnapshot | null {
  return readProjectTwin(tenantId, twinId(domain, sourceId));
}

export function listProjectTwins(tenantId: string, userId?: string): ProjectTwinSnapshot[] {
  const root = join(getProjectTwinsDir(), safeSegment(tenantId));
  if (!existsSync(root)) return [];
  return readdirSync(root)
    .filter((entry) => entry.endsWith('.json'))
    .map((entry) => {
      try {
        const parsed = JSON.parse(readFileSync(join(root, entry), 'utf8')) as unknown;
        if (parsed && typeof parsed === 'object' && 'type' in parsed && parsed.type === 'PROJECT' && 'id' in parsed && typeof parsed.id === 'string') {
          return projectTwinSnapshotFromDigitalTwinRecord(parsed as unknown as ProjectTwinRecord);
        }
        return parsed as unknown as ProjectTwinSnapshot;
      } catch {
        return null;
      }
    })
    .filter((entry): entry is ProjectTwinSnapshot => Boolean(entry))
    .filter((entry) => !userId || entry.userId === userId)
    .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
}
