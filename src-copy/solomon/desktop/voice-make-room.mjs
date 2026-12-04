import { execFile } from 'node:child_process';

// MAKE ROOM BEFORE KOKORO LOADS (8 GB M3, often 5-6 GB of swap in use).
//
// Loading the Kokoro Neural Engine server, and its first reply, page ~hundreds of MB in. When the machine is
// already under memory pressure that load competes with whatever local LLM is still resident, and the voice
// is what loses (a 112 s model load, 2026-09-27 18:18). Before the load — and before the first reply — read
// the kernel's own pressure figures (one cheap sysctl), and only when pressure is high ask Ollama to unload
// the models SOLOMON ITSELF loaded that a reply does not need right now (the reasoning tier, qwen3:1.7b;
// voice turns are pinned to qwen3:0.6b anyway, see server/src/runtime/voice-model-pin.ts).
//
// Hard limits:
//   · Only Ollama's own API on 127.0.0.1:11434 (keep_alive: 0). No process is ever signalled or killed —
//     whisper-server in particular is never touched (its Metal cold compile costs ~52 s).
//   · Ollama does not record WHO loaded a model. Ownership is Solomon's configured roster: a model is
//     released only when it is in Solomon's releasable set, not in the keep set, and not pinned forever
//     (keep_alive -1 — Solomon never pins that way, so a forever pin is someone else's). Anything else,
//     or any unreadable figure, means "can't tell" → nothing is unloaded.
//   · Fail-soft and bounded: an unreachable Ollama or sysctl costs at most a couple of seconds, never a reply.

export const OLLAMA_LOOPBACK = 'http://127.0.0.1:11434';
const NEVER_TOUCH = /whisper/i;
const off = (v) => /^(?:0|false|off|no)$/i.test(String(v ?? '').trim());
const norm = (name) => String(name || '').trim().toLowerCase().replace(/:latest$/, '');
const list = (v) => String(v || '').split(',').map((s) => s.trim()).filter(Boolean);

/** `sysctl -n vm.swapusage` → MB. Example: "total = 6144.00M  used = 4769.88M  free = 1374.12M  (encrypted)". */
export function parseSwapUsage(text) {
  const unit = { K: 1 / 1024, M: 1, G: 1024 };
  const get = (key) => { const m = new RegExp(`${key}\\s*=\\s*([\\d.]+)([KMG])`, 'i').exec(String(text || '')); return m ? Number(m[1]) * unit[m[2].toUpperCase()] : NaN; };
  return { totalMB: get('total'), usedMB: get('used'), freeMB: get('free') };
}

/**
 * Output of `sysctl -n kern.memorystatus_level vm.swapusage kern.memorystatus_vm_pressure_level` (one line each).
 * The third line is the kernel's own pressure state (1 normal, 2 warning, 4 critical); older callers that read
 * only the first two lines still parse (vmPressureLevel is then null).
 */
export function parseMemoryReadout(stdout) {
  const lines = String(stdout || '').split('\n').map((l) => l.trim()).filter(Boolean);
  const freePercent = Number(lines[0]);
  const swapLine = lines.find((l) => /\btotal\s*=/.test(l)) || '';
  const swap = parseSwapUsage(swapLine || lines.slice(1).join(' '));
  const levelLine = lines.slice(1).find((l) => /^\d+$/.test(l));
  const vmPressureLevel = levelLine === undefined ? null : Number(levelLine);
  const ok = Number.isFinite(freePercent) && freePercent >= 0 && freePercent <= 100 && Number.isFinite(swap.usedMB);
  return { ok, freePercent, swapUsedMB: Math.round(swap.usedMB), swapTotalMB: Math.round(swap.totalMB), vmPressureLevel };
}

const defaultExec = (file, args, opts) => new Promise((resolve, reject) => {
  execFile(file, args, opts, (err, stdout) => (err ? reject(err) : resolve(String(stdout))));
});

/**
 * One cheap sysctl: the kernel's free-memory percentage (memory pressure) and swap in use. `kernelLevel` also
 * reads the kernel's own pressure state (normal / warning / critical) for assessCriticalPressure.
 */
export async function readMemoryPressure({ exec = defaultExec, timeoutMs = 1500, kernelLevel = false } = {}) {
  const t0 = Date.now();
  try {
    const keys = ['kern.memorystatus_level', 'vm.swapusage', ...(kernelLevel ? ['kern.memorystatus_vm_pressure_level'] : [])];
    const out = await exec('/usr/sbin/sysctl', ['-n', ...keys], { timeout: timeoutMs });
    return { ...parseMemoryReadout(out), readMs: Date.now() - t0 };
  } catch (e) {
    return { ok: false, error: String(e?.message || e).slice(0, 60), readMs: Date.now() - t0 };
  }
}

/** High pressure: little free memory, or heavy swap with less than comfortable headroom. Unknown = not high. */
export function assessPressure(p, env = process.env) {
  if (!p?.ok) return { high: false, why: 'unknown' };
  const freeFloor = Number(env.SOLOMON_MEMORY_FREE_FLOOR_PCT) || 25;
  const swapHighMB = Number(env.SOLOMON_SWAP_HIGH_MB) || 4096;
  const swapFreeFloor = Number(env.SOLOMON_SWAP_FREE_FLOOR_PCT) || 45;
  if (p.freePercent < freeFloor) return { high: true, why: `free_${p.freePercent}pct_below_${freeFloor}` };
  if (p.swapUsedMB >= swapHighMB && p.freePercent < swapFreeFloor) return { high: true, why: `swap_${p.swapUsedMB}mb_free_${p.freePercent}pct` };
  return { high: false, why: 'ok' };
}

/**
 * CRITICAL pressure — the bar for letting go of the one resident chat model mid-conversation. "High" above is
 * this 8 GB host's steady state (17-34 % free across every voice turn logged 2026-09-27..10-06), so it cannot be
 * the reason to evict the model the very next utterance needs. Critical is the kernel's own verdict
 * (kern.memorystatus_vm_pressure_level 4) or free memory under SOLOMON_MEMORY_CRITICAL_PCT (default 12).
 * Unknown = not critical (the same rule as assessPressure: never act on a guess).
 */
export function assessCriticalPressure(p, env = process.env) {
  if (!p?.ok) return { critical: false, why: 'unknown' };
  const pin = Number(env.SOLOMON_MEMORY_CRITICAL_PCT);
  const floor = Number.isFinite(pin) && pin >= 0 && pin <= 100 ? pin : 12;
  if (p.vmPressureLevel === 4) return { critical: true, why: 'kernel_pressure_critical' };
  if (p.freePercent < floor) return { critical: true, why: `free_${p.freePercent}pct_below_${floor}` };
  return { critical: false, why: `free_${p.freePercent}pct` };
}

/**
 * Solomon's roster. `release`: models Solomon loads for work a spoken reply does not need (default: the
 * reasoning tier qwen3:1.7b; SOLOMON_RELEASABLE_OLLAMA_MODELS overrides). `keep`: the voice/classifier model.
 */
export function solomonModelRoster(env = process.env) {
  const release = list(env.SOLOMON_RELEASABLE_OLLAMA_MODELS);
  if (!release.length) release.push(env.SOLOMON_REASONING_MODEL || 'qwen3:1.7b');
  const keep = [env.SOLOMON_OLLAMA_MODEL || 'qwen3:0.6b', env.SOLOMON_VOICE_PIN_MODEL, env.SOLOMON_CLASSIFIER_MODEL, ...list(env.SOLOMON_KEEP_OLLAMA_MODELS)].filter(Boolean);
  return { release: new Set(release.map(norm)), keep: new Set(keep.map(norm)) };
}

/** Pure: which resident models to release, and why every other one is kept. */
export function planRelease(resident, roster, now = Date.now()) {
  const release = []; const kept = [];
  for (const m of resident || []) {
    const name = String(m?.name || m?.model || '');
    if (!name) continue;
    const key = norm(name);
    const expires = Date.parse(m?.expires_at || '');
    if (NEVER_TOUCH.test(name)) kept.push({ model: name, why: 'never_whisper' });
    else if (roster.keep.has(key)) kept.push({ model: name, why: 'voice_model' });
    else if (!roster.release.has(key)) kept.push({ model: name, why: 'not_solomons' });
    else if (Number.isFinite(expires) && expires - now > 24 * 3600 * 1000) kept.push({ model: name, why: 'pinned_forever_not_solomons' });
    else release.push(name);
  }
  return { release, kept };
}

async function ollamaJson(fetchImpl, endpoint, path, body, timeoutMs) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs); t.unref?.();
  try {
    const res = await fetchImpl(`${endpoint}${path}`, body === undefined
      ? { method: 'GET', signal: ctrl.signal }
      : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: ctrl.signal });
    if (!res.ok) throw new Error(`http_${res.status}`);
    return await res.json();
  } finally { clearTimeout(t); }
}

/**
 * Check pressure; when high, unload Solomon's releasable models from Ollama (keep_alive 0) and verify.
 * Never throws. Logs `make_room` with what was released and what was kept (and why).
 */
export async function makeRoomForKokoro({ reason = 'before_kokoro_load', log, env = process.env, exec, fetchImpl = globalThis.fetch, now = Date.now, timeoutMs = 1500 } = {}) {
  const note = (data) => { try { log?.('[voice-room]', { event: 'make_room', reason, ...data }); } catch { /* diagnostics only */ } };
  if (off(env.SOLOMON_TTS_MAKE_ROOM)) { note({ skipped: 'disabled' }); return { ok: true, high: false, released: [] }; }
  const pressure = await readMemoryPressure({ exec, timeoutMs });
  const verdict = assessPressure(pressure, env);
  const figures = pressure.ok ? { freePercent: pressure.freePercent, swapUsedMB: pressure.swapUsedMB } : { error: pressure.error || 'unreadable' };
  if (!verdict.high) { note({ high: false, why: verdict.why, ...figures, released: [] }); return { ok: true, high: false, released: [], pressure }; }
  if (typeof fetchImpl !== 'function') { note({ high: true, why: verdict.why, ...figures, released: [], skipped: 'no_fetch' }); return { ok: false, high: true, released: [] }; }
  const endpoint = OLLAMA_LOOPBACK; // fixed loopback: this never reaches any other host
  let resident;
  try { resident = (await ollamaJson(fetchImpl, endpoint, '/api/ps', undefined, timeoutMs))?.models || []; }
  catch (e) { note({ high: true, why: verdict.why, ...figures, released: [], skipped: 'ollama_unreachable', error: String(e?.message || e).slice(0, 40) }); return { ok: false, high: true, released: [] }; }
  const plan = planRelease(resident, solomonModelRoster(env), now());
  const requested = [];
  for (const model of plan.release) {
    try { await ollamaJson(fetchImpl, endpoint, '/api/generate', { model, keep_alive: 0 }, timeoutMs * 2); requested.push(model); }
    catch { /* best effort per model; verified below */ }
  }
  let stillResident = null;
  if (requested.length) {
    try { stillResident = ((await ollamaJson(fetchImpl, endpoint, '/api/ps', undefined, timeoutMs))?.models || []).map((m) => String(m?.name || m?.model || '')); }
    catch { stillResident = null; }
  }
  const released = stillResident ? requested.filter((m) => !stillResident.includes(m)) : [];
  note({ high: true, why: verdict.why, ...figures, released, requested, verified: stillResident !== null, kept: plan.kept });
  return { ok: true, high: true, released, requested, kept: plan.kept, pressure };
}

/**
 * THE THINK STAGE'S RELEASE (voice-pipeline.mjs: "think → release the LLM → speak"). Ollama holds one model
 * at a time on the 8 GB floor (OLLAMA_MAX_LOADED_MODELS=1), so the Solomon model resident when the answer lands
 * is the one that answered — usually the pinned voice model. Unload it (keep_alive 0) and verify with /api/ps.
 *
 * Same hard limits as makeRoomForKokoro: Ollama's own loopback API only, never a process signal, never whisper,
 * never a model outside Solomon's roster, never a forever pin. Unlike makeRoomForKokoro the roster's KEEP set
 * (the voice/classifier model) is releasable here: this is the stage that used it, and the server's next think
 * loads it again. Never throws; bounded by timeoutMs per call.
 */
export async function releaseThinkingModels({ reason = 'think_done', log, env = process.env, fetchImpl = globalThis.fetch, now = Date.now, timeoutMs = 1500 } = {}) {
  const note = (data) => { try { log?.('[voice-room]', { event: 'release_llm', reason, ...data }); } catch { /* diagnostics only */ } };
  if (typeof fetchImpl !== 'function') { note({ released: [], skipped: 'no_fetch' }); return { ok: false, released: [] }; }
  const endpoint = OLLAMA_LOOPBACK; // fixed loopback: this never reaches any other host
  let resident;
  try { resident = (await ollamaJson(fetchImpl, endpoint, '/api/ps', undefined, timeoutMs))?.models || []; }
  catch (e) { note({ released: [], skipped: 'ollama_unreachable', error: String(e?.message || e).slice(0, 40) }); return { ok: false, released: [] }; }
  const roster = solomonModelRoster(env);
  const plan = planRelease(resident, { release: new Set([...roster.release, ...roster.keep]), keep: new Set() }, now());
  const requested = [];
  for (const model of plan.release) {
    try { await ollamaJson(fetchImpl, endpoint, '/api/generate', { model, keep_alive: 0 }, timeoutMs * 2); requested.push(model); }
    catch { /* best effort per model; verified below */ }
  }
  let stillResident = null;
  if (requested.length) {
    try { stillResident = ((await ollamaJson(fetchImpl, endpoint, '/api/ps', undefined, timeoutMs))?.models || []).map((m) => String(m?.name || m?.model || '')); }
    catch { stillResident = null; }
  }
  const released = stillResident ? requested.filter((m) => !stillResident.includes(m)) : [];
  note({ released, requested, verified: stillResident !== null, kept: plan.kept });
  return { ok: true, released, requested, kept: plan.kept };
}
