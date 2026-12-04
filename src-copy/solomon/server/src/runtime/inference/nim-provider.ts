// FREE NVIDIA NIM — Tier 1 of the inference ladder (see reasoning-router.ts). OpenAI-compatible
// /chat/completions. This lane is CLOUD EGRESS and is only ever reached as a FALLBACK, behind the
// reasoning-router's egress gate — never as the default workhorse.
//
// KEY LOCATION (deliberate): the NIM key is a PROVIDER key that must be sent to NVIDIA to
// authenticate the request. That makes it fundamentally unlike the operator's login secrets, whose
// vault invariant is that they are NEVER egressed. So the NIM key does NOT live in the credential
// vault; it lives in provider env/config (NVIDIA_API_KEY), exactly like the OpenAI key. The
// operator sets it in the runtime environment — it is never entered through the model/agent.
//
// Connection values (base URL, env var name, default models) are the ones NVIDIA publishes and that
// the Hermes Agent provider profile uses; see ./THIRD_PARTY_NOTICES.txt for provenance (MIT).

const DEFAULT_NIM_BASE_URL = 'https://integrate.api.nvidia.com/v1';
const DEFAULT_NIM_MODEL = 'nvidia/nemotron-3.5-lightning-30b-a3b';
const DEFAULT_MAX_TOKENS = 1024; // a spoken executive summary is short; no need for NIM's 16k ceiling
const DEFAULT_TIMEOUT_MS = 30_000;

export function getNimApiKey(): string {
  return (process.env.NVIDIA_API_KEY || process.env.SOLOMON_NVIDIA_API_KEY || '').trim();
}

/** True when the NIM tier is usable: a key is present AND the kill-switch is not set. */
export function isNimConfigured(): boolean {
  if ((process.env.SOLOMON_NIM_ENABLED || '').trim() === '0') return false; // global kill-switch
  return getNimApiKey().length > 0;
}

export function getNimBaseUrl(): string {
  // SOLOMON_NIM_BASE_URL / NVIDIA_BASE_URL also allow pointing at a self-hosted local NIM
  // (e.g. http://localhost:8000/v1), which keeps even the fallback on-box.
  return (process.env.SOLOMON_NIM_BASE_URL || process.env.NVIDIA_BASE_URL || DEFAULT_NIM_BASE_URL)
    .trim()
    .replace(/\/+$/, '');
}

export function getNimModel(): string {
  return (process.env.SOLOMON_NIM_MODEL || DEFAULT_NIM_MODEL).trim();
}

// Test seam: inject a fetch stub so the fallback path is unit-testable with no network/key.
type FetchImpl = typeof fetch;
let _fetch: FetchImpl | null = null;
export function __setNimFetchForTests(f: FetchImpl | null): void { _fetch = f; }

export interface NimReasoningResult {
  ok: boolean;
  model: string;
  response: string;
  latencyMs: number;
  error?: string;
}

export async function runNimReasoning(
  prompt: string,
  options: { model?: string; timeoutMs?: number; maxTokens?: number; system?: string } = {},
): Promise<NimReasoningResult> {
  const model = (options.model || getNimModel()).trim();
  const started = Date.now();

  const key = getNimApiKey();
  if (!key) return { ok: false, model, response: '', latencyMs: 0, error: 'nim-unconfigured: no NVIDIA_API_KEY' };

  const fetchImpl = _fetch ?? (globalThis.fetch as FetchImpl | undefined);
  if (!fetchImpl) return { ok: false, model, response: '', latencyMs: 0, error: 'nim-no-fetch: global fetch unavailable' };

  const controller = new AbortController();
  const timeoutMs = Math.max(1000, Number(options.timeoutMs) || DEFAULT_TIMEOUT_MS);
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const messages: Array<{ role: string; content: string }> = [];
    if (options.system) messages.push({ role: 'system', content: options.system });
    messages.push({ role: 'user', content: prompt });

    const res = await fetchImpl(`${getNimBaseUrl()}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
      body: JSON.stringify({
        model,
        messages,
        temperature: 0.2,
        max_tokens: Math.max(64, Number(options.maxTokens) || DEFAULT_MAX_TOKENS),
        stream: false,
        ...(model === DEFAULT_NIM_MODEL ? { chat_template_kwargs: { enable_thinking: false } } : {}),
      }),
      signal: controller.signal,
    });

    if (!res.ok) {
      const text = await res.text().catch(() => '');
      return { ok: false, model, response: '', latencyMs: Date.now() - started, error: `nim-http-${res.status}: ${text.slice(0, 300)}` };
    }
    const data = (await res.json().catch(() => null)) as { choices?: Array<{ message?: { content?: string } }> } | null;
    const content = String(data?.choices?.[0]?.message?.content ?? '').trim();
    return {
      ok: content.length > 0,
      model,
      response: content,
      latencyMs: Date.now() - started,
      error: content.length === 0 ? 'nim-empty-response' : undefined,
    };
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    const aborted = controller.signal.aborted;
    return { ok: false, model, response: '', latencyMs: Date.now() - started, error: aborted ? `nim-timeout:${timeoutMs}ms` : `nim-error:${msg}` };
  } finally {
    clearTimeout(timer);
  }
}
