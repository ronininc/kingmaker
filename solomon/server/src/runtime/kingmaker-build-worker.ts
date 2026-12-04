// KINGMAKER BUILD WORKER — the consumer that closes Solomon's self-building loop.
//
//   build queue (QUEUED, GREEN / approved YELLOW) → claim → IN_PROGRESS
//     → the program's BuildSpec (spec + repo + OPERATOR acceptance tests)
//     → build-to-spec on a sandboxed working copy, every coder call a governed heavy sub-task
//     → per-component truth → (only if every component TESTED and the full suite passes) validation receipt
//     → READY_FOR_REVIEW → COMPLETE → lifecycle VALIDATED → Vault STAGED
//
// It owns no governance of its own; every decision is delegated to the primitive that already enforces it:
//   claim / transitions     build-program-queue-runtime (compare-and-swap claim, COMPLETE needs a passing receipt)
//   build                   coding/build-to-spec (honest TESTED/UNVERIFIED/FAILED/SKIPPED/BLOCKED)
//   coder calls             governed-subagent-orchestrator (1 heavy lane, hard floor, fail-closed authorizer
//                           that only admits code-build inside THIS run's sandboxed copy) → the default generator's
//                           coder slot (clearance → heavy slot → background lane → keep_alive '0')
//   vault                   kingmaker-lifecycle-join.promoteLifecycleToVault — STAGED only. Approve / canon /
//                           release still need distinct human approvers; this worker never calls them.
//
// Hard rules:
//   * never claims a founder-gated program (any FOUNDER_REVIEW gate) or a RED lifecycle — RED builds stay
//     operator-attended even after founder approval;
//   * never builds on model-written tests: a program without operator acceptance tests is BLOCKED with
//     ACCEPTANCE_TESTS_REQUIRED, model edits to acceptance-test paths are stripped, and the staged tests are
//     re-checked byte-for-byte before any receipt;
//   * a receipt is recorded ONLY when every component is TESTED and the worker's own re-run of every component
//     suite and the whole suite passes; otherwise the program is BLOCKED with an honest reason code;
//   * no timers, no polling — one iteration per call (a route or an event runs it). The event path:
//     build-program-queue-runtime publishes `build_program.claimable` on the control-plane event bus whenever a
//     program becomes QUEUED; installKingmakerBuildWorkerAutorun subscribes and runs exactly ONE iteration per
//     event, serialized (one run at a time, process-wide — the ROOT run-once route joins the same tail through
//     enqueueKingmakerWorkerRun), with the kill switch SOLOMON_KINGMAKER_WORKER_AUTORUN=0; an operator unblock
//     autoruns only for a ROOT operator in their own tenant — the same authority the worker's routes (run-once,
//     spec, runs) demand through resolveBuildWorkerRouteTenant;
//   * tenant-scoped; every outcome audited on the governed chain and recorded as a durable worker-run row.

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { appendAuditEvent, getGovernanceStorage } from '../storage/db.js';
import { generateId } from '../utils/ids.js';
import { getDataRoot, getRepoWorkspacesDir } from '../utils/runtime-paths.js';
import type { SystemEventEnvelope } from '../../../contracts/types.js';
import { subscribeSystemEvent } from './control-plane/event-bus.js';
import {
  BUILD_PROGRAM_CLAIMABLE_EVENT,
  claimNextQueuedBuildProgram,
  getBuildProgram,
  listBuildWorkstreams,
  listQueuedBuildPrograms,
  recordBuildValidationReceipt,
  transitionBuildProgram,
  type BuildProgramRecord,
  type BuildValidationProof,
} from './build-program-queue-runtime.js';
import {
  completeLifecycleBuild,
  findKingmakerLifecycleByProgram,
  promoteLifecycleToVault,
} from './kingmaker-lifecycle-join.js';
import type { VaultStore } from './capability-vault.js';
import { attachLocalRepository } from './repo-attach-runtime.js';
import { commitRepoEditSession, openRepoEditSession, type RepoEditSession, type RepoFileEdit } from './repo-edit-runtime.js';
import { localModelRepairGenerator, type RepoRepairGenerator, type RepoRepairGeneratorInput } from './repo-repair-loop.js';
import { runRepoEditSessionTests, type RepoTestResult, type RepoTestRunner } from './repo-test-runner.js';
import { buildToSpec, type BuildToSpecResult, type ComponentAcceptance } from './coding/build-to-spec.js';
import { defaultDecompositionModel, orderComponents, type SpecComponent, type StructuredModelCall } from './coding/spec-decomposer.js';
import { safeRelativePath } from './codegen-file-manifest.js';
import {
  runGovernedSubagents,
  verifyAuditChain,
  type AuditEvent as SubagentAuditEvent,
  type Principal,
  type SubtaskAuthorizer,
} from './governed-subagent-orchestrator.js';

// ── BuildSpec: the durable attachment a program must carry before it can be built ──────────────

export interface BuildSpecAcceptanceTest {
  /** The component these tests prove. Must name a component of the plan (when a plan is supplied). */
  componentId: string;
  /** Operator-authored test files, staged verbatim beside the component. */
  files: RepoFileEdit[];
  /** Command that runs ONLY these tests (default `node --test <files>`). */
  command?: string;
}

export interface BuildSpec {
  spec: string;
  /** A local git repository to build against. It is only READ; the build happens on an edit-session copy. */
  repoRoot?: string;
  /** Or: files to seed a fresh repository (e.g. package.json) when there is no existing repo. */
  scaffold?: RepoFileEdit[];
  /** A reviewed component plan. Omitted → decomposed by the local coder (through the orchestrator). */
  components?: SpecComponent[];
  /** Operator acceptance tests. REQUIRED — a program is never built on model-written tests. */
  acceptanceTests: BuildSpecAcceptanceTest[];
  /** Whole-suite command for the assembly check (default: the repo's own test script). */
  assemblyTestCommand?: string;
  maxAttemptsPerComponent?: number;
}

export interface BuildSpecRecord {
  programId: string;
  tenantId: string;
  spec: BuildSpec;
  attachedBy: string;
  attachedAt: string;
  updatedAt: string;
}

type SqlRow = Record<string, unknown>;

const TEST_COMMAND_BINARIES: ReadonlySet<string> = new Set(['node', 'npm', 'npx', 'pnpm', 'yarn', 'bun', 'deno', 'python', 'python3', 'pytest', 'go', 'cargo', 'make']);
const MAX_SPEC_CHARS = 20_000;
const MAX_FILES = 64;
const MAX_FILE_CHARS = 200_000;

function nowIso(): string {
  return new Date().toISOString();
}

function requireTenant(value: unknown): string {
  const raw = typeof value === 'string' ? value.trim() : '';
  if (!raw) throw new Error('FAIL_CLOSED: tenantId is required for build worker operations.');
  return raw;
}

function str(row: SqlRow, key: string): string {
  const value = row[key];
  return typeof value === 'string' ? value : '';
}

export function ensureBuildWorkerSchema(): void {
  getGovernanceStorage().write('ensureBuildWorkerSchema', (db) => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS solomon_build_program_specs (
        programId TEXT PRIMARY KEY,
        tenantId TEXT NOT NULL,
        specJson TEXT NOT NULL,
        attachedBy TEXT NOT NULL,
        attachedAt TEXT NOT NULL,
        updatedAt TEXT NOT NULL
      )
    `);
    db.exec('CREATE INDEX IF NOT EXISTS idx_build_program_specs_tenant ON solomon_build_program_specs(tenantId, programId)');
    db.exec(`
      CREATE TABLE IF NOT EXISTS solomon_build_worker_runs (
        runId TEXT PRIMARY KEY,
        tenantId TEXT NOT NULL,
        workerId TEXT NOT NULL,
        programId TEXT NOT NULL DEFAULT '',
        outcome TEXT NOT NULL,
        reasonCode TEXT NOT NULL,
        reason TEXT NOT NULL,
        resultJson TEXT NOT NULL,
        createdAt TEXT NOT NULL
      )
    `);
    db.exec('CREATE INDEX IF NOT EXISTS idx_build_worker_runs_tenant ON solomon_build_worker_runs(tenantId, createdAt DESC)');
  });
}

function validateFiles(files: unknown, label: string): { ok: true; files: RepoFileEdit[] } | { ok: false; error: string } {
  if (!Array.isArray(files) || files.length === 0) return { ok: false, error: `${label}: at least one file is required.` };
  if (files.length > MAX_FILES) return { ok: false, error: `${label}: more than ${MAX_FILES} files.` };
  const out: RepoFileEdit[] = [];
  for (const file of files) {
    const path = safeRelativePath((file as RepoFileEdit)?.path);
    if (!path || path.split('/').includes('.git')) return { ok: false, error: `${label}: unsafe path "${String((file as RepoFileEdit)?.path)}".` };
    const content = (file as RepoFileEdit)?.content;
    if (typeof content !== 'string' || content.length > MAX_FILE_CHARS) return { ok: false, error: `${label}: ${path} has no content or is too large.` };
    out.push({ path, content });
  }
  return { ok: true, files: out };
}

function validateCommand(command: unknown, label: string): string | null {
  if (command === undefined || command === null || command === '') return null;
  if (typeof command !== 'string') return `${label}: command must be a string.`;
  const first = command.trim().split(/\s+/)[0] ?? '';
  if (!TEST_COMMAND_BINARIES.has(first)) return `${label}: "${first}" is not an allowed test runner (${[...TEST_COMMAND_BINARIES].join(', ')}).`;
  if (/[;&|`$<>]/.test(command)) return `${label}: shell metacharacters are not allowed in a test command.`;
  return null;
}

/**
 * Validate a BuildSpec's SHAPE. An empty acceptanceTests list is a valid shape (it is stored) — the worker is
 * the enforcement point that refuses to build it (ACCEPTANCE_TESTS_REQUIRED).
 */
export function validateBuildSpec(raw: unknown): { ok: true; spec: BuildSpec } | { ok: false; error: string } {
  const input = (raw ?? {}) as Partial<BuildSpec>;
  const specText = typeof input.spec === 'string' ? input.spec.trim() : '';
  if (!specText) return { ok: false, error: 'spec text is required.' };
  if (specText.length > MAX_SPEC_CHARS) return { ok: false, error: `spec exceeds ${MAX_SPEC_CHARS} chars.` };
  const hasRoot = typeof input.repoRoot === 'string' && input.repoRoot.trim().length > 0;
  const hasScaffold = Array.isArray(input.scaffold) && input.scaffold.length > 0;
  if (hasRoot === hasScaffold) return { ok: false, error: 'exactly one of repoRoot or scaffold is required.' };
  if (hasRoot && /^[a-z][a-z0-9+.-]*:\/\//i.test(String(input.repoRoot))) return { ok: false, error: 'repoRoot must be a LOCAL path (remote clone is a separate egress-gated step).' };
  let scaffold: RepoFileEdit[] | undefined;
  if (hasScaffold) {
    const checked = validateFiles(input.scaffold, 'scaffold');
    if (!checked.ok) return checked;
    scaffold = checked.files;
  }
  let components: SpecComponent[] | undefined;
  if (input.components !== undefined) {
    if (!Array.isArray(input.components) || input.components.length === 0) return { ok: false, error: 'components, when given, must be a non-empty plan.' };
    for (const component of input.components) {
      if (!component?.id || !safeRelativePath(component.path)) return { ok: false, error: `component "${String(component?.id)}" has no id or an unsafe path.` };
    }
    const ordered = orderComponents(input.components.map((c) => ({ ...c, dependsOn: Array.isArray(c.dependsOn) ? c.dependsOn : [], acceptance: Array.isArray(c.acceptance) ? c.acceptance : [] })));
    if (!ordered.ok) return { ok: false, error: `component plan invalid (${ordered.error}).` };
    components = ordered.components;
  }
  const rawTests = Array.isArray(input.acceptanceTests) ? input.acceptanceTests : [];
  const acceptanceTests: BuildSpecAcceptanceTest[] = [];
  const seen = new Set<string>();
  for (const test of rawTests) {
    const componentId = typeof test?.componentId === 'string' ? test.componentId.trim() : '';
    if (!componentId) return { ok: false, error: 'every acceptance test names its componentId.' };
    if (seen.has(componentId)) return { ok: false, error: `duplicate acceptance tests for "${componentId}".` };
    seen.add(componentId);
    if (components && !components.some((c) => c.id === componentId)) return { ok: false, error: `acceptance tests name unknown component "${componentId}".` };
    const files = validateFiles(test.files, `acceptance tests for ${componentId}`);
    if (!files.ok) return files;
    const commandError = validateCommand(test.command, `acceptance tests for ${componentId}`);
    if (commandError) return { ok: false, error: commandError };
    acceptanceTests.push({ componentId, files: files.files, ...(test.command ? { command: test.command.trim() } : {}) });
  }
  const assemblyError = validateCommand(input.assemblyTestCommand, 'assemblyTestCommand');
  if (assemblyError) return { ok: false, error: assemblyError };
  const maxAttempts = input.maxAttemptsPerComponent === undefined ? undefined : Math.max(1, Math.min(8, Math.floor(Number(input.maxAttemptsPerComponent) || 1)));
  return {
    ok: true,
    spec: {
      spec: specText,
      ...(hasRoot ? { repoRoot: resolve(String(input.repoRoot).trim()) } : {}),
      ...(scaffold ? { scaffold } : {}),
      ...(components ? { components } : {}),
      acceptanceTests,
      ...(input.assemblyTestCommand ? { assemblyTestCommand: input.assemblyTestCommand.trim() } : {}),
      ...(maxAttempts !== undefined ? { maxAttemptsPerComponent: maxAttempts } : {}),
    },
  };
}

export type AttachBuildSpecResult =
  | { ok: true; record: BuildSpecRecord; auditEventId: string }
  | { ok: false; code: 'PROGRAM_NOT_FOUND' | 'PROGRAM_NOT_EDITABLE' | 'BUILD_SPEC_INVALID' | 'ACTOR_REQUIRED'; reason: string; auditEventId: string };

/** Attach (or replace) a program's BuildSpec. Only while the program is DRAFT / QUEUED / BLOCKED. Audited. */
export function attachBuildSpec(input: { tenantId: string; programId: string; spec: unknown; attachedBy: string }): AttachBuildSpecResult {
  ensureBuildWorkerSchema();
  const tenantId = requireTenant(input.tenantId);
  const attachedBy = String(input.attachedBy ?? '').trim();
  const programId = String(input.programId ?? '').trim();
  const refuse = (code: Exclude<AttachBuildSpecResult, { ok: true }>['code'], reason: string): AttachBuildSpecResult => ({
    ok: false, code, reason,
    auditEventId: appendAuditEvent({ tenantId, userId: attachedBy || 'unidentified', mutationType: 'build_program.spec_refused', entityType: 'build_program', entityId: programId || 'unknown', operation: 'build_program.spec_refused', payload: { code, reason } }).eventId,
  });
  if (!attachedBy) return refuse('ACTOR_REQUIRED', 'attachedBy is required.');
  const program = programId ? getBuildProgram({ tenantId, programId }) : undefined;
  if (!program) return refuse('PROGRAM_NOT_FOUND', `Build program "${programId}" was not found for tenant "${tenantId}".`);
  if (!['DRAFT', 'QUEUED', 'BLOCKED'].includes(program.status)) return refuse('PROGRAM_NOT_EDITABLE', `A ${program.status} program's BuildSpec cannot be changed.`);
  const checked = validateBuildSpec(input.spec);
  if (!checked.ok) return refuse('BUILD_SPEC_INVALID', checked.error);
  const at = nowIso();
  getGovernanceStorage().write('attachBuildSpec', (db) => {
    db.prepare(`
      INSERT INTO solomon_build_program_specs (programId, tenantId, specJson, attachedBy, attachedAt, updatedAt)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(programId) DO UPDATE SET specJson = excluded.specJson, attachedBy = excluded.attachedBy, updatedAt = excluded.updatedAt
      WHERE solomon_build_program_specs.tenantId = excluded.tenantId
    `).run(program.programId, tenantId, JSON.stringify(checked.spec), attachedBy, at, at);
  });
  const record = getBuildSpec({ tenantId, programId: program.programId });
  if (!record) return refuse('PROGRAM_NOT_FOUND', 'The BuildSpec could not be stored for this tenant.');
  const auditEventId = appendAuditEvent({
    tenantId, userId: attachedBy, mutationType: 'build_program.spec_attached', entityType: 'build_program', entityId: program.programId, operation: 'build_program.spec_attached',
    payload: {
      acceptanceTests: checked.spec.acceptanceTests.map((t) => ({ componentId: t.componentId, files: t.files.map((f) => f.path) })),
      components: checked.spec.components?.map((c) => c.id) ?? null,
      repo: checked.spec.repoRoot ? 'repoRoot' : 'scaffold',
    },
  }).eventId;
  return { ok: true, record, auditEventId };
}

export function getBuildSpec(input: { tenantId: string; programId: string }): BuildSpecRecord | undefined {
  ensureBuildWorkerSchema();
  const tenantId = requireTenant(input.tenantId);
  const row = getGovernanceStorage().read('getBuildSpec', (db) => db.prepare(
    'SELECT * FROM solomon_build_program_specs WHERE tenantId = ? AND programId = ?',
  ).get(tenantId, input.programId) as SqlRow | undefined);
  if (!row) return undefined;
  let spec: BuildSpec;
  try { spec = JSON.parse(str(row, 'specJson')) as BuildSpec; } catch { return undefined; }
  return { programId: str(row, 'programId'), tenantId: str(row, 'tenantId'), spec, attachedBy: str(row, 'attachedBy'), attachedAt: str(row, 'attachedAt'), updatedAt: str(row, 'updatedAt') };
}

// ── The worker ─────────────────────────────────────────────────────────────────────────────────

export type BuildWorkerOutcome = 'IDLE' | 'COMPLETE' | 'READY_FOR_REVIEW' | 'BLOCKED' | 'REQUEUED';
export type BuildWorkerReasonCode =
  | 'NOTHING_CLAIMABLE'
  | 'VALIDATED'
  | 'ACCEPTANCE_TESTS_REQUIRED'
  | 'BUILD_SPEC_INVALID'
  | 'REPO_UNAVAILABLE'
  | 'BUILD_BLOCKED'
  | 'EXHAUSTED'
  | 'UNVERIFIED'
  | 'ASSEMBLY_FAILED'
  | 'ACCEPTANCE_TESTS_TAMPERED'
  | 'DEFERRED_RETRYABLE'
  | 'COMPLETION_REFUSED'
  | 'WORKER_ERROR';

export interface BuildWorkerSubtaskRecord {
  fanoutRunId: string;
  subtaskId: string;
  capability: string;
  status: string;
  reason: string;
  chainIntact: boolean;
}

export interface BuildWorkerRunResult {
  runId: string;
  tenantId: string;
  workerId: string;
  outcome: BuildWorkerOutcome;
  reasonCode: BuildWorkerReasonCode;
  reason: string;
  programId: string | null;
  lifecycleId: string | null;
  sessionId: string | null;
  sandboxPath: string | null;
  buildStatus: BuildToSpecResult['status'] | null;
  components: Array<{ id: string; truth: string; attempts: number; reason: string }>;
  receiptId: string | null;
  vaultId: string | null;
  vaultStatus: string | null;
  commit: string | null;
  subtasks: BuildWorkerSubtaskRecord[];
  auditEventIds: string[];
}

export interface KingmakerBuildWorkerDeps {
  /** Vault for lifecycle promotion (STAGED). Absent → the program completes but is not promoted (reported). */
  vault?: VaultStore;
  /** Coder generator (default: the sovereign local coder under the coder-slot contract). */
  generate?: RepoRepairGenerator;
  /** Decomposition model when the BuildSpec carries no plan (default: the local coder; null = heuristic). */
  decompositionModel?: StructuredModelCall | null;
  /** Sync or async (RepoTestRunner); every call is awaited. */
  runTests?: RepoTestRunner;
  /** Wall-clock limit per coder sub-task (default 10 minutes). */
  coderCallTimeoutMs?: number;
  signal?: AbortSignal;
}

export interface RunKingmakerBuildWorkerInput {
  tenantId: string;
  workerId: string;
  deps?: KingmakerBuildWorkerDeps;
  /** Who triggered this iteration (e.g. the ROOT operator on the route) — recorded, never used as an approver. */
  triggeredBy?: string;
  /**
   * Claim ONLY this program (the one a `build_program.claimable` event announced). Absent → the oldest claimable
   * QUEUED program in the tenant (the ROOT run-once route drains the queue that way). With it set, an older
   * QUEUED program — declined, deferred, left over from a kill-switch-off period or a lost announcement — can never
   * take the announced program's run, and if the announced program is no longer claimable the run is IDLE.
   */
  programId?: string;
}

/** Whether the worker may claim a program: no founder gate of any kind, and never a RED lifecycle. */
export function buildWorkerMayClaim(program: BuildProgramRecord, workstreams: Array<{ gateKind: string }>): boolean {
  if (workstreams.some((ws) => ws.gateKind === 'FOUNDER_REVIEW')) return false;
  if (program.source.startsWith('founder_review:')) return false;
  const lifecycle = findKingmakerLifecycleByProgram({ tenantId: program.tenantId, programId: program.programId });
  return lifecycle?.riskClass !== 'RED';
}

function git(cwd: string, args: string[]): { ok: boolean; stderr: string } {
  const r = spawnSync('git', ['-C', cwd, '-c', 'user.email=solomon-build-worker@local', '-c', 'user.name=Solomon Build Worker', ...args], { encoding: 'utf8' });
  return { ok: r.status === 0, stderr: String(r.stderr ?? '') };
}

function materializeScaffold(tenantId: string, programId: string, files: RepoFileEdit[]): { ok: true; path: string } | { ok: false; reason: string } {
  const safeTenant = tenantId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64) || 'tenant';
  const dir = join(getDataRoot(), 'build-worker-scaffolds', safeTenant, `${programId.replace(/[^a-zA-Z0-9_-]/g, '_')}-${Date.now().toString(36)}`);
  mkdirSync(dir, { recursive: true });
  if (!git(dir, ['init', '-q']).ok) return { ok: false, reason: 'git init failed for the scaffold.' };
  const root = resolve(dir);
  for (const file of files) {
    const target = resolve(root, file.path);
    if (!target.startsWith(root + sep)) return { ok: false, reason: `scaffold path escapes: ${file.path}` };
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, file.content, 'utf8');
  }
  if (!git(dir, ['add', '-A']).ok) return { ok: false, reason: 'git add failed for the scaffold.' };
  const committed = git(dir, ['commit', '-q', '-m', 'scaffold (Kingmaker build worker)']);
  if (!committed.ok) return { ok: false, reason: `scaffold commit failed: ${committed.stderr.slice(0, 160)}` };
  return { ok: true, path: dir };
}

function openSandbox(tenantId: string, workerId: string, programId: string, spec: BuildSpec): { ok: true; session: RepoEditSession } | { ok: false; reason: string } {
  let repoPath: string;
  if (spec.scaffold?.length) {
    const scaffold = materializeScaffold(tenantId, programId, spec.scaffold);
    if (!scaffold.ok) return scaffold;
    repoPath = scaffold.path;
  } else {
    repoPath = String(spec.repoRoot ?? '');
  }
  const attached = attachLocalRepository({ tenantId, userId: workerId, localPath: repoPath });
  if (!attached.ok) return { ok: false, reason: attached.message };
  const opened = openRepoEditSession({ tenantId, userId: workerId, repoId: attached.repo.id });
  if (!opened.ok) return { ok: false, reason: opened.message };
  return { ok: true, session: opened.session };
}

/**
 * The worker's sub-task authorizer (fail-closed; the orchestrator's hard floor already refuses money /
 * credential side effects). It admits exactly two heavy, side-effect-free capabilities for THIS worker in
 * THIS tenant: `spec-decompose` (no file access) and `code-build` whose copyPath is this run's sandboxed
 * edit-session copy under the repo-workspaces root. Everything else is denied with a reason.
 */
export function createBuildWorkerAuthorizer(input: { tenantId: string; workerId: string; sandboxRoot: string }): SubtaskAuthorizer {
  const sandboxRoot = resolve(input.sandboxRoot);
  const workspacesRoot = resolve(getRepoWorkspacesDir());
  return (task, who) => {
    if (who.tenantId !== input.tenantId || who.userId !== input.workerId) return { allowed: false, reason: 'PRINCIPAL_MISMATCH: only this worker, in this tenant, may run its sub-tasks.' };
    if ((task.sideEffect ?? 'none') !== 'none') return { allowed: false, reason: `SIDE_EFFECT_REFUSED: the build worker runs no ${task.sideEffect} actions (no money, credentials or outward writes).` };
    if (task.weight !== 'heavy') return { allowed: false, reason: 'WEIGHT: coder calls are heavy sub-tasks.' };
    if (task.capability === 'spec-decompose') return { allowed: true, reason: 'spec decomposition for this program (no file access).' };
    if (task.capability !== 'code-build') return { allowed: false, reason: `CAPABILITY_REFUSED: "${task.capability}" is not code-build.` };
    const taskInput = task.input as Partial<RepoRepairGeneratorInput> | undefined;
    if (taskInput?.tenantId !== input.tenantId) return { allowed: false, reason: 'TENANT_MISMATCH: code-build for another tenant.' };
    const copy = resolve(String(taskInput?.copyPath ?? ''));
    if (copy !== sandboxRoot || !copy.startsWith(workspacesRoot + sep)) return { allowed: false, reason: `SANDBOX_ONLY: code-build is allowed only inside this worker's sandboxed copy (${sandboxRoot}).` };
    return { allowed: true, reason: 'code-build inside the worker sandbox.' };
  };
}

function isDeferral(error: unknown): boolean {
  const e = error as { code?: unknown; retryable?: unknown } | null;
  return Boolean(e && (e.code === 'MEMORY_PRESSURE_DEFERRED' || e.retryable === true));
}

/** Run ONE iteration of the Kingmaker build worker for a tenant. No timers: a caller (route / event) runs it. */
export async function runKingmakerBuildWorkerOnce(input: RunKingmakerBuildWorkerInput): Promise<BuildWorkerRunResult> {
  ensureBuildWorkerSchema();
  const tenantId = requireTenant(input.tenantId);
  const workerId = String(input.workerId ?? '').trim();
  if (!workerId) throw new Error('FAIL_CLOSED: workerId is required — every build is attributable to a worker identity.');
  const deps = input.deps ?? {};
  const runId = generateId('bwr');
  const result: BuildWorkerRunResult = {
    runId, tenantId, workerId, outcome: 'IDLE', reasonCode: 'NOTHING_CLAIMABLE', reason: '',
    programId: null, lifecycleId: null, sessionId: null, sandboxPath: null, buildStatus: null, components: [],
    receiptId: null, vaultId: null, vaultStatus: null, commit: null, subtasks: [], auditEventIds: [],
  };
  const auditRun = (event: string, payload: Record<string, unknown>): void => {
    result.auditEventIds.push(appendAuditEvent({
      tenantId, userId: workerId, mutationType: `build_worker.${event}`, entityType: 'build_program', entityId: result.programId ?? 'none', operation: `build_worker.${event}`,
      payload: { runId, triggeredBy: input.triggeredBy ?? null, ...payload },
    }).eventId);
  };
  const finish = (outcome: BuildWorkerOutcome, reasonCode: BuildWorkerReasonCode, reason: string): BuildWorkerRunResult => {
    result.outcome = outcome;
    result.reasonCode = reasonCode;
    result.reason = reason;
    auditRun('run_finished', {
      outcome, reasonCode, reason, programId: result.programId, lifecycleId: result.lifecycleId, buildStatus: result.buildStatus,
      components: result.components.map((c) => ({ id: c.id, truth: c.truth, attempts: c.attempts })),
      receiptId: result.receiptId, vaultId: result.vaultId, vaultStatus: result.vaultStatus,
      subtasks: result.subtasks.length, subtaskChainsIntact: result.subtasks.every((s) => s.chainIntact),
    });
    getGovernanceStorage().write('recordBuildWorkerRun', (db) => {
      db.prepare('INSERT INTO solomon_build_worker_runs (runId, tenantId, workerId, programId, outcome, reasonCode, reason, resultJson, createdAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(runId, tenantId, workerId, result.programId ?? '', outcome, reasonCode, reason, JSON.stringify(result), nowIso());
    });
    return result;
  };
  const block = (code: BuildWorkerReasonCode, reason: string): BuildWorkerRunResult => {
    const moved = transitionBuildProgram({ tenantId, programId: result.programId!, toStatus: 'BLOCKED', actorId: workerId, reason: `${code}: ${reason}` });
    result.auditEventIds.push(moved.auditEventId);
    return finish('BLOCKED', code, reason);
  };

  // 1. CLAIM — compare-and-swap; founder-gated and RED programs are never eligible. An event-driven run claims
  //    only the program its event announced (targetProgramId), never whichever QUEUED row happens to be oldest.
  const targetProgramId = String(input.programId ?? '').trim() || null;
  const claimed = claimNextQueuedBuildProgram({
    tenantId, workerId,
    eligible: targetProgramId
      ? (program, workstreams) => program.programId === targetProgramId && buildWorkerMayClaim(program, workstreams)
      : buildWorkerMayClaim,
  });
  if (!claimed) {
    return finish('IDLE', 'NOTHING_CLAIMABLE', targetProgramId
      ? `The announced program ${targetProgramId} is no longer claimable (already claimed, moved out of QUEUED, founder-gated or RED); no other program was taken in its place.`
      : 'No claimable QUEUED program for this tenant (founder-gated and RED programs are never claimed by the worker).');
  }
  const program = claimed.program;
  result.programId = program.programId;
  result.auditEventIds.push(claimed.auditEventId);
  const lifecycle = findKingmakerLifecycleByProgram({ tenantId, programId: program.programId });
  result.lifecycleId = lifecycle?.lifecycleId ?? null;
  auditRun('claimed', { programId: program.programId, lifecycleId: result.lifecycleId, riskClass: lifecycle?.riskClass ?? null });

  try {
    // 2. BuildSpec + OPERATOR acceptance tests — or no build at all.
    const record = getBuildSpec({ tenantId, programId: program.programId });
    if (!record || !Array.isArray(record.spec.acceptanceTests) || record.spec.acceptanceTests.length === 0) {
      return block('ACCEPTANCE_TESTS_REQUIRED', record
        ? 'The BuildSpec carries no operator acceptance tests; the worker never builds on model-written tests.'
        : 'No BuildSpec is attached to this program (spec + repo + operator acceptance tests are required before a build).');
    }
    const checked = validateBuildSpec(record.spec);
    if (!checked.ok) return block('BUILD_SPEC_INVALID', checked.error);
    const spec = checked.spec;

    // 3. SANDBOX — an isolated edit-session copy; the source repo is only read.
    const sandbox = openSandbox(tenantId, workerId, program.programId, spec);
    if (!sandbox.ok) return block('REPO_UNAVAILABLE', sandbox.reason);
    const session = sandbox.session;
    const sandboxRoot = resolve(session.copyPath);
    result.sessionId = session.id;
    result.sandboxPath = sandboxRoot;
    auditRun('sandbox_opened', { sessionId: session.id });

    // 4. GOVERNED CODER CALLS — each one a heavy sub-task through the orchestrator.
    const protectedPaths = new Set(spec.acceptanceTests.flatMap((t) => t.files.map((f) => f.path)));
    const principal: Principal = { tenantId, userId: workerId, authority: 'EXECUTE_AUTONOMOUS' };
    const authorize = createBuildWorkerAuthorizer({ tenantId, workerId, sandboxRoot });
    let deferred = false;
    let subtaskSeq = 0;
    const governed = async <T>(capability: 'code-build' | 'spec-decompose', subtaskInput: unknown, exec: (signal: AbortSignal) => Promise<T>): Promise<{ ok: true; value: T } | { ok: false; reason: string }> => {
      subtaskSeq += 1;
      const subtaskId = `${capability}-${subtaskSeq}`;
      // No acquireHeavy seam: the generator itself takes the coder slot (clearance → heavy slot → background
      // lane → keep_alive '0'); acquiring it here too would deadlock the single slot.
      const report = await runGovernedSubagents<T>([{ id: subtaskId, capability, weight: 'heavy', sideEffect: 'none', input: subtaskInput, timeoutMs: deps.coderCallTimeoutMs ?? 10 * 60_000 }], {
        principal,
        authorize,
        executors: {
          [capability]: async (_task, ctx) => {
            try { return { output: await exec(ctx.signal) }; } catch (error) { if (isDeferral(error)) deferred = true; throw error; }
          },
        },
        ...(deps.signal ? { signal: deps.signal } : {}),
        runId: `${runId}:${subtaskId}`,
      });
      const sub = report.results[0];
      const record: BuildWorkerSubtaskRecord = { fanoutRunId: report.runId, subtaskId, capability, status: sub?.status ?? 'failed', reason: sub?.reason ?? report.honestSummary, chainIntact: verifyAuditChain(report.audit as SubagentAuditEvent[]) === null };
      result.subtasks.push(record);
      auditRun('subtask', { ...record, auditHead: report.audit[report.audit.length - 1]?.hash ?? null });
      if (sub?.status === 'succeeded') return { ok: true, value: sub.output as T };
      return { ok: false, reason: `GOVERNED_SUBTASK_${String(sub?.status ?? 'failed').toUpperCase()}: ${sub?.reason ?? report.honestSummary}` };
    };

    const baseGenerate = deps.generate ?? localModelRepairGenerator;
    const generate: RepoRepairGenerator = async (genInput) => {
      const { signal: _ignored, ...plain } = genInput;
      const outcome = await governed('code-build', plain, (signal) => baseGenerate({ ...plain, signal }));
      if (!outcome.ok) return { blocked: true, reason: outcome.reason };
      const candidate = outcome.value;
      if ('blocked' in candidate) return candidate;
      // Model output may never rewrite an operator acceptance test.
      const edits = (candidate.edits ?? []).filter((e) => !protectedPaths.has(safeRelativePath(e.path) ?? e.path));
      const files = (candidate.files ?? []).filter((f) => !protectedPaths.has(safeRelativePath(f.path) ?? f.path));
      const stripped = (candidate.edits?.length ?? 0) + (candidate.files?.length ?? 0) - edits.length - files.length;
      if (stripped > 0) auditRun('acceptance_edit_stripped', { stripped });
      return { ...candidate, edits, files };
    };
    const baseModel = deps.decompositionModel === undefined ? defaultDecompositionModel() : deps.decompositionModel;
    const decompositionModel: StructuredModelCall | null = baseModel
      ? async (prompt, schema) => {
        const outcome = await governed('spec-decompose', { purpose: 'decompose' }, () => baseModel(prompt, schema));
        if (!outcome.ok) throw new Error(outcome.reason);
        return outcome.value;
      }
      : null;

    const acceptance: Record<string, ComponentAcceptance> = {};
    for (const test of spec.acceptanceTests) acceptance[test.componentId] = { files: test.files, ...(test.command ? { command: test.command } : {}) };

    // 5. BUILD-TO-SPEC on the sandbox.
    const built = await buildToSpec({
      tenantId, userId: workerId, sessionId: session.id, spec: spec.spec,
      ...(spec.components ? { components: spec.components } : {}),
      acceptance,
      ...(spec.maxAttemptsPerComponent ? { maxAttemptsPerComponent: spec.maxAttemptsPerComponent } : {}),
      ...(spec.assemblyTestCommand ? { assemblyTestCommand: spec.assemblyTestCommand } : {}),
      ...(deps.signal ? { signal: deps.signal } : {}),
    }, { decompositionModel, generate, ...(deps.runTests ? { runTests: deps.runTests } : {}) });
    result.buildStatus = built.status;
    result.components = built.components.map((c) => ({ id: c.id, truth: c.truth, attempts: c.attempts, reason: c.reason }));
    const summary = built.components.map((c) => `${c.id}=${c.truth}`).join(', ');

    if (deferred) {
      const blocked = transitionBuildProgram({ tenantId, programId: program.programId, toStatus: 'BLOCKED', actorId: workerId, reason: 'DEFERRED_RETRYABLE: memory pressure deferred a coder call' });
      result.auditEventIds.push(blocked.auditEventId);
      // suppressClaimableEvent: a deferral must not re-announce itself and retry in a hot loop while the box
      // is still short of RAM. No LATER event takes it either: an event run claims only the program it announced,
      // and a QUEUED program can only move to IN_PROGRESS or BLOCKED, so it gets no event of its own. It waits
      // QUEUED for the tenant's ROOT run-once route (oldest-first) or a ROOT block-then-unblock (which announces
      // it again), and listQueuedAwaitingOperator surfaces it on GET /build-worker/runs so the operator knows.
      const requeued = transitionBuildProgram({ tenantId, programId: program.programId, toStatus: 'QUEUED', actorId: workerId, reason: 'requeued after a retryable memory-pressure deferral', suppressClaimableEvent: true });
      result.auditEventIds.push(requeued.auditEventId);
      return finish('REQUEUED', 'DEFERRED_RETRYABLE', 'A coder call was deferred by memory pressure (the box needed the RAM); the program is back in the queue, not failed.');
    }

    // 6. Honest outcome — the operator's tests must be the ones that ran.
    for (const file of spec.acceptanceTests.flatMap((t) => t.files)) {
      const onDisk = join(sandboxRoot, file.path);
      if (!existsSync(onDisk) || readFileSync(onDisk, 'utf8') !== file.content) {
        return block('ACCEPTANCE_TESTS_TAMPERED', `The operator acceptance test ${file.path} is not byte-identical on the sandbox copy; no receipt from altered tests.`);
      }
    }
    if (built.status === 'BLOCKED') return block('BUILD_BLOCKED', built.reason);
    const failed = built.components.filter((c) => c.truth === 'FAILED');
    if (failed.length) return block('EXHAUSTED', `Repair budget spent without converging: ${failed.map((c) => c.id).join(', ')} (${summary}). No receipt.`);
    const notTested = built.components.filter((c) => c.truth !== 'TESTED');
    if (notTested.length || built.components.length === 0) return block('UNVERIFIED', `Not every component is TESTED (${summary || 'no components'}); an unproven component never earns a receipt.`);
    if (built.status !== 'COMPLETE' || !built.assembly?.ran || !built.assembly.passed) return block('ASSEMBLY_FAILED', `Every component TESTED but the assembled suite did not pass (${built.assembly?.reason ?? built.reason}).`);

    // 7. The worker's OWN re-run of every component suite and the whole suite — the receipt's evidence.
    const runTests: RepoTestRunner = deps.runTests ?? runRepoEditSessionTests;
    const proofs: BuildValidationProof[] = [];
    const evidence = (t: RepoTestResult, extra: string): string => `${t.command || '(no command)'} → ran=${t.ran} exit=${t.exitCode ?? 'null'}; ${extra}`;
    for (const component of built.components) {
      const command = component.testCommand ?? undefined;
      const rerun = await runTests({ tenantId, sessionId: session.id, testCommand: command });
      proofs.push({ name: `component:${component.id}`, passed: rerun.ran && rerun.passed && component.truth === 'TESTED', evidence: evidence(rerun, `truth=${component.truth}, attempts=${component.attempts}, failed-before-build=true`) });
    }
    const whole = await runTests({ tenantId, sessionId: session.id, testCommand: spec.assemblyTestCommand });
    proofs.push({ name: 'assembly:full-suite', passed: whole.ran && whole.passed, evidence: evidence(whole, `components=${built.components.length}`) });
    if (!proofs.every((p) => p.passed)) {
      return block('ASSEMBLY_FAILED', `The worker's independent re-run did not pass: ${proofs.filter((p) => !p.passed).map((p) => p.name).join(', ')}. No receipt.`);
    }
    const receipt = recordBuildValidationReceipt({ tenantId, programId: program.programId, validatorId: workerId, proofs });
    result.receiptId = receipt.receiptId;
    const committed = commitRepoEditSession({ tenantId, userId: workerId, sessionId: session.id, message: `Kingmaker build worker: ${program.projectName} (${program.programId})` });
    result.commit = committed.ok ? committed.commit : null;

    // 8. READY_FOR_REVIEW → COMPLETE (the lifecycle join when there is one) → Vault STAGED.
    const review = transitionBuildProgram({ tenantId, programId: program.programId, toStatus: 'READY_FOR_REVIEW', actorId: workerId, reason: `validated by receipt ${receipt.receiptId}` });
    result.auditEventIds.push(review.auditEventId);
    if (!review.ok) return block('COMPLETION_REFUSED', `READY_FOR_REVIEW refused: ${review.reason}`);
    const completed = lifecycle
      ? completeLifecycleBuild({ tenantId, lifecycleId: lifecycle.lifecycleId, actorId: workerId, validationReceiptId: receipt.receiptId })
      : transitionBuildProgram({ tenantId, programId: program.programId, toStatus: 'COMPLETE', actorId: workerId, validationReceiptId: receipt.receiptId, reason: 'build worker validation' });
    result.auditEventIds.push(completed.auditEventId);
    if (!completed.ok) {
      // A gate other than the receipt still stands (e.g. a PUBLIC_RELEASE_REVIEW on a non-lifecycle program):
      // the program waits in READY_FOR_REVIEW with its receipt — honest, not faked complete.
      return finish('READY_FOR_REVIEW', 'COMPLETION_REFUSED', `Validated (receipt ${receipt.receiptId}) but COMPLETE was refused: ${completed.reason}`);
    }
    if (lifecycle && deps.vault) {
      const promoted = promoteLifecycleToVault({ tenantId, lifecycleId: lifecycle.lifecycleId, vault: deps.vault, promotedBy: workerId });
      result.auditEventIds.push(promoted.auditEventId);
      if (promoted.ok) {
        result.vaultId = promoted.entry.vaultId;
        result.vaultStatus = promoted.entry.status;
      } else {
        return finish('COMPLETE', 'VALIDATED', `COMPLETE with receipt ${receipt.receiptId}; Vault promotion refused: ${promoted.reason}`);
      }
    }
    const vaultNote = result.vaultId
      ? ` Promoted to the Vault as ${result.vaultStatus} (${result.vaultId}); approve / canon / release still require distinct human approvers.`
      : lifecycle ? ' No Vault store was supplied, so it was not promoted.' : ' Not a lifecycle program, so there is no Vault promotion.';
    return finish('COMPLETE', 'VALIDATED', `All ${built.components.length} component(s) TESTED and the full suite passed; receipt ${receipt.receiptId}.${vaultNote}`);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const current = getBuildProgram({ tenantId, programId: program.programId });
    if (current && current.status !== 'COMPLETE' && current.status !== 'BLOCKED') return block('WORKER_ERROR', message);
    return finish(current?.status === 'COMPLETE' ? 'COMPLETE' : 'BLOCKED', 'WORKER_ERROR', message);
  }
}

export function listBuildWorkerRuns(tenantIdInput: string, limit = 50): BuildWorkerRunResult[] {
  ensureBuildWorkerSchema();
  const tenantId = requireTenant(tenantIdInput);
  return getGovernanceStorage().read('listBuildWorkerRuns', (db) => (db.prepare(
    'SELECT resultJson FROM solomon_build_worker_runs WHERE tenantId = ? ORDER BY createdAt DESC LIMIT ?',
  ).all(tenantId, Math.max(1, Math.min(500, Math.floor(limit)))) as SqlRow[]).flatMap((row) => {
    try { return [JSON.parse(str(row, 'resultJson')) as BuildWorkerRunResult]; } catch { return []; }
  }));
}

// ── EVENT-DRIVEN AUTORUN — one iteration per claimable event, serialized, no timers ───────────────
//
// The queue announces `build_program.claimable` (build-program-queue-runtime) when a program becomes QUEUED:
// GREEN lifecycle entry, YELLOW brief approval, founder approval, or BLOCKED → QUEUED. Each event schedules
// exactly ONE runKingmakerBuildWorkerOnce for that event's tenant AND that event's program: the run claims only
// the announced program, so an older QUEUED row (a declined spec-less unblock, a silent deferral requeue, a
// kill-switch-off backlog, a lost announcement) can never spend another program's event. Such a leftover waits
// for its own next event — which only a ROOT block-then-unblock (in-tenant, with a BuildSpec) produces for a
// QUEUED program — or the ROOT run-once route, which drains oldest-first; listQueuedAwaitingOperator lists every
// such leftover so the operator can see it (GET /build-worker/runs). Nothing polls and nothing re-arms itself:
// no event, no run.
//
//   * ONE serialized tail for BOTH paths. The event autorun and the ROOT run-once route (enqueueKingmakerWorkerRun)
//     chain on the same promise, so at most one worker iteration is in flight in this process whichever path
//     started it (the box has one heavy coder slot, and the sandbox build/test phases must not overlap either);
//     maxConcurrentObserved covers both paths. A burst of N events is N runs, strictly one at a time.
//   * Kill switch: SOLOMON_KINGMAKER_WORKER_AUTORUN=0 (read per event, so it takes effect without a restart).
//     A skipped event is audited, and the program stays QUEUED for the ROOT run-once route.
//   * An operator UNBLOCK/REQUEUE starts a build only for a ROOT operator acting in their OWN tenant — the same
//     authority the worker's routes demand (resolveBuildWorkerRouteTenant: run-once, spec and runs refuse a ROOT
//     whose home tenant is not the tenant it names). The event's actorAuthority is server-built from the mover's
//     authenticated session (never a body field or header); a non-ROOT account, a ROOT whose home tenant is another
//     tenant, or a runtime caller with no session binding is declined (ROOT_IN_TENANT_REQUIRED, audited) and the
//     program waits QUEUED for the ROOT run-once route. Moving a program to QUEUED is not a licence to build it.
//   * BLOCKED → QUEUED without a BuildSpec carrying operator acceptance tests is not claimable work: the worker
//     would only re-block it (ACCEPTANCE_TESTS_REQUIRED), so that event is declined, audited, and nothing runs.
//     A freshly created program IS run (it can carry no BuildSpec yet, so that run records BLOCKED honestly and
//     never reaches a model).
//   * A program the worker may never claim (founder-gated, founder-approved RED) is declined the same way
//     (OPERATOR_ATTENDED): RED builds stay operator-attended even after founder approval.

export const KINGMAKER_WORKER_AUTORUN_SUBSCRIBER_ID = 'kingmaker-build-worker.autorun' as const;
export const KINGMAKER_WORKER_AUTORUN_ENV = 'SOLOMON_KINGMAKER_WORKER_AUTORUN' as const;
export const KINGMAKER_BUILD_WORKER_ID = 'kingmaker-build-worker' as const;

/** Claimable-event causes that record an OPERATOR moving a program into QUEUED (vs. a governed creation/approval). */
const OPERATOR_QUEUE_CAUSES = new Set(['unblocked', 'requeued']);

export function kingmakerWorkerAutorunEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return String(env[KINGMAKER_WORKER_AUTORUN_ENV] ?? '').trim() !== '0';
}

export interface KingmakerWorkerAutorunConfig {
  workerId?: string;
  /** Deps for each run, resolved at run time (e.g. the process-wide shared Vault). */
  deps?: () => KingmakerBuildWorkerDeps;
  /** Observer for each finished run (tests, telemetry). */
  onRun?: (run: BuildWorkerRunResult, event: SystemEventEnvelope) => void;
}

/** The config the autorun was installed with: enqueueKingmakerWorkerRun builds with the same deps. */
let installedAutorunConfig: KingmakerWorkerAutorunConfig = {};
let workerTail: Promise<void> = Promise.resolve();
let scheduledTotal = 0;
let scheduledByEvent = 0;
let scheduledDirect = 0;
let runsInFlight = 0;
let maxConcurrentRuns = 0;
/** Event runs scheduled on the tail for a (tenant, program) that have not finished yet. */
const pendingEventRuns = new Map<string, number>();

function pendingEventRunKey(tenantId: string, programId: string): string {
  return `${tenantId.trim()}\u0000${programId.trim()}`;
}

export interface KingmakerWorkerAutorunState {
  /** Every worker iteration scheduled on the ONE serialized tail (event autorun + ROOT run-once). */
  scheduled: number;
  /** Of which: scheduled by a `build_program.claimable` event. */
  scheduledByEvent: number;
  /** Of which: scheduled by a direct caller (the ROOT run-once route). */
  scheduledDirect: number;
  inFlight: number;
  /** The highest number of runs ever observed in flight at once, across BOTH paths. Serialization keeps it at 1. */
  maxConcurrentObserved: number;
}

export function kingmakerWorkerAutorunState(): KingmakerWorkerAutorunState {
  return { scheduled: scheduledTotal, scheduledByEvent, scheduledDirect, inFlight: runsInFlight, maxConcurrentObserved: maxConcurrentRuns };
}

/** Resolves once every run scheduled so far (either path) has finished (tests and graceful shutdown; never a poll). */
export function whenKingmakerWorkerIdle(): Promise<void> {
  return workerTail;
}

/** Chain one unit of worker work on the process-wide tail; it starts only after every earlier unit settled. */
function enqueueSerialized<T>(work: () => Promise<T>): Promise<T> {
  const run = workerTail.then(async () => {
    runsInFlight += 1;
    maxConcurrentRuns = Math.max(maxConcurrentRuns, runsInFlight);
    try {
      return await work();
    } finally {
      runsInFlight -= 1;
    }
  });
  // The tail never rejects (one failed run must not wedge every later one); the caller still sees the rejection.
  workerTail = run.then(() => undefined, () => undefined);
  return run;
}

/**
 * Run ONE worker iteration on the SAME serialized tail the event autorun uses and resolve with its result. The ROOT
 * run-once route calls this — never runKingmakerBuildWorkerOnce directly — so a direct run waits for an in-flight
 * event run (and an event run waits for it) instead of overlapping it. Absent deps → the installed autorun's deps
 * (the operating router installs the process-wide shared Vault), resolved when the run starts.
 */
export function enqueueKingmakerWorkerRun(input: RunKingmakerBuildWorkerInput): Promise<BuildWorkerRunResult> {
  scheduledTotal += 1;
  scheduledDirect += 1;
  return enqueueSerialized(() => runKingmakerBuildWorkerOnce({ ...input, deps: input.deps ?? installedAutorunConfig.deps?.() ?? {} }));
}

function auditAutorun(event: SystemEventEnvelope, workerId: string, mutation: string, payload: Record<string, unknown>): void {
  try {
    appendAuditEvent({
      tenantId: event.tenantId, userId: workerId, mutationType: `build_worker.${mutation}`, entityType: 'build_program',
      entityId: String(event.payload?.programId ?? 'none'), operation: `build_worker.${mutation}`, payload: { eventId: event.id, ...payload },
    });
  } catch { /* the audit chain is unavailable; the decision itself is still returned to the bus */ }
}

/** The verified session binding the queue put on the event (null when the mover had none). Never the event userId. */
function eventActorAuthority(event: SystemEventEnvelope): { role: string; homeTenantId: string } | null {
  const raw = event.payload?.actorAuthority as { role?: unknown; homeTenantId?: unknown } | null | undefined;
  if (!raw || typeof raw !== 'object') return null;
  const role = typeof raw.role === 'string' ? raw.role.trim() : '';
  const homeTenantId = typeof raw.homeTenantId === 'string' ? raw.homeTenantId.trim() : '';
  return role && homeTenantId ? { role, homeTenantId } : null;
}

/** The subscriber body, exported so a test can hand it an envelope directly. */
export function handleBuildProgramClaimableEvent(event: SystemEventEnvelope, config: KingmakerWorkerAutorunConfig = {}): { handled: boolean; detail: string } {
  const workerId = config.workerId ?? KINGMAKER_BUILD_WORKER_ID;
  const programId = String(event.payload?.programId ?? '');
  const cause = String(event.payload?.cause ?? '');
  if (!kingmakerWorkerAutorunEnabled()) {
    auditAutorun(event, workerId, 'autorun_disabled', { programId, cause, env: `${KINGMAKER_WORKER_AUTORUN_ENV}=0` });
    return { handled: false, detail: `${KINGMAKER_WORKER_AUTORUN_ENV}=0: autorun is switched off; the program stays QUEUED for the ROOT run-once route.` };
  }
  if (!event.tenantId?.trim()) return { handled: false, detail: 'FAIL_CLOSED: the claimable event carries no tenant.' };
  // An event announces ONE program and runs for that program only. Without a programId there is nothing to
  // target, and falling back to "the oldest QUEUED program" is exactly how an announced program got stranded.
  if (!programId.trim()) {
    auditAutorun(event, workerId, 'autorun_declined', { programId, cause, reason: 'NO_PROGRAM_ID' });
    return { handled: false, detail: 'FAIL_CLOSED: the claimable event names no program, so there is nothing to target (the ROOT run-once route drains the queue).' };
  }
  // A program the worker may never claim (founder-gated, founder-approved RED, a RED lifecycle) is operator-
  // attended work: running an iteration for it would only find nothing to do, so the event is declined here.
  const announced = getBuildProgram({ tenantId: event.tenantId, programId });
  if (announced && !buildWorkerMayClaim(announced, listBuildWorkstreams(announced.programId))) {
    auditAutorun(event, workerId, 'autorun_declined', { programId, cause, reason: 'OPERATOR_ATTENDED' });
    return { handled: false, detail: 'Founder-gated or RED work is operator-attended: the build worker never claims it, so no run.' };
  }
  // An operator moving a program into QUEUED starts a build only with the authority the run-once route demands
  // (resolveBuildWorkerRouteTenant): a ROOT operator, in their own tenant. Anyone else's unblock queues the program
  // for that tenant's ROOT run-once route — no run.
  if (OPERATOR_QUEUE_CAUSES.has(cause)) {
    const authority = eventActorAuthority(event);
    if (!authority || authority.role !== 'ROOT' || authority.homeTenantId !== event.tenantId.trim()) {
      auditAutorun(event, workerId, 'autorun_declined', {
        programId, cause, reason: 'ROOT_IN_TENANT_REQUIRED', movedBy: event.userId,
        actorRole: authority?.role ?? null, actorHomeTenantId: authority?.homeTenantId ?? null,
      });
      return {
        handled: false,
        detail: authority
          ? `ROOT_IN_TENANT_REQUIRED: a ${authority.role} session from tenant ${authority.homeTenantId} moved this program to QUEUED; only a ROOT operator in tenant ${event.tenantId} starts a build that way, so it waits for the ROOT run-once route.`
          : 'ROOT_IN_TENANT_REQUIRED: this program was moved to QUEUED with no verified session binding; it waits for the ROOT run-once route.',
      };
    }
  }
  if (cause === 'unblocked') {
    const record = getBuildSpec({ tenantId: event.tenantId, programId });
    if (!record || !Array.isArray(record.spec.acceptanceTests) || record.spec.acceptanceTests.length === 0) {
      auditAutorun(event, workerId, 'autorun_declined', { programId, cause, reason: 'NO_BUILD_SPEC' });
      return { handled: false, detail: 'Unblocked without a BuildSpec carrying operator acceptance tests: not claimable work, so no run (attach one, then unblock).' };
    }
  }
  scheduledTotal += 1;
  scheduledByEvent += 1;
  const position = scheduledTotal;
  const pendingKey = pendingEventRunKey(event.tenantId, programId);
  pendingEventRuns.set(pendingKey, (pendingEventRuns.get(pendingKey) ?? 0) + 1);
  void enqueueSerialized(async () => {
    try {
      const run = await runKingmakerBuildWorkerOnce({ tenantId: event.tenantId, workerId, programId, triggeredBy: `event:${event.id}`, deps: config.deps?.() ?? {} });
      config.onRun?.(run, event);
    } catch (error) {
      auditAutorun(event, workerId, 'autorun_error', { programId, cause, error: error instanceof Error ? error.message : String(error) });
    } finally {
      const left = (pendingEventRuns.get(pendingKey) ?? 1) - 1;
      if (left > 0) pendingEventRuns.set(pendingKey, left); else pendingEventRuns.delete(pendingKey);
    }
  });
  return { handled: true, detail: `Scheduled one build-worker iteration for tenant ${event.tenantId} (worker run #${position}, serialized).` };
}

/**
 * Subscribe the build worker to `build_program.claimable`. Idempotent: the bus keys subscribers by id, so a
 * second install replaces the first (it never doubles the runs per event). The installed deps are also what
 * enqueueKingmakerWorkerRun (the ROOT run-once route) builds with when it is given none.
 */
export function installKingmakerBuildWorkerAutorun(config: KingmakerWorkerAutorunConfig = {}): void {
  installedAutorunConfig = config;
  subscribeSystemEvent(KINGMAKER_WORKER_AUTORUN_SUBSCRIBER_ID, BUILD_PROGRAM_CLAIMABLE_EVENT, (event) => handleBuildProgramClaimableEvent(event, config));
}

// ── QUEUED, BUT NO EVENT WILL TAKE IT — the operator's signal ─────────────────────────────────────────
//
// An event run claims only the program it announced, so a QUEUED program with no event run pending on the tail
// is not going to be built by anything automatic: a memory-pressure deferral (requeued without an announcement),
// a declined unblock (no BuildSpec, or not a ROOT in-tenant mover), a kill-switch-off backlog, or a lost
// announcement. Nothing polls for these — they wait for the tenant's ROOT run-once route (oldest-first) or a ROOT
// block-then-unblock. This lists them, oldest first (the order run-once drains), with the last worker run that
// touched each, so GET /build-worker/runs tells the operator they need to act instead of leaving them silent.
// Founder-gated / RED programs are excluded: the worker never claims them (operator-attended by design).

export interface QueuedAwaitingOperator {
  programId: string;
  projectName: string;
  createdAt: string;
  queuedSince: string;
  /** The most recent worker run for this program (e.g. REQUEUED / DEFERRED_RETRYABLE), or null if none ran. */
  lastRun: { runId: string; outcome: BuildWorkerOutcome; reasonCode: BuildWorkerReasonCode; reason: string } | null;
  next: string;
}

export function listQueuedAwaitingOperator(tenantIdInput: string): QueuedAwaitingOperator[] {
  const tenantId = requireTenant(tenantIdInput);
  const queued = listQueuedBuildPrograms(tenantId)
    .filter((program) => !pendingEventRuns.has(pendingEventRunKey(tenantId, program.programId)))
    .filter((program) => buildWorkerMayClaim(program, listBuildWorkstreams(program.programId)));
  if (queued.length === 0) return [];
  const runs = listBuildWorkerRuns(tenantId, 500);
  return queued.map((program) => {
    const last = runs.find((run) => run.programId === program.programId) ?? null;
    return {
      programId: program.programId,
      projectName: program.projectName,
      createdAt: program.createdAt,
      queuedSince: program.updatedAt,
      lastRun: last ? { runId: last.runId, outcome: last.outcome, reasonCode: last.reasonCode, reason: last.reason } : null,
      next: 'No event will build this program: a ROOT operator of this tenant runs it with POST /build-worker/run-once (oldest QUEUED first), or blocks and then unblocks it (with a BuildSpec) to announce it again.',
    };
  });
}

// ── ROUTE AUTHORITY — the worker's routes demand what the autorun demands ────────────────────────────────
//
// The event autorun starts an operator's unblock only for a ROOT operator in their OWN tenant. The direct routes
// (POST /build-worker/run-once, POST /build-program/spec, GET /build-worker/runs) must not be a way around that:
// before this, they took the tenant from x-tenant-id, so a ROOT homed in another tenant could attach a spec to,
// build, and list the runs of any tenant's programs by naming it. The tenant a route acts in is the ROOT session's
// HOME tenant. A tenant named by header, body or query that is not that home tenant is refused
// ROOT_IN_TENANT_REQUIRED, audited on the CALLER'S OWN chain (a header never gets to write into another tenant's
// chain). With no tenant named, the route acts in the home tenant — never a silent 'primary' default.

export const BUILD_WORKER_ROUTE_REFUSED_MUTATION = 'build_worker.route_refused' as const;

export type BuildWorkerRouteTenantDecision =
  | { ok: true; tenantId: string }
  | { ok: false; code: 'ROOT_IN_TENANT_REQUIRED'; reason: string; auditEventId: string | null };

export function resolveBuildWorkerRouteTenant(input: {
  /** The route being served, recorded on a refusal (e.g. 'build-worker/run-once'). */
  route: string;
  /** The authenticated ROOT operator (the caller's role has already been checked). */
  operator: string;
  /** The operator's home tenant, from the same session that authenticated them. */
  homeTenantId: string;
  /** The tenant the request named (header, body or query), or null when it named none. */
  requestedTenantId?: string | null;
  /** All explicit claims must agree; an own-tenant header cannot hide a foreign or malformed body/query. */
  requestedTenantIds?: readonly unknown[];
}): BuildWorkerRouteTenantDecision {
  const home = requireTenant(input.homeTenantId);
  const claims = input.requestedTenantIds ?? [input.requestedTenantId];
  const invalid = claims.find((value) => value !== undefined && value !== null
    && (typeof value !== 'string' || (value.trim() !== '' && value.trim() !== home)));
  if (invalid === undefined) return { ok: true, tenantId: home };
  // Malformed objects/arrays are never serialized into the audit or response.
  const requested = typeof invalid === 'string' ? invalid.trim() : null;
  let auditEventId: string | null = null;
  try {
    auditEventId = appendAuditEvent({
      tenantId: home, userId: input.operator, mutationType: BUILD_WORKER_ROUTE_REFUSED_MUTATION, entityType: 'build_worker_route',
      entityId: input.route, operation: BUILD_WORKER_ROUTE_REFUSED_MUTATION,
      payload: { route: input.route, reason: 'ROOT_IN_TENANT_REQUIRED', homeTenantId: home, requestedTenantId: requested,
        ...(requested === null ? { malformedTenantClaim: true } : {}) },
    }).eventId;
  } catch { /* the audit chain is unavailable; the refusal itself still stands */ }
  return {
    ok: false,
    code: 'ROOT_IN_TENANT_REQUIRED',
    reason: `ROOT_IN_TENANT_REQUIRED: this ROOT session belongs to tenant ${home}; operating control acts only in the operator's own tenant and refuses a conflicting or malformed tenant claim.`,
    auditEventId,
  };
}
