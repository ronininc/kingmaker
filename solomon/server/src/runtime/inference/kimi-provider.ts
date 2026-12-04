// KIMI‑K2 via OLLAMA CLOUD — the general non‑Claude OVERFLOW BOOSTER. Tier 1 of the inference ladder
// (see reasoning-router.ts): reached ONLY when the local model can't do the task, and ONLY for
// non‑sensitive content, behind the router's egress gate. It exists so bulk/hard reasoning overflows
// to a capable non‑Claude brain instead of burning Claude limits — local loop → Kimi → (NIM) → and
// Claude stays the last‑resort authority.
//
// Ollama Cloud is OpenAI‑compatible (POST {base}/chat/completions, Bearer key), so this mirrors the
// NVIDIA NIM tier exactly (nim-provider.ts). Like every provider key, the Ollama Cloud key is a
// PROVIDER credential that must be sent to authenticate the request — so it lives in provider
// env/config (OLLAMA_API_KEY), NEVER in the operator credential vault, and is never entered through
// the model/agent. The reasoning-router applies the sensitive‑data + egress gate before this is ever
// called, so a cloud call can never carry customer/operational data (egress-firewall external‑llm lane).

const DEFAULT_KIMI_BASE_URL = 'https://ollama.com/v1';
const DEFAULT_KIMI_MODEL = 'kimi-k2'; // set the exact Ollama Cloud tag (e.g. kimi-k2.7) via SOLOMON_KIMI_MODEL
const DEFAULT_MAX_TOKENS = 1024;
const DEFAULT_TIMEOUT_MS = 45_000; // a large cloud model; give it more headroom than NIM

export function getKimiApiKey(): string {
  return (process.env.OLLAMA_API_KEY || process.env.SOLOMON_OLLAMA_API_KEY || process.env.SOLOMON_KIMI_API_KEY || '').trim();
}

export function getKimiBaseUrl(): string {
  // SOLOMON_KIMI_BASE_URL also allows pointing at a self-hosted/OpenAI-compatible gateway, OR at a
  // signed-in LOCAL Ollama (http://localhost:11434/v1) that proxies cloud models — no separate key.
  return (process.env.SOLOMON_KIMI_BASE_URL || DEFAULT_KIMI_BASE_URL).trim().replace(/\/+$/, '');
}

/** A loopback base = a signed-in LOCAL Ollama proxying cloud models; it authenticates via `ollama
 *  signin`, not a per-request key, so no OLLAMA_API_KEY is required for that path. */
function isLoopbackBase(url: string): boolean {
  try { const h = new URL(url).hostname; return h === 'localhost' || h === '127.0.0.1' || h === '::1'; } catch { return false; }
}

/** True when the Kimi tier is usable: an Ollama Cloud key is present (direct), OR the base URL points
 *  at a signed-in local Ollama (proxy) — and the kill-switch is not set. */
export function isKimiConfigured(): boolean {
  if ((process.env.SOLOMON_KIMI_ENABLED || '').trim() === '0') return false; // global kill-switch
  return getKimiApiKey().length > 0 || isLoopbackBase(getKimiBaseUrl());
}

export function getKimiModel(): string {
  return (process.env.SOLOMON_KIMI_MODEL || DEFAULT_KIMI_MODEL).trim();
}

// Test seam: inject a fetch stub so the fallback path is unit-testable with no network/key.
type FetchImpl = typeof fetch;
let _fetch: FetchImpl | null = null;
export function __setKimiFetchForTests(f: FetchImpl | null): void { _fetch = f; }

export interface KimiReasoningResult {
  ok: boolean;
  model: string;
  response: string;
  latencyMs: number;
  error?: string;
}

export async function runKimiReasoning(
  prompt: string,
  options: { model?: string; timeoutMs?: number; maxTokens?: number; system?: string } = {},
): Promise<KimiReasoningResult> {
  const model = (options.model || getKimiModel()).trim();
  const started = Date.now();

  const key = getKimiApiKey();
  const baseUrl = getKimiBaseUrl();
  // A signed-in local Ollama (loopback) proxies cloud models without a per-request key; only the
  // direct Ollama Cloud endpoint requires one.
  if (!key && !isLoopbackBase(baseUrl)) return { ok: false, model, response: '', latencyMs: 0, error: 'kimi-unconfigured: no OLLAMA_API_KEY (or point SOLOMON_KIMI_BASE_URL at a signed-in local Ollama)' };

  const fetchImpl = _fetch ?? (globalThis.fetch as FetchImpl | undefined);
  if (!fetchImpl) return { ok: false, model, response: '', latencyMs: 0, error: 'kimi-no-fetch: global fetch unavailable' };

  const controller = new AbortController();
  const timeoutMs = Math.max(1000, Number(options.timeoutMs) || DEFAULT_TIMEOUT_MS);
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const messages: Array<{ role: string; content: string }> = [];
    if (options.system) messages.push({ role: 'system', content: options.system });
    messages.push({ role: 'user', content: prompt });

    const res = await fetchImpl(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(key ? { Authorization: `Bearer ${key}` } : {}) },
      body: JSON.stringify({
        model,
        messages,
        temperature: 0.2,
        max_tokens: Math.max(64, Number(options.maxTokens) || DEFAULT_MAX_TOKENS),
        stream: false,
      }),
      signal: controller.signal,
    });

    if (!res.ok) {
      const text = await res.text().catch(() => '');
      return { ok: false, model, response: '', latencyMs: Date.now() - started, error: `kimi-http-${res.status}: ${text.slice(0, 300)}` };
    }
    const data = (await res.json().catch(() => null)) as { choices?: Array<{ message?: { content?: string } }> } | null;
    const content = String(data?.choices?.[0]?.message?.content ?? '').trim();
    return {
      ok: content.length > 0,
      model,
      response: content,
      latencyMs: Date.now() - started,
      error: content.length === 0 ? 'kimi-empty-response' : undefined,
    };
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    const aborted = controller.signal.aborted;
    return { ok: false, model, response: '', latencyMs: Date.now() - started, error: aborted ? `kimi-timeout:${timeoutMs}ms` : `kimi-error:${msg}` };
  } finally {
    clearTimeout(timer);
  }
}
