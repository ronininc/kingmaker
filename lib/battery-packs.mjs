// lib/battery-packs.mjs — the major AI platforms as Kingmaker BATTERY PACKS: API power sources plugged into
// the bottom of Kingmaker, drawn on by the router under Kingmaker's governance (owner order, 2026-11-05).
//
// A battery pack is NOT a brain. The brains (lib/claude-brain.mjs, chatgpt-brain.mjs, grok-brain.mjs) drive a
// conversation through the owner's own signed-in CLIs and never touch an API key. A battery pack is the opposite
// shape on purpose: a metered API adapter that turns a platform's inference into raw power the router can spend —
// a completion in, a completion out, usage reported by the provider itself. It holds no conversation, no tools,
// no execution authority: what it returns is untrusted output for Kingmaker to judge, exactly like a cloud
// brain's proposal under lib/cloud-governance-spine.mjs. Governance stays Kingmaker's: the pack refuses without
// a key, refuses off-allowlist when an egress policy is supplied, meters every call, and writes an audit row
// (intent before dispatch — a failed audit write stops the call, the cloud spine's rule) when given a sink.
//
// Keys: read from the caller's environment at call time only (per-task vault access — the caller injects the
// one key for the one job). Nothing is persisted, logged, or returned. A pack with no key in env is simply
// absent from the rack: `available()` is the router's fuel gauge.

import { createHash, randomUUID } from 'node:crypto';
import { createChain, appendEntry } from './audit-chain.mjs';
import { checkEgress } from './egress-guard.mjs';
import { meterCloud } from './token-meter.mjs';

const hash = (value) => createHash('sha256').update(String(value)).digest('hex');

const openAiShape = (baseUrl) => ({
  url: () => `${baseUrl}/chat/completions`,
  headers: (key) => ({ authorization: `Bearer ${key}` }),
  body: ({ model, messages, maxTokens }) => ({ model, messages, max_tokens: maxTokens }),
  parse: (json) => ({
    text: json?.choices?.[0]?.message?.content ?? '',
    usage: { prompt: json?.usage?.prompt_tokens ?? null, generated: json?.usage?.completion_tokens ?? null },
    model: json?.model ?? null,
  }),
});

/** The pack catalogue: one entry per major platform with a real, public inference API. */
export const BATTERY_PACKS = Object.freeze([
  Object.freeze({
    id: 'claude-api', provider: 'anthropic', label: 'Claude (Anthropic API)',
    keyEnvs: ['ANTHROPIC_API_KEY'], apiHost: 'api.anthropic.com', defaultModel: 'claude-sonnet-4-5',
    shape: {
      url: () => 'https://api.anthropic.com/v1/messages',
      headers: (key) => ({ 'x-api-key': key, 'anthropic-version': '2023-06-01' }),
      body: ({ model, messages, maxTokens }) => ({
        model, max_tokens: maxTokens,
        ...(messages.some((m) => m.role === 'system')
          ? { system: messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n') }
          : {}),
        messages: messages.filter((m) => m.role !== 'system'),
      }),
      parse: (json) => ({
        text: (json?.content ?? []).filter((b) => b?.type === 'text').map((b) => b.text).join(''),
        usage: { prompt: json?.usage?.input_tokens ?? null, generated: json?.usage?.output_tokens ?? null },
        model: json?.model ?? null,
      }),
    },
  }),
  Object.freeze({
    id: 'openai-api', provider: 'openai', label: 'OpenAI API',
    keyEnvs: ['OPENAI_API_KEY'], apiHost: 'api.openai.com', defaultModel: 'gpt-4o',
    shape: openAiShape('https://api.openai.com/v1'),
  }),
  Object.freeze({
    id: 'grok-api', provider: 'xai', label: 'Grok (xAI API)',
    keyEnvs: ['XAI_API_KEY'], apiHost: 'api.x.ai', defaultModel: 'grok-4',
    shape: openAiShape('https://api.x.ai/v1'),
  }),
  Object.freeze({
    id: 'gemini-api', provider: 'google', label: 'Gemini (Google AI API)',
    keyEnvs: ['GEMINI_API_KEY', 'GOOGLE_API_KEY'], apiHost: 'generativelanguage.googleapis.com', defaultModel: 'gemini-2.5-flash',
    shape: {
      url: (model) => `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
      headers: (key) => ({ 'x-goog-api-key': key }),
      body: ({ messages, maxTokens }) => ({
        ...(messages.some((m) => m.role === 'system')
          ? { systemInstruction: { parts: [{ text: messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n') }] } }
          : {}),
        contents: messages.filter((m) => m.role !== 'system')
          .map((m) => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] })),
        generationConfig: { maxOutputTokens: maxTokens },
      }),
      parse: (json) => ({
        text: (json?.candidates?.[0]?.content?.parts ?? []).map((p) => p?.text ?? '').join(''),
        usage: { prompt: json?.usageMetadata?.promptTokenCount ?? null, generated: json?.usageMetadata?.candidatesTokenCount ?? null },
        model: json?.modelVersion ?? null,
      }),
    },
  }),
  Object.freeze({
    id: 'mistral-api', provider: 'mistral', label: 'Mistral API',
    keyEnvs: ['MISTRAL_API_KEY'], apiHost: 'api.mistral.ai', defaultModel: 'mistral-large-latest',
    shape: openAiShape('https://api.mistral.ai/v1'),
  }),
  Object.freeze({
    id: 'deepseek-api', provider: 'deepseek', label: 'DeepSeek API',
    keyEnvs: ['DEEPSEEK_API_KEY'], apiHost: 'api.deepseek.com', defaultModel: 'deepseek-chat',
    shape: openAiShape('https://api.deepseek.com/v1'),
  }),
]);

const keyOf = (descriptor, env) => {
  for (const name of descriptor.keyEnvs) {
    const v = String(env?.[name] ?? '').trim();
    if (v) return { name, value: v };
  }
  return null;
};

/**
 * One battery pack. `complete({ messages, model?, maxTokens? })` draws one metered completion.
 * Refusals are values, not throws: { ok: false, reason } — no key, off-allowlist, provider error,
 * or an audit sink that failed before dispatch. A successful draw returns
 * { ok: true, text, usage: { prompt, generated }, model, pack, provider }.
 */
export function createBatteryPack(descriptor, { env = process.env, fetchImpl = fetch, egress = null, audit = null, meter = meterCloud } = {}) {
  const chain = audit ? createChain('kingmaker-battery-pack') : null;
  const record = async (phase, meta) => {
    if (!audit) return;
    await audit(appendEntry(chain, { actor: 'kingmaker', action: `battery-${phase}`, meta }));
  };
  return {
    id: descriptor.id,
    provider: descriptor.provider,
    label: descriptor.label,
    apiHost: descriptor.apiHost,
    defaultModel: descriptor.defaultModel,
    /** Fuel gauge: a key is present in the caller's env. Never returns the key. */
    available: () => keyOf(descriptor, env) !== null,
    keyEnv: () => keyOf(descriptor, env)?.name ?? null,
    async complete({ messages, model = descriptor.defaultModel, maxTokens = 1024 } = {}) {
      const key = keyOf(descriptor, env);
      if (!key) return { ok: false, pack: descriptor.id, provider: descriptor.provider, reason: `no key: none of ${descriptor.keyEnvs.join('/')} in env` };
      if (!Array.isArray(messages) || messages.length === 0) return { ok: false, pack: descriptor.id, provider: descriptor.provider, reason: 'no messages' };
      const url = descriptor.shape.url(model);
      if (egress) {
        const verdict = checkEgress(egress, url);
        if (!verdict?.ok) return { ok: false, pack: descriptor.id, provider: descriptor.provider, reason: `egress refused for ${descriptor.apiHost}` };
      }
      const callId = randomUUID();
      const meta = { callId, pack: descriptor.id, provider: descriptor.provider, model, intentHash: hash(JSON.stringify(messages)), executionAuthority: false };
      try { await record('intent', meta); } catch { return { ok: false, pack: descriptor.id, provider: descriptor.provider, reason: 'audit failed before dispatch; call stopped' }; }
      let response;
      try {
        response = await fetchImpl(url, {
          method: 'POST',
          headers: { 'content-type': 'application/json', ...descriptor.shape.headers(key.value) },
          body: JSON.stringify(descriptor.shape.body({ model, messages, maxTokens })),
        });
      } catch (error) {
        try { await record('failure', { ...meta, error: String(error?.message ?? error).slice(0, 120) }); } catch { /* the refusal stands */ }
        return { ok: false, pack: descriptor.id, provider: descriptor.provider, reason: `request failed: ${String(error?.message ?? error).slice(0, 120)}` };
      }
      if (!response?.ok) {
        try { await record('failure', { ...meta, status: response?.status ?? null }); } catch { /* the refusal stands */ }
        return { ok: false, pack: descriptor.id, provider: descriptor.provider, reason: `provider HTTP ${response?.status ?? 'unknown'}` };
      }
      let json = null;
      try { json = await response.json(); } catch { json = null; }
      const parsed = descriptor.shape.parse(json ?? {});
      try { meter({ provider: descriptor.provider, model: parsed.model ?? model, prompt: parsed.usage.prompt, generated: parsed.usage.generated, kind: 'connector' }); } catch { /* metering never blocks a draw */ }
      try { await record('response', { ...meta, ok: true, usage: parsed.usage }); } catch { /* the draw already happened; its result stands */ }
      return { ok: true, pack: descriptor.id, provider: descriptor.provider, text: parsed.text, usage: parsed.usage, model: parsed.model ?? model };
    },
  };
}

/**
 * The rack: every pack, wired the same way. The router's seam —
 * `rack.complete(idOrRequest, maybeRequest)`: with a pack id it draws from that pack; with only a
 * request it draws from the first pack with fuel, in catalogue order. `rack.status()` is the
 * inventory the router (and BATTERY-PACKS.md) reads: per pack — id, provider, host, default model,
 * key env NAME (never the value), and whether it has fuel.
 */
export function createBatteryRack(options = {}) {
  const packs = BATTERY_PACKS.map((d) => createBatteryPack(d, options));
  const byId = new Map(packs.map((p) => [p.id, p]));
  return {
    packs,
    status: () => packs.map((p) => ({
      id: p.id, provider: p.provider, label: p.label, apiHost: p.apiHost,
      defaultModel: p.defaultModel, keyEnv: p.keyEnv(), available: p.available(),
    })),
    available: () => packs.filter((p) => p.available()),
    async complete(idOrRequest, maybeRequest) {
      const request = maybeRequest ?? idOrRequest;
      const pack = maybeRequest ? byId.get(idOrRequest) : packs.find((p) => p.available());
      if (!pack) return { ok: false, reason: maybeRequest ? `unknown battery pack: ${idOrRequest}` : 'no battery pack has a key in env' };
      return pack.complete(request);
    },
  };
}
