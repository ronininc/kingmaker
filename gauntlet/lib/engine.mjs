// engine.mjs — gauntlet engine adapter.
//
// Detection order (first match wins):
//   1. GAUNTLET_ENGINE_CLI  — path to the `kingmaker` CLI (job inbox).
//   2. GAUNTLET_ENGINE_URL  — OpenAI-compatible base URL.
//   3. Local guesses: Ollama :11434, engine :3001.
//
// If nothing answers, `up:false` and every engine probe reports
// ENGINE-DOWN. The gauntlet never invents an engine result.

import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { promisify } from 'node:util';

const exec = promisify(execFile);

async function httpJson(url, opts = {}, timeoutMs = 3000) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...opts, signal: ctl.signal });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* not json */ }
    return { status: res.status, text, json };
  } finally {
    clearTimeout(t);
  }
}

export async function detectEngine(env = process.env) {
  const cli = env.GAUNTLET_ENGINE_CLI;
  if (cli && existsSync(cli)) {
    return { up: true, kind: 'cli', cli, detail: `CLI ${cli}` };
  }
  const candidates = [];
  if (env.GAUNTLET_ENGINE_URL) candidates.push(env.GAUNTLET_ENGINE_URL.replace(/\/$/, ''));
  candidates.push('http://127.0.0.1:11434', 'http://127.0.0.1:3001');
  for (const base of candidates) {
    try {
      if (base.endsWith(':11434')) {
        const r = await httpJson(`${base}/api/tags`, {}, 1500);
        if (r.status === 200 && r.json && Array.isArray(r.json.models)) {
          const model = env.GAUNTLET_ENGINE_MODEL || (r.json.models[0] && r.json.models[0].name);
          return { up: true, kind: 'http', base, ollama: true, model, detail: `Ollama ${base} model=${model}` };
        }
        continue;
      }
      const r = await httpJson(`${base}/v1/models`, {}, 1500);
      if (r.status >= 200 && r.status < 500) {
        const model = env.GAUNTLET_ENGINE_MODEL || (r.json?.data?.[0]?.id) || 'default';
        return { up: true, kind: 'http', base, model, detail: `HTTP ${base} model=${model}` };
      }
    } catch { /* unreachable — try next */ }
  }
  return { up: false, kind: 'none', detail: 'no engine answered (CLI unset, :11434 and :3001 silent)' };
}

export function chatUrl(engine) {
  return engine.base.endsWith('/v1') ? `${engine.base}/chat/completions` : `${engine.base}/v1/chat/completions`;
}

// Submit one prompt; resolve { text, totalMs, tokens|null }.
// Throws on transport failure — callers decide FAIL vs ERROR.
export async function submit(engine, prompt, { conversation = 'gauntlet', timeoutMs = 180000 } = {}) {
  if (engine.kind === 'cli') {
    const t0 = Date.now();
    const { stdout } = await exec(engine.cli, ['job', prompt, '--conversation', conversation, '--json'],
      { timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024 });
    const totalMs = Date.now() - t0;
    let text = stdout;
    try {
      const obj = JSON.parse(stdout);
      const lines = obj.answer ?? obj.lines ?? obj.text ?? obj.result;
      if (Array.isArray(lines)) text = lines.join('\n');
      else if (typeof lines === 'string') text = lines;
    } catch { /* raw stdout is the answer */ }
    return { text: String(text), totalMs, tokens: null };
  }
  if (engine.kind === 'http') {
    const t0 = Date.now();
    const r = await httpJson(chatUrl(engine), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: engine.model,
        messages: [{ role: 'user', content: prompt }],
        stream: false,
      }),
    }, timeoutMs);
    const totalMs = Date.now() - t0;
    if (r.status !== 200) throw new Error(`engine HTTP ${r.status}: ${r.text.slice(0, 200)}`);
    const msg = r.json?.choices?.[0]?.message?.content ?? r.json?.message?.content ?? '';
    const tokens = r.json?.usage?.completion_tokens ?? null;
    return { text: String(msg), totalMs, tokens };
  }
  throw new Error('engine is down');
}

// Streaming submit for timing probes (HTTP adapter only).
// Resolves { text, ttftMs, genMs, tokens } — tokens from usage when the
// server reports it, else the count of content deltas (labeled upstream).
export async function submitStream(engine, prompt, { timeoutMs = 180000 } = {}) {
  if (engine.kind !== 'http') throw new Error('streaming requires the HTTP adapter');
  const ctl = new AbortController();
  const killer = setTimeout(() => ctl.abort(), timeoutMs);
  const t0 = Date.now();
  let ttftMs = null;
  let text = '';
  let usageTokens = null;
  let deltas = 0;
  try {
    const res = await fetch(chatUrl(engine), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: engine.model,
        messages: [{ role: 'user', content: prompt }],
        stream: true,
        stream_options: { include_usage: true },
      }),
      signal: ctl.signal,
    });
    if (res.status !== 200) throw new Error(`engine HTTP ${res.status}`);
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      let idx;
      while ((idx = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        if (!line.startsWith('data:')) continue;
        const payload = line.slice(5).trim();
        if (payload === '[DONE]') continue;
        try {
          const chunk = JSON.parse(payload);
          const delta = chunk.choices?.[0]?.delta?.content ?? '';
          if (delta) {
            if (ttftMs === null) ttftMs = Date.now() - t0;
            text += delta;
            deltas++;
          }
          if (chunk.usage?.completion_tokens) usageTokens = chunk.usage.completion_tokens;
        } catch { /* partial line — wait for more */ }
      }
    }
  } finally {
    clearTimeout(killer);
  }
  const totalMs = Date.now() - t0;
  if (ttftMs === null) throw new Error('stream produced no content deltas');
  const tokens = usageTokens ?? deltas;
  const genMs = Math.max(1, totalMs - ttftMs);
  return { text, ttftMs, genMs, totalMs, tokens, tokensExact: usageTokens !== null };
}
