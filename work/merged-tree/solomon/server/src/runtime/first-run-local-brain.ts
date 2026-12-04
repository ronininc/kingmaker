// FIRST-RUN LOCAL BRAIN — what the "Install Solomon" step checks before it advances (fresh-install item e).
//
// "Install And Continue" used to only advance the phase: an operator with no Ollama, or an Ollama without the chat
// model, walked into a Solomon that could not answer. This module is the server-side truth for that step:
//   • readLocalBrainStatus() reuses the sovereign Ollama readiness (getSovereignOllamaReadiness → /api/tags) and says
//     READY / OLLAMA_NOT_RUNNING / CHAT_MODEL_MISSING, with the device-tier models that are missing;
//   • startFirstRunModelPull() is the one-click fix for a missing model — an OWNER-ONLY action (the route sits behind
//     the ROOT session gate and audits start + end) that pulls ONLY an allow-listed device-tier model through the same
//     governed streaming pull the agent planner uses (pullAllowListedOllamaModel). One pull at a time; progress is
//     delivered by the local-brain snapshot stream.
//   • Starting Ollama: the server has no helper that starts it (desktop:run and the desktop shell do, at launch), so
//     the status carries plain per-platform instructions + a "check again", never a fake button.

import { getSovereignOllamaReadiness } from './sovereign-ollama-orchestrator.js';
import { pullAllowListedOllamaModel, type PullProgress } from './control-surface/agent/planner-model.js';
import { observeStatus } from './observed-status-source.js';
import { watchOllamaHost, type OllamaHostWatch, type OllamaObservation } from './ollama-host-watch.js';

/**
 * The 8 GB floor tier every device installs — scripts/lib/solomon-ram-tiers.mjs modelsForRam()'s base set (setup pulls
 * these on every RAM tier; bigger tiers only ADD models). The first-run pull allow-list is exactly this set.
 */
export const FIRST_RUN_TIER_MODELS: readonly string[] = Object.freeze(['qwen3:0.6b', 'qwen3:1.7b', 'qwen2.5-coder:1.5b']);
/** The chat model the local brain needs to answer: desktop:run's hard preflight model and the 8 GB pin. */
export const FIRST_RUN_CHAT_MODEL = 'qwen3:0.6b';

export type LocalBrainState = 'READY' | 'OLLAMA_NOT_RUNNING' | 'CHAT_MODEL_MISSING';

export interface FirstRunPullJob {
  model: string;
  phase: 'running' | 'done' | 'failed';
  status: string;
  completed: number | null;
  total: number | null;
  percent: number | null;
  error: string | null;
  startedAt: string;
  finishedAt: string | null;
}

export interface LocalBrainStatus {
  state: LocalBrainState;
  ready: boolean;
  endpoint: string;
  chatModel: string;
  installedModels: string[];
  /** Device-tier models not installed yet (the chat model first when it is missing). */
  missingModels: string[];
  /** What POST /api/onboarding/local-brain/pull accepts. */
  pullable: string[];
  /** The server cannot start Ollama itself; these are the honest steps for this platform. */
  startOllama: { serverCanStart: false; instructions: string[] };
  detail: string;
  pull: FirstRunPullJob | null;
  observation?: OllamaObservation;
}

const NO_MODELS_ERROR = /reachable, but no local models are installed/i;

function isInstalled(installed: readonly string[], model: string): boolean {
  const want = model.toLowerCase();
  return installed.some((m) => {
    const have = m.toLowerCase();
    return have === want || have === `${want}:latest` || (!want.includes(':') && have.startsWith(`${want}:`));
  });
}

export function startOllamaInstructions(platform: NodeJS.Platform | string): string[] {
  if (platform === 'darwin') {
    return [
      'Open the Ollama app (Applications → Ollama), or in Terminal run: brew services start ollama',
      'Not installed yet? In Terminal: brew install ollama && brew services start ollama   (or download it from https://ollama.com/download)',
    ];
  }
  if (platform === 'win32') {
    return [
      'Start Ollama from the Start menu (it runs in the tray).',
      'Not installed yet? In PowerShell: winget install Ollama.Ollama   (or https://ollama.com/download)',
    ];
  }
  return [
    'In a terminal run: ollama serve   (or: systemctl start ollama)',
    'Not installed yet? curl -fsSL https://ollama.com/install.sh | sh   (asks for your sudo password)',
  ];
}

/** Pure: the local-brain verdict from what the sovereign readiness saw. */
export function evaluateLocalBrain(input: {
  reachable: boolean;
  models: string[];
  endpoint: string;
  platform: NodeJS.Platform | string;
  error?: string | null;
  pull?: FirstRunPullJob | null;
}): LocalBrainStatus {
  const installedModels = [...input.models];
  const missingModels = input.reachable ? FIRST_RUN_TIER_MODELS.filter((m) => !isInstalled(installedModels, m)) : [...FIRST_RUN_TIER_MODELS];
  const chatInstalled = input.reachable && isInstalled(installedModels, FIRST_RUN_CHAT_MODEL);
  const state: LocalBrainState = !input.reachable ? 'OLLAMA_NOT_RUNNING' : chatInstalled ? 'READY' : 'CHAT_MODEL_MISSING';
  const detail = state === 'READY'
    ? `The local brain is ready: Ollama answers at ${input.endpoint} and ${FIRST_RUN_CHAT_MODEL} is installed.${missingModels.length ? ` Optional for this device: ${missingModels.join(', ')}.` : ''}`
    : state === 'OLLAMA_NOT_RUNNING'
      ? `Ollama is not answering at ${input.endpoint}${input.error ? ` (${input.error})` : ''}. Solomon cannot answer until the local brain runs.`
      : `Ollama answers at ${input.endpoint}, but the chat model ${FIRST_RUN_CHAT_MODEL} is not installed. Solomon cannot answer until it is.`;
  return {
    state,
    ready: state === 'READY',
    endpoint: input.endpoint,
    chatModel: FIRST_RUN_CHAT_MODEL,
    installedModels,
    missingModels,
    pullable: firstRunPullableModels(),
    startOllama: { serverCanStart: false, instructions: startOllamaInstructions(input.platform) },
    detail,
    pull: input.pull ?? null,
  };
}

type Readiness = { states: string[]; endpoint: string; models: string[]; error?: string };
type ReadDeps = { readiness?: () => Promise<Readiness>; platform?: NodeJS.Platform | string;
  hostWatch?: typeof watchOllamaHost };
const changes = new Set<() => void>();
let readinessRevision = 0;
let checked: { value: LocalBrainStatus; revision: number } | null = null;
let checking: Promise<LocalBrainStatus> | null = null;
let checkingCancelled: (() => boolean) | undefined;
let hostWatch: OllamaHostWatch | null = null;
class AbandonedReadiness extends Error {}
function publishChange(): void {
  for (const changed of [...changes]) { try { changed(); } catch { /* observation cannot break a pull */ } }
}

function checkLocalBrainStatus(deps: ReadDeps, cancelled?: () => boolean): Promise<LocalBrainStatus> {
  if (checking) {
    // A replacement viewer waits for old I/O to finish, then checks for itself.
    if (checkingCancelled?.()) return checking.catch(() => undefined).then(() => checkLocalBrainStatus(deps, cancelled));
    return checking;
  }
  checkingCancelled = cancelled;
  checking = (async () => {
    for (;;) {
      if (cancelled?.()) throw new AbandonedReadiness('local_brain_observer_closed');
      const revision = readinessRevision;
      const r = await (deps.readiness ?? getSovereignOllamaReadiness)();
      if (cancelled?.()) throw new AbandonedReadiness('local_brain_observer_closed');
      // Completion, manifest replacement or listener exit during I/O invalidates old facts.
      if (revision !== readinessRevision) continue;
      const reachable = r.states.includes('OLLAMA_READY') || NO_MODELS_ERROR.test(String(r.error ?? ''));
      const value = evaluateLocalBrain({ reachable, models: r.models, endpoint: r.endpoint, platform: deps.platform ?? process.platform, error: reachable ? null : r.error ?? null, pull: currentFirstRunPull() });
      checked = { value, revision };
      publishChange();
      // A manual GET must retain the same observation limits shown by the stream.
      return { ...value, ...(hostWatch ? { observation: hostWatch.snapshot() } : {}) };
    }
  })().finally(() => { checking = null; checkingCancelled = undefined; });
  return checking;
}

export function readLocalBrainStatus(deps: ReadDeps = {}): Promise<LocalBrainStatus> {
  return checkLocalBrainStatus(deps).catch(error => {
    // An explicit reader still needs facts if a source it shared disconnects.
    if (error instanceof AbandonedReadiness) return readLocalBrainStatus(deps);
    throw error;
  });
}

/** A new connection/user check must not inherit facts probed before that request. */
export async function refreshLocalBrainStatus(deps: ReadDeps = {}): Promise<LocalBrainStatus> {
  hostWatch?.recheck();
  const previous = checking;
  if (previous) { try { await previous; } catch { /* this request performs its own check */ } }
  return readLocalBrainStatus(deps);
}

function createLocalBrainSource(deps: ReadDeps) {
  let initial = true, closed = false;
  return observeStatus({
    async build(): Promise<LocalBrainStatus> {
      if (initial || !checked || checked.revision !== readinessRevision) {
        initial = false;
        await checkLocalBrainStatus(deps, () => closed);
      }
      // Progress projects the last completed check; it never probes Ollama.
      return { ...checked!.value, pull: currentFirstRunPull(), ...(hostWatch ? { observation: hostWatch.snapshot() } : {}) };
    },
    subscribe(changed) {
      changes.add(changed);
      // Injected readiness has no host to inspect unless the fixture explicitly supplies one.
      if (deps.hostWatch || !deps.readiness) {
        hostWatch = (deps.hostWatch ?? watchOllamaHost)(() => { readinessRevision++; publishChange(); }, publishChange);
      }
      return () => { closed = true; changes.delete(changed); hostWatch?.close(); hostWatch = null; };
    },
    signature: JSON.stringify,
    deadline: () => null,
  });
}
let shared: { source: ReturnType<typeof createLocalBrainSource>; readers: number } | null = null;
/** Host facts, shared while observed. Opening after the final release always checks afresh. */
export function acquireLocalBrainSource(deps: ReadDeps = {}) {
  const entry = shared ?? (shared = { source: createLocalBrainSource(deps), readers: 0 });
  entry.readers++;
  let released = false;
  return { source: entry.source, release() {
    if (released) return;
    released = true;
    if (--entry.readers === 0) { entry.source.close(); if (shared === entry) shared = null; }
  } };
}

export function firstRunPullableModels(): string[] {
  return [...FIRST_RUN_TIER_MODELS];
}

let job: FirstRunPullJob | null = null;

export function currentFirstRunPull(): FirstRunPullJob | null {
  return job ? { ...job } : null;
}

/** Tests only: forget the last pull. */
export function resetFirstRunPullForTests(): void {
  job = null;
  checked = null;
  readinessRevision++;
  publishChange();
}

type PullFn = typeof pullAllowListedOllamaModel;

/**
 * Start pulling ONE allow-listed device-tier model in the background. Refuses anything off the list and a second pull
 * while one runs. `onEnd` gets the final job (the route audits it). Returns the job as started.
 */
export function startFirstRunModelPull(
  modelInput: unknown,
  deps: { pull?: PullFn; onStart?: (job: FirstRunPullJob) => void; onEnd?: (job: FirstRunPullJob) => void; now?: () => Date } = {},
): { ok: true; job: FirstRunPullJob; done: Promise<FirstRunPullJob> } | { ok: false; error: 'model_not_allowed' | 'pull_in_progress'; allowed: string[]; job: FirstRunPullJob | null } {
  const model = String(modelInput ?? FIRST_RUN_CHAT_MODEL).trim();
  const allowed = firstRunPullableModels();
  if (!allowed.includes(model)) return { ok: false, error: 'model_not_allowed', allowed, job: currentFirstRunPull() };
  if (job && job.phase === 'running') return { ok: false, error: 'pull_in_progress', allowed, job: currentFirstRunPull() };
  const now = deps.now ?? (() => new Date());
  const mine: FirstRunPullJob = { model, phase: 'running', status: 'starting', completed: null, total: null, percent: null, error: null, startedAt: now().toISOString(), finishedAt: null };
  // A required start audit must succeed before publishing or contacting Ollama.
  deps.onStart?.({ ...mine });
  job = mine;
  publishChange();
  const onProgress = (p: PullProgress) => {
    mine.status = p.status;
    if (typeof p.total === 'number') mine.total = p.total;
    if (typeof p.completed === 'number') mine.completed = p.completed;
    if (mine.total && mine.completed !== null) mine.percent = Math.max(0, Math.min(100, Math.round((mine.completed / mine.total) * 100)));
    if (p.error) mine.error = p.error;
    publishChange();
  };
  const done = (async () => {
    let result: Awaited<ReturnType<PullFn>>;
    try {
      result = await (deps.pull ?? pullAllowListedOllamaModel)(model, onProgress);
    } catch (error) {
      result = { ok: false, last: null, error: error instanceof Error ? error.message : String(error) };
    }
    mine.phase = result.ok ? 'done' : 'failed';
    if (result.ok) { mine.percent = 100; mine.status = 'success'; mine.error = null; } else mine.error = result.error ?? mine.error ?? 'pull failed';
    mine.finishedAt = now().toISOString();
    try { deps.onEnd?.({ ...mine }); } catch { /* the audit hook never breaks the pull */ }
    readinessRevision++;
    publishChange();
    return { ...mine };
  })();
  return { ok: true, job: { ...mine }, done };
}
