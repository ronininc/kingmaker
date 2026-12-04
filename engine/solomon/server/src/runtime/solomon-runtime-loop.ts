import type { CodeGenBuildBundle, SolomonRunSnapshot, UserPathSelection } from '../../../contracts/solomon-runtime-architecture.js';
import { SolomonResponseRuntime } from './solomon-response-runtime.js';
import { assembleTruthEnvelope, type ContextObservation } from './truth-envelope-assembler.js';
import { planSolomonPaths, customizePathSelection, type AvailableCapability } from './solomon-path-planner.js';
import { executeTitanStack, planTitanStackRun, type TitanStackAdapter } from './titan-stack-coordinator.js';
import { executeGovernedSandbox, verifySandboxArtifacts, type ArtifactTestResult, type SandboxExecutor } from './solomon-sandbox-verification.js';
import { assembleUnifiedContext } from './unified-context-assembly.js';

export interface BeginSolomonLoopInput {
  runId?: string;
  conversationId: string;
  tenantId: string;
  userId: string;
  objective: string;
  inputMode: 'VOICE' | 'TEXT' | 'CAMERA' | 'UPLOAD' | 'TELEMETRY' | 'CONNECTOR';
  observations: ContextObservation[];
  assumptions?: Array<{ statement: string; confirmed?: boolean }>;
  unknowns?: Array<{ question: string; blocking?: boolean }>;
  requiredVerification: string[];
  capabilities: AvailableCapability[];
}

export interface ExecuteSolomonLoopDependencies {
  generateBundle: (snapshot: SolomonRunSnapshot, selection: UserPathSelection) => Promise<CodeGenBuildBundle>;
  reviseBundle?: (snapshot: SolomonRunSnapshot, bundle: CodeGenBuildBundle, feedback: string[], pass: number) => Promise<CodeGenBuildBundle>;
  maxBuildPasses?: number;
  titanAdapters: TitanStackAdapter[];
  sandboxExecutor: SandboxExecutor;
  tests: (snapshot: SolomonRunSnapshot) => Promise<ArtifactTestResult[]>;
}

export class SolomonRuntimeLoop {
  constructor(private readonly response: SolomonResponseRuntime = new SolomonResponseRuntime()) {}

  begin(input: BeginSolomonLoopInput): SolomonRunSnapshot {
    let snapshot = this.response.create({ runId: input.runId, conversationId: input.conversationId, tenantId: input.tenantId, userId: input.userId, objective: input.objective, inputMode: input.inputMode, uploads: [], referencedEntityIds: [], requestedChanges: [] });
    snapshot = this.response.transition(snapshot.request.runId, 'GROUNDING', 'solomon-response-runtime', 'grounding.started', 'Assembling knowledge, uploads, internet research, prior evidence, and runtime state.');
    const truth = assembleTruthEnvelope({ runId: snapshot.request.runId, observations: input.observations, assumptions: input.assumptions, unknowns: input.unknowns, requiredVerification: input.requiredVerification });
    snapshot = this.response.setTruthEnvelope(snapshot.request.runId, truth);
    if (truth.unknowns.some((unknown) => unknown.blocking)) return this.response.transition(snapshot.request.runId, 'BLOCKED', 'truth-envelope', 'grounding.blocked', 'A blocking unknown requires user input before paths can be proposed.');
    snapshot = this.response.transition(snapshot.request.runId, 'PROPOSING_PATHS', 'path-planner', 'planning.started', 'Building grounded capability combinations.');
    snapshot = this.response.setProposals(snapshot.request.runId, planSolomonPaths({ runId: snapshot.request.runId, objective: input.objective, truth, capabilities: input.capabilities }));
    return this.response.transition(snapshot.request.runId, 'AWAITING_USER_CHOICE', 'user-choice', 'choice.requested', 'Grounded paths are ready for selection and customization.');
  }

  async beginGrounded(input: BeginSolomonLoopInput & { requestInternet?: boolean; internetResearch?: (query: string) => Promise<Array<{ sourceId: string; statement: string; claimKey?: string; confidence?: number }>> }): Promise<SolomonRunSnapshot> {
    const context = await assembleUnifiedContext({ tenantId: input.tenantId, query: input.objective, supplied: input.observations, requestInternet: input.requestInternet, internetResearch: input.internetResearch });
    return this.begin({ ...input, observations: context.observations, unknowns: [...(input.unknowns ?? []), ...context.unknowns] });
  }

  async chooseAndExecute(input: {
    runId: string;
    proposalId: string;
    selectedCapabilityIds?: string[];
    rejectedCapabilityIds?: string[];
    parameterOverrides?: Record<string, unknown>;
    customInstructions?: string[];
    approved?: boolean;
  }, dependencies: ExecuteSolomonLoopDependencies): Promise<SolomonRunSnapshot> {
    let snapshot = this.selectPath(input);
    if (snapshot.phase === 'AWAITING_USER_CHOICE') return snapshot;
    return this.executeSelected(input.runId, dependencies);
  }

  selectPath(input: {
    runId: string;
    proposalId: string;
    selectedCapabilityIds?: string[];
    rejectedCapabilityIds?: string[];
    parameterOverrides?: Record<string, unknown>;
    customInstructions?: string[];
    approved?: boolean;
  }): SolomonRunSnapshot {
    let snapshot = this.response.get(input.runId);
    if (snapshot.phase !== 'AWAITING_USER_CHOICE') throw new Error(`RUN_NOT_AWAITING_CHOICE:${snapshot.phase}`);
    const proposal = snapshot.proposals.find((entry) => entry.proposalId === input.proposalId);
    if (!proposal) throw new Error(`PROPOSAL_NOT_FOUND:${input.proposalId}`);
    let selection = customizePathSelection({ runId: input.runId, proposal, selectedCapabilityIds: input.selectedCapabilityIds, rejectedCapabilityIds: input.rejectedCapabilityIds, parameterOverrides: input.parameterOverrides, customInstructions: input.customInstructions });
    if (input.approved === true) selection = { ...selection, approvalState: 'APPROVED' };
    snapshot = this.response.setSelection(input.runId, selection);
    snapshot = this.response.transition(input.runId, 'GOVERNING', 'governance', 'governance.started', 'Checking the selected path, authority, and side effects.');
    if (selection.approvalState === 'PENDING') return this.response.transition(input.runId, 'AWAITING_USER_CHOICE', 'governance', 'approval.required', 'The selected path requires explicit approval.');
    return snapshot;
  }

  async executeSelected(runId: string, dependencies: ExecuteSolomonLoopDependencies): Promise<SolomonRunSnapshot> {
    let snapshot = this.response.get(runId);
    if (snapshot.phase !== 'GOVERNING') throw new Error(`RUN_NOT_GOVERNED:${snapshot.phase}`);
    const selection = snapshot.selection;
    if (!selection || !['APPROVED', 'NOT_REQUIRED'].includes(selection.approvalState)) throw new Error('APPROVED_SELECTION_REQUIRED');
    snapshot = this.response.transition(runId, 'GENERATING', 'codegen', 'generation.started', 'CodeGen is building the selected implementation and test harnesses.');
    let bundle = await dependencies.generateBundle(snapshot, selection);
    snapshot = this.response.setBuildBundle(runId, bundle);
    const maxPasses = Math.max(1, Math.min(dependencies.maxBuildPasses ?? 3, 5));
    for (let pass = 1; pass <= maxPasses; pass += 1) {
      snapshot = this.response.transition(runId, 'TITAN_EXECUTING', 'titan-stack', 'stack.started', `Titan is coordinating build pass ${pass}.`);
      const titanRun = planTitanStackRun({ runId, bundle, adapters: dependencies.titanAdapters, testPlanIds: snapshot.truthEnvelope?.requiredVerification });
      snapshot = this.response.setTitanRun(runId, titanRun);
      const titan = await executeTitanStack(titanRun, bundle, dependencies.titanAdapters);
      if (!titan.readyForSandboxTesting) {
        const feedback = titan.memberResults.filter((result) => result.status !== 'PRODUCED').map((result) => `${result.member}: ${result.reason}`);
        if (dependencies.reviseBundle && pass < maxPasses) {
          snapshot = this.response.transition(runId, 'GENERATING', 'codegen', 'generation.revision', `CodeGen is revising pass ${pass} from Titan feedback.`);
          bundle = await dependencies.reviseBundle(snapshot, bundle, [...feedback, ...titan.suggestions], pass);
          snapshot = this.response.setBuildBundle(runId, bundle);
          continue;
        }
        return this.response.transition(runId, 'FAILED', 'titan-stack', 'stack.failed', feedback.join('; '));
      }
      snapshot = this.response.transition(runId, 'TESTING', 'sandbox', 'testing.started', `Running build pass ${pass} inside the governed sandbox.`);
      const sandbox = await executeGovernedSandbox({ runId, policy: titanRun.sandboxPolicy, commandId: titanRun.titanRunId, inputArtifacts: titan.producedArtifacts, requestedNetworkTargets: [], requestedWritableRoots: [] }, dependencies.sandboxExecutor);
      snapshot = this.response.transition(runId, 'VERIFYING', 'verification', 'verification.started', `Checking build pass ${pass} with artifact-specific evidence.`);
      const tests = await dependencies.tests(snapshot);
      const verification = verifySandboxArtifacts({ runId, artifacts: sandbox.outputArtifacts.length ? sandbox.outputArtifacts : titan.producedArtifacts, producedBy: 'TITAN_STACK', sandboxReceipt: sandbox, tests });
      if (verification.verified) {
        snapshot = this.response.addArtifacts(runId, verification.artifacts);
        snapshot = this.response.transition(runId, 'PRESENTING', 'solomon-response-runtime', 'result.presented', 'Presenting verified evidence and manipulatable results.');
        return this.response.transition(runId, 'AWAITING_REVISION', 'solomon-response-runtime', 'revision.awaited', 'The verified result is ready for voice manipulation or completion.');
      }
      if (dependencies.reviseBundle && pass < maxPasses) {
        snapshot = this.response.transition(runId, 'GENERATING', 'codegen', 'generation.revision', `CodeGen is revising pass ${pass} from sandbox and verification evidence.`);
        bundle = await dependencies.reviseBundle(snapshot, bundle, [...verification.failureReasons, ...titan.suggestions], pass);
        snapshot = this.response.setBuildBundle(runId, bundle);
        continue;
      }
      snapshot = this.response.addArtifacts(runId, verification.artifacts);
      return this.response.transition(runId, 'FAILED', 'verification', 'verification.failed', verification.failureReasons.join('; '));
    }
    return this.response.transition(runId, 'FAILED', 'codegen', 'generation.exhausted', 'Universal build loop exhausted its governed revision limit.');
  }

  requestRevision(runId: string, requestedChanges: string[], capabilities: AvailableCapability[]): SolomonRunSnapshot {
    if (!requestedChanges.map((value) => value.trim()).filter(Boolean).length) throw new Error('REQUESTED_CHANGES_REQUIRED');
    let snapshot = this.response.beginRevision(runId, requestedChanges);
    if (!snapshot.truthEnvelope) throw new Error('TRUTH_ENVELOPE_REQUIRED_BEFORE_REVISION');
    snapshot = this.response.setProposals(runId, planSolomonPaths({
      runId,
      objective: `${snapshot.request.objective}\nRequested changes: ${requestedChanges.join('; ')}`,
      truth: snapshot.truthEnvelope,
      capabilities,
    }));
    return this.response.transition(runId, 'AWAITING_USER_CHOICE', 'user-choice', 'choice.requested', 'Revised grounded paths are ready for selection and customization.');
  }

  complete(runId: string): SolomonRunSnapshot {
    return this.response.transition(runId, 'COMPLETE', 'user-choice', 'run.completed', 'The user accepted the verified result.');
  }

  get(runId: string): SolomonRunSnapshot { return this.response.get(runId); }
}
