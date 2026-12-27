// lib/free-helper-lane.mjs — zero-cost helper lane: a local Ollama model.
//
// Used by kingmaker_helper check/assist when FREEBUFF_API_KEY is not set (or is a session token).
// Loopback only (127.0.0.1 / localhost / ::1): no API key, no cost, no data leaves this Mac. If OLLAMA_HOST
// names another host, it is ignored and the default local address is used. One request, no retry, no tools.
// OpenCode is not used here: it is a coding agent with shell and file tools, and the text being checked may
// be untrusted. A plain local chat model has no tools.
import { totalmem } from 'node:os';
import { meter, meterFail } from './token-meter.mjs';
import { rankAnswerModels, sizedModels } from './answer-model.mjs';

export const LOCAL_OLLAMA = 'http://127.0.0.1:11434';
const GB = 1e9;
const BAD = /embed|rerank|guard|shield|whisper|ocr|moondream|llava|minicpm-v|vision|[-:.\d]vl\b|decision|classifier|router|reward|\bbge\b|draft|jev/i;
const failLocal = (message) => { const error = new Error(message); error.code = 'local_unavailable'; return error; };

/** The loopback Ollama address. A non-loopback OLLAMA_HOST is ignored: this lane must stay free and local. */
export function localHelperBase(env = process.env) {
  let raw = String(env?.OLLAMA_HOST ?? '').trim() || LOCAL_OLLAMA;
  if (!/^https?:\/\//i.test(raw)) raw = `http://${raw}`;
  try {
    const url = new URL(raw);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) return LOCAL_OLLAMA;
    if (!['127.0.0.1', 'localhost', '::1', '[::1]'].includes(url.hostname)) return LOCAL_OLLAMA;
    return url.href.replace(/\/+$/, '');
  } catch { return LOCAL_OLLAMA; }
}

/**
 * Pure: the local model for one helper call. Order: explicit preferred tag; a usable model already loaded
 * (so an 8 GB Mac does not load a second one); the ranked biggest model that fits; else the smallest usable one.
 */
export function pickLocalHelperModel(tags, { preferred = '', loaded = [], memGb = totalmem() / GB } = {}) {
  const want = String(preferred ?? '').trim();
  if (want) return want;
  const usable = (tags ?? []).filter((m) => m?.tag && !BAD.test(m.tag) && !m.remote && !/[-:]cloud\b/i.test(m.tag));
  const loadedOk = (loaded ?? []).find((m) => m?.tag && !BAD.test(m.tag) && !m.remote && !/[-:]cloud\b/i.test(m.tag));
  if (loadedOk) return loadedOk.tag;
  const ranked = rankAnswerModels(usable, { memGb, kind: 'text' });
  if (ranked.length) return ranked[0].tag;
  return [...usable].sort((a, b) => (a.gb ?? Infinity) - (b.gb ?? Infinity))[0]?.tag ?? null;
}

/** One bounded chat call to the local Ollama server. Text only; no tools, no retry. */
export async function localHelperAsk({ system = '', user, model = null, env = process.env, fetchImpl = fetch, json = false, timeoutMs = 120_000, kind = 'tool' } = {}) {
  const base = localHelperBase(env);
  const getJson = async (path) => {
    const r = await fetchImpl(`${base}${path}`, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(2500), redirect: 'error', credentials: 'omit' });
    if (!r.ok) throw new Error(`${path} answered HTTP ${r.status}`);
    return r.json();
  };
  let loaded = [], tags = [];
  try { loaded = sizedModels((await getJson('/api/ps'))?.models ?? []); } catch { /* older Ollama or down; /api/tags decides */ }
  const preferred = String(model ?? '').trim() || String(env?.KINGMAKER_HELPER_MODEL ?? '').trim();
  const loadedOk = loaded.some((m) => m?.tag && !BAD.test(m.tag) && !m.remote && !/[-:]cloud\b/i.test(m.tag));
  if (!preferred && !loadedOk) {
    try { tags = sizedModels((await getJson('/api/tags'))?.models ?? []); }
    catch { if (!loaded.length) throw failLocal(`Ollama is not answering on ${base}`); }
  }
  const chosen = pickLocalHelperModel(tags, { preferred, loaded, memGb: totalmem() / GB });
  if (!chosen) throw failLocal(`no local chat model is installed on ${base}`);
  const messages = [...(system ? [{ role: 'system', content: system }] : []), { role: 'user', content: String(user ?? '') }];
  const body = JSON.stringify({ model: chosen, stream: false, think: false, ...(json ? { format: 'json' } : {}), options: { temperature: 0.2 }, messages });
  let response;
  try {
    response = await fetchImpl(`${base}/api/chat`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' }, body, signal: AbortSignal.timeout(timeoutMs), redirect: 'error', credentials: 'omit' });
  } catch {
    meterFail({ kind, model: chosen });
    throw failLocal('the local model did not answer');
  }
  if (!response.ok) { meterFail({ kind, model: chosen }); throw failLocal(`the local model answered HTTP ${response.status}`); }
  let data;
  try { data = await response.json(); } catch { meterFail({ kind, model: chosen }); throw failLocal('the local model returned invalid JSON'); }
  meter(data, { kind, model: chosen });
  const text = String(data?.message?.content ?? '').replace(/<think>[\s\S]*?<\/think>/g, '').trim();
  if (!text) throw failLocal('the local model returned no text');
  return { text, model: chosen, lane: 'local' };
}
