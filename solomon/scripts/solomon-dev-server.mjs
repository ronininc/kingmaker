#!/usr/bin/env node
// DEV SERVER WITH GUTS — runs the backend for the Vite/browser-pane dev stack with the SAME runtime
// spine the desktop launcher (solomon-desktop-run.mjs) injects. A bare `npm run dev --prefix server`
// boots the API skeleton with none of this, so turns don't route: no pinned models (the warm preload
// grabs the biggest installed model and thrashes 8GB), no approved network channels (grounding
// fail-closes), no coding model (codegen reports incompetent). Keep this env block in lockstep with
// solomon-desktop-run.mjs lines ~293-335 — it IS that block, minus Electron and the voice sidecar
// (the browser pane blocks the mic; typed commands are the dev drive path).

import { spawn } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

const env = {
  ...process.env,
  // Pin the runtime root to the REPO root (not server/, the spawn cwd) so the served
  // /evidence-screenshots + /generated-media are the same data/ tree the render lanes
  // and proof tools write into. Without this the server invents server/data and every
  // produced artifact 404s.
  SOLOMON_RUNTIME_ROOT: process.env.SOLOMON_RUNTIME_ROOT || ROOT,
  // The evidence egress proxy resolves DOZENS of hostnames per captured page through libuv's DNS
  // threadpool (default 4) — widen it so a burst of CONNECTs doesn't serialize behind slow resolvers.
  UV_THREADPOOL_SIZE: process.env.UV_THREADPOOL_SIZE || '16',
  SOLOMON_MODE: process.env.SOLOMON_MODE || 'local',
  SOLOMON_EXECUTION_MODE: process.env.SOLOMON_EXECUTION_MODE || 'standard',
  // Approve the research/answer channels BY NAME — without this a dev runtime is fail-closed offline.
  SOLOMON_ALLOW_EXTERNAL_NETWORK: process.env.SOLOMON_ALLOW_EXTERNAL_NETWORK || '1',
  SOLOMON_APPROVED_OUTBOUND_CHANNELS: process.env.SOLOMON_APPROVED_OUTBOUND_CHANNELS || 'search,external-llm,rest',
  // 8GB anti-thrash: pin reasoning + classification to the fast small model (locked decision).
  SOLOMON_OLLAMA_MODEL: process.env.SOLOMON_OLLAMA_MODEL || 'qwen3:0.6b',
  SOLOMON_OLLAMA_CLASSIFIER_MODEL: process.env.SOLOMON_OLLAMA_CLASSIFIER_MODEL || 'qwen3:0.6b',
  // Commercial-safe coder so codegen reports COMPETENT and actually uses it.
  SOLOMON_LOCAL_CODING_MODEL: process.env.SOLOMON_LOCAL_CODING_MODEL || 'qwen2.5-coder:7b',
  SOLOMON_LOCAL_CODING_MODEL_URL: process.env.SOLOMON_LOCAL_CODING_MODEL_URL || process.env.SOLOMON_OLLAMA_ENDPOINT || 'http://127.0.0.1:11434',
  // Real budget for a 7B coder at ~8 tok/s (the 18s low-memory default always fell back).
  SOLOMON_CODEGEN_MODEL_TIMEOUT_MS: process.env.SOLOMON_CODEGEN_MODEL_TIMEOUT_MS || '240000',
};

console.log('[dev-server] launching backend with launcher-grade runtime env (models pinned: '
  + `${env.SOLOMON_OLLAMA_MODEL} reasoning, ${env.SOLOMON_LOCAL_CODING_MODEL} coding)`);

// WARM + PIN the routing model RESIDENT (keep_alive -1). Measured failure without this: under dev-stack
// memory pressure the 0.6b gets evicted, a cold reload takes >40s, the semantic planner times out, and
// routing degrades to keyword matching → the "I can research and advise…" menu boilerplate. The model is
// ~1GB resident — the locked 8GB decision is that it STAYS loaded. Fire-and-forget; a failure only logs.
const ollamaEndpoint = (env.SOLOMON_OLLAMA_ENDPOINT || 'http://127.0.0.1:11434').replace(/\/$/, '');
fetch(`${ollamaEndpoint}/api/generate`, {
  method: 'POST',
  body: JSON.stringify({ model: env.SOLOMON_OLLAMA_MODEL, prompt: 'ok', think: false, stream: false, keep_alive: -1, options: { num_predict: 2 } }),
}).then(() => console.log(`[dev-server] ${env.SOLOMON_OLLAMA_MODEL} warmed + pinned resident (keep_alive -1)`))
  .catch((error) => console.warn(`[dev-server] model warm-up failed (${error?.message ?? error}) — first turn will pay the cold load`));

const child = spawn(
  process.execPath,
  ['--experimental-sqlite', join(ROOT, 'server', 'node_modules', 'tsx', 'dist', 'cli.mjs'), 'src/index.ts'],
  { cwd: join(ROOT, 'server'), stdio: 'inherit', env },
);
child.on('exit', (code) => process.exit(code ?? 0));
child.on('error', (error) => {
  console.error(`[dev-server] failed to launch: ${error.message}`);
  process.exit(1);
});
