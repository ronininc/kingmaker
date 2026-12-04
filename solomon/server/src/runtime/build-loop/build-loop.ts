// ── BUILD LOOP ──────────────────────────────────────────────────────────────────────────────────
//
// The chunked, resumable build behind "let's create a mafia game". One chunk at a time:
//   INVENT  — the local model writes the section, held to its JSON schema (Ollama structured output)
//   CHECK   — the blueprint validator checks it against every chunk before it; problems are fed back
//             and the chunk is re-invented (bounded attempts)
//   BODY    — the validated section is written into the project (res://data/<file>)
//   MEMORY  — a one-line summary goes to the memory palace (room project:build-<id>, drawer godot)
//             and becomes the next chunk's context — the layup for the next drop
// Then the whole project is run headless in Godot and must show zero script errors.
// Slow is fine on an 8 GB Mac: every model call takes the heavy slot, and the job file on disk is the
// truth, so a restart resumes at the next unfinished chunk.

import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { getDataRoot } from '../../utils/runtime-paths.js';
import { acquireHeavySlot, HEAVY_JOB_RAM_ESTIMATES_MB } from '../heavy-slot-manager.js';
import { describeHeavyRefusal } from '../heavy-job-admission.js';
import { paceChild, runPacedHeavyJob, runningTimeout } from '../paced-heavy-job.js';
import { admitLocalModelLoad } from '../ollama-local-provider.js';
import { awaitVoiceWindowLoadClearance } from '../voice-window-load-gate.js';
import { modelLoadRefusalMessage } from '../ollama-model-load-guard.js';
import { publishTurnEvent } from '../turn-feed.js';
import { rememberInPalace, recallFromPalace } from '../mempalace-solomon-adapter.js';
import { contentProblems } from './content-guard.js';
import { GAME_CHUNKS, type ChunkContext, type ChunkDef, type Spec } from './game-blueprint.js';
import { GODOT_MAIN_GD, GODOT_MAIN_TSCN, godotProjectFile } from './godot-template.js';
import { godotBin } from './godot-window.js';

export type ChunkStatus = 'pending' | 'running' | 'done' | 'failed';

export interface ChunkState {
  id: string;
  title: string;
  status: ChunkStatus;
  attempts: number;
  summary?: string;
  problems?: string[];
  receipt?: string;
}

export interface BuildJob {
  id: string;
  tenantId: string;
  userId: string;
  conversationId: string;
  kind: 'game';
  seed: string;
  spec: Spec;
  title: string;
  status: 'running' | 'done' | 'failed';
  projectDir: string;
  chunks: ChunkState[];
  check?: { ok: boolean; detail: string };
  error?: string;
  createdAt: string;
  updatedAt: string;
}

/** Invents one chunk: prompt + schema → parsed JSON. Injectable for tests. */
export type ChunkInventor = (prompt: string, schema: Record<string, unknown>) => Promise<unknown>;

const MAX_ATTEMPTS = 3;
const buildRoot = () => join(getDataRoot(), 'build-loop');
const jobsDir = () => join(buildRoot(), 'jobs');
const jobFile = (id: string) => join(jobsDir(), `${id}.json`);

function save(job: BuildJob): void {
  mkdirSync(jobsDir(), { recursive: true });
  job.updatedAt = new Date().toISOString();
  writeFileSync(jobFile(job.id), JSON.stringify(job, null, 2));
}

export function loadBuildJob(id: string): BuildJob | null {
  try { return JSON.parse(readFileSync(jobFile(id), 'utf8')) as BuildJob; } catch { return null; }
}

export function listBuildJobs(): BuildJob[] {
  if (!existsSync(jobsDir())) return [];
  return readdirSync(jobsDir()).filter((f) => f.endsWith('.json'))
    .map((f) => loadBuildJob(f.replace(/\.json$/, '')))
    .filter((j): j is BuildJob => Boolean(j))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/** The latest build in this conversation (else the tenant's latest) — what "status" / "play it" mean. */
export function latestBuildJob(tenantId: string, conversationId?: string): BuildJob | null {
  const all = listBuildJobs().filter((j) => j.tenantId === tenantId);
  return all.find((j) => j.conversationId === conversationId) ?? all[0] ?? null;
}

// ── Local model (sovereign: Ollama on this machine) ─────────────────────────────────────────────
const OLLAMA_URL = () => String(process.env.SOLOMON_BUILD_MODEL_URL || process.env.SOLOMON_LOCAL_CODING_MODEL_URL || 'http://localhost:11434').replace(/\/$/, '');
const BUILD_MODEL = () => String(process.env.SOLOMON_BUILD_MODEL || 'qwen3.5:2b');

export const ollamaInventor: ChunkInventor = async (prompt, schema) => {
  // A build is BATCH work: while the operator is talking on the 8 GB floor (or under memory pressure) it waits,
  // bounded, for the conversation to pause instead of evicting the voice model (voice-window-load-gate.ts).
  await awaitVoiceWindowLoadClearance(BUILD_MODEL(), { lane: 'batch', caller: 'build-loop' });
  // Central model-load guard (ollama-model-load-guard.ts): refuse honestly rather than swap the host.
  const admission = await admitLocalModelLoad(BUILD_MODEL(), 'build-loop', { lane: 'batch' });
  if (!admission.allow) throw new Error(modelLoadRefusalMessage(admission));
  const release = await acquireHeavySlot('ollama-model', { owner: 'build-loop' });
  try {
    const res = await fetch(`${OLLAMA_URL()}/api/generate`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: BUILD_MODEL(), prompt, stream: false, think: false, format: schema, options: { temperature: 0.8, num_predict: 1800 } }),
      signal: AbortSignal.timeout(240_000),
    });
    if (!res.ok) throw new Error(`model HTTP ${res.status}`);
    const body = await res.json() as { response?: string };
    return JSON.parse(String(body.response || '{}'));
  } finally {
    release();
  }
};

// ── Godot check ─────────────────────────────────────────────────────────────────────────────────
// (The operator's interactive "play it" window lives in godot-window.ts: it is not a bounded job and holds
// no admission lease, so it is kept out of this file, where every Godot spawn is admitted.)

/** How long the headless content check may run before it is killed. */
const GODOT_CHECK_TIMEOUT_MS = 120_000;

/** Run a child to completion (async — never blocks the event loop the way spawnSync did). */
function runChild(bin: string, args: string[], timeoutMs: number, signal?: AbortSignal | null): Promise<{ out: string; timedOut: boolean; aborted: boolean }> {
  return new Promise((resolveRun) => {
    const child = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    paceChild(child);
    let out = '';
    let timedOut = false;
    let aborted = false;
    const cap = (chunk: Buffer): void => { if (out.length < 2_000_000) out += chunk.toString('utf8'); };
    child.stdout?.on('data', cap);
    child.stderr?.on('data', cap);
    // Running time: inside a paced job, time the pacer held Godot paused does not count toward the limit.
    const timer = runningTimeout(child, timeoutMs, () => { timedOut = true; child.kill('SIGKILL'); });
    let escalate: ReturnType<typeof setTimeout> | null = null;
    // A preempted check gets SIGTERM, then SIGKILL if it has not exited 3s later (never left running).
    const onAbort = (): void => { aborted = true; child.kill('SIGTERM'); escalate = setTimeout(() => child.kill('SIGKILL'), 3_000); };
    if (signal?.aborted) onAbort();
    else signal?.addEventListener('abort', onAbort, { once: true });
    let finished = false;
    const finish = (): void => {
      if (finished) return;
      finished = true;
      timer.clear();
      if (escalate) clearTimeout(escalate);
      signal?.removeEventListener('abort', onAbort);
      resolveRun({ out, timedOut, aborted });
    };
    child.once('error', (error) => { out += `\nERROR: ${error.message}`; finish(); });
    child.once('close', finish);
  });
}

/**
 * Run the whole project headless in Godot and require zero script errors. ASYNC and admitted: the
 * Godot process is a GPU/RAM-class job on an 8 GB box, so it walks through the unified admission door
 * (admitHeavyJob, paced) as a `render` like every other Godot spawn: pressure slows it, a full slot or budget
 * makes it wait. A refusal that remains (CONFIG_HOLD) is an honest failed check with the refusal reason —
 * Godot is never launched outside the budget. The check
 * opts in to the preemption hint: a live voice turn stuck behind it stops it (reported as a failed check,
 * which the operator can retry).
 */
export async function checkGodotProject(projectDir: string): Promise<{ ok: boolean; detail: string }> {
  const bin = godotBin();
  if (!bin) return { ok: false, detail: 'Godot is not installed (set SOLOMON_GODOT_BIN).' };
  const admitted = await runPacedHeavyJob(
    { kind: 'render', estimatedMb: HEAVY_JOB_RAM_ESTIMATES_MB.godotRender, owner: 'build-loop:godot-check', maxHoldMs: GODOT_CHECK_TIMEOUT_MS + 60_000, preemptible: true },
    ({ preemptSignal }) => runChild(bin, ['--headless', '--path', projectDir, '--quit-after', '120'], GODOT_CHECK_TIMEOUT_MS, preemptSignal),
  );
  if (!admitted.ok) return { ok: false, detail: `the Godot check was not started: ${describeHeavyRefusal(admitted.refusal)}` };
  const { out, timedOut, aborted } = admitted.value;
  if (aborted) return { ok: false, detail: 'the Godot check yielded to a live turn (preempted); say "retry the build" to run it again' };
  if (timedOut) return { ok: false, detail: `the Godot check did not finish within ${GODOT_CHECK_TIMEOUT_MS / 1000}s` };
  const errors = out.split('\n').filter((l) => /SCRIPT ERROR|Parse Error|^ERROR:|Failed to load/i.test(l));
  const loaded = /SOLOMON_BUILD_CHECK districts=(\d+) characters=(\d+) missions=(\d+)/.exec(out);
  if (errors.length) return { ok: false, detail: errors.slice(0, 4).join(' | ') };
  if (!loaded) return { ok: false, detail: 'the game did not report its content on startup' };
  return { ok: true, detail: `runs clean in Godot: ${loaded[1]} districts, ${loaded[2]} characters, ${loaded[3]} missions` };
}

// ── The loop ────────────────────────────────────────────────────────────────────────────────────
const running = new Set<string>();

export function startBuildJob(input: { tenantId: string; userId: string; conversationId: string; seed: string; spec: Spec }, inventor: ChunkInventor = ollamaInventor): BuildJob {
  const id = `${Date.now().toString(36)}${randomBytes(3).toString('hex')}`;
  const projectDir = join(buildRoot(), 'projects', id);
  mkdirSync(join(projectDir, 'data'), { recursive: true });
  const job: BuildJob = {
    id, tenantId: input.tenantId, userId: input.userId, conversationId: input.conversationId,
    kind: 'game', seed: input.seed, spec: input.spec, title: 'Untitled game', status: 'running', projectDir,
    chunks: GAME_CHUNKS.map((c) => ({ id: c.id, title: c.title, status: 'pending', attempts: 0 })),
    createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
  };
  // The engine is in place from the start; chunks fill its data.
  writeFileSync(join(projectDir, 'main.gd'), GODOT_MAIN_GD);
  writeFileSync(join(projectDir, 'main.tscn'), GODOT_MAIN_TSCN);
  writeFileSync(join(projectDir, 'project.godot'), godotProjectFile(job.title));
  writeFileSync(join(projectDir, 'solomon-build.json'), JSON.stringify({ id, seed: input.seed, spec: input.spec }, null, 2));
  save(job);
  void runBuildJob(job.id, inventor);
  return job;
}

function readPrior(job: BuildJob): Record<string, unknown> {
  const prior: Record<string, unknown> = {};
  for (const def of GAME_CHUNKS) {
    const state = job.chunks.find((c) => c.id === def.id);
    if (state?.status !== 'done') continue;
    try { prior[def.id] = JSON.parse(readFileSync(join(job.projectDir, 'data', def.file), 'utf8')); } catch { /* re-invented below */ }
  }
  return prior;
}

async function summariesFor(job: BuildJob): Promise<string[]> {
  const local = job.chunks.filter((c) => c.status === 'done' && c.summary).map((c) => String(c.summary));
  try {
    const recalled = await recallFromPalace({ tenantId: job.tenantId, room: `project:build-${job.id}`, drawer: 'godot', query: job.seed || 'game', limit: 20 });
    const texts = recalled.entries.filter((e) => !e.stale).map((e) => e.verbatim).filter(Boolean);
    // The palace is the memory of record; the job file is the fallback when recall is unavailable.
    return texts.length >= local.length ? texts : local;
  } catch {
    return local;
  }
}

function emit(job: BuildJob, phase: 'executing' | 'executed' | 'failed', detail: string): void {
  try { publishTurnEvent(job.conversationId, phase, detail, { engine: 'godot', tenantId: job.tenantId, meta: { buildId: job.id } }); } catch { /* progress is best-effort */ }
}

async function runChunk(job: BuildJob, def: ChunkDef, state: ChunkState, inventor: ChunkInventor): Promise<void> {
  state.status = 'running';
  save(job);
  const ctx: ChunkContext = { spec: job.spec, seed: job.seed, prior: readPrior(job), summaries: await summariesFor(job) };
  let feedback = '';
  while (state.attempts < MAX_ATTEMPTS) {
    state.attempts += 1;
    emit(job, 'executing', `Building ${job.title}: inventing ${def.title.toLowerCase()} (attempt ${state.attempts})`);
    let value: unknown;
    try {
      value = await inventor(`${def.prompt(ctx)}${feedback}`, def.schema);
    } catch (error) {
      state.problems = [`model: ${error instanceof Error ? error.message : String(error)}`];
      save(job);
      continue;
    }
    const problems = [...def.validate(value, ctx), ...contentProblems(value)];
    if (problems.length) {
      state.problems = problems;
      feedback = `\n\nYour previous answer had these problems — fix them all:\n- ${problems.slice(0, 8).join('\n- ')}`;
      save(job);
      continue;
    }
    // BODY: into the project.
    const text = JSON.stringify(value, null, 2);
    writeFileSync(join(job.projectDir, 'data', def.file), text);
    const sha = createHash('sha256').update(text).digest('hex').slice(0, 16);
    state.receipt = `build:${job.id}:${def.id}:${sha}`;
    state.summary = def.summarize(value);
    state.problems = [];
    state.status = 'done';
    if (def.id === 'concept') {
      job.title = String((value as { title?: string }).title || job.title);
      writeFileSync(join(job.projectDir, 'project.godot'), godotProjectFile(job.title));
    }
    // MEMORY: the summary is the next chunk's context.
    try {
      await rememberInPalace({ tenantId: job.tenantId, userId: job.userId, room: `project:build-${job.id}`, drawer: 'godot', verbatim: state.summary, evidenceReceiptIds: [state.receipt] });
    } catch { /* the job file keeps the summary either way */ }
    save(job);
    emit(job, 'executed', `${job.title}: ${state.summary}`);
    return;
  }
  state.status = 'failed';
  save(job);
  throw new Error(`${def.title} could not be built after ${MAX_ATTEMPTS} attempts: ${(state.problems ?? []).slice(0, 3).join('; ')}`);
}

export async function runBuildJob(id: string, inventor: ChunkInventor = ollamaInventor): Promise<BuildJob | null> {
  if (running.has(id)) return loadBuildJob(id);
  const job = loadBuildJob(id);
  if (!job || job.status !== 'running') return job;
  running.add(id);
  try {
    for (const def of GAME_CHUNKS) {
      const state = job.chunks.find((c) => c.id === def.id)!;
      if (state.status === 'done') continue;
      if (state.status === 'failed') state.attempts = 0; // a resumed job gets a fresh try
      await runChunk(job, def, state, inventor);
    }
    emit(job, 'executing', `${job.title}: checking the whole game in Godot`);
    job.check = await checkGodotProject(job.projectDir);
    job.status = job.check.ok ? 'done' : 'failed';
    if (!job.check.ok) job.error = job.check.detail;
    save(job);
    emit(job, job.check.ok ? 'executed' : 'failed', job.check.ok ? `${job.title} is built and ${job.check.detail}. Say "play it".` : `${job.title} failed its Godot check: ${job.check.detail}`);
  } catch (error) {
    job.status = 'failed';
    job.error = error instanceof Error ? error.message : String(error);
    save(job);
    emit(job, 'failed', `${job.title}: ${job.error}`);
  } finally {
    running.delete(id);
  }
  return job;
}

/** Resume builds a restart interrupted (the job file is the truth). */
export function resumeInterruptedBuilds(inventor: ChunkInventor = ollamaInventor): number {
  const pending = listBuildJobs().filter((j) => j.status === 'running' && !running.has(j.id));
  for (const job of pending) void runBuildJob(job.id, inventor);
  return pending.length;
}

export function describeBuild(job: BuildJob): string {
  const done = job.chunks.filter((c) => c.status === 'done').length;
  if (job.status === 'done') return `${job.title} is built: ${job.check?.detail ?? 'done'}. Say "play it" to open it in Godot.`;
  if (job.status === 'failed') return `${job.title} stopped: ${job.error ?? 'a chunk failed'}. Say "retry the build" to try again.`;
  const current = job.chunks.find((c) => c.status === 'running' || c.status === 'pending');
  const last = [...job.chunks].reverse().find((c) => c.status === 'done');
  return `${job.title}: ${done} of ${job.chunks.length} sections built${current ? `, working on ${current.title.toLowerCase()}` : ''}.${last?.summary ? ` Latest: ${last.summary}` : ''}`;
}
