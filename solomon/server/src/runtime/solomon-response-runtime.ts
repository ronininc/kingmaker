import { randomUUID } from 'node:crypto';
import {
  type CodeGenBuildBundle,
  type SolomonArtifact,
  type SolomonPathProposal,
  type SolomonRequest,
  type SolomonRunPhase,
  type SolomonRunSnapshot,
  type SolomonRuntimeEvent,
  type TitanStackRun,
  type TruthEnvelope,
  type UserPathSelection,
} from '../../../contracts/solomon-runtime-architecture.js';

const SOLOMON_RUNTIME_ARCHITECTURE_VERSION = 'solomon-runtime-architecture-v1' as const;

export interface SolomonRunStore {
  read(runId: string): SolomonRunSnapshot | null;
  write(snapshot: SolomonRunSnapshot): void;
  list(): SolomonRunSnapshot[];
}

export class MemorySolomonRunStore implements SolomonRunStore {
  readonly #runs = new Map<string, SolomonRunSnapshot>();
  read(runId: string): SolomonRunSnapshot | null { return this.#runs.get(runId) ?? null; }
  write(snapshot: SolomonRunSnapshot): void { this.#runs.set(snapshot.request.runId, structuredClone(snapshot)); }
  list(): SolomonRunSnapshot[] { return [...this.#runs.values()].map((entry) => structuredClone(entry)); }
}

const TRANSITIONS: Record<SolomonRunPhase, readonly SolomonRunPhase[]> = {
  UNDERSTANDING: ['GROUNDING', 'BLOCKED', 'FAILED', 'INTERRUPTED'],
  GROUNDING: ['PROPOSING_PATHS', 'BLOCKED', 'FAILED', 'INTERRUPTED'],
  PROPOSING_PATHS: ['AWAITING_USER_CHOICE', 'BLOCKED', 'FAILED', 'INTERRUPTED'],
  AWAITING_USER_CHOICE: ['GOVERNING', 'PROPOSING_PATHS', 'INTERRUPTED', 'BLOCKED'],
  GOVERNING: ['GENERATING', 'AWAITING_USER_CHOICE', 'BLOCKED', 'FAILED', 'INTERRUPTED'],
  GENERATING: ['TITAN_EXECUTING', 'BLOCKED', 'FAILED', 'INTERRUPTED'],
  TITAN_EXECUTING: ['TESTING', 'GENERATING', 'BLOCKED', 'FAILED', 'INTERRUPTED'],
  TESTING: ['VERIFYING', 'GENERATING', 'BLOCKED', 'FAILED', 'INTERRUPTED'],
  VERIFYING: ['PRESENTING', 'GENERATING', 'BLOCKED', 'FAILED', 'INTERRUPTED'],
  PRESENTING: ['AWAITING_REVISION', 'COMPLETE', 'FAILED', 'INTERRUPTED'],
  AWAITING_REVISION: ['PROPOSING_PATHS', 'GENERATING', 'COMPLETE', 'INTERRUPTED'],
  COMPLETE: ['PROPOSING_PATHS'],
  BLOCKED: ['GROUNDING', 'PROPOSING_PATHS', 'GOVERNING', 'GENERATING', 'INTERRUPTED'],
  FAILED: ['GROUNDING', 'PROPOSING_PATHS', 'GENERATING', 'INTERRUPTED'],
  INTERRUPTED: ['GROUNDING', 'PROPOSING_PATHS', 'GENERATING', 'AWAITING_REVISION'],
};

function nowIso(clock: () => Date): string { return clock().toISOString(); }

export class SolomonResponseRuntime {
  constructor(
    private readonly store: SolomonRunStore = new MemorySolomonRunStore(),
    private readonly clock: () => Date = () => new Date(),
    private readonly id: () => string = () => randomUUID(),
  ) {}

  create(request: Omit<SolomonRequest, 'runId' | 'createdAt'> & { runId?: string; createdAt?: string }): SolomonRunSnapshot {
    const runId = request.runId?.trim() || `solomon-${this.id()}`;
    if (this.store.read(runId)) throw new Error(`RUN_ALREADY_EXISTS:${runId}`);
    const createdAt = request.createdAt ?? nowIso(this.clock);
    const normalized: SolomonRequest = { ...request, runId, createdAt };
    if (!normalized.objective.trim()) throw new Error('OBJECTIVE_REQUIRED');
    const snapshot: SolomonRunSnapshot = {
      architectureVersion: SOLOMON_RUNTIME_ARCHITECTURE_VERSION,
      request: normalized,
      phase: 'UNDERSTANDING',
      proposals: [], artifacts: [], events: [], revision: 0, updatedAt: createdAt,
    };
    this.appendEvent(snapshot, 'response-runtime', 'run.created', 'Solomon accepted the objective for understanding.');
    this.store.write(snapshot);
    return structuredClone(snapshot);
  }

  get(runId: string): SolomonRunSnapshot {
    const snapshot = this.store.read(runId);
    if (!snapshot) throw new Error(`RUN_NOT_FOUND:${runId}`);
    return structuredClone(snapshot);
  }

  transition(runId: string, next: SolomonRunPhase, actor: string, action: string, summary: string): SolomonRunSnapshot {
    const snapshot = this.get(runId);
    if (!TRANSITIONS[snapshot.phase].includes(next)) throw new Error(`INVALID_RUN_TRANSITION:${snapshot.phase}->${next}`);
    this.requireBoundaryState(snapshot, next);
    snapshot.phase = next;
    snapshot.revision += 1;
    snapshot.updatedAt = nowIso(this.clock);
    this.appendEvent(snapshot, actor, action, summary);
    this.store.write(snapshot);
    return structuredClone(snapshot);
  }

  setTruthEnvelope(runId: string, envelope: TruthEnvelope): SolomonRunSnapshot {
    const snapshot = this.get(runId);
    if (envelope.runId !== runId) throw new Error('TRUTH_ENVELOPE_RUN_MISMATCH');
    if (envelope.confidence < 0 || envelope.confidence > 1) throw new Error('INVALID_TRUTH_CONFIDENCE');
    snapshot.truthEnvelope = structuredClone(envelope);
    return this.mutate(snapshot, 'truth-envelope', 'truth.attached', `Truth envelope revision ${envelope.revision} attached.`);
  }

  setProposals(runId: string, proposals: SolomonPathProposal[]): SolomonRunSnapshot {
    const snapshot = this.get(runId);
    if (!snapshot.truthEnvelope) throw new Error('TRUTH_ENVELOPE_REQUIRED_BEFORE_PROPOSALS');
    if (!proposals.length || proposals.some((proposal) => proposal.runId !== runId)) throw new Error('INVALID_PATH_PROPOSALS');
    if (proposals.filter((proposal) => proposal.recommended).length !== 1) throw new Error('EXACTLY_ONE_RECOMMENDED_PATH_REQUIRED');
    snapshot.proposals = structuredClone(proposals);
    snapshot.selection = undefined;
    return this.mutate(snapshot, 'path-planner', 'paths.proposed', `${proposals.length} grounded path option(s) attached.`);
  }

  setSelection(runId: string, selection: UserPathSelection): SolomonRunSnapshot {
    const snapshot = this.get(runId);
    if (selection.runId !== runId || !snapshot.proposals.some((proposal) => proposal.proposalId === selection.proposalId)) throw new Error('SELECTION_PROPOSAL_MISMATCH');
    snapshot.selection = structuredClone(selection);
    return this.mutate(snapshot, 'user-choice', 'path.selected', `User selected path ${selection.proposalId} revision ${selection.revision}.`);
  }

  setBuildBundle(runId: string, bundle: CodeGenBuildBundle): SolomonRunSnapshot {
    const snapshot = this.get(runId);
    if (!snapshot.selection) throw new Error('USER_SELECTION_REQUIRED_BEFORE_CODEGEN');
    if (bundle.runId !== runId) throw new Error('BUILD_BUNDLE_RUN_MISMATCH');
    snapshot.buildBundle = structuredClone(bundle);
    return this.mutate(snapshot, 'codegen', 'bundle.generated', `Universal CodeGen bundle ${bundle.bundleId} attached.`);
  }

  setTitanRun(runId: string, titanRun: TitanStackRun): SolomonRunSnapshot {
    const snapshot = this.get(runId);
    if (!snapshot.buildBundle) throw new Error('BUILD_BUNDLE_REQUIRED_BEFORE_TITAN');
    if (titanRun.runId !== runId || titanRun.buildBundleId !== snapshot.buildBundle.bundleId) throw new Error('TITAN_BUILD_BUNDLE_MISMATCH');
    if (!titanRun.selectedEngines.some((engine) => engine.member === 'TITAN')) throw new Error('TITAN_COORDINATOR_REQUIRED');
    snapshot.titanRun = structuredClone(titanRun);
    return this.mutate(snapshot, 'titan-stack', 'stack.planned', `Titan stack run ${titanRun.titanRunId} attached.`);
  }

  addArtifacts(runId: string, artifacts: SolomonArtifact[]): SolomonRunSnapshot {
    const snapshot = this.get(runId);
    if (artifacts.some((artifact) => artifact.runId !== runId)) throw new Error('ARTIFACT_RUN_MISMATCH');
    const byId = new Map(snapshot.artifacts.map((artifact) => [artifact.artifactId, artifact]));
    for (const artifact of artifacts) byId.set(artifact.artifactId, structuredClone(artifact));
    snapshot.artifacts = [...byId.values()];
    return this.mutate(snapshot, 'artifact-runtime', 'artifacts.updated', `${artifacts.length} artifact receipt(s) attached.`);
  }

  beginRevision(runId: string, requestedChanges: string[]): SolomonRunSnapshot {
    const snapshot = this.get(runId);
    if (snapshot.phase !== 'AWAITING_REVISION' && snapshot.phase !== 'COMPLETE') throw new Error(`RUN_NOT_REVISION_READY:${snapshot.phase}`);
    const changes = requestedChanges.map((value) => value.trim()).filter(Boolean);
    if (!changes.length) throw new Error('REQUESTED_CHANGES_REQUIRED');
    snapshot.request.requestedChanges = [...snapshot.request.requestedChanges, ...changes];
    snapshot.selection = undefined;
    snapshot.buildBundle = undefined;
    snapshot.titanRun = undefined;
    snapshot.proposals = [];
    this.mutate(snapshot, 'user-choice', 'revision.requested', changes.join('; '));
    return this.transition(runId, 'PROPOSING_PATHS', 'solomon-response-runtime', 'revision.replanning', 'Replanning from the retained truth envelope and verified result evidence.');
  }

  private requireBoundaryState(snapshot: SolomonRunSnapshot, next: SolomonRunPhase): void {
    if (next === 'PROPOSING_PATHS' && !snapshot.truthEnvelope) throw new Error('TRUTH_ENVELOPE_REQUIRED_BEFORE_PATH_PLANNING');
    if (next === 'GOVERNING' && !snapshot.selection) throw new Error('USER_SELECTION_REQUIRED_BEFORE_GOVERNANCE');
    if (next === 'TITAN_EXECUTING' && !snapshot.buildBundle) throw new Error('BUILD_BUNDLE_REQUIRED_BEFORE_TITAN');
    if (next === 'TESTING' && !snapshot.titanRun) throw new Error('TITAN_RUN_REQUIRED_BEFORE_TESTING');
    if (next === 'PRESENTING' && !snapshot.artifacts.some((artifact) => artifact.truthState === 'VERIFIED')) throw new Error('VERIFIED_ARTIFACT_REQUIRED_BEFORE_PRESENTING');
  }

  private mutate(snapshot: SolomonRunSnapshot, actor: string, action: string, summary: string): SolomonRunSnapshot {
    snapshot.revision += 1;
    snapshot.updatedAt = nowIso(this.clock);
    this.appendEvent(snapshot, actor, action, summary);
    this.store.write(snapshot);
    return structuredClone(snapshot);
  }

  private appendEvent(snapshot: SolomonRunSnapshot, actor: string, action: string, summary: string): void {
    const event: SolomonRuntimeEvent = {
      eventId: `event-${this.id()}`, runId: snapshot.request.runId, phase: snapshot.phase, actor, action,
      inputArtifactIds: [], outputArtifactIds: [], evidenceIds: [], summary, timestamp: nowIso(this.clock),
    };
    snapshot.events.push(event);
  }
}

export function allowedSolomonRunTransitions(phase: SolomonRunPhase): readonly SolomonRunPhase[] {
  return [...TRANSITIONS[phase]];
}
