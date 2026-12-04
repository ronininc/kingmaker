import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { getCodegenProjectsDir } from '../utils/runtime-paths.js';
import { runGovernedCodeGeneration } from './codegen-core.js';
import { getRepoEditSession, stageRepoEdit, diffRepoEditSession, type RepoFileEdit } from './repo-edit-runtime.js';

// REPO ↔ CODEGEN BRIDGE (brick 2b) — CodeGen BUILDS the change; it lands on the working COPY as a
// governed diff, original untouched.
//
// This is one link in the engine chain the operator described: Evidence feeds → CodeGen builds →
// (this bridge routes the build through the brick-2 seam into the working copy) → the DIFF is what
// Titan/Fabrication then render into the evidence-dashboard boxes → on "finished", the program is
// stored in its own program space. CodeGen's output flows THROUGH stageRepoEdit — the seam built
// for exactly this — so the same confinement holds: a generated file cannot escape the copy or
// write into .git, and the operator's original attached repo is only ever read.

export interface GeneratedChange {
  files: RepoFileEdit[];
  // Provenance is carried so the dashboard's status box tells the truth: a template scaffold is not
  // a model-built implementation. This is the honesty the render layer needs, not a green light.
  provenance: { modelGenerated: boolean; implementationHeld: boolean; note: string };
}

// CodeGen writes its output under its managed project dir; collect those files as {path, content}
// edits (dropping CodeGen's own metadata, which is not part of the target repo).
async function defaultGenerate(input: { tenantId: string; userId: string; prompt: string }): Promise<GeneratedChange> {
  const result = (await runGovernedCodeGeneration({
    tenantId: input.tenantId,
    userId: input.userId,
    prompt: input.prompt,
    promptOrigin: 'voice',
    surfaceOrigin: 'chat',
  } as never)) as never as {
    project?: { projectId?: string; filePaths?: string[] } | null;
    generationProvenance?: { modelGenerated?: boolean } | null;
    blockedReasonCodes?: string[];
  };
  const projectId = result.project?.projectId ?? '';
  const filePaths = Array.isArray(result.project?.filePaths) ? result.project!.filePaths! : [];
  const root = join(getCodegenProjectsDir(), input.tenantId, projectId);
  const files: RepoFileEdit[] = [];
  for (const rel of filePaths) {
    if (rel === 'solomon-codegen.json' || rel === 'solomon-codegen-proof.json') continue;
    try { files.push({ path: rel, content: readFileSync(join(root, rel), 'utf8') }); } catch { /* skip unreadable */ }
  }
  const modelGenerated = result.generationProvenance?.modelGenerated === true;
  const implementationHeld = Array.isArray(result.blockedReasonCodes) && result.blockedReasonCodes.includes('CODEGEN_REQUEST_IMPLEMENTATION_UNAVAILABLE');
  return {
    files,
    provenance: {
      modelGenerated,
      implementationHeld,
      note: modelGenerated ? 'model-built' : implementationHeld ? 'template scaffold — no coding model available, behaviour not implemented' : 'deterministic scaffold',
    },
  };
}

export type GenerateIntoSessionResult =
  | { ok: true; filesChanged: string[]; diff: string; provenance: GeneratedChange['provenance'] }
  | { ok: false; reason: 'session_not_found' | 'nothing_generated' | 'path_escape' | 'protected_path' | 'not_open' | 'invalid_input' | 'unreadable'; message: string };

/**
 * Run CodeGen for `prompt` and land its output on the edit session's working copy as a reviewable
 * diff. `deps.generate` is injectable so the seam is testable without the heavy model pipeline; the
 * default runs the real governed CodeGen. Never touches the original attached repo.
 */
export async function generateIntoRepoEditSession(
  input: { tenantId: string; userId: string; sessionId: string; prompt: string },
  deps: { generate?: (i: { tenantId: string; userId: string; prompt: string }) => Promise<GeneratedChange> } = {},
): Promise<GenerateIntoSessionResult> {
  const session = getRepoEditSession(input.tenantId, input.sessionId);
  if (!session) return { ok: false, reason: 'session_not_found', message: 'No edit session with that id for this tenant.' };
  const generate = deps.generate ?? defaultGenerate;
  const change = await generate({ tenantId: input.tenantId, userId: input.userId, prompt: input.prompt });
  if (!change.files.length) return { ok: false, reason: 'nothing_generated', message: 'CodeGen produced no files for this prompt.' };
  const staged = stageRepoEdit({ tenantId: input.tenantId, sessionId: input.sessionId, files: change.files });
  if (!staged.ok) return { ok: false, reason: staged.reason, message: staged.message };
  const diff = diffRepoEditSession(input.tenantId, input.sessionId);
  if (!diff.ok) return { ok: false, reason: diff.reason, message: diff.message };
  return { ok: true, filesChanged: diff.filesChanged, diff: diff.diff, provenance: change.provenance };
}
