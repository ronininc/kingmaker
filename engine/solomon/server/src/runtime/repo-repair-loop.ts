import { existsSync, lstatSync, readFileSync, rmSync } from 'node:fs';
import { appendLedger } from '../storage/ledger.js';
import type { ManifestEdit } from './codegen-file-manifest.js';
import { invokeProvider } from './coding/coding-model-provider.js';
import { localModelCodingProvider } from './coding/local-model-provider.js';
import { applyEditsToSession, confineToRoot, viewFile } from './coding/aci-tools.js';
import { coderResidencyRoute, withCoderSlot } from './coding/coder-slot.js';
import { retrieveRepoContext } from './coding/repo-retrieval.js';
import { diffRepoEditSession, getRepoEditSession, stageRepoEdit, type RepoFileEdit } from './repo-edit-runtime.js';
import { runRepoEditSessionTests, type RepoTestResult, type RepoTestRunner } from './repo-test-runner.js';
import { EXECUTION_FEEDBACK_MAX_CHARS, summarizeExecutionFailure } from './codegen-validation-feedback.js';

// REPO REPAIR LOOP — generate → apply → run the repo's OWN tests → feed back the ACTUAL failure → retry.
//
// This joins the pieces that existed but were never a loop: the ACI edit tools (localized
// search/replace — the shape a 1.5B-3B coder gets right), the repo edit session (an isolated working
// COPY; the operator's original is never written), and the repo test runner (now carrying the real,
// truncated test output). The feedback a weak model gets is the failing test's own words, not a
// regex paraphrase of known failure classes.
//
// Honesty rules:
//   • CONVERGED only when the repo's own tests actually ran AND passed after a candidate was applied.
//   • EXHAUSTED when the attempt budget ran out; by default every failed attempt is ROLLED BACK so no
//     unproven change is left on the copy (keepChanges:false says so).
//   • BLOCKED when the loop could not honestly run at all: no session, no test command, no model,
//     the tests cannot be executed. Never reported as a failure of the code, never as a pass.
//   • When the tests ALREADY passed before any change, a later pass does not prove the goal — the
//     result says so (baselinePassed) instead of claiming the change was verified by them.

export type RepoRepairStatus = 'CONVERGED' | 'EXHAUSTED' | 'BLOCKED';

export interface RepoRepairCandidate {
  /** Preferred: localized search/replace edits. */
  edits?: ManifestEdit[];
  /** Whole-file writes (new files, or when the generator cannot express an edit). */
  files?: RepoFileEdit[];
  provenance: { modelGenerated: boolean; providerId: string; note: string };
}

export interface RepoRepairGeneratorInput {
  tenantId: string;
  /** The requesting operator: the per-file vector.index audit records of the retrieval grounding are attributed to them. */
  userId: string;
  goal: string;
  attempt: number;
  maxAttempts: number;
  /** The previous attempt's ACTUAL failing test output (truncated) or edit-application error; null on a clean first try. */
  feedback: string | null;
  /** The working copy (read-only grounding for the generator — never write here directly). */
  copyPath: string;
  /** Numbered windows of the files most relevant to the failure (see viewFile). */
  fileViews: string;
  focusFiles: string[];
  signal?: AbortSignal;
}

export type RepoRepairGenerator = (input: RepoRepairGeneratorInput) => Promise<RepoRepairCandidate | { blocked: true; reason: string }>;

export interface RepoRepairAttempt {
  attempt: number;
  feedbackGiven: string | null;
  provenance: RepoRepairCandidate['provenance'] | null;
  applied: boolean;
  applyError: string | null;
  filesTouched: string[];
  test: RepoTestResult | null;
  rolledBack: boolean;
}

export interface RepoRepairResult {
  status: RepoRepairStatus;
  reason: string;
  attempts: RepoRepairAttempt[];
  baseline: RepoTestResult | null;
  /** True when the tests passed BEFORE any change — then a pass does not prove the goal. */
  baselinePassed: boolean;
  finalTest: RepoTestResult | null;
  /** Whether the converged change stays on the working copy (false after EXHAUSTED/BLOCKED rollback). */
  keptChanges: boolean;
  /** True only when CONVERGED on a model-generated candidate. */
  modelGenerated: boolean;
  diff: string;
  filesChanged: string[];
}

export interface RepoRepairInput {
  tenantId: string;
  userId: string;
  sessionId: string;
  goal: string;
  testCommand?: string;
  maxAttempts?: number;
  testTimeoutMs?: number;
  /** Run the tests before the first attempt so attempt 1 is already grounded in the real failure. Default true. */
  runBaseline?: boolean;
  /** Keep a failed attempt's changes for the next attempt instead of rolling back. Default false. */
  carryForward?: boolean;
  /** Files to show the model up front (paths relative to the repo). */
  focusFiles?: string[];
  signal?: AbortSignal;
}

export const DEFAULT_REPAIR_ATTEMPTS = 3;
const MAX_REPAIR_ATTEMPTS = 8;
const FILE_VIEWS_MAX_CHARS = 5000;

/**
 * The part of a test log a small model needs: the failing-assertion lines with a little context,
 * bounded. Falls back to the tail when nothing matches. Pure; exported for proof. The summarizer
 * itself lives in codegen-validation-feedback.ts so CodeGen's own attempt loop feeds back the SAME
 * kind of real execution evidence as this loop.
 */
export function summarizeTestFailure(test: Pick<RepoTestResult, 'stdout' | 'stderr' | 'exitCode' | 'reason' | 'command'>, maxChars = EXECUTION_FEEDBACK_MAX_CHARS): string {
  return summarizeExecutionFailure(test, maxChars);
}

/** Repo-relative files named in a failure log (stack frames, TAP locations), limited to those that exist in the copy. */
function filesNamedInOutput(copyPath: string, text: string): string[] {
  const found = new Set<string>();
  const normalized = text.split(copyPath.replace(/\\/g, '/')).join('');
  const re = /(?:^|[\s(/'"`])((?:[\w.-]+\/)*[\w.-]+\.(?:m?[jt]sx?|cjs|py|go))(?::\d+)?/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(normalized)) !== null && found.size < 8) {
    const rel = match[1].replace(/^\/+/, '');
    const confined = confineToRoot(copyPath, rel);
    if (confined.ok && existsSync(confined.absolute) && lstatSync(confined.absolute).isFile()) found.add(confined.rel);
  }
  return Array.from(found);
}

function renderFileViews(copyPath: string, files: string[]): string {
  const blocks: string[] = [];
  let used = 0;
  for (const file of files) {
    const view = viewFile({ root: copyPath, path: file, startLine: 1, window: 120 });
    if (!view.ok) continue;
    const block = `--- ${view.path} (lines ${view.startLine}-${view.endLine} of ${view.totalLines}) ---\n${view.text}`;
    if (used + block.length > FILE_VIEWS_MAX_CHARS) break;
    blocks.push(block);
    used += block.length;
  }
  return blocks.join('\n');
}

/**
 * Default generator: the sovereign LOCAL coder in edit mode, grounded in a repo map of the copy, the
 * relevant file views and the actual failing output — under the coder eviction/mutex contract.
 * No hosted lane is reached from here: without a local model the loop is BLOCKED, honestly.
 */
export const localModelRepairGenerator: RepoRepairGenerator = async (input) => {
  const ctx = { repoRoot: input.copyPath, env: process.env };
  if (!localModelCodingProvider.available(ctx)) {
    return { blocked: true, reason: 'No sovereign local coding model is configured (SOLOMON_LOCAL_CODING_MODEL on a localhost/private endpoint); the repair loop does not fall back to a hosted model.' };
  }
  const intent = [
    `Change the repository so that: ${input.goal}`,
    input.feedback ? `Attempt ${input.attempt} of ${input.maxAttempts}. The previous attempt failed:\n${input.feedback}\nFix exactly that failure.` : `Attempt ${input.attempt} of ${input.maxAttempts}.`,
    'Prefer the smallest search/replace edit to an existing file. Do not modify the tests unless the goal says so.',
  ].join('\n');
  // Local-vector retrieval over the working copy, keyed on the goal AND the real failure output,
  // rendered beside the regex repo map within its own token budget. Done BEFORE the coder slot:
  // it loads no model (static embedder or lexical only), so it must not hold the heavy slot.
  const retrieval = await retrieveRepoContext({
    tenantId: input.tenantId,
    userId: String(input.userId ?? '').trim() || 'solomon-repair-loop',
    root: input.copyPath,
    query: `${input.goal}\n${input.feedback ?? ''}`,
  });
  const result = await withCoderSlot('repo-repair-loop', () => invokeProvider(localModelCodingProvider, {
    kind: 'GENERATE',
    intent,
    outputMode: 'edits',
    repoMapRoot: input.copyPath,
    ...(retrieval.text ? { retrievalContext: retrieval.text } : {}),
    groundingContext: input.fileViews,
    ...(input.signal ? { signal: input.signal } : {}),
  }, ctx), {
    // The operator's interrupt binds the heavy-slot wait too, not only the model call.
    ...(input.signal ? { signal: input.signal } : {}),
    // The chat-model swap only applies when the coder is served by the chat model's own Ollama.
    ...(coderResidencyRoute(ctx.env).residency ? {} : { residency: false as const }),
  });
  if (!result.ok) return { edits: [], files: [], provenance: { modelGenerated: false, providerId: result.providerId, note: result.reason } };
  return {
    edits: result.edits ?? [],
    files: result.changes.map((change) => ({ path: change.path, content: change.content })),
    provenance: { modelGenerated: true, providerId: result.providerId, note: result.reason },
  };
};

type Snapshot = Map<string, string | null>;

function snapshotPaths(copyPath: string, paths: string[]): Snapshot {
  const snapshot: Snapshot = new Map();
  for (const path of paths) {
    const confined = confineToRoot(copyPath, path);
    if (!confined.ok || snapshot.has(confined.rel)) continue;
    snapshot.set(confined.rel, existsSync(confined.absolute) && lstatSync(confined.absolute).isFile() ? readFileSync(confined.absolute, 'utf8') : null);
  }
  return snapshot;
}

function restoreSnapshot(tenantId: string, sessionId: string, copyPath: string, snapshot: Snapshot): void {
  const rewrite: RepoFileEdit[] = [];
  for (const [path, content] of snapshot) {
    if (content === null) {
      const confined = confineToRoot(copyPath, path);
      if (confined.ok && existsSync(confined.absolute)) rmSync(confined.absolute, { force: true });
    } else {
      rewrite.push({ path, content });
    }
  }
  if (rewrite.length) stageRepoEdit({ tenantId, sessionId, files: rewrite });
}

function testCannotRun(test: RepoTestResult): boolean {
  return !test.ran && !/exceeded the timeout/i.test(test.reason);
}

/** Run the bounded generate → apply → test → feedback loop on an edit session's working copy. */
export async function runRepoRepairLoop(input: RepoRepairInput, deps: { generate?: RepoRepairGenerator; runTests?: RepoTestRunner } = {}): Promise<RepoRepairResult> {
  const generate = deps.generate ?? localModelRepairGenerator;
  const runTests: RepoTestRunner = deps.runTests ?? runRepoEditSessionTests;
  const maxAttempts = Math.max(1, Math.min(MAX_REPAIR_ATTEMPTS, Math.floor(input.maxAttempts ?? DEFAULT_REPAIR_ATTEMPTS)));
  const attempts: RepoRepairAttempt[] = [];
  let baseline: RepoTestResult | null = null;

  const finish = (status: RepoRepairStatus, reason: string, extra: { finalTest?: RepoTestResult | null; keptChanges?: boolean; modelGenerated?: boolean } = {}): RepoRepairResult => {
    const diff = status === 'BLOCKED' && !getRepoEditSession(input.tenantId, input.sessionId) ? null : diffRepoEditSession(input.tenantId, input.sessionId);
    const result: RepoRepairResult = {
      status,
      reason,
      attempts,
      baseline,
      baselinePassed: Boolean(baseline?.ran && baseline.passed),
      finalTest: extra.finalTest ?? null,
      keptChanges: extra.keptChanges ?? false,
      modelGenerated: extra.modelGenerated ?? false,
      diff: diff && diff.ok ? diff.diff : '',
      filesChanged: diff && diff.ok ? diff.filesChanged : [],
    };
    const session = getRepoEditSession(input.tenantId, input.sessionId);
    if (session) {
      appendLedger({
        tenantId: session.tenantId,
        userId: String(input.userId ?? '').trim() || 'solomon-repair-loop',
        requestPayload: { action: 'repo.repair_loop', sessionId: session.id, goal: String(input.goal ?? '').slice(0, 300), maxAttempts },
        responsePayload: { status, reason, attempts: attempts.length, keptChanges: result.keptChanges, modelGenerated: result.modelGenerated, filesChanged: result.filesChanged },
        recordType: 'ACTION',
      });
    }
    return result;
  };

  const session = getRepoEditSession(input.tenantId, input.sessionId);
  if (!session) return finish('BLOCKED', 'No edit session with that id for this tenant.');
  if (session.status !== 'OPEN') return finish('BLOCKED', `This edit session is ${session.status}; open a new one to repair.`);
  if (!String(input.goal ?? '').trim()) return finish('BLOCKED', 'A goal is required.');

  // A sync runner's answer is wrapped; an async one (the contained runner) is awaited without blocking the loop.
  const test = async (): Promise<RepoTestResult> => runTests({ tenantId: input.tenantId, sessionId: input.sessionId, testCommand: input.testCommand, timeoutMs: input.testTimeoutMs });

  let feedback: string | null = null;
  let focus = Array.from(new Set(input.focusFiles ?? []));
  if (input.runBaseline !== false) {
    baseline = await test();
    if (testCannotRun(baseline)) return finish('BLOCKED', `The acceptance signal is unavailable: ${baseline.reason}`);
    if (!baseline.passed) {
      feedback = summarizeTestFailure(baseline);
      focus = Array.from(new Set([...focus, ...filesNamedInOutput(session.copyPath, `${baseline.stdout}\n${baseline.stderr}`)]));
    }
  }

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    if (input.signal?.aborted) return finish('BLOCKED', 'Interrupted by the operator.');
    const record: RepoRepairAttempt = { attempt, feedbackGiven: feedback, provenance: null, applied: false, applyError: null, filesTouched: [], test: null, rolledBack: false };
    attempts.push(record);

    let candidate: Awaited<ReturnType<RepoRepairGenerator>>;
    try {
      candidate = await generate({
        tenantId: input.tenantId, userId: input.userId, goal: input.goal, attempt, maxAttempts, feedback,
        copyPath: session.copyPath, fileViews: renderFileViews(session.copyPath, focus), focusFiles: focus,
        ...(input.signal ? { signal: input.signal } : {}),
      });
    } catch (error) {
      return finish('BLOCKED', `The generator could not run: ${error instanceof Error ? error.message : String(error)}`);
    }
    if ('blocked' in candidate) return finish('BLOCKED', candidate.reason);
    record.provenance = candidate.provenance;

    const edits = candidate.edits ?? [];
    const files = candidate.files ?? [];
    if (!edits.length && !files.length) {
      record.applyError = `The generator produced no change (${candidate.provenance.note}).`;
      feedback = `Your previous reply contained no usable edit (${candidate.provenance.note.slice(0, 300)}). Reply with at least one {"path","old","new"} edit.`;
      continue;
    }

    const touched = [...edits.map((edit) => edit.path), ...files.map((file) => file.path)];
    const snapshot = snapshotPaths(session.copyPath, touched);
    // Edits first (preferred, localized), then whole files. Both are all-or-nothing per batch.
    if (edits.length) {
      const applied = applyEditsToSession({ tenantId: input.tenantId, userId: input.userId, sessionId: input.sessionId, edits });
      if (!applied.ok) {
        record.applyError = applied.message;
        feedback = `Your edits could not be applied, so nothing was changed: ${applied.message}`;
        focus = Array.from(new Set([...focus, ...touched.filter((path) => confineToRoot(session.copyPath, path).ok)]));
        continue;
      }
    }
    if (files.length) {
      const staged = stageRepoEdit({ tenantId: input.tenantId, sessionId: input.sessionId, files });
      if (!staged.ok) {
        restoreSnapshot(input.tenantId, input.sessionId, session.copyPath, snapshot);
        record.applyError = staged.message;
        feedback = `Your file writes were refused, so nothing was changed: ${staged.message}`;
        continue;
      }
    }
    record.applied = true;
    record.filesTouched = Array.from(snapshot.keys());

    const result = await test();
    record.test = result;
    if (testCannotRun(result)) {
      restoreSnapshot(input.tenantId, input.sessionId, session.copyPath, snapshot);
      record.rolledBack = true;
      return finish('BLOCKED', `The acceptance signal is unavailable: ${result.reason}`, { finalTest: result });
    }
    if (result.ran && result.passed) {
      const caveat = baseline?.ran && baseline.passed ? ' Note: the tests already passed before any change, so passing them does not by itself prove the goal.' : '';
      return finish('CONVERGED', `The repository's own tests passed after attempt ${attempt} of ${maxAttempts}.${caveat}`, {
        finalTest: result, keptChanges: true, modelGenerated: candidate.provenance.modelGenerated,
      });
    }
    feedback = summarizeTestFailure(result);
    focus = Array.from(new Set([...focus, ...record.filesTouched, ...filesNamedInOutput(session.copyPath, `${result.stdout}\n${result.stderr}`)]));
    if (!input.carryForward) {
      restoreSnapshot(input.tenantId, input.sessionId, session.copyPath, snapshot);
      record.rolledBack = true;
    }
  }

  const last = [...attempts].reverse().find((attempt) => attempt.test)?.test ?? null;
  return finish('EXHAUSTED', `The tests still failed after ${maxAttempts} attempt(s); ${input.carryForward ? 'the last attempt\'s changes were kept for review and are NOT verified.' : 'every failed attempt was rolled back, so no unverified change remains on the working copy.'}`, {
    finalTest: last, keptChanges: Boolean(input.carryForward),
  });
}
