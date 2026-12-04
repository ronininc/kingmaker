import { createHash } from 'node:crypto';
import type {
  ArtifactReference, CodeGenBuildBundle, SandboxPolicy, TitanEngineSelection, TitanStackMember, TitanStackRun,
} from '../../../contracts/solomon-runtime-architecture.js';

export interface TitanStackAdapterStatus {
  member: TitanStackMember;
  available: boolean;
  runtimeId?: string;
  capabilities: string[];
  reason: string;
}

export interface TitanStackMemberResult {
  member: TitanStackMember;
  status: 'PRODUCED' | 'FAILED' | 'UNAVAILABLE' | 'SKIPPED';
  artifacts: ArtifactReference[];
  observations: string[];
  suggestions: string[];
  reason?: string;
}

export interface TitanStackAdapter {
  status(): TitanStackAdapterStatus;
  execute(input: { stackRun: TitanStackRun; bundle: CodeGenBuildBundle; upstream: TitanStackMemberResult[] }): Promise<TitanStackMemberResult>;
}

export interface TitanStackExecution {
  stackRun: TitanStackRun;
  memberResults: TitanStackMemberResult[];
  producedArtifacts: ArtifactReference[];
  observations: string[];
  suggestions: string[];
  readyForSandboxTesting: boolean;
  /** Always false here. Only the verification runtime may promote evidence to verified. */
  verified: false;
}

function digest(value: unknown): string { return createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 20); }

const PURPOSE_MEMBER: Array<{ match: RegExp; member: TitanStackMember }> = [
  { match: /interactive|game|physics|twin|simulation|telemetry|godot/, member: 'GODOT' },
  { match: /openaleph|investigative|entity.graph|cross.reference|document.intelligence|osint/, member: 'OPENALEPH' },
  { match: /model|geometry|animation|render|material|blender|fabrication/, member: 'BLENDER' },
];

function requiredMembers(bundle: CodeGenBuildBundle): TitanStackMember[] {
  const values = bundle.targetCapabilityIds.join(' ');
  const members = new Set<TitanStackMember>(['TITAN']);
  for (const mapping of PURPOSE_MEMBER) if (mapping.match.test(values)) members.add(mapping.member);
  if (bundle.sceneArtifacts.some((artifact) => /\.tscn$|\.godot$/i.test(artifact.uri))) members.add('GODOT');
  if (bundle.engineScriptArtifacts.some((artifact) => /blender|\.blend$/i.test(artifact.uri))) members.add('BLENDER');
  return [...members];
}

export function planTitanStackRun(input: {
  runId: string;
  bundle: CodeGenBuildBundle;
  adapters: TitanStackAdapter[];
  sandboxPolicy?: SandboxPolicy;
  testPlanIds?: string[];
}): TitanStackRun {
  if (input.bundle.runId !== input.runId) throw new Error('TITAN_PLAN_BUNDLE_RUN_MISMATCH');
  const status = new Map(input.adapters.map((adapter) => [adapter.status().member, adapter.status()]));
  const selectedEngines: TitanEngineSelection[] = requiredMembers(input.bundle).map((member) => {
    const adapter = status.get(member);
    if (!adapter) throw new Error(`TITAN_ADAPTER_NOT_REGISTERED:${member}`);
    return { member, capabilityIds: [...input.bundle.targetCapabilityIds], required: true };
  });
  return {
    titanRunId: `titan-${digest([input.runId, input.bundle.bundleId, selectedEngines.map((engine) => engine.member)])}`,
    runId: input.runId, buildBundleId: input.bundle.bundleId, selectedEngines,
    sharedArtifactIds: [
      ...input.bundle.sourceArtifacts, ...input.bundle.sceneArtifacts, ...input.bundle.engineScriptArtifacts,
      ...input.bundle.configurationArtifacts, ...input.bundle.testHarnessArtifacts, ...input.bundle.securityHarnessArtifacts,
    ].map((artifact) => artifact.artifactId),
    sandboxPolicy: input.sandboxPolicy ?? { profile: 'CODE_EXECUTION', networkMode: 'DENY', allowedTargets: [], maxRuntimeMs: 120_000, maxMemoryMb: 4096, writableRoots: [], retainArtifacts: true },
    testPlanIds: input.testPlanIds ?? ['functional', 'artifact-integrity', 'truth-boundary'],
  };
}

export async function executeTitanStack(
  stackRun: TitanStackRun,
  bundle: CodeGenBuildBundle,
  adapters: TitanStackAdapter[],
): Promise<TitanStackExecution> {
  if (stackRun.buildBundleId !== bundle.bundleId || stackRun.runId !== bundle.runId) throw new Error('TITAN_EXECUTION_BUNDLE_MISMATCH');
  const byMember = new Map(adapters.map((adapter) => [adapter.status().member, adapter]));
  const memberResults: TitanStackMemberResult[] = [];
  // Titan coordinates first; specialized members then consume its shared plan.
  const ordered = [...stackRun.selectedEngines].sort((left, right) => Number(right.member === 'TITAN') - Number(left.member === 'TITAN'));
  for (const selection of ordered) {
    const adapter = byMember.get(selection.member);
    if (!adapter) throw new Error(`TITAN_ADAPTER_NOT_REGISTERED:${selection.member}`);
    const status = adapter.status();
    if (!status.available) {
      memberResults.push({ member: selection.member, status: 'UNAVAILABLE', artifacts: [], observations: [], suggestions: [], reason: status.reason });
      continue;
    }
    try {
      memberResults.push(await adapter.execute({ stackRun, bundle, upstream: [...memberResults] }));
    } catch (error) {
      memberResults.push({ member: selection.member, status: 'FAILED', artifacts: [], observations: [], suggestions: [], reason: error instanceof Error ? error.message : 'adapter threw' });
    }
  }
  const requiredFailures = stackRun.selectedEngines.filter((selection) => selection.required).some((selection) => memberResults.find((result) => result.member === selection.member)?.status !== 'PRODUCED');
  return {
    stackRun, memberResults,
    producedArtifacts: memberResults.flatMap((result) => result.artifacts),
    observations: memberResults.flatMap((result) => result.observations),
    suggestions: memberResults.flatMap((result) => result.suggestions),
    readyForSandboxTesting: !requiredFailures,
    verified: false,
  };
}

export function unavailableTitanAdapter(member: TitanStackMember, reason: string): TitanStackAdapter {
  return {
    status: () => ({ member, available: false, capabilities: [], reason }),
    execute: async () => ({ member, status: 'UNAVAILABLE', artifacts: [], observations: [], suggestions: [], reason }),
  };
}
