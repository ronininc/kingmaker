// PlannerModel (WP2): the ONE small local model the agent loop may ask for a JSON-schema-constrained next step.
//
// Resolution (available()) — GET {endpoint}/api/tags with a 2 s deadline, then, in order:
//   1. SOLOMON_AGENT_PLANNER_MODEL, if it is installed (a pin that is NOT installed is reported, never swapped),
//   2. the first installed of PLANNER_MODEL_PREFERENCE (1.5B–3B instruct models that fit an 8 GB Mac),
//   3. SOLOMON_OLLAMA_MODEL, labelled degraded:true (a general chat model, not a tuned planner),
//   4. otherwise ok:false → the loop runs "grammar only" + retrieval, and says so.
// generate() goes through runOllamaStructuredGeneration(priority 'live'), which already holds the shared heavy
// slot and the live inference lane, so the planner never co-resides with a render. NOTHING here pulls a model:
// pulling is an explicit operator action (POST /api/agent/planner-model/pull → pullPlannerModel()).
import type { JsonSchema, PlannerModel } from '../contracts.js';
import { ENV } from '../contracts.js';
import { getOllamaEndpoint, runOllamaStructuredGeneration } from '../../ollama-local-provider.js';
import { adoptedRoleModel } from '../../model-trials/role-adoption.js';

export const PLANNER_MODEL_PREFERENCE: readonly string[] = Object.freeze([
  'qwen2.5:1.5b-instruct', 'qwen2.5:3b-instruct', 'granite3.1-dense:2b', 'llama3.2:3b', 'qwen2.5:1.5b', 'qwen2.5:3b',
]);
export const TAGS_TIMEOUT_MS = 2_000;
const DEFAULT_ENDPOINT = 'http://localhost:11434';

export interface PlannerAvailability { ok: boolean; model: string | null; degraded: boolean; detail: string }

/** The honest planner label: a model name, 'degraded', or 'grammar only'. */
export function plannerLabel(a: Pick<PlannerAvailability, 'ok' | 'model' | 'degraded'> | null | undefined): string {
  if (!a || !a.ok || !a.model) return 'grammar only';
  return a.degraded ? 'degraded' : a.model;
}

/** getOllamaEndpoint() (SOLOMON_OLLAMA_ENDPOINT) for the live process; an injected env (tests) is read directly. */
export function plannerEndpoint(env: NodeJS.ProcessEnv = process.env): string {
  const raw = env === process.env ? getOllamaEndpoint() : String(env.SOLOMON_OLLAMA_ENDPOINT || DEFAULT_ENDPOINT);
  return raw.replace(/\/+$/, '');
}

function installedMatch(installed: string[], name: string): string | null {
  const want = name.trim();
  if (!want) return null;
  if (installed.includes(want)) return want;
  if (!want.includes(':') && installed.includes(`${want}:latest`)) return `${want}:latest`;
  if (want.endsWith(':latest') && installed.includes(want.slice(0, -7))) return want.slice(0, -7);
  return null;
}

export class OllamaPlannerModel implements PlannerModel {
  private cached: { at: number; value: PlannerAvailability } | null = null;
  constructor(private opts: { env?: NodeJS.ProcessEnv; cacheMs?: number; now?: () => number } = {}) {}
  private env(): NodeJS.ProcessEnv { return this.opts.env ?? process.env; }
  private now(): number { return this.opts.now?.() ?? Date.now(); }
  invalidate(): void { this.cached = null; }

  async installedModels(): Promise<{ ok: boolean; models: string[]; detail: string }> {
    const endpoint = plannerEndpoint(this.env());
    try {
      const res = await fetch(`${endpoint}/api/tags`, { signal: AbortSignal.timeout(TAGS_TIMEOUT_MS) });
      if (!res.ok) return { ok: false, models: [], detail: `Ollama answered HTTP ${res.status} at ${endpoint}` };
      const body = (await res.json()) as { models?: Array<{ name?: string; model?: string }> };
      const models = (body.models ?? []).map((m) => String(m.name ?? m.model ?? '')).filter(Boolean);
      return { ok: true, models, detail: `${models.length} model(s) installed` };
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      return { ok: false, models: [], detail: `Ollama not reachable at ${endpoint} (${/timeout|abort/i.test(msg) ? `no answer within ${TAGS_TIMEOUT_MS} ms` : msg})` };
    }
  }

  async available(): Promise<PlannerAvailability> {
    const ttl = this.opts.cacheMs ?? 0;
    if (ttl > 0 && this.cached && this.now() - this.cached.at < ttl) return this.cached.value;
    const value = await this.resolve();
    if (ttl > 0) this.cached = { at: this.now(), value };
    return value;
  }

  private async resolve(): Promise<PlannerAvailability> {
    const env = this.env();
    const tags = await this.installedModels();
    if (!tags.ok) return { ok: false, model: null, degraded: false, detail: `${tags.detail} — planning is grammar only.` };
    const pinned = String(env[ENV.plannerModel] ?? '').trim();
    if (pinned) {
      const hit = installedMatch(tags.models, pinned);
      return hit
        ? { ok: true, model: hit, degraded: false, detail: `pinned planner ${hit} (${ENV.plannerModel})` }
        : { ok: false, model: null, degraded: false, detail: `pinned planner model ${pinned} is not installed — pull it from the agent settings; nothing was substituted.` };
    }
    // The operator's word on this device: a measured trial winner adopted as the planner (only when installed).
    const adopted = env === process.env ? adoptedRoleModel('planner', tags.models) : null;
    if (adopted) return { ok: true, model: adopted, degraded: false, detail: `planner ${adopted} (adopted on this device after a measured trial)` };
    for (const candidate of PLANNER_MODEL_PREFERENCE) {
      const hit = installedMatch(tags.models, candidate);
      if (hit) return { ok: true, model: hit, degraded: false, detail: `planner ${hit}` };
    }
    const general = String(env.SOLOMON_OLLAMA_MODEL ?? '').trim();
    if (general) {
      const hit = installedMatch(tags.models, general);
      if (hit) return { ok: true, model: hit, degraded: true, detail: `no tuned planner installed; using the general model ${hit} (degraded)` };
    }
    return { ok: false, model: null, degraded: false, detail: 'no planner model installed — planning is grammar only.' };
  }

  async generate(params: { prompt: string; system?: string; schema: JsonSchema; timeoutMs: number }): Promise<{ ok: boolean; value: unknown; model: string; latencyMs: number; error?: string }> {
    const a = await this.available();
    if (!a.ok || !a.model) return { ok: false, value: null, model: a.model ?? 'none', latencyMs: 0, error: a.detail };
    const r = await runOllamaStructuredGeneration({ prompt: params.prompt, system: params.system, schema: params.schema, model: a.model, timeoutMs: params.timeoutMs, priority: 'live' });
    return { ok: r.ok, value: r.value, model: r.model, latencyMs: r.latencyMs, error: r.error };
  }
}

/** Models an operator may pull from the agent settings: the preference list plus an explicit pin. */
export function pullableModels(env: NodeJS.ProcessEnv = process.env): string[] {
  const pinned = String(env[ENV.plannerModel] ?? '').trim();
  return [...new Set([...PLANNER_MODEL_PREFERENCE, ...(pinned ? [pinned] : [])])];
}

export interface PullProgress { status: string; digest?: string; total?: number; completed?: number; error?: string }

/** Operator-initiated pull of a planner model (the agent settings). Same streaming pull as pullAllowListedOllamaModel. */
export async function pullPlannerModel(model: string, onProgress: (p: PullProgress) => void, opts: { signal?: AbortSignal; env?: NodeJS.ProcessEnv } = {}): Promise<{ ok: boolean; last: PullProgress | null; error?: string }> {
  return pullAllowListedOllamaModel(model, onProgress, opts);
}

/**
 * The ONE governed Ollama pull: POST {endpoint}/api/pull (stream) and relay each progress line. Never called
 * automatically. Callers own the allow-list check + audit BEFORE calling it: the agent planner pull (pullableModels(),
 * routes/agent.ts) and the first-run local-brain pull (the device-tier models, runtime/first-run-local-brain.ts).
 */
export async function pullAllowListedOllamaModel(model: string, onProgress: (p: PullProgress) => void, opts: { signal?: AbortSignal; env?: NodeJS.ProcessEnv } = {}): Promise<{ ok: boolean; last: PullProgress | null; error?: string }> {
  const endpoint = plannerEndpoint(opts.env ?? process.env);
  let last: PullProgress | null = null;
  try {
    const res = await fetch(`${endpoint}/api/pull`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model, stream: true }), signal: opts.signal });
    if (!res.ok || !res.body) return { ok: false, last, error: `Ollama answered HTTP ${res.status}` };
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (value) buf += decoder.decode(value, { stream: true });
      let nl: number;
      while ((nl = buf.indexOf('\n')) !== -1) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        try {
          const o = JSON.parse(line) as Record<string, unknown>;
          last = {
            status: String(o.status ?? (o.error ? 'error' : 'unknown')).slice(0, 120),
            ...(typeof o.digest === 'string' ? { digest: o.digest.slice(0, 80) } : {}),
            ...(typeof o.total === 'number' ? { total: o.total } : {}),
            ...(typeof o.completed === 'number' ? { completed: o.completed } : {}),
            ...(typeof o.error === 'string' ? { error: o.error.slice(0, 300) } : {}),
          };
          onProgress(last);
        } catch { /* a malformed progress line is skipped, never fatal */ }
      }
      if (done) break;
    }
    return { ok: last?.status === 'success', last, error: last?.status === 'success' ? undefined : last?.error ?? 'pull did not report success' };
  } catch (error) {
    return { ok: false, last, error: error instanceof Error ? error.message : String(error) };
  }
}
