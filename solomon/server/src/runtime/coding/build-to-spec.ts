/**
 * Solomon Local Coding — AGENTIC BUILD-TO-SPEC driver.
 *
 * spec → ordered components (spec-decomposer) → for each component: stage its
 * acceptance tests, then generate → apply → test → feed back the real failure
 * (repo-repair-loop) → assemble → run the whole suite → report PER-COMPONENT truth.
 *
 * Built for a weak local coder on an 8GB box: one small component at a time,
 * every model call through the coder slot (clearance → heavy slot → background
 * inference lane → keep_alive '0'), everything on an edit session's working COPY
 * (the operator's repo is never written).
 *
 * Per-component truth is never rounded up:
 *   TESTED     its acceptance tests ran and passed after it was built — and they
 *              FAILED before it was built, so they actually discriminate;
 *   UNVERIFIED built, but no acceptance test was supplied, or the supplied tests
 *              already passed before the component existed (they prove nothing);
 *   FAILED     the repair budget ran out (the failed attempts were rolled back);
 *   SKIPPED    a component it depends on did not reach TESTED/UNVERIFIED;
 *   BLOCKED    the loop could not honestly run (no model, no test runner, ...).
 * Model-written acceptance tests are NOT accepted as proof here: acceptance tests
 * come from the operator (or a reviewed spec), never from the same model that
 * writes the code.
 */

import { appendLedger } from '../../storage/ledger.js';
import { diffRepoEditSession, getRepoEditSession, stageRepoEdit, type RepoFileEdit } from '../repo-edit-runtime.js';
import { runRepoRepairLoop, localModelRepairGenerator, type RepoRepairGenerator, type RepoRepairResult } from '../repo-repair-loop.js';
import { runRepoEditSessionTests, type RepoTestResult, type RepoTestRunner } from '../repo-test-runner.js';
import { applyEditsToSession } from './aci-tools.js';
import { decomposeSpec, orderComponents, type SpecComponent, type SpecDecomposition, type StructuredModelCall } from './spec-decomposer.js';

export type ComponentTruth = 'TESTED' | 'UNVERIFIED' | 'FAILED' | 'SKIPPED' | 'BLOCKED';
export type BuildToSpecStatus = 'COMPLETE' | 'PARTIAL' | 'FAILED' | 'BLOCKED';

export interface ComponentAcceptance {
  /** Test files to stage beside the component (operator-authored). */
  files: RepoFileEdit[];
  /** Command that runs ONLY this component's tests. Defaults to `node --test <files>`. */
  command?: string;
}

export interface ComponentReport {
  id: string;
  name: string;
  path: string;
  truth: ComponentTruth;
  reason: string;
  attempts: number;
  testCommand: string | null;
  modelGenerated: boolean;
  loop: Pick<RepoRepairResult, 'status' | 'baselinePassed' | 'keptChanges'> | null;
}

export interface BuildToSpecResult {
  status: BuildToSpecStatus;
  reason: string;
  decomposition: SpecDecomposition | null;
  components: ComponentReport[];
  assembly: RepoTestResult | null;
  diff: string;
  filesChanged: string[];
}

export interface BuildToSpecInput {
  tenantId: string;
  userId: string;
  sessionId: string;
  spec: string;
  /** Skip decomposition with an explicit plan (validated and re-ordered). */
  components?: SpecComponent[];
  /** Acceptance tests per component id. */
  acceptance?: Record<string, ComponentAcceptance>;
  maxAttemptsPerComponent?: number;
  /** Whole-suite command for the assembly check (defaults to the repo's own test script). */
  assemblyTestCommand?: string;
  maxComponents?: number;
  signal?: AbortSignal;
}

function componentGoal(component: SpecComponent, byId: Map<string, SpecComponent>): string {
  const deps = component.dependsOn.map((id) => byId.get(id)).filter((dep): dep is SpecComponent => Boolean(dep));
  return [
    `Implement the component "${component.name}" in ${component.path}: ${component.purpose}`,
    component.acceptance.length ? `Acceptance criteria: ${component.acceptance.join('; ')}.` : '',
    deps.length ? `It may import from: ${deps.map((dep) => `${dep.path} (${dep.name})`).join(', ')}.` : '',
    `If ${component.path} does not exist yet, create it (an edit with "old":"" and the full file as "new"). Use ES modules.`,
  ].filter(Boolean).join(' ');
}

const BUILT: ComponentTruth[] = ['TESTED', 'UNVERIFIED'];

/** Build a spec component by component on an edit session's working copy, with per-component truth. */
export async function buildToSpec(
  input: BuildToSpecInput,
  deps: { decompositionModel?: StructuredModelCall | null; generate?: RepoRepairGenerator; runTests?: RepoTestRunner } = {},
): Promise<BuildToSpecResult> {
  const generate = deps.generate ?? localModelRepairGenerator;
  const runTests: RepoTestRunner = deps.runTests ?? runRepoEditSessionTests;
  const reports: ComponentReport[] = [];
  let decomposition: SpecDecomposition | null = null;

  const finish = (status: BuildToSpecStatus, reason: string, assembly: RepoTestResult | null): BuildToSpecResult => {
    const session = getRepoEditSession(input.tenantId, input.sessionId);
    const diff = session ? diffRepoEditSession(input.tenantId, input.sessionId) : null;
    const result: BuildToSpecResult = {
      status, reason, decomposition, components: reports, assembly,
      diff: diff && diff.ok ? diff.diff : '',
      filesChanged: diff && diff.ok ? diff.filesChanged : [],
    };
    if (session) {
      appendLedger({
        tenantId: session.tenantId,
        userId: String(input.userId ?? '').trim() || 'solomon-build-to-spec',
        requestPayload: { action: 'codegen.build_to_spec', sessionId: session.id, spec: String(input.spec ?? '').slice(0, 300) },
        responsePayload: {
          status, reason, decompositionSource: decomposition?.source ?? null,
          components: reports.map((report) => ({ id: report.id, truth: report.truth, attempts: report.attempts })),
          assemblyPassed: assembly ? assembly.ran && assembly.passed : null,
        },
        recordType: 'ACTION',
      });
    }
    return result;
  };

  const session = getRepoEditSession(input.tenantId, input.sessionId);
  if (!session) return finish('BLOCKED', 'No edit session with that id for this tenant.', null);
  if (session.status !== 'OPEN') return finish('BLOCKED', `This edit session is ${session.status}.`, null);
  if (!String(input.spec ?? '').trim() && !input.components?.length) return finish('BLOCKED', 'A spec is required.', null);

  if (input.components?.length) {
    const ordered = orderComponents(input.components);
    if (!ordered.ok) return finish('BLOCKED', `The provided component plan is invalid (${ordered.error}).`, null);
    decomposition = { components: ordered.components, source: 'PROVIDED', reason: 'Component plan supplied by the caller.' };
  } else {
    decomposition = await decomposeSpec({ spec: input.spec, maxComponents: input.maxComponents }, { model: deps.decompositionModel });
  }
  const byId = new Map(decomposition.components.map((component) => [component.id, component]));

  for (const component of decomposition.components) {
    if (input.signal?.aborted) return finish('BLOCKED', 'Interrupted by the operator.', null);
    const failedDep = component.dependsOn.find((dep) => !BUILT.includes(reports.find((report) => report.id === dep)?.truth ?? 'SKIPPED'));
    if (failedDep) {
      reports.push({ id: component.id, name: component.name, path: component.path, truth: 'SKIPPED', reason: `Depends on "${failedDep}", which was not built.`, attempts: 0, testCommand: null, modelGenerated: false, loop: null });
      continue;
    }
    const goal = componentGoal(component, byId);
    const acceptance = input.acceptance?.[component.id];

    if (acceptance?.files.length) {
      const staged = stageRepoEdit({ tenantId: input.tenantId, sessionId: input.sessionId, files: acceptance.files });
      if (!staged.ok) {
        reports.push({ id: component.id, name: component.name, path: component.path, truth: 'BLOCKED', reason: `Its acceptance tests could not be staged: ${staged.message}`, attempts: 0, testCommand: null, modelGenerated: false, loop: null });
        continue;
      }
      const testCommand = acceptance.command ?? `node --test ${acceptance.files.map((file) => file.path).join(' ')}`;
      const loop = await runRepoRepairLoop({
        tenantId: input.tenantId, userId: input.userId, sessionId: input.sessionId, goal, testCommand,
        maxAttempts: input.maxAttemptsPerComponent, focusFiles: [component.path, ...acceptance.files.map((file) => file.path)],
        ...(input.signal ? { signal: input.signal } : {}),
      }, { generate, runTests });
      const truth: ComponentTruth = loop.status === 'CONVERGED' ? (loop.baselinePassed ? 'UNVERIFIED' : 'TESTED') : loop.status === 'EXHAUSTED' ? 'FAILED' : 'BLOCKED';
      reports.push({
        id: component.id, name: component.name, path: component.path, truth,
        reason: truth === 'UNVERIFIED'
          ? 'Its acceptance tests already passed before it was built, so they do not prove it.'
          : loop.reason,
        attempts: loop.attempts.length, testCommand, modelGenerated: loop.modelGenerated,
        loop: { status: loop.status, baselinePassed: loop.baselinePassed, keptChanges: loop.keptChanges },
      });
      if (loop.status === 'BLOCKED' && /No sovereign local coding model|not configured/i.test(loop.reason)) {
        return finish('BLOCKED', loop.reason, null);
      }
      continue;
    }

    // No acceptance test for this component: build it once and say plainly it is unverified.
    const candidate = await generate({
      tenantId: input.tenantId, userId: input.userId, goal, attempt: 1, maxAttempts: 1, feedback: null,
      copyPath: session.copyPath, fileViews: '', focusFiles: [component.path],
      ...(input.signal ? { signal: input.signal } : {}),
    });
    if ('blocked' in candidate) return finish('BLOCKED', candidate.reason, null);
    let applied = false;
    let why = 'the generator produced no change';
    if (candidate.edits?.length) {
      const result = applyEditsToSession({ tenantId: input.tenantId, userId: input.userId, sessionId: input.sessionId, edits: candidate.edits });
      applied = result.ok;
      if (!result.ok) why = result.message;
    }
    if (candidate.files?.length && (applied || !candidate.edits?.length)) {
      const result = stageRepoEdit({ tenantId: input.tenantId, sessionId: input.sessionId, files: candidate.files });
      applied = result.ok;
      if (!result.ok) why = result.message;
    }
    reports.push({
      id: component.id, name: component.name, path: component.path,
      truth: applied ? 'UNVERIFIED' : 'FAILED',
      reason: applied ? 'Built, but no acceptance test was supplied for it, so nothing proves it works.' : `Could not build it: ${why}`,
      attempts: 1, testCommand: null, modelGenerated: applied && candidate.provenance.modelGenerated, loop: null,
    });
  }

  // Assembly: the whole suite over the assembled working copy.
  const assembly = await runTests({ tenantId: input.tenantId, sessionId: input.sessionId, testCommand: input.assemblyTestCommand });
  const tested = reports.filter((report) => report.truth === 'TESTED').length;
  const built = reports.filter((report) => BUILT.includes(report.truth)).length;
  const assemblyPassed = assembly.ran && assembly.passed;
  if (tested === reports.length && reports.length > 0 && assemblyPassed) {
    return finish('COMPLETE', `All ${reports.length} component(s) passed their own acceptance tests and the assembled suite passed.`, assembly);
  }
  if (built === 0) return finish('FAILED', 'No component was built.', assembly);
  const assemblyNote = assembly.ran ? (assembly.passed ? 'the assembled suite passed' : 'the assembled suite FAILED') : `the assembled suite did not run (${assembly.reason})`;
  return finish('PARTIAL', `${tested} of ${reports.length} component(s) TESTED, ${built - tested} built but UNVERIFIED, ${reports.length - built} not built; ${assemblyNote}.`, assembly);
}
