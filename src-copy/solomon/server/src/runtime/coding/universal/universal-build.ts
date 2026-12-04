/**
 * Solomon UNIVERSAL BUILDER — spec → TargetStack → scaffold → components → per-language proof.
 * (SOLOMON_UNIVERSAL_BUILDER.md §3.1–§3.5, §5.)
 *
 *   1. SELECT   the stack deterministically (stack-selector); a guessed, weak, conflicting or
 *               ambiguous stack is NOT built on until the operator confirms it (§3.3).
 *   2. PROBE    the stack's toolchain for real. Absent → BLOCKED. Nothing is faked (§3.5).
 *   3. LICENCE  every declared dependency through classifyCodeLicence; one that cannot ship
 *               inside a sold product → BLOCKED before any model call.
 *   4. ADMIT    stacks whose compiler is not light (go, rust) take ONE heavy-job lease for the whole
 *               build (admitHeavyJob): their compiles never co-run with a render or another heavy
 *               job on an 8GB box, and the coder model's own admission passes through it.
 *   5. SCAFFOLD a fresh git project in the stack's layout, attach it, open an edit session
 *               (the build writes only that session's working copy).
 *   6. BUILD    each component through the EXISTING build-to-spec / repair loop — the model is
 *               injected (default: the sovereign local coder), and the loop's test runner is
 *               swapped for this stack's CONTAINED runner (real python unittest / go test /
 *               node --test / cargo test, scrubbed env, timeout that kills the whole process
 *               tree, output caps). A run passes only on the runner's own positive evidence (at
 *               least one test passed, none failed — exit 0 alone is not a pass). The operator's
 *               acceptance tests are the proof, so the model never rewrites them (acceptance-guard):
 *               its writes to them (or to paths that would stand in for them) are refused and
 *               reported, and every run is bracketed by a byte-for-byte check of every operator test
 *               on disk (not keyed by the command, so no spelling of a command turns it off) — a run
 *               during which the code under test changed them proves nothing, counts as a failed
 *               attempt, and the tests are restored. Rust: the builder also owns the crate's target
 *               layout (cargo-layout.ts) — a Cargo.toml that points a test target at another file is
 *               refused, and around every run cargo's own `cargo metadata` must show each acceptance
 *               target built from the operator's tests/<name>.rs (else it is restored; a pass on a
 *               layout cargo did not confirm proves nothing).
 *   7. PROVE    re-run the whole suite (guarded the same way) + the stack's lint / type-check,
 *               contained; re-scan the built manifest for dependencies the model added without a
 *               licence, or a source it substituted under a cleared name. Tests found tampered with
 *               at any point cap the build at PARTIAL (ACCEPTANCE_TAMPERED).
 *   8. REPORT   honest per-component truth (TESTED / UNVERIFIED / FAILED / SKIPPED / BLOCKED)
 *               with the REAL test output behind each verdict, and audit the run.
 *   9. RETAIN   build artefacts (Rust target/) are always removed; the working copy + scaffold are
 *               kept only while there is something to review (COMPLETE / PARTIAL, by default) and
 *               discarded otherwise — or later with discardUniversalBuildWorkspace().
 *
 * Every run — including every BLOCKED early exit and any run that hits an unexpected error — is
 * recorded with appendAuditEvent under the caller's tenant (INTERNAL_ERROR when something threw).
 *
 * Event loop (8GB): every compile / test / lint run, the cargo-metadata layout check, the toolchain
 * probe and the python stdlib-list probe spawn ASYNCHRONOUSLY (the build-to-spec runTests contract
 * accepts a Promise), so a Go/Rust/Python build no longer freezes voice turns, SSE feeds or the UI;
 * proven by tests/universal-builder UB-58 / UB-58b (a ticker keeps firing through a 2 s contained sleep, in the
 * PID-namespace path and the process-group fallback). What stays synchronous is short and bounded:
 * the once-per-process namespace / node-hardening / test-isolation probes (cached, 10–20 s caps,
 * milliseconds in practice) and the scaffold's `git init/add/commit` on a handful of files.
 */

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import { appendAuditEvent } from '../../../storage/db.js';
import { generateId } from '../../../utils/ids.js';
import { getRepoWorkspacesDir } from '../../../utils/runtime-paths.js';
import { classifyCodeLicence, type CodeDependency, type LicenceVerdict } from '../../code-licence-gate.js';
import { describeHeavyRefusal, type HeavyAdmission, type HeavyJobRequest } from '../../heavy-job-admission.js';
import { admitHeavyJobWhenRoom } from '../../paced-heavy-job.js';
import { HEAVY_JOB_RAM_ESTIMATES_MB, runInsideHeldHeavySlot } from '../../heavy-slot-manager.js';
import { attachLocalRepository, detachRepository, getAttachedRepository } from '../../repo-attach-runtime.js';
import { discardRepoEditSession, getRepoEditSession, openRepoEditSession, type RepoFileEdit } from '../../repo-edit-runtime.js';
import { localModelRepairGenerator, type RepoRepairGenerator } from '../../repo-repair-loop.js';
import type { RepoTestResult, RepoTestRunInput } from '../../repo-test-runner.js';
import { normalizeTenantId } from '../../tenant-context.js';
import { strReplaceEdit } from '../aci-tools.js';
import { buildToSpec, type BuildToSpecResult, type ComponentAcceptance, type ComponentTruth } from '../build-to-spec.js';
import { decomposeSpec, type SpecComponent, type StructuredModelCall } from '../spec-decomposer.js';
import { isProtectedPath, normalizeRelPath, protectedFilesFor, pythonStdlibModules, refuseProtectedWrite, restoreProtectedFiles, verifyProtectedFiles, type ProtectedFile } from './acceptance-guard.js';
import { cargoAcceptanceTargetProblems, cargoLayoutPolicyProblems, rustAcceptanceTargets } from './cargo-layout.js';
import { cargoTargetLayout, lintStack, readRegularFile, runContained, trimBuildCache, type Containment, type ContainedRunResult, type LintResult, type TestEvidence } from './contained-runner.js';
import { normalizeDependencyName, readManifestDependencies } from './manifest-scan.js';
import { selectTargetStack, type StackSelection, type StackSelectionInput } from './stack-selector.js';
import { getTargetStack, probeToolchain, type ProbeOptions, type StackId, type TargetStack, type ToolchainProbe } from './target-stack.js';

export { readManifestDependencies } from './manifest-scan.js';

export type UniversalBuildStatus = 'COMPLETE' | 'PARTIAL' | 'FAILED' | 'BLOCKED';
export type UniversalBuildReasonCode =
  | 'OK'
  | 'TENANT_REQUIRED'
  | 'SPEC_REQUIRED'
  | 'STACK_NEEDS_CONFIRMATION'
  | 'TOOLCHAIN_ABSENT'
  | 'LICENCE_BLOCKED'
  | 'HEAVY_JOB_REFUSED'
  | 'SCAFFOLD_FAILED'
  | 'BUILD_BLOCKED'
  | 'BUILD_PARTIAL'
  | 'BUILD_FAILED'
  | 'LINT_FAILED'
  | 'UNDECLARED_DEPENDENCY'
  | 'ACCEPTANCE_TAMPERED'
  | 'INTERNAL_ERROR';

export interface UniversalComponentInput {
  id: string;
  name?: string;
  purpose: string;
  dependsOn?: string[];
  acceptance?: string[];
  /** Override the stack's conventional source path. */
  path?: string;
}

export interface UniversalAcceptance {
  /** Operator-authored test files (never model-written). */
  files: RepoFileEdit[];
  /** Override the stack's test command (its executable and arguments must pass the contained runner's policy). */
  command?: string;
}

/**
 * What stays on disk after the run. Build artefacts (Rust target/) are removed in every case.
 *   'reviewable' (default) — keep the working copy + scaffold only when the build produced something
 *                            to review (COMPLETE / PARTIAL); discard them on FAILED / BLOCKED.
 *   'always'               — keep them (the operator discards with discardUniversalBuildWorkspace).
 *   'never'                — discard them once the report (with its evidence) is written.
 */
export type UniversalRetention = 'reviewable' | 'always' | 'never';

export interface UniversalBuildInput {
  tenantId: string;
  userId: string;
  spec: string;
  projectName?: string;
  /** Operator-chosen stack (skips selection ambiguity). */
  stack?: StackId;
  constraints?: StackSelectionInput['constraints'];
  /** The operator confirmed Solomon's suggested stack (required when the selection is a guess). */
  confirmStack?: boolean;
  components?: UniversalComponentInput[];
  acceptance?: Record<string, UniversalAcceptance>;
  /** Third-party dependencies the build is allowed to declare, with their licences. */
  dependencies?: CodeDependency[];
  maxAttemptsPerComponent?: number;
  testTimeoutMs?: number;
  retain?: UniversalRetention;
  signal?: AbortSignal;
}

export interface UniversalBuildDeps {
  /** The coder model (default: the sovereign local coder through the coder slot). */
  generate?: RepoRepairGenerator;
  decompositionModel?: StructuredModelCall | null;
  /** Toolchain search override (used to prove the absent-toolchain path for real). */
  probeOptions?: ProbeOptions;
  /** Heavy-job admission (default: admitHeavyJobWhenRoom — the one 8GB admission door, waiting for room). */
  admit?: (request: HeavyJobRequest) => Promise<HeavyAdmission>;
}

export interface UniversalComponentReport {
  id: string;
  name: string;
  path: string;
  truth: ComponentTruth;
  reason: string;
  attempts: number;
  testCommand: string | null;
  modelGenerated: boolean;
  /** The last REAL run of this component's acceptance command (null when it never ran). */
  evidence: { command: string; ran: boolean; passed: boolean; exitCode: number | null; reason: string; stdout: string; stderr: string; containment: Containment; tests: TestEvidence | null } | null;
}

/** A model write the builder refused (it targeted the operator's acceptance tests). */
export interface UniversalRefusedWrite {
  attempt: number;
  path: string;
  reason: string;
}

/** The operator's acceptance tests were found changed around a run (and restored). */
export interface UniversalTamperEvent {
  command: string;
  /** before-run: changed since the last check; during-run: the code under test changed them; after-lint: the lint step's run did. */
  when: 'before-run' | 'during-run' | 'after-lint';
  problems: string[];
}

export interface UniversalAdmissionReport {
  admitted: boolean;
  kind: string;
  owner: string;
  estimatedMb: number;
  viaSlot: boolean;
  reason: string | null;
}

export interface UniversalWorkspaceReport {
  policy: UniversalRetention;
  /** Whether the working copy + scaffold are still on disk. */
  retained: boolean;
  /** What was removed after the run (relative descriptions). */
  removed: string[];
}

export interface UniversalBuildResult {
  runId: string;
  status: UniversalBuildStatus;
  reasonCode: UniversalBuildReasonCode;
  reason: string;
  tenantId: string;
  stack: StackId | null;
  stackLabel: string | null;
  selection: StackSelection | null;
  toolchain: ToolchainProbe | null;
  licence: { verdicts: LicenceVerdict[]; blockers: LicenceVerdict[]; undeclared: LicenceVerdict[] };
  admission: UniversalAdmissionReport | null;
  components: UniversalComponentReport[];
  suite: ContainedRunResult | null;
  lint: LintResult | null;
  scaffoldPath: string | null;
  repoId: string | null;
  workingCopy: string | null;
  sessionId: string | null;
  workspace: UniversalWorkspaceReport;
  filesChanged: string[];
  /** Model writes to the operator's acceptance tests (or paths that would stand in for them), refused. */
  refusedWrites: UniversalRefusedWrite[];
  /** Every time the staged acceptance tests were found changed (they were restored each time). */
  acceptanceTampering: UniversalTamperEvent[];
  /**
   * Python: which standard-library module list the acceptance guard used against stand-ins — the target
   * interpreter's own `sys.stdlib_module_names`, or the static CPython 3.11 fallback (null for other stacks).
   */
  pythonStdlib: { source: 'interpreter' | 'static-fallback'; interpreter: string | null; version: string | null; count: number; detail: string } | null;
  buildToSpec: Pick<BuildToSpecResult, 'status' | 'reason'> | null;
  auditEventId: string | null;
}

function git(cwd: string, args: string[]): { ok: boolean; err: string } {
  const r = spawnSync('git', ['-C', cwd, '-c', 'user.email=universal-builder@solomon.local', '-c', 'user.name=Solomon Universal Builder', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  return { ok: r.status === 0, err: String(r.stderr ?? '').slice(0, 300) };
}

const rustModule = (path: string): string | null => /^src\/([a-z0-9_]+)\.rs$/.exec(path)?.[1] ?? null;

/**
 * One spelling of a command for every place it is used: surrounding whitespace trimmed, inner runs collapsed.
 * The contained runner splits on whitespace anyway, so this never changes what runs — it only keeps the
 * command build-to-spec is handed, the key its evidence is stored under and the command run identical.
 */
export function normalizeCommand(command: string | null | undefined): string {
  return String(command ?? '').trim().split(/\s+/).filter(Boolean).join(' ');
}

/** Heavy-job RAM for one compile/test run of a non-light stack (a small library; rustc measured ~110MB here). */
const COMPILE_ESTIMATE_MB: Partial<Record<StackId, number>> = { go: 768, rust: 1536 };

function scaffoldsRoot(): string {
  return join(getRepoWorkspacesDir(), 'universal-scaffolds');
}

/**
 * The tenant's own build cache directory (bounded by trimBuildCache; never shared across tenants).
 * Collision-free: a readable prefix plus sha256 of the EXACT tenant id, so `acme.co` / `acme_co`, or two
 * long ids sharing a prefix, never land in the same directory.
 */
export function universalTenantCacheDir(tenantId: string, name: string): string {
  const readable = tenantId.replace(/[^A-Za-z0-9_-]+/g, '_').slice(0, 40) || 'tenant';
  const digest = createHash('sha256').update(tenantId, 'utf8').digest('hex');
  return join(getRepoWorkspacesDir(), 'universal-cache', `${readable}-${digest}`, name);
}

function isInside(root: string, path: string): boolean {
  try {
    const r = realpathSync(root);
    const p = realpathSync(path);
    const rel = relative(r, p);
    return rel !== '' && !isAbsolute(rel) && !rel.split(sep).includes('..');
  } catch {
    return false;
  }
}

/** Remove a directory only if it is a real directory (a symlink is unlinked, never followed). */
function removeDir(path: string): boolean {
  try {
    const st = lstatSync(path);
    rmSync(path, { recursive: st.isDirectory(), force: true });
    return true;
  } catch {
    return false;
  }
}

/**
 * Discard a universal build's workspace after the operator has reviewed it: the edit session's
 * working copy, the attached scaffold repo record and the scaffold directory. Tenant-scoped: a
 * session or repo of another tenant is untouched, and only a scaffold under the builder's own
 * scaffolds directory is removed. Audited.
 */
export function discardUniversalBuildWorkspace(input: { tenantId: string; userId: string; sessionId?: string | null; repoId?: string | null }): { removed: string[] } {
  const tenantId = normalizeTenantId(input.tenantId);
  const removed: string[] = [];
  if (input.sessionId && getRepoEditSession(tenantId, input.sessionId)) {
    if (discardRepoEditSession(tenantId, input.sessionId).removed) removed.push(`edit session ${input.sessionId} (working copy)`);
  }
  if (input.repoId) {
    const repo = getAttachedRepository(tenantId, input.repoId);
    if (repo) {
      if (isInside(scaffoldsRoot(), repo.path) && removeDir(repo.path)) removed.push('scaffold directory');
      if (detachRepository(tenantId, input.repoId).removed) removed.push(`attached repo ${input.repoId}`);
    }
  }
  appendAuditEvent({
    tenantId, userId: String(input.userId ?? '').trim() || 'solomon-universal-builder', mutationType: 'universal_build.discard', entityType: 'universal_build',
    entityId: input.sessionId ?? input.repoId ?? 'none', operation: 'universal_build.discard', payload: { sessionId: input.sessionId ?? null, repoId: input.repoId ?? null, removed },
  });
  return { removed };
}

// ── the build ───────────────────────────────────────────────────────────────

/** Build a spec in the right language, prove it with that language's own tools, report honestly. */
export async function universalBuild(input: UniversalBuildInput, deps: UniversalBuildDeps = {}): Promise<UniversalBuildResult> {
  const runId = generateId('ubuild');
  const policy: UniversalRetention = input.retain === 'always' || input.retain === 'never' ? input.retain : 'reviewable';
  const result: UniversalBuildResult = {
    runId, status: 'BLOCKED', reasonCode: 'OK', reason: '', tenantId: String(input.tenantId ?? ''),
    stack: null, stackLabel: null, selection: null, toolchain: null,
    licence: { verdicts: [], blockers: [], undeclared: [] }, admission: null,
    components: [], suite: null, lint: null, scaffoldPath: null, repoId: null, workingCopy: null, sessionId: null,
    workspace: { policy, retained: false, removed: [] }, filesChanged: [], refusedWrites: [], acceptanceTampering: [], pythonStdlib: null,
    buildToSpec: null, auditEventId: null,
  };

  let tenantId: string;
  try {
    tenantId = normalizeTenantId(input.tenantId);
  } catch (error) {
    // No tenant → nothing to audit against; refuse without touching storage.
    return { ...result, reasonCode: 'TENANT_REQUIRED', reason: error instanceof Error ? error.message : 'A tenant is required.' };
  }
  result.tenantId = tenantId;
  const userId = String(input.userId ?? '').trim() || 'solomon-universal-builder';

  /** Build artefacts always go; the workspace goes unless the policy keeps it for review. */
  const applyRetention = (status: UniversalBuildStatus): void => {
    const removed: string[] = [];
    if (result.stack === 'rust' && result.workingCopy && existsSync(join(result.workingCopy, 'target')) && removeDir(join(result.workingCopy, 'target'))) removed.push('target/ (Rust build artefacts)');
    const keep = policy === 'always' || (policy === 'reviewable' && (status === 'COMPLETE' || status === 'PARTIAL'));
    if (!keep && (result.sessionId || result.repoId)) {
      if (result.sessionId && discardRepoEditSession(tenantId, result.sessionId).removed) removed.push('working copy');
      if (result.scaffoldPath && existsSync(result.scaffoldPath) && removeDir(result.scaffoldPath)) removed.push('scaffold directory');
      if (result.repoId && detachRepository(tenantId, result.repoId).removed) removed.push('attached scaffold repo record');
    } else if (!keep && result.scaffoldPath && existsSync(result.scaffoldPath) && removeDir(result.scaffoldPath)) {
      removed.push('scaffold directory');
    }
    result.workspace = { policy, retained: keep && Boolean(result.sessionId), removed };
  };

  let audited = false;
  const finish = (status: UniversalBuildStatus, reasonCode: UniversalBuildReasonCode, reason: string): UniversalBuildResult => {
    result.status = status;
    result.reasonCode = reasonCode;
    result.reason = reason;
    try { applyRetention(status); } catch (error) { result.workspace.removed.push(`cleanup failed: ${error instanceof Error ? error.message : String(error)}`); }
    audited = true;
    result.auditEventId = appendAuditEvent({
      tenantId, userId, mutationType: 'universal_build.run', entityType: 'universal_build', entityId: runId, operation: 'universal_build.run',
      payload: {
        status, reasonCode, reason: reason.slice(0, 500), stack: result.stack,
        selection: result.selection ? { source: result.selection.source, requiresConfirmation: result.selection.requiresConfirmation } : null,
        toolchain: result.toolchain ? result.toolchain.required.map((t) => ({ name: t.name, present: t.present, version: t.version })) : null,
        licenceBlockers: result.licence.blockers.map((v) => v.dependency.name),
        undeclaredDependencies: result.licence.undeclared.map((v) => v.dependency.name),
        admission: result.admission ? { admitted: result.admission.admitted, kind: result.admission.kind, estimatedMb: result.admission.estimatedMb } : null,
        components: result.components.map((c) => ({ id: c.id, truth: c.truth, attempts: c.attempts })),
        suite: result.suite ? { ran: result.suite.ran, passed: result.suite.passed, containment: result.suite.containment.level, processTree: result.suite.containment.processTree } : null,
        lint: result.lint ? result.lint.verdict : null,
        refusedWrites: result.refusedWrites.map((w) => w.path).slice(0, 20),
        acceptanceTampering: result.acceptanceTampering.map((t) => ({ when: t.when, problems: t.problems.slice(0, 5) })).slice(0, 10),
        pythonStdlib: result.pythonStdlib ? { source: result.pythonStdlib.source, version: result.pythonStdlib.version, count: result.pythonStdlib.count } : null,
        workspace: { policy, retained: result.workspace.retained, removed: result.workspace.removed },
        spec: String(input.spec ?? '').slice(0, 300),
      },
    }).eventId;
    return result;
  };

  try {
    return await runBuild(input, deps, { runId, tenantId, userId, result, finish });
  } catch (error) {
    // Anything that throws (a crashed coder endpoint, the decomposer, a runner, the file system the
    // model's unconfined code just touched) still ends in an audited, honest BLOCKED — never a lost run.
    if (audited) throw error;
    const message = error instanceof Error ? error.message : String(error);
    return finish('BLOCKED', 'INTERNAL_ERROR', `The build stopped on an unexpected error, so nothing after that point was proven: ${message.slice(0, 400)}`);
  }
}

interface RunContext {
  runId: string;
  tenantId: string;
  userId: string;
  result: UniversalBuildResult;
  finish: (status: UniversalBuildStatus, reasonCode: UniversalBuildReasonCode, reason: string) => UniversalBuildResult;
}

async function runBuild(input: UniversalBuildInput, deps: UniversalBuildDeps, ctx: RunContext): Promise<UniversalBuildResult> {
  const { runId, tenantId, userId, result, finish } = ctx;
  if (!String(input.spec ?? '').trim() && !input.components?.length) return finish('BLOCKED', 'SPEC_REQUIRED', 'A spec or a component plan is required.');

  // 1. SELECT
  const selection = selectTargetStack({ request: input.spec, constraints: { ...(input.constraints ?? {}), ...(input.stack ? { stack: input.stack } : {}) } });
  result.selection = selection;
  const stack = selection.stack;
  const def: TargetStack = getTargetStack(stack);
  result.stack = stack;
  result.stackLabel = def.label;
  if (selection.requiresConfirmation && !input.confirmStack) {
    return finish('BLOCKED', 'STACK_NEEDS_CONFIRMATION', `Suggested stack: ${def.label} (${selection.reasons.join(' ')}). Confirm it (or choose another) before anything is built.`);
  }

  // 2. PROBE
  const toolchain = await probeToolchain(stack, deps.probeOptions);
  result.toolchain = toolchain;
  selection.toolchainPresent = toolchain.present;
  if (!toolchain.present) {
    const missing = toolchain.required.filter((t) => !t.present).map((t) => t.detail ?? t.name).join(' ');
    return finish('BLOCKED', 'TOOLCHAIN_ABSENT', `The ${def.label} toolchain is not available, so nothing was built or tested (UNVERIFIED, not faked). ${missing} Install it to enable this stack.`);
  }

  // 3. LICENCE (declared dependencies)
  const verdicts = (input.dependencies ?? []).map(classifyCodeLicence);
  result.licence.verdicts = verdicts;
  result.licence.blockers = verdicts.filter((v) => !v.bundlable);
  if (result.licence.blockers.length) {
    return finish('BLOCKED', 'LICENCE_BLOCKED', `${result.licence.blockers.length} declared dependenc${result.licence.blockers.length === 1 ? 'y' : 'ies'} cannot ship in a product you sell: ${result.licence.blockers.map((v) => `${v.dependency.name} (${v.class}: ${v.problem ?? v.obligation})`).join('; ')}`);
  }

  // Component plan, mapped onto the stack's file conventions.
  let plan: SpecComponent[];
  if (input.components?.length) {
    plan = input.components.map((c) => ({
      id: c.id, name: c.name ?? c.id, purpose: c.purpose, path: c.path ?? def.conventions.sourcePath(c.id),
      dependsOn: c.dependsOn ?? [], acceptance: c.acceptance ?? [],
    }));
  } else {
    const decomposed = await decomposeSpec({ spec: input.spec, extension: def.conventions.sourceExtensions[0] }, { model: deps.decompositionModel });
    plan = decomposed.components.map((c) => ({ ...c, path: def.conventions.sourcePath(c.id) }));
  }

  // 4. ADMIT: a non-light compiler never co-runs with another heavy job. One lease covers the whole
  // build: it stands in for both sequential spikes (the coder model, whose own admission passes
  // through this held slot, and each compile/test run), so it is budgeted at the larger of the two.
  if (def.sandbox.memoryClass === 'light') return scaffoldBuildProve(input, deps, ctx, def, toolchain, plan);
  const owner = `universal-builder:${stack}:${runId}`;
  const estimatedMb = Math.max(HEAVY_JOB_RAM_ESTIMATES_MB.coderModel, COMPILE_ESTIMATE_MB[stack] ?? 0);
  const attempts = Math.max(1, input.maxAttemptsPerComponent ?? 3);
  const perRunMs = (input.testTimeoutMs ?? 180_000) + 5 * 60_000;
  const maxHoldMs = Math.min(6 * 60 * 60_000, Math.max(30 * 60_000, plan.length * (attempts + 2) * perRunMs));
  // A full slot, a shed or memory pressure make the build WAIT for room (never refused for it). It is not paced:
  // its compiles run detached inside the contained runner's group wrapper, out of the pacer's reach, so the
  // pressure gate still applies to it rather than starting it into pressure unpaced.
  const admission = await (deps.admit ?? ((request: HeavyJobRequest) => admitHeavyJobWhenRoom(request)))({ kind: 'render', estimatedMb, owner, lane: 'background', maxHoldMs, ...(input.signal ? { signal: input.signal } : {}) });
  result.admission = {
    admitted: admission.admitted, kind: admission.kind, owner, estimatedMb: admission.estimatedMb,
    viaSlot: admission.admitted ? admission.viaSlot : false, reason: admission.admitted ? null : describeHeavyRefusal(admission),
  };
  if (!admission.admitted) {
    return finish('BLOCKED', 'HEAVY_JOB_REFUSED', `The ${def.label} build was not started: the 8GB heavy-job admission refused it (${describeHeavyRefusal(admission)}). Nothing was scaffolded, built or tested.`);
  }
  try {
    return admission.viaSlot && !admission.reentrant
      ? await runInsideHeldHeavySlot(owner, 'render', () => scaffoldBuildProve(input, deps, ctx, def, toolchain, plan))
      : await scaffoldBuildProve(input, deps, ctx, def, toolchain, plan);
  } finally {
    admission.release();
  }
}

async function scaffoldBuildProve(input: UniversalBuildInput, deps: UniversalBuildDeps, ctx: RunContext, def: TargetStack, toolchain: ToolchainProbe, plan: SpecComponent[]): Promise<UniversalBuildResult> {
  const { runId, tenantId, userId, result, finish } = ctx;
  const stack = def.id;

  // 5. SCAFFOLD
  const projectName = String(input.projectName ?? '').trim() || 'solomon-app';
  const scaffoldPath = join(scaffoldsRoot(), runId);
  result.scaffoldPath = scaffoldPath;
  try {
    mkdirSync(scaffoldPath, { recursive: true });
    for (const file of def.scaffold(projectName)) {
      mkdirSync(dirname(join(scaffoldPath, file.path)), { recursive: true });
      writeFileSync(join(scaffoldPath, file.path), file.content, 'utf8');
    }
  } catch (error) {
    return finish('BLOCKED', 'SCAFFOLD_FAILED', `The ${def.label} scaffold could not be written: ${error instanceof Error ? error.message : String(error)}`);
  }
  const init = git(scaffoldPath, ['init', '-q']);
  const add = init.ok ? git(scaffoldPath, ['add', '-A']) : init;
  const commit = add.ok ? git(scaffoldPath, ['commit', '-q', '-m', `scaffold: ${def.id}`]) : add;
  if (!commit.ok) return finish('BLOCKED', 'SCAFFOLD_FAILED', `The scaffold could not be committed: ${commit.err}`);
  const attached = attachLocalRepository({ tenantId, userId, localPath: scaffoldPath });
  if (!attached.ok) return finish('BLOCKED', 'SCAFFOLD_FAILED', `The scaffold could not be attached: ${attached.message}`);
  result.repoId = attached.repo.id;
  const opened = openRepoEditSession({ tenantId, userId, repoId: attached.repo.id });
  if (!opened.ok) return finish('BLOCKED', 'SCAFFOLD_FAILED', `No edit session could be opened: ${opened.message}`);
  const session = opened.session;
  result.sessionId = session.id;
  result.workingCopy = session.copyPath;

  // Go's build cache: this tenant's own, bounded.
  const cacheDir = stack === 'go' ? universalTenantCacheDir(tenantId, 'go-build') : undefined;
  if (cacheDir) trimBuildCache(cacheDir);

  // 6. BUILD through the existing build-to-spec / repair loop.
  // Each component's acceptance command names its own source + the sources it (transitively) depends
  // on, so stacks that compile a whole package (Go) prove the component alone.
  const planById = new Map(plan.map((c) => [c.id, c]));
  const sourcesFor = (id: string): string[] => {
    const seen = new Set<string>();
    const out: string[] = [];
    const visit = (cid: string): void => {
      if (seen.has(cid)) return;
      seen.add(cid);
      const c = planById.get(cid);
      if (!c) return;
      c.dependsOn.forEach(visit);
      out.push(c.path);
    };
    visit(id);
    return out;
  };
  // Each command is normalised ONCE, here: the same string is handed to build-to-spec, keys the run evidence and
  // is what the runner splits (an operator's padded / double-spaced command cannot drift from its own key).
  const acceptance: Record<string, ComponentAcceptance> = {};
  for (const [id, acc] of Object.entries(input.acceptance ?? {})) {
    acceptance[id] = { files: acc.files, command: normalizeCommand(acc.command) || normalizeCommand(def.testCommand(acc.files.map((f) => f.path), { sources: sourcesFor(id) })) };
  }

  // The operator's tests are the proof, so the model never gets to rewrite them (acceptance-guard): its writes
  // to them are refused, and every run is bracketed by a byte-for-byte check that restores them.
  const operatorTests: ProtectedFile[] = Object.values(input.acceptance ?? {}).flatMap((acc) => acc.files.map((f) => ({ path: f.path, content: String(f.content ?? '') })));
  const protectedFiles = protectedFilesFor(stack, operatorTests, def.scaffold(projectName));
  // Python: the stand-in check uses the standard-library module list of the interpreter that will run the tests
  // (the static CPython 3.11 list only when that interpreter cannot report its own; the result says which).
  const stdlib = stack === 'python' ? await pythonStdlibModules(toolchain.required.find((t) => t.name === 'python3')?.path ?? null) : null;
  if (stdlib) result.pythonStdlib = { source: stdlib.source, interpreter: stdlib.interpreter, version: stdlib.version, count: stdlib.modules.size, detail: stdlib.detail };
  const testKeys = new Set(operatorTests.map((f) => normalizeRelPath(f.path).toLowerCase()));
  const testFiles = protectedFiles.filter((f) => testKeys.has(f.path.toLowerCase()));
  // What must be on disk now: the scaffold's protected files from the start, and each operator test from the moment
  // it is on disk (build-to-spec stages a component's tests right before its first run). Nothing here is keyed by
  // the command being run, so no spelling of a command can switch the guard off.
  const staged = new Map<string, ProtectedFile>(protectedFiles.filter((f) => !testKeys.has(f.path.toLowerCase())).map((f) => [f.path.toLowerCase(), f]));
  const admitStaged = (copyPath: string): void => {
    for (const f of testFiles) {
      if (staged.has(f.path.toLowerCase())) continue;
      try { lstatSync(join(copyPath, f.path)); staged.set(f.path.toLowerCase(), f); } catch { /* not staged yet */ }
    }
  };

  // Rust: the builder owns the crate's target layout (cargo-layout.ts). `goodCargo` is the last Cargo.toml cargo
  // confirmed (the scaffold's to begin with); a layout changed by anything but an allowed model write is restored to it.
  let goodCargo = def.scaffold(projectName).find((f) => f.path === 'Cargo.toml')?.content ?? '';
  const cargoPath = (copyPath: string): string => join(copyPath, 'Cargo.toml');
  interface GuardCheck { tampered: string[]; layoutTampered: boolean; unconfirmed: string | null }
  const checkGuard = async (copyPath: string): Promise<GuardCheck> => {
    const tampered = verifyProtectedFiles(stack, copyPath, Array.from(staged.values()), stdlib?.modules);
    if (stack !== 'rust') return { tampered, layoutTampered: false, unconfirmed: null };
    const text = readRegularFile(cargoPath(copyPath));
    const policy = text === null ? ['Cargo.toml is missing or is not a regular file'] : cargoLayoutPolicyProblems(text);
    const layout = await cargoTargetLayout({ copyPath, probeOptions: deps.probeOptions });
    const targets = rustAcceptanceTargets(Array.from(staged.values()).map((f) => f.path));
    const mismatch = layout.ok ? cargoAcceptanceTargetProblems(layout, copyPath, targets) : [];
    const layoutProblems = [...policy, ...mismatch].map((p) => `Cargo.toml target layout: ${p}`);
    if (!layoutProblems.length && layout.ok && text !== null) goodCargo = text;
    return { tampered: [...tampered, ...layoutProblems], layoutTampered: layoutProblems.length > 0, unconfirmed: layout.ok ? null : layout.reason };
  };
  const restoreGuard = (copyPath: string, check: GuardCheck): void => {
    restoreProtectedFiles(stack, copyPath, Array.from(staged.values()), stdlib?.modules);
    if (!check.layoutTampered) return;
    // A fresh file, never written through whatever is there (a symlink is removed, not followed).
    try { const st = lstatSync(cargoPath(copyPath)); rmSync(cargoPath(copyPath), { recursive: st.isDirectory(), force: true }); } catch { /* missing */ }
    writeFileSync(cargoPath(copyPath), goodCargo, { encoding: 'utf8', flag: 'wx' });
  };

  /** Verify → run (an acceptance run: a recognised runner, positive evidence) → verify; a run that changed the tests proves nothing. */
  const guardedRun = async (command: string, copyPath: string, timeoutMs: number | undefined): Promise<ContainedRunResult> => {
    admitStaged(copyPath);
    let before = await checkGuard(copyPath);
    if (before.tampered.length) {
      restoreGuard(copyPath, before);
      result.acceptanceTampering.push({ command, when: 'before-run', problems: before.tampered });
      before = await checkGuard(copyPath); // a run is trusted only on a layout confirmed AFTER the restore
    }
    const run = await runContained({ stack, copyPath, command, timeoutMs, probeOptions: deps.probeOptions, cacheDir, acceptance: true });
    admitStaged(copyPath); // an operator test the code under test created is checked (and restored) now, not later
    const during = await checkGuard(copyPath);
    if (during.tampered.length) {
      restoreGuard(copyPath, during);
      result.acceptanceTampering.push({ command, when: 'during-run', problems: during.tampered });
      return {
        ...run, passed: false,
        reason: `The operator's acceptance tests were changed while the code under test ran (${during.tampered.slice(0, 3).join('; ')}), so this run proves nothing and counts as a FAILED attempt; they were restored. ${run.reason}`,
      };
    }
    // Fail closed: a pass counts only when the guard CONFIRMED the operator's tests (and, for Rust, cargo's own target
    // layout) around the run — not when a restore did not take, or cargo could not report the layout.
    const unconfirmed = before.tampered.length ? `still wrong after the restore: ${before.tampered.join('; ')}` : (before.unconfirmed ?? during.unconfirmed);
    if (run.passed && unconfirmed) {
      return { ...run, passed: false, reason: `The acceptance guard could not confirm that this run executed the operator's own tests (${unconfirmed.slice(0, 300)}), so it proves nothing. ${run.reason}` };
    }
    return run;
  };

  const runs = new Map<string, ContainedRunResult>();
  // An ASYNC runTests (RepoTestRunner): build-to-spec and the repair loop await it, so each contained compile/test
  // run leaves the server's event loop free (voice turns, SSE feeds and the UI keep running during a Go/Rust build).
  const runTests = async (i: RepoTestRunInput): Promise<RepoTestResult> => {
    const s = getRepoEditSession(i.tenantId, i.sessionId);
    if (!s) return { ran: false, passed: false, exitCode: null, command: '', reason: 'No edit session with that id for this tenant.', stdout: '', stderr: '', outputTruncated: false };
    const command = normalizeCommand(i.testCommand) || def.suiteCommand;
    const run = await guardedRun(command, s.copyPath, i.timeoutMs ?? input.testTimeoutMs);
    runs.set(command, run);
    return run;
  };
  const model = deps.generate ?? localModelRepairGenerator;
  const generate: RepoRepairGenerator = async (gi) => {
    const goal = def.language === 'javascript' || def.language === 'typescript'
      ? `${gi.goal} ${def.conventions.modelHint}`
      : `${gi.goal.replace(/\s*Use ES modules\.?/g, '')} ${def.conventions.modelHint}`;
    const raw = await model({ ...gi, goal });
    if ('blocked' in raw) return raw;
    // Writes to the operator's tests (or to what would stand in for them) are refused and reported; an identical
    // rewrite (a model echoing a test back unchanged) is dropped as the no-op it is.
    const refused: UniversalRefusedWrite[] = [];
    const allowed = <T extends { path: string }>(items: T[] | undefined, contentOf: (item: T) => string | undefined): T[] => (items ?? []).filter((item) => {
      const why = refuseProtectedWrite(stack, protectedFiles, item.path, contentOf(item), stdlib?.modules);
      if (why) refused.push({ attempt: gi.attempt, path: normalizeRelPath(item.path), reason: why });
      return !why && !isProtectedPath(protectedFiles, item.path);
    });
    let edits = allowed(raw.edits, () => undefined);
    let files = allowed(raw.files, (f) => f.content);
    if (stack === 'rust') {
      // Rust: a Cargo.toml that declares its own targets (or turns discovery off) would let a test target be
      // built from a file other than the operator's — refused, whether written whole or reached by edits.
      const isCargo = (p: string): boolean => normalizeRelPath(p).toLowerCase() === 'cargo.toml';
      const why = (text: string): string | null => {
        const problems = cargoLayoutPolicyProblems(text);
        return problems.length ? `Cargo.toml: ${problems.join('; ')}. The builder owns the crate's target layout (src/lib.rs + the operator's tests/*.rs, auto-discovered); change [package] metadata or [dependencies] only.` : null;
      };
      files = files.filter((f) => {
        const reason = isCargo(f.path) ? why(String(f.content ?? '')) : null;
        if (reason) refused.push({ attempt: gi.attempt, path: normalizeRelPath(f.path), reason });
        return !reason;
      });
      const cargoEdits = edits.filter((e) => isCargo(e.path));
      if (cargoEdits.length) {
        // The edits' result, computed as applyEditsToSession will apply them (in order, from the file on disk; a
        // missing file is created by an empty "old"). null: the batch cannot apply, so it changes nothing anyway.
        const onDisk = join(gi.copyPath, 'Cargo.toml');
        let preview: string | null | undefined = existsSync(onDisk) ? readRegularFile(onDisk) : undefined;
        for (const e of cargoEdits) {
          if (preview === null) break;
          if (preview === undefined) { preview = e.old === '' ? e.new : null; continue; }
          const next = strReplaceEdit(preview, e.old, e.new, 'Cargo.toml');
          preview = next.ok ? next.content : null;
        }
        const reason = typeof preview === 'string' ? why(preview) : null;
        if (reason) {
          refused.push({ attempt: gi.attempt, path: 'Cargo.toml', reason });
          edits = edits.filter((e) => !isCargo(e.path));
        }
      }
    }
    result.refusedWrites.push(...refused);
    const candidate = {
      ...raw, edits, files,
      provenance: refused.length
        ? { ...raw.provenance, note: `${raw.provenance.note} [Refused: ${refused.map((r) => `${r.path} (${r.reason.slice(0, 160)})`).join('; ')} — the proof is the operator's; change the implementation instead.]` }
        : raw.provenance,
    };
    if (stack !== 'rust') return candidate;
    // Rust: a module file only compiles once src/lib.rs declares it; the builder owns that line, not the model.
    const touched = [...candidate.edits.map((e) => e.path), ...candidate.files.map((f) => f.path)];
    const mods = touched.map(rustModule).filter((m): m is string => Boolean(m) && m !== 'lib');
    if (!mods.length || touched.includes('src/lib.rs')) return candidate;
    const libPath = join(gi.copyPath, 'src', 'lib.rs');
    // Only a regular lib.rs is extended (the model's unconfined code could have swapped in a symlink or FIFO).
    const current = existsSync(libPath) ? readRegularFile(libPath) : '';
    if (current === null) return candidate;
    const missing = mods.filter((m) => !new RegExp(`^\\s*pub mod ${m};`, 'm').test(current));
    if (!missing.length) return candidate;
    return { ...candidate, files: [...candidate.files, { path: 'src/lib.rs', content: `${current}${current.endsWith('\n') || !current ? '' : '\n'}${missing.map((m) => `pub mod ${m};`).join('\n')}\n` }] };
  };
  const b2s = await buildToSpec({
    tenantId, userId, sessionId: session.id, spec: input.spec, components: plan, acceptance,
    maxAttemptsPerComponent: input.maxAttemptsPerComponent, assemblyTestCommand: def.suiteCommand,
    ...(input.signal ? { signal: input.signal } : {}),
  }, { generate, runTests, decompositionModel: deps.decompositionModel });
  result.buildToSpec = { status: b2s.status, reason: b2s.reason };
  result.filesChanged = b2s.filesChanged;
  result.components = b2s.components.map((c) => {
    const run = c.testCommand ? runs.get(normalizeCommand(c.testCommand)) ?? null : null;
    return {
      id: c.id, name: c.name, path: c.path, truth: c.truth, reason: c.reason, attempts: c.attempts, testCommand: c.testCommand, modelGenerated: c.modelGenerated,
      evidence: run ? { command: run.command, ran: run.ran, passed: run.passed, exitCode: run.exitCode, reason: run.reason, stdout: run.stdout, stderr: run.stderr, containment: run.containment, tests: run.tests } : null,
    };
  });

  if (b2s.status === 'BLOCKED') return finish('BLOCKED', 'BUILD_BLOCKED', b2s.reason);

  // 7. PROVE: the whole suite + lint, contained, on the assembled working copy (the suite run is guarded like every other).
  result.suite = await guardedRun(def.suiteCommand, session.copyPath, input.testTimeoutMs);
  result.lint = await lintStack({ stack, copyPath: session.copyPath, toolchain, timeoutMs: input.testTimeoutMs, probeOptions: deps.probeOptions, cacheDir });
  // go vet / cargo check compile (cargo runs a model-written build.rs): the tests (and Rust's target layout) are
  // checked once more, so the workspace kept for review holds the operator's tests exactly.
  admitStaged(session.copyPath);
  const afterLint = await checkGuard(session.copyPath);
  if (afterLint.tampered.length) {
    restoreGuard(session.copyPath, afterLint);
    result.acceptanceTampering.push({ command: result.lint.tool, when: 'after-lint', problems: afterLint.tampered });
  }
  const declared = new Set((input.dependencies ?? []).map((d) => normalizeDependencyName(stack, d.name)));
  result.licence.undeclared = readManifestDependencies(stack, session.copyPath)
    .filter((name) => !declared.has(normalizeDependencyName(stack, name)))
    .map((name) => classifyCodeLicence({ id: `undeclared:${name}`, name, licence: '' }));

  if (b2s.status === 'FAILED') return finish('FAILED', 'BUILD_FAILED', b2s.reason);
  if (result.acceptanceTampering.length) {
    const events = result.acceptanceTampering;
    return finish('PARTIAL', 'ACCEPTANCE_TAMPERED', `The operator's acceptance tests were found changed ${events.length} time(s) (${events.slice(0, 3).map((t) => `${t.when}: ${t.problems[0]}`).join('; ')}). They were restored each time and every affected run counted as failed, but code that rewrites its own tests cannot ship until it is reviewed. ${b2s.reason}`);
  }
  if (result.licence.undeclared.length) {
    return finish('PARTIAL', 'UNDECLARED_DEPENDENCY', `The built manifest declares dependencies nobody licence-cleared (${result.licence.undeclared.map((v) => v.dependency.name).join(', ')}); it cannot ship until they are reviewed. ${b2s.reason}`);
  }
  const suiteNote = result.suite.ran
    ? (result.suite.passed ? `the contained suite re-run passed${result.suite.tests ? ` (${result.suite.tests.passed} test(s))` : ''}` : `the contained suite re-run FAILED (${result.suite.reason.slice(0, 240)})`)
    : `the contained suite did not run (${result.suite.reason})`;
  // An UNVERIFIED lint (linter absent) is stated, never promoted to a pass.
  const lintNote = `${result.lint.tool}: ${result.lint.verdict}${result.lint.verdict === 'PASSED' ? '' : ` (${result.lint.reason.slice(0, 300)})`}`;
  if (b2s.status === 'COMPLETE' && result.suite.ran && result.suite.passed) {
    if (result.lint.verdict === 'FAILED') return finish('PARTIAL', 'LINT_FAILED', `${def.label}: ${b2s.reason} ${suiteNote}; but ${lintNote}.`);
    return finish('COMPLETE', 'OK', `${def.label}: ${b2s.reason} ${suiteNote}; ${lintNote}. Containment: ${result.suite.containment.level}, ${result.suite.containment.processTree}.`);
  }
  return finish('PARTIAL', 'BUILD_PARTIAL', `${def.label}: ${b2s.reason} ${suiteNote}; ${lintNote}.`);
}
