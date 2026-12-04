import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { CodegenExecutionResult, PromptOrigin, PromptSurfaceOrigin } from '../../../contracts/types.js';
import { getCodegenProjectsDir } from '../utils/runtime-paths.js';
import { generateId } from '../utils/ids.js';
import { runGovernedCodeGeneration } from './codegen-core.js';
import { applyLiveDirection, createLiveTaskControl, effectiveLiveTaskObjective, getLiveTaskControl, markLiveTaskCheckpoint, waitForLiveTaskWake, type LiveDirectionAction } from './live-task-control.js';
import { publishTurnEvent, type TurnFeedPhase } from './turn-feed.js';

export type CodegenBoundedRunState =
  | 'RUNNING'
  | 'WAITING_TO_RETRY'
  | 'PAUSED'
  | 'COMPLETED'
  | 'STOP_REQUESTED'
  | 'STOPPED';

export interface CodegenBoundedPassRecord {
  passNumber: number;
  startedAt: string;
  completedAt: string;
  outputTruth: CodegenExecutionResult['outputTruth'] | 'NO_RESULT';
  projectId: string | null;
  contentHash: string | null;
  failedChecks: string[];
  blockedReasons: string[];
  summary: string;
}

export interface CodegenBoundedRun {
  runId: string;
  tenantId: string;
  userId: string;
  prompt: string;
  originalPrompt: string;
  liveTaskId: string;
  appliedLiveRevision: number;
  projectName?: string;
  projectId?: string;
  promptOrigin: PromptOrigin;
  surfaceOrigin: PromptSurfaceOrigin;
  state: CodegenBoundedRunState;
  stopRequested: boolean;
  passCount: number;
  consecutiveNoProgressPasses: number;
  createdAt: string;
  updatedAt: string;
  nextPassAt?: string;
  completionReason?: string;
  lastError?: string;
  lastResult?: CodegenExecutionResult;
  recentPasses: CodegenBoundedPassRecord[];
}

interface StartCodegenBoundedRunRequest {
  tenantId: string;
  userId: string;
  prompt: string;
  projectName?: string;
  projectId?: string;
  promptOrigin?: PromptOrigin;
  surfaceOrigin?: PromptSurfaceOrigin;
  liveTaskId?: string;
}

const activeWorkers = new Map<string, Promise<void>>();
const retryWakeups = new Map<string, () => void>();
let recoveryPerformed = false;

function nowIso(): string {
  return new Date().toISOString();
}

function boundedRunsRoot(tenantId: string): string {
  const root = join(getCodegenProjectsDir(), tenantId, '.bounded-runs');
  mkdirSync(root, { recursive: true });
  return root;
}

function statePath(tenantId: string, runId: string): string {
  return join(boundedRunsRoot(tenantId), `${runId}.json`);
}

function historyPath(tenantId: string, runId: string): string {
  return join(boundedRunsRoot(tenantId), `${runId}.passes.jsonl`);
}

function persistRun(run: CodegenBoundedRun): void {
  run.updatedAt = nowIso();
  const path = statePath(run.tenantId, run.runId);
  const temporaryPath = `${path}.next`;
  writeFileSync(temporaryPath, JSON.stringify(run, null, 2), 'utf8');
  renameSync(temporaryPath, path);
  publishCodegenRunStatus(run);
}

// EVENTS, NOT POLLING. The CodeGen console used to re-fetch the run every second to notice a state
// change. Every change is persisted HERE, so this is the one place to announce it: a tenant turn-feed
// line (the /api/conversation/feed SSE stream) the console subscribes to, then fetches the full run
// once. The conversation key is the run's own (`codegen-run:<runId>`), written under the run's tenant.
export const CODEGEN_RUN_FEED_PREFIX = 'codegen-run:';
const lastPublishedRunStatus = new Map<string, string>();
const RUN_PHASE: Record<CodegenBoundedRunState, TurnFeedPhase> = {
  RUNNING: 'executing',
  WAITING_TO_RETRY: 'executing',
  PAUSED: 'directed',
  STOP_REQUESTED: 'directed',
  COMPLETED: 'executed',
  STOPPED: 'executed',
};
export function publishCodegenRunStatus(run: Pick<CodegenBoundedRun, 'runId' | 'tenantId' | 'state' | 'passCount' | 'lastError' | 'completionReason'>): boolean {
  const signature = `${run.state}|${run.passCount}|${run.lastError ?? ''}`;
  if (lastPublishedRunStatus.get(run.runId) === signature) return false; // no change → no event
  lastPublishedRunStatus.delete(run.runId);
  lastPublishedRunStatus.set(run.runId, signature);
  while (lastPublishedRunStatus.size > 500) {
    const oldest = lastPublishedRunStatus.keys().next().value as string | undefined;
    if (oldest === undefined) break;
    lastPublishedRunStatus.delete(oldest);
  }
  const terminal = run.state === 'COMPLETED' || run.state === 'STOPPED';
  const detail = terminal
    ? `CodeGen run ${run.state === 'COMPLETED' ? 'completed' : 'stopped'} after ${run.passCount} pass(es)${run.completionReason ? `: ${run.completionReason}` : ''}`
    : `CodeGen run ${run.state.toLowerCase().replace(/_/g, ' ')} (pass ${run.passCount})`;
  try {
    publishTurnEvent(`${CODEGEN_RUN_FEED_PREFIX}${run.runId}`, RUN_PHASE[run.state] ?? 'executing', detail, {
      engine: 'codegen',
      tenantId: run.tenantId,
      meta: { kind: 'codegen-run', runId: run.runId, state: run.state, passCount: run.passCount, status: terminal ? run.state : undefined },
    });
  } catch { /* observation never breaks the run */ }
  return true;
}

function appendPass(run: CodegenBoundedRun, pass: CodegenBoundedPassRecord): void {
  appendFileSync(historyPath(run.tenantId, run.runId), `${JSON.stringify(pass)}\n`, 'utf8');
  run.recentPasses = [...run.recentPasses, pass].slice(-50);
}

function readRun(tenantId: string, runId: string): CodegenBoundedRun {
  const path = statePath(tenantId, runId);
  if (!existsSync(path)) throw new Error(`FAIL_CLOSED: CodeGen bounded run "${runId}" was not found.`);
  const stored = JSON.parse(readFileSync(path, 'utf8')) as CodegenBoundedRun;
  return {
    ...stored,
    originalPrompt: stored.originalPrompt ?? stored.prompt,
    liveTaskId: stored.liveTaskId ?? stored.runId,
    appliedLiveRevision: Number.isInteger(stored.appliedLiveRevision) ? stored.appliedLiveRevision : 0,
  };
}

function assertOwnership(run: CodegenBoundedRun, tenantId: string, userId: string): void {
  if (run.tenantId !== tenantId || run.userId !== userId) {
    throw new Error('FAIL_CLOSED: CodeGen bounded run does not belong to this tenant and user.');
  }
}

function isComplete(result: CodegenExecutionResult): boolean {
  return result.outputTruth === 'TESTED'
    && result.validationChecks.length > 0
    && result.validationChecks.every((check) => check.passed)
    && result.blockedReasons.length === 0
    && result.completionBlockedUntilPreview !== true;
}

function progressSignature(result: CodegenExecutionResult): string {
  return JSON.stringify({
    truth: result.outputTruth,
    contentHash: result.contentHash ?? null,
    failedChecks: result.validationChecks.filter((check) => !check.passed).map((check) => check.name).sort(),
    blockedReasons: result.blockedReasons.slice().sort(),
  });
}

function repairFeedback(result: CodegenExecutionResult): string {
  const failures = result.validationChecks
    .filter((check) => !check.passed)
    .map((check) => `${check.name}: ${check.detail}`);
  return [...failures, ...result.blockedReasons]
    .filter(Boolean)
    .slice(0, 8)
    .join(' | ')
    .slice(0, 2_000);
}

function retryDelayMs(noProgressPasses: number): number {
  if (noProgressPasses < 3) return 250;
  const configured = Number(process.env.SOLOMON_CODEGEN_BOUNDED_RETRY_MS ?? '30000');
  const base = Number.isFinite(configured) ? Math.max(1_000, Math.min(configured, 300_000)) : 30_000;
  return Math.min(base * (2 ** Math.min(noProgressPasses - 3, 3)), 300_000);
}

async function waitForRetry(runId: string, delayMs: number): Promise<void> {
  await new Promise<void>((resolve) => {
    let finished = false;
    const finish = (): void => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      retryWakeups.delete(runId);
      resolve();
    };
    const timer = setTimeout(finish, delayMs);
    timer.unref();
    retryWakeups.set(runId, finish);
  });
}

async function workRun(initial: CodegenBoundedRun): Promise<void> {
  let run = initial;
  let previousSignature = run.lastResult ? progressSignature(run.lastResult) : '';

  while (true) {
    run = readRun(run.tenantId, run.runId);
    const live = getLiveTaskControl(run.tenantId, run.liveTaskId);
    if (live?.state === 'STOP_REQUESTED' || live?.state === 'STOPPED') run.stopRequested = true;
    if (run.stopRequested) {
      run.state = 'STOPPED';
      run.completionReason = 'Stopped by the operator between bounded passes.';
      delete run.nextPassAt;
      persistRun(run);
      if (live) markLiveTaskCheckpoint({ tenantId:run.tenantId, taskId:run.liveTaskId, lane:'codegen', stage:'stopped', appliedRevision:live.revision, state:'STOPPED' });
      return;
    }

    if (live?.state === 'PAUSED') {
      run.state = 'PAUSED';
      run.completionReason = 'Paused by the operator; workspace and pass history are preserved.';
      persistRun(run);
      await waitForLiveTaskWake(run.tenantId, run.liveTaskId);
      continue;
    }

    if (live && live.revision > run.appliedLiveRevision) {
      run.prompt = effectiveLiveTaskObjective(live);
      run.appliedLiveRevision = live.revision;
      delete run.completionReason;
      persistRun(run);
      markLiveTaskCheckpoint({ tenantId:run.tenantId, taskId:run.liveTaskId, lane:'codegen', stage:`before bounded pass ${run.passCount + 1}`, appliedRevision:live.revision, state:'RUNNING' });
    }

    run.state = 'RUNNING';
    delete run.nextPassAt;
    delete run.lastError;
    persistRun(run);
    const passNumber = run.passCount + 1;
    const startedAt = nowIso();

    try {
      const result = await runGovernedCodeGeneration({
        tenantId: run.tenantId,
        userId: run.userId,
        prompt: run.prompt,
        projectName: run.projectName,
        projectId: run.projectId,
        promptOrigin: run.promptOrigin,
        surfaceOrigin: run.surfaceOrigin,
        repairFeedback: run.lastResult ? repairFeedback(run.lastResult) : undefined,
      });
      run = readRun(run.tenantId, run.runId);
      run.passCount = passNumber;
      run.lastResult = result;
      if (result.project?.projectId) run.projectId = result.project.projectId;

      const signature = progressSignature(result);
      run.consecutiveNoProgressPasses = signature === previousSignature
        ? run.consecutiveNoProgressPasses + 1
        : 0;
      previousSignature = signature;
      const pass: CodegenBoundedPassRecord = {
        passNumber,
        startedAt,
        completedAt: nowIso(),
        outputTruth: result.outputTruth,
        projectId: result.project?.projectId ?? null,
        contentHash: result.contentHash ?? null,
        failedChecks: result.validationChecks.filter((check) => !check.passed).map((check) => check.name),
        blockedReasons: result.blockedReasons,
        summary: result.summary,
      };
      appendPass(run, pass);

      if (isComplete(result)) {
        run.state = 'COMPLETED';
        run.completionReason = `Acceptance contract passed after ${passNumber} bounded pass${passNumber === 1 ? '' : 'es'}.`;
        delete run.nextPassAt;
        persistRun(run);
        markLiveTaskCheckpoint({ tenantId:run.tenantId, taskId:run.liveTaskId, lane:'codegen', stage:'acceptance contract passed', appliedRevision:run.appliedLiveRevision, state:'COMPLETED' });
        return;
      }
    } catch (error) {
      run = readRun(run.tenantId, run.runId);
      run.passCount = passNumber;
      run.consecutiveNoProgressPasses += 1;
      run.lastError = error instanceof Error ? error.message : String(error);
      appendPass(run, {
        passNumber,
        startedAt,
        completedAt: nowIso(),
        outputTruth: 'NO_RESULT',
        projectId: run.projectId ?? null,
        contentHash: null,
        failedChecks: ['bounded_pass_execution'],
        blockedReasons: [run.lastError],
        summary: 'The bounded pass failed before producing a result; the run remains active and will retry.',
      });
    }

    if (run.stopRequested) continue;
    const delayMs = retryDelayMs(run.consecutiveNoProgressPasses);
    run.state = 'WAITING_TO_RETRY';
    run.nextPassAt = new Date(Date.now() + delayMs).toISOString();
    persistRun(run);
    await waitForRetry(run.runId, delayMs);
  }
}

function launchWorker(run: CodegenBoundedRun): void {
  if (activeWorkers.has(run.runId)) return;
  const worker = workRun(run).finally(() => {
    activeWorkers.delete(run.runId);
    retryWakeups.delete(run.runId);
  });
  activeWorkers.set(run.runId, worker);
}

function recoverPersistedRuns(): void {
  if (recoveryPerformed) return;
  recoveryPerformed = true;
  const projectsRoot = getCodegenProjectsDir();
  if (!existsSync(projectsRoot)) return;
  for (const tenantId of readdirSync(projectsRoot)) {
    const root = join(projectsRoot, tenantId, '.bounded-runs');
    if (!existsSync(root)) continue;
    for (const fileName of readdirSync(root).filter((entry) => entry.endsWith('.json') && !entry.endsWith('.next'))) {
      try {
        const run = JSON.parse(readFileSync(join(root, fileName), 'utf8')) as CodegenBoundedRun;
        if (run.state === 'RUNNING' || run.state === 'WAITING_TO_RETRY' || run.state === 'STOP_REQUESTED') {
          launchWorker(run);
        }
      } catch {
        // A malformed record is ignored here and remains inspectable on disk;
        // recovery never invents ownership or silently rewrites corrupt state.
      }
    }
  }
}

export function startCodegenBoundedRun(request: StartCodegenBoundedRunRequest): CodegenBoundedRun {
  recoverPersistedRuns();
  const prompt = request.prompt.trim();
  if (prompt.length < 12) throw new Error('FAIL_CLOSED: CodeGen bounded runs require a prompt with at least 12 characters.');
  const timestamp = nowIso();
  const runId = generateId('codegen_run');
  const liveTaskId = request.liveTaskId?.trim() || runId;
  const live = getLiveTaskControl(request.tenantId, liveTaskId)
    ?? createLiveTaskControl({ tenantId:request.tenantId, taskId:liveTaskId, objective:prompt, lane:'codegen' });
  const run: CodegenBoundedRun = {
    runId,
    tenantId: request.tenantId,
    userId: request.userId,
    prompt,
    originalPrompt: live.originalObjective,
    liveTaskId,
    appliedLiveRevision: live.appliedRevision,
    projectName: request.projectName?.trim() || undefined,
    projectId: request.projectId?.trim() || undefined,
    promptOrigin: request.promptOrigin ?? 'typed',
    surfaceOrigin: request.surfaceOrigin ?? 'codegen',
    state: 'RUNNING',
    stopRequested: false,
    passCount: 0,
    consecutiveNoProgressPasses: 0,
    createdAt: timestamp,
    updatedAt: timestamp,
    recentPasses: [],
  };
  persistRun(run);
  launchWorker(run);
  return run;
}

export function getCodegenBoundedRun(tenantId: string, userId: string, runId: string): CodegenBoundedRun {
  recoverPersistedRuns();
  const run = readRun(tenantId, runId);
  assertOwnership(run, tenantId, userId);
  return run;
}

export function listCodegenBoundedRuns(tenantId: string, userId: string): CodegenBoundedRun[] {
  recoverPersistedRuns();
  const root = boundedRunsRoot(tenantId);
  return readdirSync(root)
    .filter((fileName) => fileName.endsWith('.json') && !fileName.endsWith('.next'))
    .map((fileName) => JSON.parse(readFileSync(join(root, fileName), 'utf8')) as CodegenBoundedRun)
    .filter((run) => run.tenantId === tenantId && run.userId === userId)
    .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
}

export function stopCodegenBoundedRun(tenantId: string, userId: string, runId: string): CodegenBoundedRun {
  const run = getCodegenBoundedRun(tenantId, userId, runId);
  if (run.state === 'COMPLETED' || run.state === 'STOPPED') return run;
  const live = getLiveTaskControl(run.tenantId, run.liveTaskId);
  if (live && !['STOP_REQUESTED','STOPPED','COMPLETED','FAILED'].includes(live.state)) applyLiveDirection({ tenantId:run.tenantId, taskId:run.liveTaskId, instruction:'stop this task', action:'STOP', appliedBy:'runtime' });
  run.stopRequested = true;
  run.state = 'STOP_REQUESTED';
  run.completionReason = 'Operator stop requested; the current bounded pass may finish before the worker stops.';
  persistRun(run);
  retryWakeups.get(runId)?.();
  return run;
}

export function directCodegenBoundedRun(input: {
  tenantId: string; userId: string; runId: string; instruction: string;
  action?: LiveDirectionAction; expectedRevision?: number;
}): CodegenBoundedRun {
  const run = getCodegenBoundedRun(input.tenantId, input.userId, input.runId);
  const control = applyLiveDirection({
    tenantId:run.tenantId, taskId:run.liveTaskId, instruction:input.instruction,
    action:input.action, expectedRevision:input.expectedRevision, appliedBy:'voice',
  });
  if (control.state === 'STOP_REQUESTED') {
    run.stopRequested = true;
    run.state = 'STOP_REQUESTED';
    run.completionReason = 'Operator stop requested; the current bounded pass may finish before the worker stops.';
  } else if (control.state === 'PAUSED') {
    run.state = 'PAUSED';
    run.completionReason = 'Paused by the operator; workspace and pass history are preserved.';
  } else {
    run.state = 'RUNNING';
    delete run.completionReason;
  }
  persistRun(run);
  retryWakeups.get(run.runId)?.();
  launchWorker(run);
  return run;
}
