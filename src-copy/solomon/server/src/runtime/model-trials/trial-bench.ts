// MODEL TRIALS — measure one model on THIS device, one model at a time.
//
// What is measured (each from a real call, never estimated):
//   load time          Ollama's load_duration for the first load, after every other model was unloaded
//   time to first token, tokens/s     a fixed short prompt, warm, streamed
//   answers at all     a non-empty reply (gemma-3n e2b/e4b streamed 0 tokens here — exactly what this catches)
//   think:false        every call sends think:false; any thinking text or <think> tag in the reply = not honored
//   JSON schema        the planner set, through Ollama structured output with the planner's real schema
//   quality            the role's task set (trial-tasks.ts), each checked deterministically
//   RAM peak           the Ollama runner's resident memory (ps) and Ollama's own resident size (/api/ps), sampled
//   swap               vm.swapusage growth and pageouts over the trial window → a thrash flag
//
// One heavy model at a time (8 GB doctrine): before the model loads, every resident model is unloaded, and each
// phase runs holding the shared heavy slot, so nothing else can load beside it. The slot is taken per phase, not
// for the whole trial, so a live voice turn waits for one task (≤ ~90 s), not for the whole bench. Afterwards the
// trial model is unloaded and the pinned reflex model re-warmed.

import { execFile } from 'node:child_process';
import { acquireHeavySlot } from '../heavy-slot-manager.js';
import { preloadClassifierModel, releaseOllamaResidency } from '../ollama-local-provider.js';
import { readHostMemory } from '../ollama-model-load-guard.js';
import type { ModelTrialRole } from './model-licence-policy.js';
import { tasksForRole, type CheckDeps, type TaskSource, type TrialTask } from './trial-tasks.js';

export interface ChatOutcome {
  ok: boolean;
  content: string;
  thinking: string;
  ttftMs: number | null;
  wallMs: number;
  evalCount: number;
  evalDurationNs: number;
  promptEvalCount: number;
  promptEvalDurationNs: number;
  loadDurationNs: number;
  /** Ollama's done_reason: 'length' means the reply was cut off at the token cap. */
  doneReason: string | null;
  thinkParamRejected: boolean;
  error?: string;
}

export interface BenchDeps {
  endpoint: string;
  fetchImpl?: typeof fetch;
  /** Hold the heavy slot around a phase (real: acquireHeavySlot). */
  withSlot?: <T>(owner: string, fn: () => Promise<T>) => Promise<T>;
  /** Unload every resident model (real: releaseOllamaResidency). */
  unloadAll?: () => Promise<{ verified: boolean; released: string[] }>;
  /** Re-warm the pinned reflex model after the trial (real: preloadClassifierModel). */
  restoreReflex?: () => Promise<unknown>;
  sampleMemory?: () => Promise<MemorySample>;
  readSwap?: () => Promise<SwapReading | null>;
  checkDeps?: CheckDeps;
  tasks?: TrialTask[];
  now?: () => number;
  onPhase?: (phase: string) => void;
  signal?: AbortSignal;
}

export interface MemorySample { runnerRssBytes: number | null; hostAvailableBytes: number | null }
/** swapouts: vm_stat's cumulative compressor swap-outs (pages) — the real swap activity; pageouts are file pages.
 *  pressureLevel: the kernel's memory-pressure level when read. */
export interface SwapReading { swapUsedBytes: number; pageouts: number; swapouts?: number; pageSize: number; pressureLevel?: 'normal' | 'warning' | 'critical' | 'unknown'; at?: number }

export interface TaskResult {
  id: string; title: string; source: TaskSource; score: number; scored: boolean; detail: string; ms: number; tokens: number;
  /** The reply hit the task's token cap (an unfinished answer, not necessarily a wrong one). */
  cutOff?: boolean;
  /** The start of the model's reply, kept for review (a local open-weight model's output). */
  answerExcerpt?: string;
}

export interface TrialMeasurements {
  model: string;
  role: ModelTrialRole;
  loadMs: number | null;
  loadWallMs: number | null;
  ttftMs: number | null;
  tokensPerSec: number | null;
  promptTokensPerSec: number | null;
  answered: boolean;
  thinkFalseHonored: boolean;
  thinkParamSupported: boolean;
  jsonValidRate: number | null;
  plannerScore: number | null;
  qualityScore: number | null;
  tasks: TaskResult[];
  ramPeakBytes: number | null;
  ollamaResidentBytes: number | null;
  hostAvailableMinBytes: number | null;
  /** Informational: "swap used" moves with the whole Mac, so it never decides a verdict on its own. */
  swapGrowthBytes: number | null;
  pageoutBytes: number | null;
  /** Swap-outs during the trial window ABOVE the Mac's own rate measured just before the load. */
  swapoutExcessBytes: number | null;
  /** The memory-pressure level before the model loaded. */
  ambientPressure: 'normal' | 'warning' | 'critical' | 'unknown';
  swapThrash: boolean;
  wallMs: number;
  errors: string[];
}

export const TRIAL_FLOORS = Object.freeze({
  /** Below this a reply is too slow to be useful on this device. */
  minTokensPerSec: Number(process.env.SOLOMON_MODEL_TRIAL_MIN_TPS) || 4,
  /** Warm time to first token above this is not interactive. */
  maxTtftMs: 20_000,
  /** Pageouts over the trial window above this mean the model pushed the box into swap. */
  /** Swap-outs above the ambient rate over the trial window beyond this mean the model pushed the box into swap. */
  maxSwapoutExcessBytes: 256 * 1024 ** 2,
  /** How long the ambient swap-out rate is sampled before the load. */
  ambientSampleMs: 5_000,
  /** A role model that solves less than this share of its tasks is a dud for that role. */
  minQuality: 0.25,
});

// ── Ollama chat (streamed, think:false) ────────────────────────────────────────────────────────────────

export async function ollamaChat(model: string, input: { system?: string; prompt: string; format?: Record<string, unknown>; maxTokens: number; timeoutMs?: number; signal?: AbortSignal }, deps: Pick<BenchDeps, 'endpoint' | 'fetchImpl' | 'now'>): Promise<ChatOutcome> {
  const f = deps.fetchImpl ?? fetch;
  const now = deps.now ?? Date.now;
  const messages = [...(input.system ? [{ role: 'system', content: input.system }] : []), { role: 'user', content: input.prompt }];
  const run = async (withThink: boolean): Promise<ChatOutcome> => {
    const started = now();
    const out: ChatOutcome = { ok: false, content: '', thinking: '', ttftMs: null, wallMs: 0, evalCount: 0, evalDurationNs: 0, promptEvalCount: 0, promptEvalDurationNs: 0, loadDurationNs: 0, doneReason: null, thinkParamRejected: false };
    const timeout = AbortSignal.timeout(input.timeoutMs ?? 120_000);
    const signal = input.signal ? AbortSignal.any([input.signal, timeout]) : timeout;
    try {
      const res = await f(`${deps.endpoint.replace(/\/+$/, '')}/api/chat`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          model, messages, stream: true, keep_alive: '5m',
          ...(withThink ? { think: false } : {}),
          ...(input.format ? { format: input.format } : {}),
          options: { temperature: 0, seed: 7, num_predict: input.maxTokens, num_ctx: 4096 },
        }),
        signal,
      });
      if (!res.ok || !res.body) {
        const text = await res.text().catch(() => '');
        out.error = `HTTP ${res.status}: ${text.slice(0, 200)}`;
        if (withThink && /think/i.test(text)) out.thinkParamRejected = true;
        out.wallMs = now() - started;
        return out;
      }
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let nl: number;
        while ((nl = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, nl).trim();
          buffer = buffer.slice(nl + 1);
          if (!line) continue;
          let chunk: Record<string, unknown>;
          try { chunk = JSON.parse(line) as Record<string, unknown>; } catch { continue; }
          if (typeof chunk.error === 'string') { out.error = chunk.error; if (withThink && /think/i.test(chunk.error)) out.thinkParamRejected = true; continue; }
          const msg = (chunk.message ?? {}) as { content?: string; thinking?: string };
          if ((msg.content || msg.thinking) && out.ttftMs === null) out.ttftMs = now() - started;
          out.content += msg.content ?? '';
          out.thinking += msg.thinking ?? '';
          if (chunk.done === true) {
            out.evalCount = Number(chunk.eval_count ?? 0) || 0;
            out.evalDurationNs = Number(chunk.eval_duration ?? 0) || 0;
            out.promptEvalCount = Number(chunk.prompt_eval_count ?? 0) || 0;
            out.promptEvalDurationNs = Number(chunk.prompt_eval_duration ?? 0) || 0;
            out.loadDurationNs = Number(chunk.load_duration ?? 0) || 0;
            out.doneReason = typeof chunk.done_reason === 'string' ? chunk.done_reason : null;
          }
        }
      }
      out.ok = !out.error;
    } catch (error) {
      out.error = error instanceof Error ? (/abort|timeout/i.test(error.name + error.message) ? `no complete answer within ${Math.round((input.timeoutMs ?? 120_000) / 1000)} s` : error.message) : String(error);
    }
    out.wallMs = now() - started;
    return out;
  };
  const first = await run(true);
  // A model without a thinking mode may refuse the think field outright; then nothing needs suppressing.
  if (first.thinkParamRejected) { const second = await run(false); second.thinkParamRejected = true; return second; }
  return first;
}

/** Load the model (alone) and report Ollama's load_duration. */
async function loadModel(model: string, deps: BenchDeps): Promise<{ ok: boolean; loadMs: number | null; wallMs: number; error?: string }> {
  const f = deps.fetchImpl ?? fetch;
  const now = deps.now ?? Date.now;
  const started = now();
  try {
    const res = await f(`${deps.endpoint.replace(/\/+$/, '')}/api/generate`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model, prompt: '', stream: false, keep_alive: '5m', options: { num_ctx: 4096 } }),
      signal: AbortSignal.timeout(180_000),
    });
    const body = (await res.json().catch(() => ({}))) as { load_duration?: number; error?: string };
    if (!res.ok || body.error) return { ok: false, loadMs: null, wallMs: now() - started, error: body.error ?? `HTTP ${res.status}` };
    const wallMs = now() - started;
    return { ok: true, loadMs: typeof body.load_duration === 'number' && body.load_duration > 0 ? Math.round(body.load_duration / 1e6) : wallMs, wallMs };
  } catch (error) {
    return { ok: false, loadMs: null, wallMs: now() - started, error: error instanceof Error ? error.message : String(error) };
  }
}

async function unloadModel(model: string, deps: BenchDeps): Promise<void> {
  const f = deps.fetchImpl ?? fetch;
  try {
    await f(`${deps.endpoint.replace(/\/+$/, '')}/api/generate`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model, prompt: '', stream: false, keep_alive: 0 }), signal: AbortSignal.timeout(15_000) });
  } catch { /* best effort; Ollama's own keep_alive also expires it */ }
}

async function ollamaResidentBytes(model: string, deps: BenchDeps): Promise<number | null> {
  const f = deps.fetchImpl ?? fetch;
  try {
    const ps = (await (await f(`${deps.endpoint.replace(/\/+$/, '')}/api/ps`, { signal: AbortSignal.timeout(3_000) })).json()) as { models?: Array<{ name?: string; size?: number }> };
    const row = (ps.models ?? []).find((m) => m.name === model);
    return typeof row?.size === 'number' ? row.size : null;
  } catch { return null; }
}

// ── host readings ──────────────────────────────────────────────────────────────────────────────────────

function run(cmd: string, args: string[]): Promise<string> {
  return new Promise((resolve) => execFile(cmd, args, { timeout: 3_000, maxBuffer: 4 * 1024 * 1024, encoding: 'utf8' }, (_e, stdout) => resolve(String(stdout ?? ''))));
}

/** Resident memory of Ollama's model runner processes (the weights + KV cache live there) and host free memory. */
export async function sampleHostMemory(): Promise<MemorySample> {
  const [ps, mem] = await Promise.all([run('/bin/ps', ['-axo', 'rss=,command=']), readHostMemory().catch(() => null)]);
  let rssKb = 0;
  let any = false;
  for (const line of ps.split('\n')) {
    const m = /^\s*(\d+)\s+(.*)$/.exec(line);
    if (!m) continue;
    if (/\bollama\b.*\brunner\b|\bllama-server\b/.test(m[2]!)) { rssKb += Number(m[1]); any = true; }
  }
  return { runnerRssBytes: any ? rssKb * 1024 : null, hostAvailableBytes: mem?.availableBytes ?? null };
}

export function parseSwapUsage(sysctl: string): number | null {
  const m = /used\s*=\s*([\d.]+)([MG])/i.exec(sysctl);
  if (!m) return null;
  return Number(m[1]) * (m[2]!.toUpperCase() === 'G' ? 1024 ** 3 : 1024 ** 2);
}

export function parsePageouts(vmStat: string): { pageouts: number; swapouts: number | null; pageSize: number } | null {
  const size = /page size of (\d+) bytes/.exec(vmStat);
  const outs = /Pageouts:\s+(\d+)/.exec(vmStat);
  const swaps = /Swapouts:\s+(\d+)/.exec(vmStat);
  return outs ? { pageouts: Number(outs[1]), swapouts: swaps ? Number(swaps[1]) : null, pageSize: size ? Number(size[1]) : 16384 } : null;
}

export async function readSwap(): Promise<SwapReading | null> {
  if (process.platform !== 'darwin') return null;
  const [sw, vm, level] = await Promise.all([run('/usr/sbin/sysctl', ['-n', 'vm.swapusage']), run('/usr/bin/vm_stat', []), run('/usr/sbin/sysctl', ['-n', 'kern.memorystatus_vm_pressure_level'])]);
  const used = parseSwapUsage(sw);
  const po = parsePageouts(vm);
  const flag = level.trim();
  const pressureLevel = flag === '1' ? 'normal' : flag === '2' ? 'warning' : flag === '4' ? 'critical' : 'unknown';
  return used === null || !po ? null : { swapUsedBytes: used, pageouts: po.pageouts, swapouts: po.swapouts ?? undefined, pageSize: po.pageSize, pressureLevel, at: Date.now() };
}

// ── the bench ──────────────────────────────────────────────────────────────────────────────────────────

const THINK_TAG = /<think>|<\/think>/i;

/** Measure one installed model for one role on this device. Never throws; failures are in `errors`. */
export async function benchModel(model: string, role: ModelTrialRole, deps: BenchDeps): Promise<TrialMeasurements> {
  const now = deps.now ?? Date.now;
  const started = now();
  const withSlot = deps.withSlot ?? (async <T>(owner: string, fn: () => Promise<T>) => {
    const release = await acquireHeavySlot('ollama-model', { owner, lane: 'background' });
    try { return await fn(); } finally { release({ residencyConfirmed: false }); }
  });
  const sample = deps.sampleMemory ?? sampleHostMemory;
  const swapReader = deps.readSwap ?? readSwap;
  const m: TrialMeasurements = {
    model, role, loadMs: null, loadWallMs: null, ttftMs: null, tokensPerSec: null, promptTokensPerSec: null, answered: false,
    thinkFalseHonored: true, thinkParamSupported: true, jsonValidRate: null, plannerScore: null, qualityScore: null, tasks: [],
    ramPeakBytes: null, ollamaResidentBytes: null, hostAvailableMinBytes: null, swapGrowthBytes: null, pageoutBytes: null, swapoutExcessBytes: null, ambientPressure: 'unknown', swapThrash: false,
    wallMs: 0, errors: [],
  };

  // Memory sampler: only while this trial holds the slot, so a live turn's model is never measured as ours.
  let sampling = false;
  const sampler = setInterval(() => {
    if (!sampling) return;
    void sample().then((s) => {
      if (s.runnerRssBytes !== null) m.ramPeakBytes = Math.max(m.ramPeakBytes ?? 0, s.runnerRssBytes);
      if (s.hostAvailableBytes !== null) m.hostAvailableMinBytes = Math.min(m.hostAvailableMinBytes ?? Number.POSITIVE_INFINITY, s.hostAvailableBytes);
    }).catch(() => undefined);
  }, 500);
  const phase = async <T>(name: string, fn: () => Promise<T>): Promise<T> => {
    deps.onPhase?.(name);
    return withSlot(`model-trial:${model}:${name}`, async () => {
      sampling = true;
      try { return await fn(); } finally { sampling = false; }
    });
  };
  const noteThinking = (c: ChatOutcome) => {
    if (c.thinkParamRejected) m.thinkParamSupported = false;
    if (c.thinking.trim() || THINK_TAG.test(c.content)) m.thinkFalseHonored = false;
  };

  // The Mac's own swap-out rate just before the load: a trial is only charged for swapping above it.
  const ambientStart = await swapReader().catch(() => null);
  if (ambientStart?.swapouts !== undefined && TRIAL_FLOORS.ambientSampleMs > 0 && !deps.readSwap) await new Promise((r) => setTimeout(r, TRIAL_FLOORS.ambientSampleMs));
  const swapBefore = (ambientStart?.swapouts !== undefined ? await swapReader().catch(() => null) : null) ?? ambientStart;
  m.ambientPressure = swapBefore?.pressureLevel ?? 'unknown';
  const ambientRate = ambientStart?.swapouts !== undefined && swapBefore?.swapouts !== undefined && swapBefore !== ambientStart
    ? Math.max(0, swapBefore.swapouts - ambientStart.swapouts) / Math.max(1, (swapBefore.at ?? 0) - (ambientStart.at ?? 0))
    : 0; // pages per ms
  try {
    // 1. Load it alone.
    const loaded = await phase('load', async () => {
      const unload = deps.unloadAll ?? (() => releaseOllamaResidency(8_000));
      const freed = await unload();
      if (!freed.verified) m.errors.push('could not confirm every other model was unloaded before the load');
      const r = await loadModel(model, deps);
      m.ollamaResidentBytes = await ollamaResidentBytes(model, deps);
      if (!r.ok) return { r, probe: null };
      // 2. Speed, and does it answer at all — in the SAME slot hold as the load, so nothing can evict the model in
      //    between (found live: a reload between phases read as a 5.8 s "warm" first token). If Ollama still reports
      //    a load inside the probe, probe once more, warm.
      const ask = () => ollamaChat(model, { prompt: 'In two sentences, what does a hash function do?', maxTokens: 96, timeoutMs: 60_000, signal: deps.signal }, deps);
      let p = await ask();
      if (p.loadDurationNs > 500e6) p = await ask();
      return { r, probe: p };
    });
    m.loadMs = loaded.r.loadMs;
    m.loadWallMs = loaded.r.wallMs;
    if (!loaded.r.ok || !loaded.probe) { m.errors.push(`load failed: ${loaded.r.error ?? 'unknown'}`); return finish(); }
    const probe = loaded.probe;
    noteThinking(probe);
    m.answered = probe.content.trim().length > 0;
    m.ttftMs = probe.ttftMs;
    if (probe.evalCount > 0 && probe.evalDurationNs > 0) m.tokensPerSec = round1(probe.evalCount / (probe.evalDurationNs / 1e9));
    if (probe.promptEvalCount > 0 && probe.promptEvalDurationNs > 0) m.promptTokensPerSec = round1(probe.promptEvalCount / (probe.promptEvalDurationNs / 1e9));
    if (!probe.ok) m.errors.push(`speed probe: ${probe.error ?? 'failed'}`);
    if (!m.answered) { m.errors.push('it streamed no answer to a two-sentence question'); return finish(); }

    // 3. The task set: the role's own items, then the planner JSON items.
    for (const task of deps.tasks ?? tasksForRole(role)) {
      if (deps.signal?.aborted) { m.errors.push('stopped before every task ran'); break; }
      const t0 = now();
      const reply = await phase(task.id, () => ollamaChat(model, { system: task.system, prompt: task.prompt, format: task.format, maxTokens: task.maxTokens, timeoutMs: 120_000, signal: deps.signal }, deps));
      noteThinking(reply);
      const checked = reply.ok || reply.content
        ? await task.check(reply.content, deps.checkDeps ?? {}).catch((e) => ({ score: 0, scored: true, detail: `checker error: ${e instanceof Error ? e.message : String(e)}` }))
        : { score: 0, scored: true, detail: `no answer: ${reply.error ?? 'empty'}` };
      const cutOff = reply.doneReason === 'length';
      m.tasks.push({
        id: task.id, title: task.title, source: task.source, score: round2(checked.score), scored: checked.scored,
        detail: `${cutOff ? `cut off at the ${task.maxTokens}-token cap; ` : ''}${checked.detail}`.slice(0, 300),
        ms: now() - t0, tokens: reply.evalCount, cutOff, answerExcerpt: reply.content.slice(0, 600),
      });
    }
    const planner = m.tasks.filter((t) => t.id.startsWith('planner.'));
    if (planner.length) {
      m.plannerScore = round2(avg(planner.map((t) => t.score)));
      m.jsonValidRate = round2(planner.filter((t) => t.score > 0).length / planner.length);
    }
    const own = m.tasks.filter((t) => !t.id.startsWith('planner.') && t.scored);
    m.qualityScore = own.length ? round2(avg(own.map((t) => t.score))) : null;
    return finish();
  } finally {
    clearInterval(sampler);
  }

  async function finish(): Promise<TrialMeasurements> {
    await unloadModel(model, deps);
    const after = await swapReader().catch(() => null);
    if (swapBefore && after) {
      m.swapGrowthBytes = Math.max(0, after.swapUsedBytes - swapBefore.swapUsedBytes);
      m.pageoutBytes = Math.max(0, after.pageouts - swapBefore.pageouts) * after.pageSize;
      if (after.swapouts !== undefined && swapBefore.swapouts !== undefined) {
        const windowMs = Math.max(1, (after.at ?? now()) - (swapBefore.at ?? started));
        const excessPages = Math.max(0, after.swapouts - swapBefore.swapouts - ambientRate * windowMs);
        m.swapoutExcessBytes = Math.round(excessPages * after.pageSize);
        m.swapThrash = m.swapoutExcessBytes > TRIAL_FLOORS.maxSwapoutExcessBytes;
      }
    }
    if (m.hostAvailableMinBytes === Number.POSITIVE_INFINITY) m.hostAvailableMinBytes = null;
    m.ramPeakBytes = Math.max(m.ramPeakBytes ?? 0, m.ollamaResidentBytes ?? 0) || null;
    m.wallMs = now() - started;
    await (deps.restoreReflex ?? preloadClassifierModel)().catch(() => undefined);
    return m;
  }
}

const avg = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
const round1 = (n: number) => Math.round(n * 10) / 10;
const round2 = (n: number) => Math.round(n * 100) / 100;

// ── the verdict ────────────────────────────────────────────────────────────────────────────────────────

/** INCONCLUSIVE: the Mac was already under memory pressure, so swapping can't be pinned on the model — tried again later. */
export type TrialVerdict = 'ADOPTABLE' | 'WORKS' | 'DUD' | 'INCONCLUSIVE';

export interface VerdictResult { verdict: TrialVerdict; reasons: string[] }

/**
 * Pure. DUD = does not do the job usefully on this device (no answer, too slow, thrashes, fails the role).
 * ADOPTABLE = clearly better than the model doing the job here now (`incumbent`), measured the same way.
 * WORKS = usable, but not better than the incumbent.
 */
export function decideTrialVerdict(m: TrialMeasurements, incumbent: TrialMeasurements | null): VerdictResult {
  const dud: string[] = [];
  if (m.errors.some((e) => e.startsWith('load failed'))) dud.push(m.errors.find((e) => e.startsWith('load failed'))!);
  if (!m.answered && !dud.length) dud.push('no answer at all');
  if (m.tokensPerSec !== null && m.tokensPerSec < TRIAL_FLOORS.minTokensPerSec) dud.push(`${m.tokensPerSec} tok/s, under the ${TRIAL_FLOORS.minTokensPerSec} tok/s floor`);
  if (m.ttftMs !== null && m.ttftMs > TRIAL_FLOORS.maxTtftMs) dud.push(`first token after ${(m.ttftMs / 1000).toFixed(1)} s (warm)`);
  if (m.swapThrash && (m.ambientPressure === 'warning' || m.ambientPressure === 'critical')) {
    return { verdict: 'INCONCLUSIVE', reasons: [`the Mac was already under ${m.ambientPressure} memory pressure and swapped ${mb(m.swapoutExcessBytes)} more during the trial; not counted against the model, it will be tried again`] };
  }
  if (m.swapThrash) dud.push(`pushed the Mac into swap (${mb(m.swapoutExcessBytes)} swapped out above the Mac's own rate)`);
  if (m.answered && m.qualityScore !== null && m.qualityScore < TRIAL_FLOORS.minQuality) dud.push(`solved ${Math.round(m.qualityScore * 100)}% of the ${m.role} tasks`);
  if (dud.length) return { verdict: 'DUD', reasons: dud };

  const reasons: string[] = [];
  const q = m.qualityScore ?? 0;
  if (!incumbent || incumbent.qualityScore === null) {
    if (q >= 0.6) return { verdict: 'ADOPTABLE', reasons: [`solved ${Math.round(q * 100)}% of the ${m.role} tasks and nothing is measured for this role yet`] };
    return { verdict: 'WORKS', reasons: [`solved ${Math.round(q * 100)}% of the ${m.role} tasks`] };
  }
  const iq = incumbent.qualityScore;
  const tps = m.tokensPerSec ?? 0;
  const itps = incumbent.tokensPerSec ?? 0;
  const lighter = (m.ramPeakBytes ?? Infinity) <= (incumbent.ramPeakBytes ?? Infinity);
  if (q >= iq + 0.05 && tps >= itps * 0.5) {
    reasons.push(`better than ${incumbent.model}: ${pct(q)} vs ${pct(iq)} of the tasks, at ${tps} vs ${itps} tok/s`);
    return { verdict: 'ADOPTABLE', reasons };
  }
  if (q >= iq && tps >= itps * 1.5 && lighter) {
    reasons.push(`as good as ${incumbent.model} (${pct(q)} vs ${pct(iq)}) and ${(tps / Math.max(itps, 0.1)).toFixed(1)}× faster with less memory`);
    return { verdict: 'ADOPTABLE', reasons };
  }
  reasons.push(`not better than ${incumbent.model}: ${pct(q)} vs ${pct(iq)} of the tasks, ${tps} vs ${itps} tok/s`);
  return { verdict: 'WORKS', reasons };
}

const pct = (n: number) => `${Math.round(n * 100)}%`;
const mb = (n: number | null) => (n === null ? '?' : `${Math.round(n / 1024 ** 2)} MB`);
