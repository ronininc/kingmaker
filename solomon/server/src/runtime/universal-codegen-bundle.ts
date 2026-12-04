import { createHash } from 'node:crypto';
import { join } from 'node:path';
import type { CodegenExecutionResult } from '../../../contracts/types.js';
import type { ArtifactReference, CodeGenBuildBundle, UserPathSelection } from '../../../contracts/solomon-runtime-architecture.js';
import { runGovernedCodeGeneration } from './codegen-core.js';

export interface UniversalCodeGenInput {
  runId: string;
  tenantId: string;
  userId: string;
  objective: string;
  selection: UserPathSelection;
  truthConstraints: string[];
}

function artifactId(bundleId: string, path: string): string {
  return `artifact-${createHash('sha256').update(`${bundleId}\0${path}`).digest('hex').slice(0, 20)}`;
}

function reference(bundleId: string, root: string, path: string, kind: ArtifactReference['kind']): ArtifactReference {
  return { artifactId: artifactId(bundleId, path), kind, uri: join(root, path) };
}

function classify(bundleId: string, root: string, filePaths: string[]): Pick<CodeGenBuildBundle, 'sourceArtifacts' | 'sceneArtifacts' | 'engineScriptArtifacts' | 'configurationArtifacts' | 'testHarnessArtifacts' | 'securityHarnessArtifacts'> {
  const out = { sourceArtifacts: [] as ArtifactReference[], sceneArtifacts: [] as ArtifactReference[], engineScriptArtifacts: [] as ArtifactReference[], configurationArtifacts: [] as ArtifactReference[], testHarnessArtifacts: [] as ArtifactReference[], securityHarnessArtifacts: [] as ArtifactReference[] };
  for (const path of filePaths) {
    const lower = path.toLowerCase();
    if (/(?:^|\/)(?:test|tests|spec|specs)(?:\/|\.)|\.(?:test|spec)\./.test(lower)) out.testHarnessArtifacts.push(reference(bundleId, root, path, 'TEST_REPORT'));
    else if (/security|attack|threat|exploit|hardening/.test(lower)) out.securityHarnessArtifacts.push(reference(bundleId, root, path, 'SECURITY_REPORT'));
    else if (/\.tscn$|\.godot$|\.blend$|scene/.test(lower)) out.sceneArtifacts.push(reference(bundleId, root, path, 'SCENE'));
    else if (/(?:^|\/)(?:package|tsconfig|vite|wrangler|docker|manifest)|manifest|\.(?:json|yaml|yml|toml|ini)$/.test(lower)) out.configurationArtifacts.push(reference(bundleId, root, path, 'RUNTIME_MANIFEST'));
    else if (/\.gd$|blender.*\.(?:py|js|ts)$/.test(lower)) out.engineScriptArtifacts.push(reference(bundleId, root, path, 'SOURCE_CODE'));
    else out.sourceArtifacts.push(reference(bundleId, root, path, 'SOURCE_CODE'));
  }
  return out;
}

export function buildUniversalCodeGenBundle(input: UniversalCodeGenInput, result: CodegenExecutionResult): CodeGenBuildBundle {
  if (input.selection.runId !== input.runId) throw new Error('CODEGEN_SELECTION_RUN_MISMATCH');
  if (!input.selection.selectedCapabilityIds.includes('codegen') || !input.selection.selectedCapabilityIds.includes('titan-stack')) throw new Error('UNIVERSAL_CODEGEN_TITAN_SELECTION_REQUIRED');
  if (!result.project || result.blockedReasons.length || result.outputTruth === 'BLOCKED') throw new Error(`CODEGEN_BUNDLE_BLOCKED:${result.blockedReasons.join(';') || 'no project artifact'}`);
  const bundleId = `bundle-${createHash('sha256').update(`${input.runId}\0${result.project.projectId}\0${result.contentHash ?? ''}`).digest('hex').slice(0, 20)}`;
  const classified = classify(bundleId, result.project.rootPath, result.project.filePaths);
  return {
    bundleId, runId: input.runId, tenantId: input.tenantId, userId: input.userId, ...classified,
    targetCapabilityIds: [...input.selection.selectedCapabilityIds],
    executionInstructions: [
      'Execute only through the governed Titan stack.',
      'Select sandbox and tests from the artifact kinds and user-selected capabilities.',
      ...input.selection.customInstructions,
    ],
    truthConstraints: [...new Set([
      ...input.truthConstraints,
      `CodeGen output truth is ${result.outputTruth}; this is not Titan-stack verification.`,
      'Do not present the result as verified until artifact-specific tests produce evidence.',
    ])],
  };
}

export async function runUniversalCodeGeneration(
  input: UniversalCodeGenInput,
  generator: typeof runGovernedCodeGeneration = runGovernedCodeGeneration,
): Promise<{ bundle: CodeGenBuildBundle; result: CodegenExecutionResult }> {
  const result = await generator({
    tenantId: input.tenantId, userId: input.userId,
    prompt: `${input.objective}\n\nSelected capabilities: ${input.selection.selectedCapabilityIds.join(', ')}.\nCustom instructions: ${input.selection.customInstructions.join(' ')}`,
    promptOrigin: 'typed', surfaceOrigin: 'chat',
  });
  return { result, bundle: buildUniversalCodeGenBundle(input, result) };
}
