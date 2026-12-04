import { createHash } from 'node:crypto';
import type { ArtifactReference, SandboxPolicy, SolomonArtifact } from '../../../contracts/solomon-runtime-architecture.js';

export interface SandboxExecutionRequest {
  runId: string;
  policy: SandboxPolicy;
  commandId: string;
  inputArtifacts: ArtifactReference[];
  requestedNetworkTargets: string[];
  requestedWritableRoots: string[];
}

export interface SandboxExecutionReceipt {
  receiptId: string;
  runId: string;
  commandId: string;
  profile: SandboxPolicy['profile'];
  status: 'PASSED' | 'FAILED' | 'BLOCKED' | 'TIMED_OUT';
  outputArtifacts: ArtifactReference[];
  observations: string[];
  elapsedMs: number;
  reason?: string;
}

export interface ArtifactTestResult {
  testId: string;
  kind: 'FUNCTIONAL' | 'VISUAL' | 'SECURITY' | 'SIMULATION' | 'ARTIFACT_INTEGRITY' | 'TRUTH_BOUNDARY';
  required: boolean;
  passed: boolean;
  evidenceIds: string[];
  detail: string;
}

export type SandboxExecutor = (request: SandboxExecutionRequest) => Promise<Omit<SandboxExecutionReceipt, 'receiptId' | 'runId' | 'commandId' | 'profile'>>;

function hash(value: unknown): string { return createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 20); }

function validatePolicy(request: SandboxExecutionRequest): string[] {
  const violations: string[] = [];
  if (request.policy.maxRuntimeMs <= 0 || request.policy.maxMemoryMb <= 0) violations.push('INVALID_RESOURCE_LIMIT');
  if (request.policy.networkMode === 'DENY' && request.requestedNetworkTargets.length) violations.push('NETWORK_DENIED');
  if (request.policy.networkMode === 'ALLOWLIST') for (const target of request.requestedNetworkTargets) if (!request.policy.allowedTargets.includes(target)) violations.push(`NETWORK_TARGET_NOT_ALLOWED:${target}`);
  for (const root of request.requestedWritableRoots) if (!request.policy.writableRoots.includes(root)) violations.push(`WRITE_ROOT_NOT_ALLOWED:${root}`);
  return violations;
}

export async function executeGovernedSandbox(request: SandboxExecutionRequest, executor: SandboxExecutor): Promise<SandboxExecutionReceipt> {
  const receiptId = `sandbox-${hash([request.runId, request.commandId, request.policy, request.inputArtifacts.map((artifact) => artifact.artifactId)])}`;
  const violations = validatePolicy(request);
  if (violations.length) return { receiptId, runId: request.runId, commandId: request.commandId, profile: request.policy.profile, status: 'BLOCKED', outputArtifacts: [], observations: [], elapsedMs: 0, reason: violations.join(';') };
  const started = Date.now();
  try {
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const result = await Promise.race([
      executor(request),
      new Promise<never>((_, reject) => { timeout = setTimeout(() => reject(new Error('SANDBOX_TIMED_OUT')), request.policy.maxRuntimeMs); }),
    ]).finally(() => { if (timeout) clearTimeout(timeout); });
    return { ...result, receiptId, runId: request.runId, commandId: request.commandId, profile: request.policy.profile, elapsedMs: Math.max(result.elapsedMs, Date.now() - started) };
  } catch (error) {
    const reason = error instanceof Error ? error.message : 'sandbox executor threw';
    return { receiptId, runId: request.runId, commandId: request.commandId, profile: request.policy.profile, status: reason === 'SANDBOX_TIMED_OUT' ? 'TIMED_OUT' : 'FAILED', outputArtifacts: [], observations: [], elapsedMs: Date.now() - started, reason };
  }
}

export function verifySandboxArtifacts(input: {
  runId: string;
  artifacts: ArtifactReference[];
  producedBy: string;
  sandboxReceipt: SandboxExecutionReceipt;
  tests: ArtifactTestResult[];
}): { verified: boolean; artifacts: SolomonArtifact[]; failureReasons: string[] } {
  if (input.sandboxReceipt.runId !== input.runId) throw new Error('VERIFICATION_SANDBOX_RUN_MISMATCH');
  const failed = input.tests.filter((test) => test.required && !test.passed);
  const missingEvidence = input.tests.filter((test) => test.required && test.passed && test.evidenceIds.length === 0);
  const verified = input.sandboxReceipt.status === 'PASSED' && failed.length === 0 && missingEvidence.length === 0 && input.tests.some((test) => test.required);
  const evidenceIds = [...new Set([input.sandboxReceipt.receiptId, ...input.tests.flatMap((test) => test.evidenceIds)])];
  return {
    verified,
    artifacts: input.artifacts.map((artifact) => ({ ...artifact, runId: input.runId, producedBy: input.producedBy, derivedFromArtifactIds: [], truthState: verified ? 'VERIFIED' : input.sandboxReceipt.status === 'PASSED' ? 'TESTED' : 'FAILED', manipulatable: artifact.kind === 'SCENE' || artifact.kind === 'DIGITAL_TWIN' || artifact.kind === 'SIMULATION', evidenceIds })),
    failureReasons: [
      ...(input.sandboxReceipt.status === 'PASSED' ? [] : [input.sandboxReceipt.reason ?? `sandbox ${input.sandboxReceipt.status}`]),
      ...failed.map((test) => `${test.testId}:${test.detail}`),
      ...missingEvidence.map((test) => `${test.testId}:passed without evidence`),
      ...(!input.tests.some((test) => test.required) ? ['NO_REQUIRED_TESTS'] : []),
    ],
  };
}
