// STUDIO PROJECT CONDUCTOR — a goal like "go find tools to make a AAA game without cooking my laptop" becomes
// a governed BACKGROUND project: find the tools, ask before installing anything, drive each app on this Mac one
// at a time, check every file it makes, and answer "status" whenever asked.
//
// Governance, unchanged from the rest of Solomon:
//   • starting needs the owner's word; a local program (a script, the bench CLI under enforcement) only
//     PROPOSES the start, and the owner's yes starts it (continuation 'studio-project', tool 'studio.start');
//   • every install is its own broker proposal with the exact source and size ('studio.install'); a cancel is
//     recorded as the owner's correction and the project carries on without that tool;
//   • producing files in the project's own folder is local, reversible production (like a poster render) and
//     runs without a proposal, but only through the ONE heavy-job admission door (one heavy app at a time) and
//     only when the host guard says the Mac is cool and not busy;
//   • every decision lands in the project's process record (process-record.ts), Solomon's own training material.
//
// The loop never polls: it runs steps until one must wait for the owner (a proposal event resumes it), for the
// Mac to cool (a bounded scheduled re-check), or until the project is finished.
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import {
  CS_KEYS, canAuthorize, getControlService, mayCommitLegacy,
  type ActionBroker, type ActionProposal, type ContinuationResult, type EffectModel, type EffectVerdict, type Principal, type ToolDescriptor,
} from '../control-surface/contracts.js';
import type { ControlSourceEventBus } from '../control-surface/authority/event-bus.js';
import { describeHeavyRefusal, tryRunAdmittedHeavyJob } from '../heavy-job-admission.js';
import { discoverTools, LIVE_DISCOVERY_DEPS, type DiscoveryDeps } from './discovery.js';
import { chooseTier, COOLDOWN_WAITS_MS, coolPrefix, parsePeakRssMb, readHost, TIER_START_DUTY, type HostReading } from './host-guard.js';
import type { PaceDecision, PacerReport } from '../adaptive-pacer.js';
import { paceChild, runningTimeout, withPacedChildren } from '../paced-heavy-job.js';
import { childEnv, installStudioTool, installSummary, type InstallResult } from './install.js';
import { parseStudioGoal, type StudioGoalIntent } from './intent.js';
import { createProcessRecorder, type ProcessRecorder } from './process-record.js';
import { STUDIO_RECIPES, verifyOutput, type OutputCheck } from './recipes.js';
import {
  ACTIVE_STATUSES, ensureProjectDirs, getStudioProject, listAllStudioProjects, listStudioProjects, newStudioProjectId, onStudioProjectChange, projectRecordFile, saveStudioProject,
  type FoundTool, type StudioProject, type StudioStep,
} from './store.js';
import { STUDIO_DOMAINS, STUDIO_GENERAL_DOMAIN, STUDIO_TOOLCHAIN, type StudioToolRecord } from './toolchain-data.js';

export const STUDIO_ORIGIN = 'studio-project';
export const STUDIO_START_TOOL = 'studio.start';
export const STUDIO_INSTALL_TOOL = 'studio.install';

export interface ExecResult {
  code: number | null; stdout: string; stderr: string; ms: number; peakRssMb: number | null; timedOut: boolean; aborted: boolean;
  /** The pacer's final report for this child (null when it ran unpaced, e.g. outside a paced job). */
  pace?: PacerReport | null;
}

/** How liveExec paces its child: where the duty starts (the tier's choice) and who hears each change. */
export interface ExecPacing { initialDuty: number; onChange: (d: PaceDecision) => void }

export interface StudioRunnerDeps {
  exec(argv: string[], opts: { cwd: string; timeoutMs: number; signal?: AbortSignal; onSpawn?: (pid: number) => void; pacing?: ExecPacing }): Promise<ExecResult>;
  readHost(): Promise<HostReading>;
  admit<T>(input: { owner: string; estimatedMb: number; signal?: AbortSignal }, job: (preempt: AbortSignal | null) => Promise<T>): Promise<{ ok: true; value: T } | { ok: false; reason: string; retryable: boolean }>;
  discovery: DiscoveryDeps;
  install(tool: StudioToolRecord, signal?: AbortSignal): Promise<InstallResult>;
  /** Wake the project after a wait. One timer per project; never a polling loop. */
  later(ms: number, fn: () => void): void;
  now(): number;
  broker(): ActionBroker | null;
  catalog: readonly StudioToolRecord[];
}

/** App process groups running right now. When Solomon exits they are resumed (a pacer may have paused them) and
 *  stopped: measured live 2026-10-07, a quit mid-render left Blender orphaned under launchd, frozen mid-pause,
 *  holding its memory. The project re-runs that step from scratch when it resumes. */
const liveGroups = new Set<number>();
export function stopStudioChildrenOnExit(): number {
  let n = 0;
  for (const pid of [...liveGroups]) {
    for (const sig of ['SIGCONT', 'SIGTERM'] as const) { try { process.kill(-pid, sig); } catch { /* gone */ } }
    liveGroups.delete(pid);
    n += 1;
  }
  return n;
}
let exitHooked = false;

/** Run argv at background QoS with its peak RSS measured by /usr/bin/time; the whole process group is killed on
 *  timeout or abort (time → taskpolicy → app exec in place, so the app is in the group). Inside a paced job the group
 *  is paced through paced-heavy-job.ts (resumed on exit, swept at boot), and the timeout counts RUNNING time only:
 *  a step slowed to 10% for a busy Mac is never killed for being slow. */
export function liveExec(argv: string[], opts: { cwd: string; timeoutMs: number; signal?: AbortSignal; onSpawn?: (pid: number) => void; pacing?: ExecPacing }): Promise<ExecResult> {
  const full = [...coolPrefix(), ...argv];
  const started = Date.now();
  return new Promise((resolve) => {
    const child = spawn(full[0], full.slice(1), { cwd: opts.cwd, env: childEnv(), stdio: ['ignore', 'pipe', 'pipe'], detached: true });
    if (child.pid) {
      liveGroups.add(child.pid);
      if (!exitHooked) { exitHooked = true; process.once('exit', () => { stopStudioChildrenOnExit(); }); }
      try { opts.onSpawn?.(child.pid); } catch { /* recording only */ }
    }
    const paced = opts.pacing ? paceChild(child, { group: true, initialDuty: opts.pacing.initialDuty, onChange: opts.pacing.onChange }) : null;
    let stdout = ''; let stderr = '';
    let timedOut = false; let aborted = false;
    child.stdout.on('data', (d: Buffer) => { stdout = (stdout + d.toString('utf8')).slice(-64_000); });
    child.stderr.on('data', (d: Buffer) => { stderr = (stderr + d.toString('utf8')).slice(-64_000); });
    const killGroup = (sig: NodeJS.Signals) => { try { if (child.pid) process.kill(-child.pid, sig); } catch { /* already gone */ } };
    const stop = () => { killGroup('SIGTERM'); setTimeout(() => killGroup('SIGKILL'), 5_000).unref(); };
    const timer = runningTimeout(child, opts.timeoutMs, () => { timedOut = true; stop(); });
    const onAbort = () => { aborted = true; stop(); };
    if (opts.signal?.aborted) onAbort(); else opts.signal?.addEventListener('abort', onAbort, { once: true });
    child.on('error', (e) => { if (child.pid) liveGroups.delete(child.pid); timer.clear(); resolve({ code: -1, stdout, stderr: `${stderr}\n${e.message}`, ms: Date.now() - started, peakRssMb: null, timedOut, aborted, pace: paced?.report() ?? null }); });
    child.on('close', (code) => {
      if (child.pid) liveGroups.delete(child.pid);
      timer.clear();
      opts.signal?.removeEventListener('abort', onAbort);
      resolve({ code, stdout, stderr, ms: Date.now() - started, peakRssMb: parsePeakRssMb(stderr), timedOut, aborted, pace: paced?.report() ?? null });
    });
  });
}

function anySignal(...signals: Array<AbortSignal | null | undefined>): AbortSignal {
  const live = signals.filter((s): s is AbortSignal => Boolean(s));
  return live.length === 1 ? live[0] : AbortSignal.any(live);
}

export const LIVE_STUDIO_DEPS: StudioRunnerDeps = {
  exec: liveExec,
  readHost: () => readHost(),
  admit: async (input, job) => {
    // paced: one heavy app at a time still, but memory pressure admits it (its pacer backs it off) instead of refusing.
    // withPacedChildren: every child the job spawns is paced, resumed if Solomon exits, and swept at the next boot.
    const r = await tryRunAdmittedHeavyJob({ kind: 'render', estimatedMb: input.estimatedMb, lane: 'background', owner: input.owner, signal: input.signal, preemptible: true, paced: true }, (ctx) => withPacedChildren(() => job(ctx.preemptSignal)));
    return r.ok ? { ok: true, value: r.value } : { ok: false, reason: describeHeavyRefusal(r.refusal), retryable: r.refusal.retryable };
  },
  discovery: LIVE_DISCOVERY_DEPS,
  install: installStudioTool,
  later: (ms, fn) => { setTimeout(fn, ms).unref(); },
  now: () => Date.now(),
  broker: () => getControlService<ActionBroker>(CS_KEYS.broker) ?? null,
  catalog: STUDIO_TOOLCHAIN,
};

let deps: StudioRunnerDeps = LIVE_STUDIO_DEPS;
/** TEST ONLY: the OS/engine boundary (exec, host readings, admission, installs, the broker). */
export function __setStudioDepsForTests(next: Partial<StudioRunnerDeps> | null): void { deps = next ? { ...LIVE_STUDIO_DEPS, ...next } : LIVE_STUDIO_DEPS; }

const recorders = new Map<string, ProcessRecorder>();
export function recorderFor(id: string): ProcessRecorder {
  let r = recorders.get(id);
  if (!r) { r = createProcessRecorder(id, projectRecordFile(id)); recorders.set(id, r); }
  return r;
}

const driving = new Map<string, AbortController>();
/** Projects this process created or already drove: a boot-time resume never "recovers" them (the resume timer
 *  fires 20 s after launch, by which time a project started in this boot is already running or waiting). */
const ownedThisBoot = new Set<string>();
const recordOf = (id: string | null) => deps.catalog.find((t) => t.id === id) ?? null;
const step = (partial: Partial<StudioStep> & Pick<StudioStep, 'id' | 'kind' | 'title' | 'why'>): StudioStep => ({
  toolId: null, status: 'pending', startedAt: null, finishedAt: null, ms: null, peakRssMb: null, detail: null, outputs: [], proposalId: null, attempts: 0, ...partial,
});

function requesterOf(principal: Principal | null | undefined): StudioProject['requester'] {
  return { kind: principal?.kind ?? 'internal', enforced: principal?.enforced === true };
}

function newProject(intent: StudioGoalIntent, ctx: { tenantId: string; userId: string; conversationId: string | null; principal?: Principal | null }, status: StudioProject['status']): StudioProject {
  const id = newStudioProjectId();
  ownedThisBoot.add(id);
  const { dir } = ensureProjectDirs(id);
  const now = new Date().toISOString();
  return {
    id, tenantId: ctx.tenantId, userId: ctx.userId, conversationId: ctx.conversationId,
    goal: intent.goal, title: intent.title, domain: intent.domain.id, hostCare: intent.hostCare,
    namedTools: intent.named.map((t) => t.id), status,
    phase: status === 'proposed' ? 'waiting for your yes to start' : 'finding the tools',
    steps: [
      step({ id: 'discover', kind: 'discover', title: 'Find the tools', why: 'know what exists, what is on this Mac, and what each one is for before touching anything' }),
      step({ id: 'summarize', kind: 'summarize', title: 'Write the project summary', why: 'one place listing every tool found and every file made' }),
    ],
    tools: [], lastHost: null, requester: requesterOf(ctx.principal), startProposalId: null, dir, recoveries: 0,
    createdAt: now, updatedAt: now, finishedAt: null,
  };
}

function recordStart(p: StudioProject, intent: StudioGoalIntent, principal: Principal | null | undefined): void {
  const rec = recorderFor(p.id);
  rec.append('goal', { transcript: intent.goal, title: p.title, domain: p.domain, namedTools: p.namedTools, rolesAsked: intent.roles, hostCare: intent.hostCare, requester: p.requester.kind }, 'operator');
  rec.append('route', {
    route: STUDIO_ORIGIN,
    why: 'a directive to find tools and make something is a project to run, not a question to answer',
    signals: { directive: true, object: 'tools/project', domain: p.domain, namedTools: p.namedTools },
    before: 'research lane (one web question), measured as FAIL/wrong-route on 2026-10-07 (sbench sb-muxs13jl-p860)',
    authority: principal ? (canAuthorize(principal) ? 'owner' : principal.enforced ? 'propose-only' : 'unenforced-dev') : 'internal',
  });
}

/** The spoken acknowledgement: what started and what happens next. */
function ackLine(p: StudioProject): string {
  const named = p.namedTools.length ? p.namedTools.map((id) => recordOf(id)?.name ?? id).join(' and ') : null;
  return `Started a background project: ${p.title}. First I'm finding the tools${named ? `, starting from ${named}` : ''}; then I'll drive them on this Mac one at a time so it stays cool, and ask before installing anything. Say "status" any time.`;
}

/** Owner (or unenforced dev): start now. Returns at once; the work runs in the background. */
export function startStudioProject(intent: StudioGoalIntent, ctx: { tenantId: string; userId: string; conversationId: string | null; principal?: Principal | null }): { project: StudioProject; spoken: string } {
  const p = newProject(intent, ctx, 'running');
  saveStudioProject(p);
  recordStart(p, intent, ctx.principal);
  void driveStudioProject(p.id);
  return { project: p, spoken: ackLine(p) };
}

function proposalVerdict(descriptor: ToolDescriptor, args: Record<string, unknown>, summary: string): EffectVerdict {
  const effect = getControlService<EffectModel>(CS_KEYS.effect);
  const floor: EffectVerdict = { tier: 'YELLOW', reasons: ['studio_project'], reversible: descriptor.reversible, externalWrite: false, movesMoney: false, actionClass: descriptor.actionClass };
  if (!effect) return floor;
  const v = effect.classify(descriptor, { toolId: descriptor.toolId, args }, { text: summary });
  return v.tier === 'GREEN' || v.tier === 'READ' ? { ...v, tier: 'YELLOW' } : v;
}

function descriptorFor(toolId: string, title: string): ToolDescriptor {
  return {
    toolId, providerId: STUDIO_ORIGIN, source: 'system', title, description: title,
    inputSchema: { type: 'object', required: ['projectId'] },
    riskTier: 'YELLOW', actionClass: toolId, reversible: toolId === STUDIO_START_TOOL,
    externalWrite: false, movesMoney: false, touchesPrivateData: false, untrustedDescription: false,
    enabled: true, keywords: ['studio'], verbs: [], latencyClass: 'slow',
  };
}

async function propose(p: StudioProject, toolId: string, args: Record<string, unknown>, summary: string, requester: Principal): Promise<{ proposalId: string | null; spoken: string; kind: string }> {
  const broker = deps.broker();
  if (!broker) return { proposalId: null, spoken: 'The control authority is not running, so I could not ask you.', kind: 'REFUSED' };
  watchProposals(p.tenantId);
  const descriptor = descriptorFor(toolId, toolId === STUDIO_START_TOOL ? 'Start a background studio project' : 'Install a creative app');
  const decision = await broker.propose({
    tenantId: p.tenantId, userId: p.userId, conversationId: p.conversationId, origin: STUDIO_ORIGIN, runId: p.id,
    toolCall: { toolId, args }, descriptor, verdict: proposalVerdict(descriptor, args, summary), summary,
    requester, plannerSource: 'grammar', untrustedInputsUsed: false,
  });
  if (decision.kind === 'PROPOSED') return { proposalId: decision.proposal.proposalId, spoken: decision.spoken, kind: decision.kind };
  if (decision.kind === 'AUTO_APPROVED') {
    // A project start or an install is never auto-approved; close it without running anything.
    try { await broker.markOutcome({ tenantId: p.tenantId, proposalId: null, approvalId: decision.approvalId, actionClass: toolId, status: 'FAILED', verified: false, detail: 'studio steps are never auto-approved' }); } catch { /* audit only */ }
    return { proposalId: null, spoken: 'That needs your yes, so nothing ran.', kind: 'REFUSED' };
  }
  return { proposalId: null, spoken: decision.spoken, kind: decision.kind };
}

/** A local program (or anyone who may only propose) asked: propose the start; the owner's yes starts it. */
export async function proposeStudioProjectStart(intent: StudioGoalIntent, ctx: { tenantId: string; userId: string; conversationId: string | null; principal: Principal }): Promise<{ project: StudioProject; spoken: string }> {
  const p = newProject(intent, ctx, 'proposed');
  saveStudioProject(p);
  recordStart(p, intent, ctx.principal);
  const summary = `Start a background project: ${p.title}. I'll find the tools, then drive them on this Mac one at a time (installs are asked separately).`;
  const r = await propose(p, STUDIO_START_TOOL, { projectId: p.id }, summary, ctx.principal);
  recorderFor(p.id).append('proposal', { toolId: STUDIO_START_TOOL, proposalId: r.proposalId, outcome: r.kind, summary });
  if (r.proposalId) { p.startProposalId = r.proposalId; saveStudioProject(p); return { project: p, spoken: r.spoken }; }
  p.status = 'stopped'; p.phase = `not started: ${r.spoken}`; p.finishedAt = new Date().toISOString();
  saveStudioProject(p);
  return { project: p, spoken: r.spoken };
}

// ── the loop ──────────────────────────────────────────────────────────────────────────────────────────

/** Drive requests that arrived while a loop was already running (an install landing, an approval): the loop
 *  runs once more when it ends, so a wake-up is never lost between its last look and its exit. */
const kicked = new Set<string>();

export function driveStudioProject(id: string): Promise<void> {
  ownedThisBoot.add(id);
  if (driving.has(id)) { kicked.add(id); return Promise.resolve(); }
  const ctl = new AbortController();
  driving.set(id, ctl);
  return loop(id, ctl.signal)
    .catch((error) => {
      const p = getStudioProject(id);
      if (!p) return;
      const why = error instanceof Error ? error.message : String(error);
      recorderFor(id).append('failure', { where: 'conductor', error: why.slice(0, 400) });
      p.status = 'failed'; p.phase = `stopped by an error: ${why.slice(0, 160)}`; p.finishedAt = new Date().toISOString();
      saveStudioProject(p, `The ${p.title} project stopped on an error: ${why.slice(0, 120)}.`);
    })
    .finally(() => {
      if (driving.get(id) === ctl) driving.delete(id);
      if (kicked.delete(id)) void driveStudioProject(id);
    });
}

function blockedByInstall(p: StudioProject, s: StudioStep): StudioStep | null {
  if (s.kind !== 'produce') return null;
  const inst = p.steps.find((x) => x.kind === 'install' && x.toolId === s.toolId);
  return inst && !['done', 'skipped', 'failed'].includes(inst.status) ? inst : null;
}

async function loop(id: string, signal: AbortSignal): Promise<void> {
  for (let guard = 0; guard < 200; guard += 1) {
    const p = getStudioProject(id);
    if (!p || !ACTIVE_STATUSES.has(p.status) || signal.aborted) return;
    const terminal = (s: StudioStep) => ['done', 'skipped', 'failed'].includes(s.status);
    // An install still waiting on the owner holds back only its own tool's step; everything else carries on.
    const askedInstall = p.steps.find((s) => s.kind === 'install' && s.status === 'waiting');
    // Asks go first (they cost nothing and the owner can answer while the heavy work runs), then the apps,
    // one at a time, then the summary once everything else has settled.
    const priority: Record<StudioStep['kind'], number> = { discover: 0, install: 1, produce: 2, summarize: 3 };
    const next = p.steps
      .filter((s) => (s.status === 'pending' || s.status === 'running')
        // An approved install is downloading in its continuation: never asked or run twice from here.
        && !(s.kind === 'install' && s.status === 'running')
        // Waiting for the Mac to cool or free memory: the other steps (asks above all) carry on meanwhile.
        && !(s.notBefore && Date.parse(s.notBefore) > deps.now())
        && !blockedByInstall(p, s)
        && !(s.kind === 'install' && askedInstall && askedInstall !== s)
        && !(s.kind === 'summarize' && p.steps.some((o) => o !== s && !terminal(o))))
      .sort((a, b) => priority[a.kind] - priority[b.kind])[0];
    if (!next) {
      // Something is waiting for the Mac: wake the project when the earliest wait ends.
      const waitsUntil = p.steps.map((s) => (s.notBefore ? Date.parse(s.notBefore) : 0)).filter((t) => t > deps.now()).sort((a, b) => a - b)[0];
      if (waitsUntil) {
        if (!askedInstall) {
          const waiting = p.steps.filter((s) => s.notBefore && Date.parse(s.notBefore) > deps.now());
          p.status = 'cooling';
          p.phase = waiting[0]?.detail ?? 'waiting for the Mac';
          saveStudioProject(p);
        }
        wakeAt(id, waitsUntil);
        return;
      }
      // Nothing runnable while an approved install downloads: its completion drives the project on.
      if (!askedInstall && p.steps.some((s) => s.kind === 'install' && s.status === 'running')) return;
      if (askedInstall) {
        p.status = 'waiting';
        p.phase = `waiting for your yes to install ${recordOf(askedInstall.toolId)?.name ?? askedInstall.toolId}`;
        saveStudioProject(p);
      }
      return;
    }
    // Set, not saved: the step's own save follows at once (one event per real change, not two).
    if (p.status !== 'running') p.status = 'running';
    if (next.kind === 'discover') await runDiscover(p, next);
    else if (next.kind === 'install') await runInstallAsk(p, next);
    else if (next.kind === 'produce') await runProduce(p, next, signal);
    else await runSummarize(p, next);
  }
}

function finishStep(p: StudioProject, s: StudioStep, status: StudioStep['status'], detail: string, spoken: string | null = null): void {
  s.status = status; s.detail = detail; s.finishedAt = new Date().toISOString();
  if (s.startedAt) s.ms = Date.parse(s.finishedAt) - Date.parse(s.startedAt);
  saveStudioProject(p, spoken);
}

async function runDiscover(p: StudioProject, s: StudioStep): Promise<void> {
  const rec = recorderFor(p.id);
  s.status = 'running'; s.startedAt = new Date().toISOString(); s.attempts += 1;
  p.phase = 'finding the tools'; saveStudioProject(p);
  const named = p.namedTools.map((id) => recordOf(id)).filter((t): t is StudioToolRecord => Boolean(t));
  const domain = STUDIO_DOMAINS.find((d) => d.id === p.domain) ?? STUDIO_GENERAL_DOMAIN;
  const intentRoles = parseStudioGoal(p.goal, deps.catalog)?.roles ?? [];
  const tools = await discoverTools({ domain, named, roles: intentRoles }, deps.discovery, deps.catalog);
  p.tools = tools;
  rec.append('discovery', {
    sources: ['this Mac (app bundles and binaries)', 'Homebrew cask registry', "Solomon's toolchain records (each verified from its own source)"],
    webSearch: 'not used: bot-blocked 2026-10-07; web research is moving to the signed-in Chrome',
    found: tools.map((t) => ({ id: t.id, role: t.role, standsInFor: t.standsInFor, license: t.license, maturity: t.maturity, installed: t.installed, registry: t.registry, drivable: t.drivable, picked: t.picked, why: t.why })),
  });

  // The plan: one install (asked) per missing pick, one produce step per pick, then the summary.
  const picks = tools.filter((t) => t.picked);
  const planned: StudioStep[] = [];
  for (const t of picks) {
    const r = recordOf(t.id);
    if (!r?.driver) continue;
    const recipe = STUDIO_RECIPES[r.driver];
    if (!t.installed) planned.push(step({ id: `install-${t.id}`, kind: 'install', toolId: t.id, title: `Install ${t.name}`, why: `${t.why}; the install is yours to approve` }));
    planned.push(step({ id: `make-${t.id}`, kind: 'produce', toolId: t.id, title: `${t.name}: ${recipe.makes}`, why: t.why }));
  }
  const summarize = p.steps.find((x) => x.kind === 'summarize');
  p.steps = [...p.steps.filter((x) => x.kind === 'discover'), ...planned, ...(summarize ? [summarize] : [])];
  rec.append('plan', {
    decomposition: p.steps.map((x) => ({ id: x.id, kind: x.kind, tool: x.toolId, title: x.title, why: x.why })),
    order: 'installs are asked one at a time; produce steps run one at a time through the heavy-job door, cheapest first',
    notDriven: tools.filter((t) => !t.picked).map((t) => ({ id: t.id, why: t.why })),
  });
  const installed = picks.filter((t) => t.installed).map((t) => t.name);
  const missing = picks.filter((t) => !t.installed).map((t) => t.name);
  finishStep(p, s, 'done', `found ${tools.length} tools; driving ${picks.map((t) => t.name).join(', ') || 'none'}${installed.length ? ` (on this Mac: ${installed.join(', ')})` : ''}${missing.length ? `; need installs: ${missing.join(', ')}` : ''}`);
}

async function runInstallAsk(p: StudioProject, s: StudioStep, requester?: Principal): Promise<{ spoken: string | null }> {
  const tool = recordOf(s.toolId);
  if (!tool) { finishStep(p, s, 'skipped', 'no record for this tool'); return { spoken: null }; }
  // Installed meanwhile (by hand, or a previous approval)? Then there is nothing to ask.
  const found = p.tools.find((t) => t.id === tool.id);
  const bin = resolveBin(tool);
  if (bin) { if (found) { found.installed = true; found.bin = bin; } finishStep(p, s, 'done', `${tool.name} is already installed`); return { spoken: null }; }
  const summary = installSummary(tool, found?.registry?.version ?? null);
  const asker: Principal = requester ?? systemRequester(p);
  const r = await propose(p, STUDIO_INSTALL_TOOL, { projectId: p.id, stepId: s.id, toolId: tool.id }, summary, asker);
  recorderFor(p.id).append('proposal', { toolId: STUDIO_INSTALL_TOOL, tool: tool.id, proposalId: r.proposalId, outcome: r.kind, summary, askedBy: asker.kind });
  if (!r.proposalId) {
    finishStep(p, s, 'skipped', `could not ask for the install: ${r.spoken}`);
    return { spoken: null };
  }
  s.status = 'waiting'; s.proposalId = r.proposalId; s.startedAt ??= new Date().toISOString(); s.attempts += 1;
  p.phase = `waiting for your yes to install ${tool.name}`;
  saveStudioProject(p, r.spoken);
  return { spoken: r.spoken };
}

/**
 * Who asks for an install mid-project, when no turn is in hand. A project the OWNER started (or whose start the
 * owner approved) asks on the owner's behalf: the ask is the owner's (operator_typed, reason 'system'), so the
 * owner's own spoken "yes, go ahead" can answer it; in Sol Ghost the voice is the only way to answer. That
 * authority is to ASK only: nothing installs until the owner's live yes. A project a local program started stays
 * a local program's ask (prefixed, and never captured by the owner's next yes).
 */
function systemRequester(p: StudioProject): Principal {
  const ownersProject = p.requester.kind === 'operator_typed' || p.requester.kind === 'owner_voice';
  return {
    kind: ownersProject ? 'operator_typed' : 'local_process', tenantId: p.tenantId, userId: p.userId, enforced: p.requester.enforced, decisionId: null, utteranceId: null,
    transcriptSha256: null, similarity: null, speechMs: null, capturedDuringNarration: false, reason: 'system', verifiedAt: new Date().toISOString(),
  };
}

export function resolveBin(tool: StudioToolRecord): string | null {
  if (tool.install.kind === 'github-cli-zip') return deps.discovery.installedCliBin(tool);
  return tool.detect.bins.find((b) => deps.discovery.exists(b)) ?? null;
}

async function runProduce(p: StudioProject, s: StudioStep, signal: AbortSignal): Promise<void> {
  const rec = recorderFor(p.id);
  const tool = recordOf(s.toolId);
  const recipe = tool?.driver ? STUDIO_RECIPES[tool.driver] : null;
  if (!tool || !recipe) { finishStep(p, s, 'skipped', 'no recipe for this tool'); return; }
  const bin = resolveBin(tool);
  if (!bin) {
    const inst = p.steps.find((x) => x.kind === 'install' && x.toolId === tool.id);
    finishStep(p, s, 'skipped', inst && inst.status !== 'done' ? (inst.detail ?? 'not installed') : 'not installed');
    return;
  }
  if (s.status === 'running') {
    // It was mid-run when the process stopped: its files are not trusted; run it again from scratch. The app it
    // started is a detached process group that outlived Solomon: stop it first, or two copies would share 8 GB.
    const orphan = stopOrphan(s);
    rec.append('recovery', { step: s.id, what: 're-running a step that was in flight when Solomon stopped', attempt: s.attempts + 1, orphan });
  }

  // No ceiling: a busy, hot or swapping Mac does not hold the app back, it sets how gently it starts (a lighter
  // quality tier and a lower duty cycle). The pacer then scales it back and up while it runs.
  const host = await deps.readHost();
  p.lastHost = host;
  const pick = chooseTier(host, tool.peakMb);
  rec.append('host', { step: s.id, reading: host, needMb: tool.peakMb, tier: pick.tier, startDuty: TIER_START_DUTY[pick.tier], why: pick.why });

  s.notBefore = null;
  const { work, out } = ensureProjectDirs(p.id);
  const ctx = { projectTitle: p.title, bin, workDir: work, outDir: out, seed: 7, tier: pick.tier };
  if (recipe.engine) { await runEngineRecipe(p, s, tool, recipe, { ...ctx, tenantId: p.tenantId, userId: p.userId, signal }); return; }
  if (!recipe.prepare) { finishStep(p, s, 'skipped', 'the recipe has nothing to run'); return; }
  const run = recipe.prepare(ctx);
  for (const input of run.inputs) writeFileSync(input.path, input.content, { mode: 0o600 });
  s.status = 'running'; s.startedAt = new Date().toISOString(); s.attempts += 1;
  s.pace = { duty: TIER_START_DUTY[pick.tier], why: pick.why, tier: pick.tier };
  p.phase = `${tool.name} is making ${recipe.makes}${pick.tier ? ` (lighter tier ${pick.tier}: ${pick.why})` : ''}`;
  saveStudioProject(p);
  rec.append('step', { step: s.id, event: 'start', tool: tool.id, bin, why: s.why, tier: pick.tier, inputs: run.inputs.map((i) => basename(i.path)), commands: run.commands.map((c) => [basename(c[0]), ...c.slice(1).map((a) => a.replace(p.dir, '<project>'))]), qos: 'background (taskpolicy -c background), paced', budgetMb: tool.peakMb });

  const paceReports: PacerReport[] = [];
  const admitted = await deps.admit({ owner: `studio:${p.id}:${tool.id}`, estimatedMb: tool.peakMb, signal }, async (preempt) => {
    const results: ExecResult[] = [];
    for (const argv of run.commands) {
      let savedDuty = s.pace?.duty ?? 1;
      let savedAt = 0;
      const r = await deps.exec(argv, {
        cwd: work, timeoutMs: run.timeoutMs, signal: anySignal(signal, preempt),
        onSpawn: (pid) => { s.childPid = pid; s.childBin = argv[0]; saveStudioProject(p); },
        pacing: {
          initialDuty: savedDuty,
          onChange: (d) => {
            // Status reads the live duty; the store (and the event to Sol Ghost) only hears a real shift:
            // a quarter or more, reaching full speed or the floor, at most every 10 s. Not one per sample.
            s.pace = { duty: d.duty, why: d.why, tier: pick.tier };
            const real = Math.abs(d.duty - savedDuty) >= 0.25 || d.duty === 1 || d.duty <= 0.1;
            if (real && Date.now() - savedAt >= 10_000 && d.duty !== savedDuty) { savedDuty = d.duty; savedAt = Date.now(); saveStudioProject(p); }
          },
        },
      });
      if (r.pace) paceReports.push(r.pace);
      s.childPid = null;
      results.push(r);
      if (r.code !== 0) break;
    }
    return results;
  });
  if (!admitted.ok) {
    rec.append('failure', { step: s.id, where: 'heavy-job admission', reason: admitted.reason, retryable: admitted.retryable });
    if (admitted.retryable) {
      s.status = 'pending';
      waitForTheMac(p, s, `waiting for room before ${tool.name}: ${admitted.reason}`);
      return;
    }
    finishStep(p, s, 'failed', `could not run ${tool.name}: ${admitted.reason}`);
    return;
  }
  // Stopped by the owner while the app ran: the stop already settled every step as "stopped by you". A killed app is
  // not a failure, and must not be recorded as one (it is the owner's correction, not Solomon's mistake).
  if (signal.aborted || getStudioProject(p.id)?.status === 'stopped') {
    rec.append('step', { step: s.id, event: 'stopped', tool: tool.id, ms: admitted.value.reduce((sum, r) => sum + r.ms, 0) });
    s.childPid = null;
    if (s.status === 'running') { s.status = 'skipped'; s.detail = 'stopped by you'; }
    saveStudioProject(p);
    return;
  }
  const results = admitted.value;
  const last = results[results.length - 1];
  s.peakRssMb = results.reduce((m, r) => Math.max(m, r.peakRssMb ?? 0), 0) || null;
  s.ms = results.reduce((sum, r) => sum + r.ms, 0);
  const lowest = paceReports.length ? paceReports.reduce((a, b) => (b.minDuty < a.minDuty ? b : a)) : null;
  const paced = lowest ? { minDuty: lowest.minDuty, minWhy: lowest.minWhy, pausedMs: paceReports.reduce((n, r) => n + r.pausedMs, 0), changes: paceReports.reduce((n, r) => n + r.changes, 0) } : null;
  s.pace = null;
  if (last?.aborted && !signal.aborted) {
    // Yielded the slot to the owner's live work (preempted): it runs again later, from scratch. Never a failure.
    rec.append('recovery', { step: s.id, what: 'yielded the heavy slot to live work; will run again', ms: s.ms });
    s.status = 'pending'; saveStudioProject(p);
    return;
  }
  const outputs: OutputCheck[] = run.expect.map((e) => verifyOutput(e.path, e.kind));
  s.outputs = outputs;
  const ok = (last?.code === 0) && outputs.every((o) => o.ok);
  rec.append('step', { step: s.id, event: 'end', tool: tool.id, exitCodes: results.map((r) => r.code), timedOut: results.some((r) => r.timedOut), ms: s.ms, peakRssMb: s.peakRssMb, tier: pick.tier, paced, stderrTail: ok ? null : [last?.stdout ?? '', last?.stderr ?? ''].join('\n').split('\n').filter((l) => l.trim() && !/^\s*\d+\s+[a-z]/.test(l)).slice(-8).join('\n').slice(0, 900) });
  rec.append('verify', { step: s.id, checks: outputs.map((o) => ({ file: basename(o.path), kind: o.kind, ok: o.ok, bytes: o.bytes, sha256: o.sha256, detail: o.detail })) });
  const made = outputs.filter((o) => o.ok).map((o) => basename(o.path));
  const pacedNote = paced && paced.minDuty < 1 ? `, paced down to ${Math.round(paced.minDuty * 100)}% at times (${paced.minWhy})` : '';
  finishStep(p, s, ok ? 'done' : 'failed', ok
    ? `${tool.name} made ${made.join(', ')} in ${Math.round((s.ms ?? 0) / 1000)} s${s.peakRssMb ? `, peak ${s.peakRssMb} MB` : ''}${pick.tier ? `, tier ${pick.tier}` : ''}${pacedNote}`
    : `${tool.name} did not finish cleanly (exit ${last?.code ?? '?'}${last?.timedOut ? ', timed out' : ''}): ${outputs.filter((o) => !o.ok).map((o) => `${basename(o.path)} ${o.detail}`).join('; ') || 'no output'}`);
}

/** An engine adapter that runs itself (admission, sandbox, verification, receipt): the lane records and checks. */
/** A step that must wait (the shared door had no room yet): 1, 2, 4, then every 8 minutes. Never a ceiling: it
 *  keeps waiting until there is room, and other steps and asks run meanwhile. "stop the project" ends it. */
function waitForTheMac(p: StudioProject, s: StudioStep, phase: string): void {
  const waits = s.waits ?? 0;
  s.waits = waits + 1;
  s.notBefore = new Date(deps.now() + COOLDOWN_WAITS_MS[Math.min(waits, COOLDOWN_WAITS_MS.length - 1)]).toISOString();
  s.detail = phase;
  p.status = 'cooling'; p.phase = phase;
  saveStudioProject(p);
}

const wakeTimers = new Map<string, number>();
/** One pending wake-up per project, at the earliest wait's end. */
function wakeAt(id: string, at: number): void {
  const existing = wakeTimers.get(id);
  if (existing && existing <= at) return;
  wakeTimers.set(id, at);
  deps.later(Math.max(0, at - deps.now()), () => { if (wakeTimers.get(id) === at) wakeTimers.delete(id); void driveStudioProject(id); });
}

async function runEngineRecipe(p: StudioProject, s: StudioStep, tool: StudioToolRecord, recipe: NonNullable<(typeof STUDIO_RECIPES)[string]>, ctx: Parameters<NonNullable<(typeof STUDIO_RECIPES)[string]['engine']>>[0]): Promise<void> {
  const rec = recorderFor(p.id);
  s.status = 'running'; s.startedAt = new Date().toISOString(); s.attempts += 1;
  p.phase = `${tool.name} is making ${recipe.makes}`;
  saveStudioProject(p);
  rec.append('step', { step: s.id, event: 'start', tool: tool.id, engine: recipe.id, why: s.why, via: 'engine adapter (it admits, sandboxes and verifies itself)' });
  let r: Awaited<ReturnType<NonNullable<typeof recipe.engine>>>;
  try { r = await recipe.engine!(ctx); } catch (error) { r = { ok: false, detail: error instanceof Error ? error.message : String(error), outputs: [], ms: 0, record: {} }; }
  s.outputs = r.outputs; s.ms = r.ms;
  rec.append('step', { step: s.id, event: 'end', tool: tool.id, ok: r.ok, ms: r.ms, adapter: r.record });
  if (!r.ok && r.record.status === 'DEFERRED') {
    // The adapter's own admission had no room yet: wait and run it again, never fail on it.
    s.status = 'pending';
    waitForTheMac(p, s, `waiting for room before ${tool.name}: ${r.detail.slice(0, 160)}`);
    return;
  }
  rec.append('verify', { step: s.id, checks: r.outputs.map((o) => ({ file: basename(o.path), kind: o.kind, ok: o.ok, bytes: o.bytes, sha256: o.sha256, detail: o.detail })) });
  const made = r.outputs.filter((o) => o.ok).map((o) => basename(o.path));
  finishStep(p, s, r.ok ? 'done' : 'failed', r.ok ? `${tool.name} made ${made.join(', ')} in ${Math.max(1, Math.round(r.ms / 1000))} s (sandboxed, no network)` : `${tool.name}: ${r.detail.slice(0, 300)}`);
}

/** A step's app process that outlived a restart: stopped only when the pid is alive AND still runs that binary. */
function stopOrphan(s: StudioStep): string {
  const pid = s.childPid;
  s.childPid = null;
  if (!pid || !s.childBin) return 'none recorded';
  try { process.kill(pid, 0); } catch { return `pid ${pid} already gone`; }
  let command = '';
  try { command = execFileSync('/bin/ps', ['-o', 'command=', '-p', String(pid)], { encoding: 'utf8', timeout: 2_000 }); } catch { return `pid ${pid} unreadable; left alone`; }
  // The group leader is /usr/bin/time, whose command line carries the app's own path.
  if (!command.includes(s.childBin)) return `pid ${pid} now runs something else; left alone`;
  // It may have been paused by its pacer when Solomon stopped: resume it so the TERM is acted on.
  for (const sig of ['SIGCONT', 'SIGTERM'] as const) { try { process.kill(-pid, sig); } catch { try { process.kill(pid, sig); } catch { /* gone */ } } }
  return `stopped orphaned ${basename(s.childBin)} (pid ${pid})`;
}

async function runSummarize(p: StudioProject, s: StudioStep): Promise<void> {
  s.status = 'running'; s.startedAt = new Date().toISOString();
  const { out } = ensureProjectDirs(p.id);
  const produced = p.steps.filter((x) => x.kind === 'produce');
  const files = produced.flatMap((x) => x.outputs.filter((o) => o.ok).map((o) => ({ tool: x.toolId, file: basename(o.path), detail: o.detail, sha256: o.sha256 })));
  const lines = [
    `# ${p.title}`, '', `Goal: ${p.goal}`, '',
    '## Tools found', '', '| Tool | Stands in for | Licence | On this Mac | Driven | Why |', '|---|---|---|---|---|---|',
    ...p.tools.map((t) => `| [${t.name}](${t.source}) | ${t.standsInFor} | ${t.license} | ${t.installed ? 'yes' : 'no'} | ${t.picked ? 'yes' : 'no'} | ${t.why} |`),
    '', '## Steps', '',
    ...p.steps.filter((x) => x !== s).map((x) => `- **${x.title}**: ${x.status}${x.detail ? `. ${x.detail}` : ''}`),
    '', '## Files made', '', ...(files.length ? files.map((f) => `- \`${f.file}\` (${f.tool}): ${f.detail}`) : ['- none']), '',
  ];
  writeFileSync(join(out, 'README.md'), `${lines.join('\n')}\n`);
  writeFileSync(join(out, 'manifest.json'), JSON.stringify({ projectId: p.id, title: p.title, goal: p.goal, tools: p.tools, steps: p.steps.filter((x) => x !== s), files }, null, 2));
  const ok = existsSync(join(out, 'README.md')) && existsSync(join(out, 'manifest.json'));
  const done = produced.filter((x) => x.status === 'done').length;
  finishStep(p, s, ok ? 'done' : 'failed', ok ? `wrote README.md and manifest.json in ${out}` : 'could not write the summary');
  p.status = produced.length > 0 && done === produced.length ? 'done' : done > 0 ? 'partial' : 'failed';
  p.finishedAt = new Date().toISOString();
  p.phase = `${p.status}: ${files.length} file(s) made`;
  recorderFor(p.id).append('outcome', {
    status: p.status, filesMade: files.length, producedSteps: produced.length, producedDone: done,
    skipped: p.steps.filter((x) => x.status === 'skipped').map((x) => ({ step: x.id, why: x.detail })),
    failed: p.steps.filter((x) => x.status === 'failed').map((x) => ({ step: x.id, why: x.detail })),
    grade: 'pending (graded by the operator or the bench afterwards)',
  });
  const skipped = p.steps.filter((x) => x.kind === 'produce' && x.status !== 'done').map((x) => recordOf(x.toolId)?.name ?? x.toolId);
  saveStudioProject(p, `The ${p.title} project is ${p.status === 'done' ? 'done' : p.status === 'partial' ? 'done in part' : 'finished without files'}: ${files.length} file${files.length === 1 ? '' : 's'} made${skipped.length ? `; not made: ${skipped.join(', ')}` : ''}.`);
}

// ── owner actions: approve, decline, stop, re-ask ──────────────────────────────────────────────────────

/** The broker runs this once, after the owner confirms a studio proposal. */
export async function studioProjectContinuation(proposal: ActionProposal, approvalId: string, principal: Principal): Promise<ContinuationResult> {
  const args = (proposal.toolCall?.args ?? {}) as { projectId?: unknown; stepId?: unknown; toolId?: unknown };
  const p = typeof args.projectId === 'string' ? getStudioProject(args.projectId) : null;
  if (!p || p.tenantId !== proposal.tenantId) return { spoken: 'That project no longer exists, so nothing ran.', status: 'FAILED', verified: false };
  const broker = deps.broker();
  const consumed = broker?.consumeApproval({ tenantId: proposal.tenantId, approvalId, toolId: proposal.toolCall.toolId, argsHash: proposal.argsHash });
  if (!consumed?.ok) return { spoken: 'That approval was already used or does not match, so nothing ran.', status: 'FAILED', verified: false };
  const rec = recorderFor(p.id);
  rec.append('approval', { proposalId: proposal.proposalId, toolId: proposal.toolCall.toolId, decision: 'approved', by: principal.kind }, 'operator');

  if (proposal.toolCall.toolId === STUDIO_START_TOOL) {
    if (p.status !== 'proposed') return { spoken: `That project is already ${p.status}.`, status: 'EXECUTED', verified: true };
    p.status = 'running'; p.phase = 'finding the tools'; p.requester = requesterOf(principal);
    saveStudioProject(p);
    void driveStudioProject(p.id);
    return { spoken: ackLine(p), status: 'EXECUTED', verified: true, data: { projectId: p.id } };
  }

  if (proposal.toolCall.toolId === STUDIO_INSTALL_TOOL) {
    const s = p.steps.find((x) => x.id === args.stepId);
    const tool = recordOf(typeof args.toolId === 'string' ? args.toolId : null);
    if (!s || !tool || s.toolId !== tool.id) return { spoken: 'The plan changed since you approved it, so nothing ran.', status: 'FAILED', verified: false };
    s.status = 'running'; s.proposalId = proposal.proposalId;
    p.status = 'running'; p.phase = `installing ${tool.name}`;
    saveStudioProject(p);
    // The download can take minutes; the broker bounds a continuation at 120 s, so it runs detached and the
    // project resumes when it lands. The outcome is recorded either way.
    void (async () => {
      const started = Date.now();
      let r: InstallResult;
      try { r = await deps.install(tool); } catch (error) { r = { ok: false, detail: error instanceof Error ? error.message : String(error), bin: null }; }
      rec.append('step', { step: s.id, event: 'install', tool: tool.id, ok: r.ok, detail: r.detail, ms: Date.now() - started });
      const fresh = getStudioProject(p.id) ?? p;
      const fs = fresh.steps.find((x) => x.id === s.id) ?? s;
      const ft = fresh.tools.find((t) => t.id === tool.id);
      if (ft && r.ok) { ft.installed = true; ft.bin = r.bin ?? resolveBin(tool); }
      fs.startedAt ??= new Date(started).toISOString();
      finishStep(fresh, fs, r.ok ? 'done' : 'failed', r.detail, r.ok ? null : `Installing ${tool.name} failed: ${r.detail.slice(0, 140)}`);
      if (ACTIVE_STATUSES.has(fresh.status)) void driveStudioProject(fresh.id);
    })();
    // Meanwhile the rest of the project carries on: the next ask, and apps that are already installed.
    void driveStudioProject(p.id);
    return { spoken: `Installing ${tool.name} now. The project carries on when it's in.`, status: 'EXECUTED', verified: false, data: { projectId: p.id, stepId: s.id } };
  }
  return { spoken: 'I do not know that studio step, so nothing ran.', status: 'FAILED', verified: false };
}

const watchedTenants = new Set<string>();
/** Cancelled or expired proposals come back as events (never polled): a cancel is the owner's correction, an
 *  expiry just means nobody answered in time (the next "status" asks again). */
function watchProposals(tenantId: string): void {
  if (watchedTenants.has(tenantId)) return;
  const bus = getControlService<ControlSourceEventBus>(CS_KEYS.events);
  if (!bus) return;
  watchedTenants.add(tenantId);
  bus.observeSources(tenantId, (event) => {
    if (event.type !== 'proposal.resolved') return;
    const { proposalId, status } = event.data as { proposalId?: string; status?: string };
    if (!proposalId || !['CANCELLED', 'EXPIRED', 'SUPERSEDED'].includes(String(status))) return;
    for (const p of listStudioProjects(tenantId)) {
      if (p.startProposalId === proposalId && p.status === 'proposed') {
        recorderFor(p.id).append(status === 'CANCELLED' ? 'correction' : 'failure', { proposalId, what: status === 'CANCELLED' ? 'the owner declined to start the project' : `the start proposal ${String(status).toLowerCase()} unanswered` }, status === 'CANCELLED' ? 'operator' : 'solomon');
        p.status = 'stopped'; p.phase = status === 'CANCELLED' ? 'not started: you declined' : 'not started: nobody answered'; p.finishedAt = new Date().toISOString();
        saveStudioProject(p);
        continue;
      }
      const s = p.steps.find((x) => x.proposalId === proposalId && x.status === 'waiting');
      if (!s) continue;
      if (status === 'CANCELLED') {
        recorderFor(p.id).append('correction', { proposalId, step: s.id, what: `the owner declined: ${s.title}` }, 'operator');
        finishStep(p, s, 'skipped', 'you declined the install');
        void driveStudioProject(p.id);
      } else {
        // Unanswered: keep waiting with no live proposal; the next status question asks again.
        recorderFor(p.id).append('failure', { proposalId, step: s.id, what: `the install proposal ${String(status).toLowerCase()} unanswered; will ask again on the next status` });
        s.proposalId = null;
        saveStudioProject(p);
      }
    }
  });
}

/** The owner asked for status: if an install is waiting with no live proposal (it expired), ask again now, in
 *  this conversation, so the owner's next "yes" lands on it. */
export async function reaskWaitingInstall(p: StudioProject, principal: Principal | null | undefined, conversationId: string | null): Promise<string | null> {
  const s = p.steps.find((x) => x.kind === 'install' && x.status === 'waiting' && !x.proposalId);
  // The same rule as starting a project: the owner (or an unenforced dev runtime) asks again; a local program
  // under enforcement only hears the status.
  if (!s || !mayCommitLegacy(principal)) return null;
  if (conversationId) p.conversationId = conversationId;
  const r = await runInstallAsk(p, s, principal ?? undefined);
  return r.spoken;
}

export function stopStudioProject(tenantId: string, principal: Principal | null | undefined): string {
  if (principal && !mayCommitLegacy(principal)) return 'Only my owner can stop a project. Nothing was changed.';
  const p = listStudioProjects(tenantId).find((x) => ACTIVE_STATUSES.has(x.status) || x.status === 'proposed');
  if (!p) return 'No studio project is running.';
  driving.get(p.id)?.abort('stopped by the owner');
  // Its asks go with it: an install ask (or the start ask) left pending would outlive the project it was for.
  const broker = deps.broker();
  const asks = [...p.steps.filter((s) => s.status === 'waiting' && s.proposalId).map((s) => s.proposalId as string), ...(p.status === 'proposed' && p.startProposalId ? [p.startProposalId] : [])];
  if (broker && principal && typeof broker.cancel === 'function') {
    for (const proposalId of asks) {
      try { void Promise.resolve(broker.cancel({ tenantId, proposalId, principal, reason: 'the project was stopped' })).catch(() => false); } catch { /* the stop never depends on it */ }
    }
  }
  recorderFor(p.id).append('correction', { what: 'the owner stopped the project', at: p.phase, cancelledAsks: asks }, 'operator');
  for (const s of p.steps) if (!['done', 'skipped', 'failed'].includes(s.status)) { s.status = 'skipped'; s.detail = 'stopped by you'; }
  p.status = 'stopped'; p.phase = 'stopped by you'; p.finishedAt = new Date().toISOString();
  saveStudioProject(p);
  const made = p.steps.flatMap((x) => x.outputs.filter((o) => o.ok)).length;
  return `Stopped the ${p.title} project.${made ? ` ${made} file${made === 1 ? '' : 's'} already made stay in its folder.` : ''}`;
}

/** After a restart: every project that was running resumes at its first unfinished step (crash recovery). */
export function resumeStudioProjectsAtBoot(): number {
  let resumed = 0;
  for (const p of listAllStudioProjects()) {
    if (!ACTIVE_STATUSES.has(p.status) || ownedThisBoot.has(p.id)) continue;
    const inFlight = p.steps.filter((s) => s.status === 'running');
    recorderFor(p.id).append('recovery', { what: 'Solomon restarted; resuming at the first unfinished step', inFlight: inFlight.map((s) => s.id), waiting: p.steps.filter((s) => s.status === 'waiting').map((s) => s.id) });
    // Proposals do not survive a restart: a waiting install is asked again on the next status question.
    for (const s of p.steps) if (s.status === 'waiting') s.proposalId = null;
    // A restart is a fresh look at the Mac: waits scheduled by the old process are dropped, never inherited.
    for (const s of p.steps) s.notBefore = null;
    // An install that was downloading is asked again rather than trusted half-done.
    for (const s of inFlight) if (s.kind === 'install') { s.status = 'waiting'; s.proposalId = null; }
    p.recoveries += 1;
    p.phase = `resumed after a restart (${p.recoveries})`;
    saveStudioProject(p);
    void driveStudioProject(p.id);
    resumed += 1;
  }
  return resumed;
}

// ── events: the control stream (Sol Ghost's glow, the window's dock) ─────────────────────────────────────

let eventsWired = false;
export function wireStudioProjectEvents(): void {
  if (eventsWired) return;
  eventsWired = true;
  onStudioProjectChange((p, change) => {
    const bus = getControlService<ControlSourceEventBus>(CS_KEYS.events);
    if (!bus) return;
    const active = listStudioProjects(p.tenantId).filter((x) => ACTIVE_STATUSES.has(x.status));
    try {
      bus.publish({
        type: 'studio_project.changed', tenantId: p.tenantId, at: new Date().toISOString(),
        data: { projectId: p.id, title: p.title, status: p.status, phase: p.phase, active: active.length, ...(change.spoken ? { spoken: change.spoken } : {}) },
      });
    } catch { /* the project never depends on a subscriber */ }
  });
}

export function __resetStudioRunnerForTests(): void {
  for (const c of driving.values()) c.abort('test reset');
  driving.clear(); kicked.clear(); wakeTimers.clear(); recorders.clear(); watchedTenants.clear(); ownedThisBoot.clear(); eventsWired = false; deps = LIVE_STUDIO_DEPS;
}

/** TEST ONLY: what a freshly started process knows (nothing owned yet). */
export function __forgetOwnedProjectsForTests(): void { ownedThisBoot.clear(); }

/** For tests and status: is a loop currently driving this project? */
export function isDriving(id: string): boolean { return driving.has(id); }
export type { FoundTool };
