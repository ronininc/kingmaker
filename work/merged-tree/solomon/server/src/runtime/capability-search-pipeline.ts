// CAPABILITY SEARCH PIPELINE — one gap, end to end, stopping at the owner's tap.
//
//   gap spec → search (saved run or new) → pin → advisories → research → contained trial → proposal
//     → glue BuildSpec on the GREEN build program (sandboxed build → Vault STAGED)
//     → [owner tap: POST /api/capability-search/activation-request, then the two-word confirm]
//
// Authority. An explicit owner request runs steps 1–5 once. Without one, each step needs the owner's
// standing permission for that step (capability-search-permission.ts); a step it does not cover stops the
// run there and says so. Step 6 — activation — is never covered by anything in this module.
//
// This module only sequences. Every gate lives in the stage that owns it: licence, advisories, archived and
// inactive in the governance gates; containment and the memory budget in the trial; the risk class in the
// Kingmaker lifecycle (from structured fields). Every stage writes its own audit row. Nothing here
// re-decides or overrides a gate.
//
// Sandbox first: a candidate reaches a proposal only when its contained trial passed, or when the trial
// refused it for an owner-tap reason (licence, open advisory, archived, inactive) — and then the proposal
// carries that reason, so it parks for the owner instead of building.

import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { getGovernanceStorage } from '../storage/db.js';
import { getDataRoot } from '../utils/runtime-paths.js';
import { ownerTapReasonsFor } from './capability-build-proposal.js';
import { researchCandidate, type CandidateResearchDeps, type CandidateResearchResult } from './capability-candidate-research.js';
import { gapSpecForKey, needsOwnerTestForKey, resolveGapResources, type GapResolution, type GapResolverDeps } from './capability-gap-specs.js';
import { runCapabilityGapTrigger, type DetectedCapabilityGap } from './capability-gap-trigger.js';
import { autonomousCapabilitySearchAllowed, type StandingPermissionStep } from './capability-search-permission.js';
import { runCapabilityTrial, type CapabilityTrialDeps, type CapabilityTrialReceipt } from './capability-trial-sandbox.js';
import { buildOpenSandboxTrialBackend, type OpenSandboxTrialDepsResult } from './opensandbox-config.js';
import { CAPABILITY_SEARCH_AUDIT, type GapSpec } from './github-capability-contracts.js';
import { attachBuildSpec, validateBuildSpec, type BuildSpec } from './kingmaker-build-worker.js';

export type PipelineStage = 'gap' | 'search' | 'research' | 'trial' | 'proposal' | 'build';

export interface CapabilitySearchPipelineInput {
  tenantId: string;
  gapKey: string;
  actorId: string;
  /** True only when the owner explicitly asked for this run (a route call or a spoken request). */
  operatorRequested: boolean;
  registeredSkillIds?: string[];
  hasCuda?: boolean;
}

export interface PreparedBuildRoot {
  ok: boolean;
  reason: string;
  repoRoot: string | null;
  spec: BuildSpec | null;
}

export interface PrepareBuildRootInput {
  gapKey: string;
  fullName: string;
  pinnedSha: string;
  trial: CapabilityTrialReceipt;
  spec: BuildSpec;
  dataDir: string;
}

export interface CapabilitySearchPipelineDeps {
  resolver?: GapResolverDeps;
  research?: CandidateResearchDeps;
  trial?: CapabilityTrialDeps;
  resolve?: typeof resolveGapResources;
  researchCandidate?: typeof researchCandidate;
  runTrial?: typeof runCapabilityTrial;
  /** Build the OpenSandbox trial backend (default: from env via buildOpenSandboxTrialBackend;
   *  returns null when the master flag is off). Injected in tests to exercise the wiring
   *  without the SDK. */
  buildTrialBackend?: typeof buildOpenSandboxTrialBackend;
  propose?: typeof runCapabilityGapTrigger;
  attach?: typeof attachBuildSpec;
  prepareBuildRoot?: (input: PrepareBuildRootInput) => PreparedBuildRoot;
  isAllowed?: (tenantId: string, step: StandingPermissionStep) => boolean;
  now?: () => Date;
  dataDir?: string;
}

export interface PipelineProposal {
  riskClass: string;
  lifecycleId: string;
  programId: string | null;
  /** True when an earlier run already proposed this exact commit; no second lifecycle item was made. */
  reused: boolean;
}

export interface CapabilitySearchPipelineResult {
  gapKey: string;
  authority: 'operator-request' | 'standing-permission';
  /** The last stage that ran. */
  reached: PipelineStage;
  /** WAITING_FOR_OWNER: the run went as far as it may and the next move is the owner's. STOPPED: a stage refused or failed. */
  status: 'WAITING_FOR_OWNER' | 'STOPPED';
  why: string;
  resolution: GapResolution | null;
  research: CandidateResearchResult | null;
  trial: CapabilityTrialReceipt | null;
  proposal: PipelineProposal | null;
  build: { attached: boolean; why: string; repoRoot: string | null } | null;
}

const COMMIT_SHA = /^[0-9a-f]{40}$/;

function requireText(value: unknown, field: string): string {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text) throw new Error(`FAIL_CLOSED: ${field} is required for a capability search run.`);
  return text;
}

function safeSegment(value: string): string {
  return value.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 80) || 'gap';
}

/** The newest proposal this tenant already made for exactly this gap and commit, if any. */
function priorProposal(tenantId: string, gapKey: string, pinnedSha: string): PipelineProposal | null {
  const rows = getGovernanceStorage().read('capabilitySearchPriorProposal', (db) => db.prepare(`
    SELECT payloadJson FROM governed_mutation_events
    WHERE tenantId = ? AND mutationType = ? AND entityId = ?
    ORDER BY sequence DESC
  `).all(tenantId, CAPABILITY_SEARCH_AUDIT.proposal, gapKey) as Array<{ payloadJson: string }>);
  for (const row of rows) {
    try {
      const payload = JSON.parse(row.payloadJson) as { candidate?: { pinnedSha?: string }; riskClass?: string; lifecycleId?: string; programId?: string | null };
      if (payload.candidate?.pinnedSha !== pinnedSha || !payload.lifecycleId) continue;
      return { riskClass: String(payload.riskClass ?? ''), lifecycleId: payload.lifecycleId, programId: payload.programId ?? null, reused: true };
    } catch {
      continue;
    }
  }
  return null;
}

function trialRoot(trial: CapabilityTrialReceipt): string | null {
  return trial.logsDir ? dirname(trial.logsDir) : null;
}

/** The trial keeps its checkout only for a glue build; once the build root has its copy, the rest goes. */
function dropTrialWorkdirs(trial: CapabilityTrialReceipt | null): void {
  const root = trial ? trialRoot(trial) : null;
  if (!root) return;
  for (const name of ['checkout', 'scratch']) {
    try { rmSync(join(root, name), { recursive: true, force: true }); } catch { /* best effort: logs and receipt stay either way */ }
  }
}

function git(cwd: string, args: string[]): { ok: boolean; stderr: string } {
  const run = spawnSync('git', ['-c', 'user.name=Solomon capability search', '-c', 'user.email=capability-search@solomon.local', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8', timeout: 120_000 });
  return { ok: run.status === 0, stderr: String(run.stderr ?? '') };
}

/**
 * A local, read-only repository the build worker builds against: the research stage's glue scaffold plus the
 * candidate's pinned checkout at vendor/candidate — the exact bytes the contained trial ran. The worker only
 * READS this root and builds on its own edit-session copy, with no network.
 */
export function prepareCandidateBuildRoot(input: PrepareBuildRootInput): PreparedBuildRoot {
  const fail = (reason: string): PreparedBuildRoot => ({ ok: false, reason, repoRoot: null, spec: null });
  if (!COMMIT_SHA.test(input.pinnedSha) || input.trial.pinnedSha !== input.pinnedSha) return fail('The trial did not run the pinned commit.');
  const root = trialRoot(input.trial);
  const checkout = root ? join(root, 'checkout') : '';
  if (!root || !existsSync(checkout)) return fail('The trial checkout was not kept, so the build has nothing to read.');
  const scaffold = input.spec.scaffold ?? [];
  if (scaffold.length === 0) return fail('The research build spec carries no glue scaffold.');

  const dir = join(input.dataDir, 'capability-search', 'build-roots', safeSegment(input.gapKey), `${input.pinnedSha.slice(0, 12)}-${Date.now().toString(36)}`);
  mkdirSync(dir, { recursive: true });
  const base = resolve(dir);
  if (!git(dir, ['init', '-q']).ok) return fail('git init failed for the build root.');
  for (const file of scaffold) {
    const target = resolve(dir, file.path);
    if (!target.startsWith(base + sep) || target.startsWith(resolve(dir, 'vendor') + sep)) return fail(`Scaffold path is outside the glue area: ${file.path}`);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, file.content);
  }
  cpSync(checkout, join(dir, 'vendor', 'candidate'), { recursive: true, dereference: false, verbatimSymlinks: true });
  if (!git(dir, ['add', '-A']).ok) return fail('git add failed for the build root.');
  const committed = git(dir, ['commit', '-q', '-m', `build root: ${input.fullName}@${input.pinnedSha}`]);
  if (!committed.ok) return fail(`build root commit failed: ${committed.stderr.slice(0, 160)}`);

  const { scaffold: _scaffold, ...rest } = input.spec;
  const checked = validateBuildSpec({ ...rest, repoRoot: dir });
  if (!checked.ok) return fail(`The build spec is not valid against the build root: ${checked.error}`);
  return { ok: true, reason: 'Build root prepared from the trialled commit.', repoRoot: dir, spec: checked.spec };
}

const inFlight = new Map<string, Promise<CapabilitySearchPipelineResult>>();

/** One run per tenant and gap at a time; a second caller shares the run already in flight. */
export function runCapabilitySearchPipeline(input: CapabilitySearchPipelineInput, deps: CapabilitySearchPipelineDeps = {}): Promise<CapabilitySearchPipelineResult> {
  const key = `${requireText(input?.tenantId, 'tenantId')}␟${requireText(input?.gapKey, 'gapKey')}`;
  const running = inFlight.get(key);
  if (running) return running;
  const run = runPipeline(input, deps).finally(() => inFlight.delete(key));
  inFlight.set(key, run);
  return run;
}

async function runPipeline(input: CapabilitySearchPipelineInput, deps: CapabilitySearchPipelineDeps): Promise<CapabilitySearchPipelineResult> {
  const tenantId = requireText(input.tenantId, 'tenantId');
  const gapKey = requireText(input.gapKey, 'gapKey');
  const actorId = requireText(input.actorId, 'actorId');
  const operatorRequested = input.operatorRequested === true;
  const isAllowed = deps.isAllowed ?? autonomousCapabilitySearchAllowed;
  const allowed = (step: StandingPermissionStep): boolean => operatorRequested || isAllowed(tenantId, step);
  const notCovered = (step: StandingPermissionStep): string =>
    `The owner's standing permission does not cover the ${step} step, and this run was not requested by the owner.`;
  const now = deps.now ?? (() => new Date());
  const dataDir = deps.dataDir ?? getDataRoot();

  const result: CapabilitySearchPipelineResult = {
    gapKey,
    authority: operatorRequested ? 'operator-request' : 'standing-permission',
    reached: 'gap',
    status: 'STOPPED',
    why: '',
    resolution: null,
    research: null,
    trial: null,
    proposal: null,
    build: null,
  };
  const end = (reached: PipelineStage, why: string, status: CapabilitySearchPipelineResult['status'] = 'STOPPED'): CapabilitySearchPipelineResult => {
    if (!result.build?.attached) dropTrialWorkdirs(result.trial);
    return Object.assign(result, { reached, why, status });
  };

  // 1. Gap. Only a curated spec with an acceptance test is ever searched.
  const spec: GapSpec | null = gapSpecForKey(gapKey);
  if (!spec) {
    const owner = needsOwnerTestForKey(gapKey);
    return owner ? end('gap', owner.reason, 'WAITING_FOR_OWNER') : end('gap', `No curated gap spec is named "${gapKey}".`);
  }
  if (!allowed('search')) return end('gap', notCovered('search'));

  // 2. Search → pin → advisories (the resolver owns all three and their gates).
  const at = now().toISOString();
  const gap: DetectedCapabilityGap = { capabilityKey: spec.key, capability: spec.capability, unsatisfiedCount: 0, distinctRequesters: 0, firstSeenAt: at, lastSeenAt: at };
  const resolved = await (deps.resolve ?? resolveGapResources)({ tenantId, operatorRequested, actorId, gaps: [gap], deps: deps.resolver });
  const resolution = resolved.resolutions.find((r) => r.capabilityKey === spec.key) ?? null;
  result.resolution = resolution;
  if (!resolution || resolution.status !== 'RESOLVED' || !resolution.candidate || !resolution.resource) {
    return end('search', resolution?.why ?? resolved.networkWhy);
  }
  const candidate = resolution.candidate;
  const resource = resolution.resource;
  if (!COMMIT_SHA.test(candidate.pinnedSha)) return end('search', 'The top candidate is not pinned to a commit.');

  // 3. Research (repo content is data; the route comes from structured fields only).
  if (!allowed('research')) return end('search', notCovered('research'));
  const research = await (deps.researchCandidate ?? researchCandidate)({ gap: spec, candidate }, { tenantId, actorId, dataDir, ...deps.research });
  result.research = research;
  if (research.route === 'no-fit') return end('research', `No fit: ${research.reasons.join('; ') || 'nothing in the candidate fits the gap.'}`);

  // 4. Contained trial. The checkout is kept only when a glue build will read it.
  if (!allowed('trial')) return end('research', notCovered('trial'));
  const keepCheckout = research.route === 'glue-build';
  // Select the execution backend BEFORE the trial so its admission skips the coordinator-
  // host checks for a remote substrate (C5). When SOLOMON_OPENSANDBOX_EXEC_ENABLED=1 this
  // routes the candidate onto the isolated OpenSandbox floor; off (default) it is null and
  // the trial runs on the host, unchanged (C10).
  let backend: OpenSandboxTrialDepsResult | null = null;
  try {
    backend = await (deps.buildTrialBackend ?? buildOpenSandboxTrialBackend)();
  } catch (err) {
    // Flag on but misconfigured: fail CLOSED (never silently fall back to the host).
    return end('research', `OpenSandbox substrate is enabled but unavailable: ${err instanceof Error ? err.message : String(err)}`);
  }
  let trial: CapabilityTrialReceipt;
  try {
    trial = await (deps.runTrial ?? runCapabilityTrial)(
      { gap: spec, candidate },
      { tenantId, actorId, dataDir, ...deps.trial, ...(backend?.trialDeps ?? {}), keepWorkdirs: keepCheckout || deps.trial?.keepWorkdirs === true },
    );
  } finally {
    if (backend) {
      // close() already retries teardown boundedly (C7). A still-persistent failure must
      // not discard the COMPLETED trial result — surface it (the remote allocation expires
      // on its own lifetime) without crashing the run.
      await backend.runner.close().catch((err: unknown) => {
        console.error(`[capability-search] OpenSandbox teardown failed after retries: ${err instanceof Error ? err.message : String(err)}`);
      });
    }
  }
  result.trial = trial;
  const proven = trial.executed && trial.passed && trial.withinBudget && trial.networkDenied && trial.isolation === 'contained' && trial.pinnedSha === candidate.pinnedSha;
  const tapReasons = ownerTapReasonsFor(resource);
  if (!proven && tapReasons.length === 0) {
    return end('trial', `The contained trial did not prove the candidate: ${trial.reasons.join('; ') || 'it did not pass.'}`);
  }

  // 5a. Proposal — once per exact commit. Its risk class comes from structured fields (Kingmaker lifecycle).
  const prior = priorProposal(tenantId, spec.key, candidate.pinnedSha);
  if (prior) {
    result.proposal = prior;
  } else {
    const outcomes = (deps.propose ?? runCapabilityGapTrigger)({
      tenantId,
      gaps: [gap],
      registeredSkillIds: input.registeredSkillIds ?? [],
      hasCuda: input.hasCuda,
      resourceFor: () => resource,
      provenanceFor: () => resolution.provenance,
    });
    const outcome = outcomes[0];
    if (!outcome?.lifecycle) return end('proposal', outcome?.skippedReason ?? 'No proposal was made.');
    result.proposal = {
      riskClass: outcome.lifecycle.riskClass,
      lifecycleId: outcome.lifecycle.lifecycle.lifecycleId,
      programId: outcome.lifecycle.program?.programId ?? null,
      reused: false,
    };
  }
  const proposal = result.proposal;
  if (proposal.riskClass !== 'GREEN' || !proposal.programId) {
    const waitingOn = tapReasons.length ? `owner tap: ${tapReasons.join(', ')}` : 'owner review';
    return end('proposal', `Proposed as ${proposal.riskClass || 'unclassified'}; it waits for the ${waitingOn}.`, 'WAITING_FOR_OWNER');
  }

  // 5b. Code generation: the glue BuildSpec goes onto the GREEN program, built sandboxed, staged in the Vault.
  if (research.route === 'clean-room') {
    return end('proposal', 'The licence blocks direct use: the clean-room proposal waits for the owner before any rebuild.', 'WAITING_FOR_OWNER');
  }
  if (!research.buildSpec || !proven || !research.eligibleUnderStandingPermission) {
    return end('proposal', 'Proposed; no glue build is eligible yet, so it waits for the owner.', 'WAITING_FOR_OWNER');
  }
  if (!allowed('build')) return end('proposal', `Glue build spec ready. ${notCovered('build')}`, 'WAITING_FOR_OWNER');

  const root = (deps.prepareBuildRoot ?? prepareCandidateBuildRoot)({ gapKey: spec.key, fullName: candidate.fullName, pinnedSha: candidate.pinnedSha, trial, spec: research.buildSpec, dataDir });
  if (!root.ok || !root.spec) {
    result.build = { attached: false, why: root.reason, repoRoot: root.repoRoot };
    return end('build', `The build root could not be prepared: ${root.reason}`);
  }
  const attached = (deps.attach ?? attachBuildSpec)({ tenantId, programId: proposal.programId, spec: root.spec, attachedBy: actorId });
  result.build = attached.ok
    ? { attached: true, why: 'Glue build spec attached to the sandboxed build queue.', repoRoot: root.repoRoot }
    : { attached: false, why: `${attached.code}: ${attached.reason}`, repoRoot: root.repoRoot };
  dropTrialWorkdirs(trial);
  return attached.ok
    ? end('build', 'The glue build is queued. It builds sandboxed, stages in the Vault, and activates only on the owner\'s tap.', 'WAITING_FOR_OWNER')
    : end('build', `The build spec was refused: ${attached.reason}`);
}
