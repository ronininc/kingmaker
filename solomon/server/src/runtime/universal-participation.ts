import { createHash } from 'node:crypto';
import { ConnectorOrchestrationRuntime } from './connector-orchestration-runtime.js';
import { listProjectTwins, persistEvaluationProjectTwin } from './project-twin-runtime.js';
import { listServiceConnectionParticipationInventory } from './service-connections.js';
import { attachTruthEnvelopeToEvaluation } from './truth-envelope.js';
import { rebuildEvidenceAfterSourceAttribution } from './evaluation-response.js';
import { evaluateDecision } from './decision-engine.js';
import { captureLocalAsrTranscript } from './voice-adapter-runtime.js';
import { runSpatialTurn } from '../spatial/spatial-exploration-engine.js';
import { produceTitanMediaArtifact } from './titan-media-production.js';
import { runGovernedCodeGeneration } from './codegen-core.js';
import { generateOpenScadEnclosureAdmitted } from './fabrication-toolchain.js';
import { createExecutionPackage } from './execution-runtime.js';

export type ParticipationDisposition = 'CONTRIBUTE' | 'PRELOAD' | 'REFERENCE' | 'MONITOR' | 'ABSTAIN' | 'BLOCK';
export type ParticipantKind = 'engine' | 'connector' | 'project';

export interface IntentEnvelope {
  envelopeId: string;
  version: number;
  tenantId: string;
  userId: string;
  queryDigest: string;
  issuedAt: string;
  externalEffectsAllowed: false;
}

export interface ParticipationReceipt {
  participantId: string;
  kind: ParticipantKind;
  disposition: ParticipationDisposition;
  reason: string;
  estimatedCost: 'NONE' | 'LOW';
  envelopeId: string;
  envelopeVersion: number;
  externalActionPerformed: false;
  registeredPath: string | null;
  invocationId: string | null;
  executionObserved: boolean;
}

export interface UniversalParticipationRecord {
  envelope: IntentEnvelope;
  receipts: ParticipationReceipt[];
  coverage: { engines: string; connectors: string; projects: string; total: string };
  availability: { engines: string; connectors: string; projects: string; total: string };
  contributors: string[];
  blockedBy: string[];
  staleResultsRejected: true;
  heavyWorkStarted: boolean;
  disclosure: string;
}

export type EngineParticipantId =
  | 'truth-envelope' | 'evidence' | 'memory' | 'decision' | 'voice'
  | 'spatial-dimos' | 'titan' | 'blender' | 'godot' | 'codegen' | 'cad-fabrication'
  | 'connector-orchestration' | 'execution-control';

export interface EngineInvocationReceipt {
  participantId: EngineParticipantId;
  registeredPath: string;
  invocationId: string;
}

interface ParticipantProbe {
  id: string;
  kind: ParticipantKind;
  terms: RegExp;
  available: boolean;
  referenceText?: string;
  registeredPath?: string;
  invocationId?: string;
  executionObserved?: boolean;
}

interface EngineRegistration {
  id: EngineParticipantId;
  terms: RegExp;
  registeredPath: string;
  handler: unknown;
}

/**
 * Registration is proven from the callable implementation imported at this boundary.
 * This is implementation availability only; it never means the engine ran for a turn.
 */
const ENGINE_REGISTRATIONS: EngineRegistration[] = [
  { id: 'truth-envelope', terms: /\b(truth|evidence|source|proof|why)\b/i, registeredPath: 'runtime/truth-envelope.attachTruthEnvelopeToEvaluation', handler: attachTruthEnvelopeToEvaluation },
  { id: 'evidence', terms: /\b(evidence|source|research|verify|truth|proof|why)\b/i, registeredPath: 'runtime/evaluation-response.rebuildEvidenceAfterSourceAttribution', handler: rebuildEvidenceAfterSourceAttribution },
  { id: 'memory', terms: /\b(remember|memory|previous|history|project|context|again)\b/i, registeredPath: 'runtime/project-twin-runtime.persistEvaluationProjectTwin', handler: persistEvaluationProjectTwin },
  { id: 'decision', terms: /\b(should|decide|risk|approve|recommend|compare|strategy)\b|\?/i, registeredPath: 'runtime/decision-engine.evaluateDecision', handler: evaluateDecision },
  { id: 'voice', terms: /\b(voice|speak|listen|audio|microphone|say|tell)\b/i, registeredPath: 'runtime/voice-adapter-runtime.captureLocalAsrTranscript', handler: captureLocalAsrTranscript },
  { id: 'spatial-dimos', terms: /\b(scene|space|room|object|walk|spatial|dimos|3d|world)\b/i, registeredPath: 'spatial/spatial-exploration-engine.runSpatialTurn', handler: runSpatialTurn },
  { id: 'titan', terms: /\b(game|world|scene|character|media|render|animation)\b/i, registeredPath: 'runtime/titan-media-production.produceTitanMediaArtifact', handler: produceTitanMediaArtifact },
  { id: 'blender', terms: /\b(blender|scene|asset|model|render|animation|video|visual)\b/i, registeredPath: 'runtime/titan-media-production.produceTitanMediaArtifact#blender', handler: produceTitanMediaArtifact },
  { id: 'godot', terms: /\b(godot|interactive|scene|world|simulation|map|visual)\b/i, registeredPath: 'runtime/titan-media-production.produceTitanMediaArtifact#godot', handler: produceTitanMediaArtifact },
  { id: 'codegen', terms: /\b(code|build|app|software|website|program|debug|implement)\b/i, registeredPath: 'runtime/codegen-core.runGovernedCodeGeneration', handler: runGovernedCodeGeneration },
  { id: 'cad-fabrication', terms: /\b(cad|part|geometry|manufactur|fabricat|stl|step|dxf|machine)\b/i, registeredPath: 'runtime/fabrication-toolchain.generateOpenScadEnclosureAdmitted', handler: generateOpenScadEnclosureAdmitted },
  { id: 'connector-orchestration', terms: /\b(email|calendar|message|send|connector|workflow|automate|schedule|clover|google|twilio)\b/i, registeredPath: 'runtime/connector-orchestration-runtime.ConnectorOrchestrationRuntime.executeApproved', handler: ConnectorOrchestrationRuntime.prototype.executeApproved },
  { id: 'execution-control', terms: /\b(send|create|update|delete|deploy|purchase|publish|execute|run|apply)\b/i, registeredPath: 'runtime/execution-runtime.createExecutionPackage', handler: createExecutionPackage },
];

export const ENGINE_PARTICIPATION_PATHS = Object.freeze(Object.fromEntries(
  ENGINE_REGISTRATIONS.map((registration) => [registration.id, registration.registeredPath]),
) as Record<EngineParticipantId, string>);

export function listEngineParticipationRegistrations() {
  return ENGINE_REGISTRATIONS.map((registration) => ({
    id: registration.id,
    registeredPath: registration.registeredPath,
    available: typeof registration.handler === 'function',
  }));
}

function digest(value: string): string { return createHash('sha256').update(value).digest('hex'); }
function compact(value: unknown): string { return String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, 2000); }
function termsPattern(value: string): RegExp {
  const escaped = value.split('|').map((term) => term.trim()).filter(Boolean).map((term) => term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  return escaped.length ? new RegExp(`\\b(?:${escaped.join('|')})\\b`, 'i') : /$a/;
}

function dispositionFor(probe: ParticipantProbe, query: string): Pick<ParticipationReceipt, 'disposition' | 'reason' | 'estimatedCost'> {
  if (!probe.available) return { disposition: 'BLOCK', reason: 'Participant is registered but not configured or available.', estimatedCost: 'NONE' };
  if (probe.kind === 'engine') {
    if (probe.executionObserved) return { disposition: 'CONTRIBUTE', reason: `Execution observed through ${probe.registeredPath}; invocation ${probe.invocationId}.`, estimatedCost: 'LOW' };
    if (probe.terms.test(query)) return { disposition: 'ABSTAIN', reason: 'Engine is relevant and registered, but no matching invocation receipt was supplied for this turn.', estimatedCost: 'NONE' };
    return { disposition: 'ABSTAIN', reason: 'Engine is registered but did not execute for this turn.', estimatedCost: 'NONE' };
  }
  if (probe.terms.test(query) || (probe.referenceText && tokenOverlap(query, probe.referenceText))) {
    if (probe.kind === 'project') return { disposition: 'REFERENCE', reason: 'Project Twin has bounded lexical relevance to this intent.', estimatedCost: 'LOW' };
    if (probe.kind === 'connector') return { disposition: 'PRELOAD', reason: 'Connector capability is relevant; readiness only was checked and no action was executed.', estimatedCost: 'LOW' };
    return { disposition: 'CONTRIBUTE', reason: 'Engine capability is relevant to the current intent.', estimatedCost: 'LOW' };
  }
  return { disposition: 'ABSTAIN', reason: 'Participant acknowledged the envelope and found no bounded relevance.', estimatedCost: 'NONE' };
}

function tokenOverlap(left: string, right: string): boolean {
  const tokens = (value: string) => new Set(value.toLowerCase().match(/[a-z0-9]{4,}/g) ?? []);
  const a = tokens(left); const b = tokens(right);
  for (const token of a) if (b.has(token)) return true;
  return false;
}

export function coordinateUniversalParticipation(input: {
  tenantId: string; userId: string; query: string; traceId: string; version?: number;
  connectors?: Array<{ id: string; available: boolean; terms?: string }>;
  projects?: Array<{ id: string; referenceText: string }>;
  engineInvocations?: EngineInvocationReceipt[];
  issuedAt?: string;
}): UniversalParticipationRecord {
  const query = compact(input.query);
  const version = input.version ?? 1;
  const envelope: IntentEnvelope = {
    envelopeId: `intent_${digest(`${input.tenantId}\u241f${input.userId}\u241f${input.traceId}\u241f${version}`).slice(0, 24)}`,
    version, tenantId: input.tenantId, userId: input.userId, queryDigest: digest(query),
    issuedAt: input.issuedAt ?? new Date().toISOString(), externalEffectsAllowed: false,
  };
  const invocationByEngine = new Map((input.engineInvocations ?? []).map((receipt) => [receipt.participantId, receipt]));
  const engineProbes: ParticipantProbe[] = ENGINE_REGISTRATIONS.map((registration) => {
    const invocation = invocationByEngine.get(registration.id);
    const executionObserved = Boolean(
      invocation
      && invocation.registeredPath === registration.registeredPath
      && invocation.invocationId.trim(),
    );
    return {
      id: registration.id,
      kind: 'engine',
      terms: registration.terms,
      available: typeof registration.handler === 'function',
      registeredPath: registration.registeredPath,
      invocationId: executionObserved ? invocation!.invocationId : undefined,
      executionObserved,
    };
  });
  const probes: ParticipantProbe[] = [
    ...engineProbes,
    ...(input.connectors ?? []).map((item) => ({ id: item.id, kind: 'connector' as const, available: item.available, terms: termsPattern(item.terms ?? item.id.replace(/[-_]/g, '|')) })),
    ...(input.projects ?? []).map((item) => ({ id: item.id, kind: 'project' as const, available: true, terms: /$a/, referenceText: item.referenceText })),
  ];
  const receipts = probes.map((probe): ParticipationReceipt => ({
    participantId: probe.id,
    kind: probe.kind,
    ...dispositionFor(probe, query),
    envelopeId: envelope.envelopeId,
    envelopeVersion: version,
    externalActionPerformed: false,
    registeredPath: probe.registeredPath ?? null,
    invocationId: probe.executionObserved ? probe.invocationId ?? null : null,
    executionObserved: probe.executionObserved === true,
  }));
  const count = (kind: ParticipantKind) => receipts.filter((receipt) => receipt.kind === kind);
  const covered = (receipt: ParticipationReceipt) => ['CONTRIBUTE', 'PRELOAD', 'REFERENCE', 'MONITOR'].includes(receipt.disposition);
  const available = (receipt: ParticipationReceipt) => receipt.disposition !== 'BLOCK';
  const ratio = (rows: ParticipationReceipt[], predicate: (receipt: ParticipationReceipt) => boolean) => `${rows.filter(predicate).length}/${rows.length}`;
  const all = receipts;
  return {
    envelope, receipts,
    coverage: { engines: ratio(count('engine'), covered), connectors: ratio(count('connector'), covered), projects: ratio(count('project'), covered), total: ratio(all, covered) },
    availability: { engines: ratio(count('engine'), available), connectors: ratio(count('connector'), available), projects: ratio(count('project'), available), total: ratio(all, available) },
    contributors: receipts.filter((receipt) => receipt.disposition === 'CONTRIBUTE' && receipt.executionObserved).map((receipt) => receipt.participantId),
    blockedBy: receipts.filter((receipt) => receipt.disposition === 'BLOCK').map((receipt) => receipt.participantId),
    staleResultsRejected: true, heavyWorkStarted: receipts.some((receipt) => receipt.kind === 'engine' && receipt.executionObserved),
    disclosure: 'All registered participants acknowledged a compact intent envelope. Engine contribution requires a matching registered-path invocation receipt; relevance alone never counts as execution. No external action is claimed by this record.',
  };
}

export function buildRuntimeUniversalParticipation(input: { tenantId: string; userId: string; query: string; traceId: string; engineInvocations?: EngineInvocationReceipt[] }): UniversalParticipationRecord {
  const connectorRuntime = new ConnectorOrchestrationRuntime();
  const inventory = new Map<string, { id: string; available: boolean; terms: string }>();
  for (const service of listServiceConnectionParticipationInventory()) inventory.set(service.id, service);
  for (const adapter of connectorRuntime.listAdapters(input.tenantId)) {
    inventory.set(adapter.adapterId, { id: adapter.adapterId, available: adapter.configured && adapter.tokenRefreshReady, terms: `${adapter.adapterId}|${String((adapter as { label?: unknown }).label ?? '')}` });
  }
  const connectors = [...inventory.values()];
  const projects = listProjectTwins(input.tenantId, input.userId).map((project) => ({ id: project.twinId, referenceText: compact(`${project.displayName ?? ''} ${project.domain ?? ''} ${project.sourceId ?? ''}`) }));
  return coordinateUniversalParticipation({ ...input, connectors, projects, engineInvocations: input.engineInvocations });
}

export function acceptParticipationReceipt(record: UniversalParticipationRecord, receipt: ParticipationReceipt): boolean {
  return receipt.envelopeId === record.envelope.envelopeId && receipt.envelopeVersion === record.envelope.version;
}
