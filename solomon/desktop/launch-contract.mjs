// LAUNCH CONTRACT — the pure, Electron-free core of Solomon's startup surface.
//
//  1. The live Ronin CRM is usable immediately: main attaches the governed CRM view before the
//     backend is ready; the app later ADOPTS that same view. The bounds helpers here keep the view
//     out of the reserved status strip, so the strip is never covered by the native view.
//  2. A mini status bar shows waking progress. Percent and ETA come from REAL milestones, weighted
//     by the persisted timings of the last few launches (defaults on first launch). Percent never
//     goes backwards and never reads 100 until every stage is resolved; the ETA only counts down.
//  3. One unspoken "ready" notice, exactly once.
//  4. An unspoken list of what is not working, built from existing health data (boot briefing,
//     self-assessment, voice arm results). Nothing here speaks.

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

// Height of the always-reserved strip at the bottom of the window (collapsed bar / status dot).
export const LAUNCH_STRIP_PX = 28;
// The expanded not-working list may grow the strip up to this height.
export const LAUNCH_STRIP_MAX_PX = 220;
export const LAUNCH_HISTORY_KEEP = 5;
export const READY_NOTICE_TITLE = 'Solomon is ready — all systems running';

// Real milestones, in their usual order. `defaultAtMs` = typical offset from launch start on an
// 8 GB M3 under swap; only used until this machine has recorded its own launches.
export const LAUNCH_STAGES = Object.freeze([
  Object.freeze({ key: 'backend_spawned', label: 'Starting the Solomon core', defaultAtMs: 4_000, core: true }),
  Object.freeze({ key: 'listening', label: 'Waiting for the core to listen', defaultAtMs: 75_000, core: true }),
  Object.freeze({ key: 'surface_ready', label: 'Loading the Solomon surface', defaultAtMs: 90_000, core: true }),
  Object.freeze({ key: 'health_known', label: 'Checking system health', defaultAtMs: 95_000 }),
  Object.freeze({ key: 'wake_armed', label: 'Arming the wake word', defaultAtMs: 110_000, voice: true }),
  Object.freeze({ key: 'stt_ready', label: 'Warming Whisper', defaultAtMs: 135_000, voice: true }),
  Object.freeze({ key: 'tts_ready', label: 'Warming the Kokoro voice', defaultAtMs: 136_000, voice: true }),
  Object.freeze({ key: 'model_warmed', label: 'Warming the reasoning model', defaultAtMs: 150_000 }),
]);
const STAGE_KEYS = LAUNCH_STAGES.map((s) => s.key);
// What the operator should read when a voice stage is the slow or failed one. Names the actual runtime, so a
// slow Kokoro load is never reported as Whisper (2026-09-28: "stt_ready still warming after 260s" while
// Whisper had been ready for minutes and Kokoro was the 311 s load).
export const VOICE_STAGE_SUBJECT = Object.freeze({
  wake_armed: 'wake word',
  stt_ready: 'speech recognition (Whisper)',
  tts_ready: 'voice output (Kokoro)',
});
export function voiceStageStillWarming(key, deadlineMs) {
  return `${VOICE_STAGE_SUBJECT[key] || key} still warming after ${Math.round(deadlineMs / 1000)}s`;
}
const RESOLVED = new Set(['done', 'failed', 'skipped']);

// ── persisted timings ────────────────────────────────────────────────────────────────────────
export function loadLaunchHistory(file) {
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'));
    const runs = Array.isArray(parsed?.runs) ? parsed.runs : [];
    return runs.filter((r) => r && typeof r === 'object' && r.offsets && typeof r.offsets === 'object').slice(-LAUNCH_HISTORY_KEEP);
  } catch { return []; }
}
export function saveLaunchHistory(file, runs) {
  try {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify({ version: 1, runs: runs.slice(-LAUNCH_HISTORY_KEEP) }, null, 2), 'utf8');
    return true;
  } catch { return false; }
}
export function appendLaunchRun(runs, offsets, at = new Date().toISOString()) {
  const clean = {};
  for (const key of STAGE_KEYS) {
    const v = Number(offsets?.[key]);
    if (Number.isFinite(v) && v >= 0) clean[key] = Math.round(v);
  }
  return [...(Array.isArray(runs) ? runs : []), { at, offsets: clean }].slice(-LAUNCH_HISTORY_KEEP);
}

/** Expected offset (ms from launch start) per stage: mean of recorded launches, else the default. */
export function expectedStageOffsets(runs = []) {
  const out = {};
  for (const stage of LAUNCH_STAGES) {
    const seen = (Array.isArray(runs) ? runs : []).map((r) => Number(r?.offsets?.[stage.key])).filter((v) => Number.isFinite(v) && v >= 0);
    out[stage.key] = seen.length ? seen.reduce((a, b) => a + b, 0) / seen.length : stage.defaultAtMs;
  }
  return out;
}

/** Stage weights = the expected time each stage takes after the one before it (min 500 ms). */
export function stagePlan(runs = []) {
  const offsets = expectedStageOffsets(runs);
  const ordered = [...LAUNCH_STAGES].sort((a, b) => offsets[a.key] - offsets[b.key] || STAGE_KEYS.indexOf(a.key) - STAGE_KEYS.indexOf(b.key));
  let prev = 0;
  const plan = ordered.map((stage) => {
    const at = Math.max(offsets[stage.key], prev);
    const weight = Math.max(500, at - prev);
    const entry = { key: stage.key, label: stage.label, startAt: prev, at, weight };
    prev = at;
    return entry;
  });
  const total = plan.reduce((a, p) => a + p.weight, 0);
  return { plan, total };
}

/**
 * Progress from real milestones. `frac` = weight of resolved stages + partial credit for the
 * earliest pending stage (capped at 90% of its weight, so an overdue stage stalls instead of
 * finishing on its own). ETA = the expected time still owed = total × (1 − frac), so the ETA
 * falls exactly one second per second while a stage is on time and plateaus when it is late.
 */
export function computeProgress({ plan, total }, states, elapsedMs, previous = null) {
  let frac = 0;
  let current = null;
  for (const p of plan) {
    if (RESOLVED.has(states[p.key])) { frac += p.weight; continue; }
    if (!current) {
      current = p;
      const into = Math.max(0, elapsedMs - p.startAt);
      frac += Math.min(0.9, into / p.weight) * p.weight;
    }
  }
  frac = total > 0 ? frac / total : 1;
  const allResolved = plan.every((p) => RESOLVED.has(states[p.key]));
  if (previous && Number.isFinite(previous.frac)) frac = Math.max(frac, previous.frac);
  if (!allResolved) frac = Math.min(frac, 0.995);
  const percent = allResolved ? 100 : Math.min(99, Math.floor(frac * 100));
  let etaMs = allResolved ? 0 : Math.max(1_000, Math.round(total * (1 - frac)));
  if (previous && Number.isFinite(previous.etaMs) && !allResolved) etaMs = Math.min(etaMs, Math.max(1_000, previous.etaMs));
  const overdue = !!current && elapsedMs > current.at;
  return { frac, percent, etaMs, allResolved, currentKey: current?.key ?? null, currentLabel: current?.label ?? null, overdue };
}

export function formatEta(ms) {
  const s = Math.max(0, Math.ceil(Number(ms || 0) / 1000));
  if (s <= 0) return '';
  if (s < 60) return `~${s}s left`;
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `~${m}m ${String(r).padStart(2, '0')}s left`;
}

// ── bounds: the native CRM view never covers the reserved strip ─────────────────────────────
export function clampStripHeight(px) {
  const n = Math.round(Number(px));
  if (!Number.isFinite(n)) return LAUNCH_STRIP_PX;
  return Math.max(LAUNCH_STRIP_PX, Math.min(LAUNCH_STRIP_MAX_PX, n));
}
export function statusStripBounds(content, stripPx = LAUNCH_STRIP_PX) {
  const width = Math.max(0, Math.floor(Number(content?.width) || 0));
  const height = Math.max(0, Math.floor(Number(content?.height) || 0));
  const strip = Math.min(height, clampStripHeight(stripPx));
  return { x: 0, y: height - strip, width, height: strip };
}
/** Full-window CRM bounds at launch: everything except the strip. */
export function prewakeCrmBounds(content, stripPx = LAUNCH_STRIP_PX) {
  const strip = statusStripBounds(content, stripPx);
  return { x: 0, y: 0, width: strip.width, height: Math.max(0, strip.y) };
}
/** Clamp any requested view rectangle so it ends above the strip (zero height when no room). */
export function clampAboveStrip(rect, content, stripPx = LAUNCH_STRIP_PX) {
  const strip = statusStripBounds(content, stripPx);
  const limitW = strip.width;
  const limitBottom = strip.y;
  const r = rect && typeof rect === 'object' ? rect : prewakeCrmBounds(content, stripPx);
  const raw = ['x', 'y', 'width', 'height'].map((k) => Math.round(Number(r[k])));
  if (!raw.every(Number.isFinite)) return prewakeCrmBounds(content, stripPx);
  const x = Math.max(0, Math.min(Math.max(0, limitW - 1), raw[0]));
  const y = Math.max(0, Math.min(limitBottom, raw[1]));
  const width = Math.max(0, Math.min(limitW - x, raw[2]));
  const height = Math.max(0, Math.min(limitBottom - y, raw[3]));
  return { x, y, width, height };
}
export function rectsOverlap(a, b) {
  if (!a || !b || a.width <= 0 || a.height <= 0 || b.width <= 0 || b.height <= 0) return false;
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

/** Reuse decision for the governed live-web view: same service + live view → reuse (and, if it
 *  was attached pre-wake and not yet claimed, this reuse IS the app's adoption). */
export function liveWebReuseDecision(active, serviceId) {
  const live = !!(active && active.view && active.service?.id === serviceId && !active.view.webContents?.isDestroyed?.());
  return { reuse: live, adopting: live && active.prewake === true && active.adopted !== true };
}

/** Voice stages left unarmed because the operator muted the mic — shown, never counted as not working. */
export const VOICE_MUTED_REASON = 'mic muted by you — tap the mic to turn voice on';

// ── the unspoken not-working list ─────────────────────────────────────────────────────────────
// Self-assessment rows that are not "a running system that is broken": scouted candidates, the dev
// tree's packaging posture, warming/untested states, optional cloud add-ons, and the voice layer
// (voice truth comes from the live arm stages instead).
const OPTIONAL_WEAKNESS_IDS = new Set(['inference:no-cloud-escalation', 'grounding:thin-news-lane', 'grounding:semantic-rerank-inert']);
const NOT_BROKEN_STATUSES = new Set(['NOT_TESTED', 'STARTING', 'unreported', 'unverified', 'unpackaged', 'immature', 'external-runtime-present', 'external-runtime-not-installed']);
// The operator's own security choices — a posture, never "not working" (operator rule 2026-09-28).
const OPERATOR_SECURITY_FLAGS = new Set(['SAFE_MODE', 'SAFE_MODE_LOCAL_ONLY', 'SOVEREIGN_LOCAL_OWNER', 'ACCOUNT_AUTH_ENFORCED']);

/**
 * Mirror of the server's isNonActionableWeakness (self-assessment-engine.ts): rows that are facts about a
 * personal sovereign install, not broken features — scout verdicts on candidate tools, public-SaaS / PCI /
 * signed-release blockers, optional add-ons, the operator's security flags, separately-installed runtimes.
 * Kept here too so an older server's WARN rows can never put them on the not-working list.
 */
export function isNotAFailure(w) {
  const id = String(w?.id ?? '');
  const status = String(w?.status ?? '');
  if (id.startsWith('capabilities:scout:')) return true;
  if (OPTIONAL_WEAKNESS_IDS.has(id)) return true;
  if (id.startsWith('runtime-health:release-blocker:')) return true;
  if (id === 'runtime-health:safe-mode') return true;
  if (id.startsWith('runtime-health:flag:') && OPERATOR_SECURITY_FLAGS.has(status)) return true;
  if (NOT_BROKEN_STATUSES.has(status)) return true;
  return false;
}

function shortReason(value, max = 48) {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function briefingItems(briefing) {
  if (!briefing || typeof briefing !== 'object') return [];
  const hard = Array.isArray(briefing.hardBlockingWarnings) ? briefing.hardBlockingWarnings : [];
  const soft = Array.isArray(briefing.blockingWarnings) ? briefing.blockingWarnings : [];
  const items = [];
  for (const raw of [...new Set([...hard, ...soft])]) {
    const text = String(raw ?? '');
    if (!text) continue;
    if (/previous work is unknown/i.test(text)) continue; // no history yet is not a broken system
    if (/internet is not validated/i.test(text)) items.push({ id: 'internet-research', label: 'internet research', reason: 'gateway not validated' });
    else if (/local ai is unavailable/i.test(text)) items.push({ id: 'reasoning-model', label: 'reasoning model', reason: 'local AI unavailable' });
    else items.push({ id: `briefing:${text.slice(0, 40)}`, label: shortReason(text, 60), reason: hard.includes(raw) ? 'needs attention' : 'warning' });
  }
  return items;
}

function selfAssessmentItems(assessment) {
  const rows = Array.isArray(assessment?.weaknesses) ? assessment.weaknesses : [];
  const items = [];
  for (const w of rows) {
    if (!w || typeof w !== 'object') continue;
    const id = String(w.id ?? '');
    const status = String(w.status ?? '');
    if (w.severity === 'INFO') continue;
    if (isNotAFailure(w)) continue;
    if (w.layer === 'voice') continue;
    if (w.layer === 'capabilities' && id.startsWith('capabilities:scout:')) continue;
    if (id.startsWith('grounding:searxng')) {
      items.push({ id: 'web-search', label: 'web search', reason: status === 'NOT_CONFIGURED' ? 'SearXNG not configured' : `SearXNG ${shortReason(status, 30)}` });
      continue;
    }
    items.push({ id, label: shortReason(w.label || id, 48), reason: shortReason(status, 32) });
  }
  return items;
}

function stageItems(stages) {
  const items = [];
  const get = (k) => stages?.[k] ?? {};
  const core = LAUNCH_STAGES.filter((s) => s.core).map((s) => get(s.key)).find((s) => s.state === 'failed');
  if (core) items.push({ id: 'core', label: 'Solomon core', reason: shortReason(core.reason || 'did not start') });
  // Name the voice stage that is actually failing: the first failed one, in pipeline order. The reason
  // strings already name the runtime (VOICE_STAGE_SUBJECT), so the list never blames the wrong part.
  // A mic the operator muted is their choice, not a broken system (operator rule 2026-09-28).
  const voiceStage = LAUNCH_STAGES.filter((s) => s.voice).find((s) => (get(s.key).state === 'failed' || get(s.key).state === 'skipped') && get(s.key).reason !== VOICE_MUTED_REASON);
  if (voiceStage) {
    const voice = get(voiceStage.key);
    items.push({ id: 'voice', label: voiceStage.key === 'tts_ready' ? 'voice output' : 'voice', reason: shortReason(voice.reason || 'not armed', 60) });
  }
  const model = get('model_warmed');
  if (model.state === 'failed') items.push({ id: 'reasoning-model', label: 'reasoning model', reason: shortReason(model.reason || 'warm-up failed') });
  const health = get('health_known');
  if (health.state === 'failed') items.push({ id: 'health-check', label: 'health check', reason: shortReason(health.reason || 'unavailable') });
  return items;
}

// Items main raises itself for something that needs the owner (e.g. the Chrome connector asking for one
// click in Chrome, desktop/chrome-extension-update.mjs). Shape-checked; never spoken.
function attentionItems(attention) {
  return (Array.isArray(attention) ? attention : [])
    .filter((a) => a && typeof a.id === 'string' && a.id && typeof a.label === 'string')
    .map((a) => ({ id: a.id, label: shortReason(a.label, 48), reason: shortReason(a.reason || 'needs attention', 96) }));
}

/**
 * The visible, UNSPOKEN list of anything not functional. Pure: built from existing health data.
 * `healthKnown` false means we could not read health — the list then never claims a clean bill.
 */
export function buildBrokenList({ briefing = null, selfAssessment = null, stages = {}, healthKnown = false, attention = [] } = {}) {
  const seen = new Set();
  const items = [];
  for (const item of [...stageItems(stages), ...briefingItems(briefing), ...selfAssessmentItems(selfAssessment), ...attentionItems(attention)]) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    items.push(item);
  }
  const summary = items.length
    ? `${items.length} not working: ${items.map((i) => `${i.label} (${i.reason})`).join(', ')}`
    : healthKnown ? 'Nothing broken — all systems running' : 'Health not checked yet';
  return { items, summary, clean: items.length === 0 && healthKnown };
}

/** Same GREEN/YELLOW/RED rule the spoken startup line uses (finalizeVoiceArm) — read, never spoken here. */
export function healthCondition(briefing) {
  const known = !!(briefing && Array.isArray(briefing.blockingWarnings));
  if (!known) return 'YELLOW';
  const hard = Array.isArray(briefing.hardBlockingWarnings) ? briefing.hardBlockingWarnings : briefing.blockingWarnings;
  if (hard.length > 0) return 'RED';
  return briefing.blockingWarnings.length > 0 ? 'YELLOW' : 'GREEN';
}

// ── voice arm → stages ──────────────────────────────────────────────────────────────────────────
const ARM_WARMING = new Set(['speech_runtime_warming', 'wake_runtime_warming']);
export function armFailureReason(result) {
  if (!result || result.ok) return null;
  const reason = String(result.reason ?? '');
  if (!reason || ARM_WARMING.has(reason) || reason === 'UNAUTHORIZED_WINDOW') return null;
  if (reason === 'NOT_READY') return 'microphone not ready (permission or opt-in)';
  if (reason.startsWith('RUNTIME_UNVERIFIED')) return 'voice runtime unverified';
  if (reason === 'wake_runtime_error') return 'wake runtime error';
  if (reason === 'wake_runtime_unavailable') return 'wake runtime unavailable';
  return `warm-up failed: ${reason}`;
}

// ── controller ──────────────────────────────────────────────────────────────────────────────────
export function createLaunchController({
  now = () => Date.now(),
  history = [],
  emit = () => {},
  notify = () => {},
  persist = () => {},
  fetchHealth = async () => ({ briefing: null, selfAssessment: null, errors: ['no health source'] }),
  schedule = (fn, ms) => { const t = setTimeout(fn, ms); t?.unref?.(); return t; },
  voiceDeadlineMs = 260_000, // > the Kokoro server start cap (240 s, loading-aware) so a slow-but-healthy load is not called failed
  isVoiceMuted = () => false, // read once at the voice deadline: a muted mic never tried to arm
  log = () => {},
} = {}) {
  const planned = stagePlan(history);
  const stages = Object.fromEntries(LAUNCH_STAGES.map((s) => [s.key, { state: 'pending', reason: null, atMs: null }]));
  let t0 = null;
  let progress = null;
  let health = { briefing: null, selfAssessment: null, known: false, errors: [] };
  let ready = false;
  let fatal = null;
  let notice = null;
  let noticeCount = 0;
  let finalizing = false;
  let armAttempted = false;
  let voiceDeadlineArmed = false;
  let healthInFlight = null;
  const attention = new Map();

  const states = () => Object.fromEntries(Object.entries(stages).map(([k, v]) => [k, v.state]));
  const elapsed = () => (t0 == null ? 0 : Math.max(0, now() - t0));
  const allResolved = () => Object.values(stages).every((s) => RESOLVED.has(s.state));

  function snapshot() {
    const p = computeProgress(planned, states(), elapsed(), progress);
    progress = p;
    const broken = buildBrokenList({ briefing: health.briefing, selfAssessment: health.selfAssessment, stages, healthKnown: health.known, attention: [...attention.values()] });
    const shownReady = ready && !fatal;
    return {
      startedAt: t0,
      elapsedMs: elapsed(),
      percent: shownReady ? 100 : Math.min(p.percent, 99),
      etaMs: shownReady ? 0 : p.etaMs,
      etaText: shownReady ? '' : (p.overdue ? 'taking longer than usual' : formatEta(p.etaMs)),
      stageLabel: fatal ? 'Solomon could not start' : shownReady ? 'All available systems running' : (p.currentLabel ?? 'Finishing up'),
      overdue: p.overdue,
      ready: shownReady,
      fatal,
      notice,
      condition: health.known ? healthCondition(health.briefing) : 'YELLOW',
      healthKnown: health.known,
      broken: broken.items,
      brokenSummary: broken.summary,
      clean: broken.clean,
      stages: LAUNCH_STAGES.map((s) => ({ key: s.key, label: s.label, state: stages[s.key].state, reason: stages[s.key].reason })),
      stripPx: LAUNCH_STRIP_PX,
    };
  }
  const push = () => { try { emit(snapshot()); } catch { /* presentation only */ } };

  function start() { if (t0 == null) { t0 = now(); push(); } return api; }

  function mark(key, outcome = 'done', reason = null) {
    const stage = stages[key];
    if (!stage || !RESOLVED.has(outcome)) return false;
    if (stage.state === 'done') return false; // done is final
    if (stage.state === outcome && stage.reason === reason) return false;
    // failed/skipped may be upgraded to done (e.g. an operator re-arm succeeded later)
    stage.state = outcome;
    stage.reason = outcome === 'done' ? null : (reason ? String(reason).slice(0, 120) : null);
    if (outcome === 'done') stage.atMs = elapsed();
    log({ event: 'launch_stage', stage: key, outcome, reason: stage.reason, atMs: elapsed() });
    maybeFinish();
    push();
    return true;
  }

  function markVoice(outcome, reason) {
    for (const s of LAUNCH_STAGES.filter((x) => x.voice)) if (stages[s.key].state !== 'done') mark(s.key, outcome, reason);
    if (stages.model_warmed.state === 'pending') mark('model_warmed', 'skipped', 'runs after the voice arms');
  }

  function noteArmAttempt() { armAttempted = true; }

  /** The same milestones the arming UI receives (emitArmProgress). */
  function noteArmProgress(patch) {
    if (!patch || typeof patch !== 'object') return;
    if (patch.phase === 'arming' && patch.wake === 'loading') noteArmAttempt();
    if (patch.wake === 'ready') mark('wake_armed', 'done');
    if (patch.wake === 'failed') mark('wake_armed', 'failed', 'wake failed');
    if (patch.stt === 'ready') mark('stt_ready', 'done');
    if (patch.stt === 'failed') mark('stt_ready', 'failed', 'speech recognition (Whisper) warm-up failed');
    if (patch.tts === 'ready') mark('tts_ready', 'done');
    if (patch.tts === 'failed') mark('tts_ready', 'failed', 'voice output (Kokoro) warm-up failed');
    if ((patch.stt === 'failed' || patch.tts === 'failed') && stages.model_warmed.state === 'pending') mark('model_warmed', 'skipped', 'runs after the voice arms');
  }

  /** Result of the arm IPC — definitive failures resolve the voice stages honestly. */
  function noteArmResult(result) {
    armAttempted = true;
    const reason = armFailureReason(result);
    if (reason) markVoice('failed', reason);
  }

  async function refreshHealth() {
    if (healthInFlight) return healthInFlight;
    healthInFlight = (async () => {
      let r = null;
      try { r = await fetchHealth(); } catch (e) { r = { briefing: null, selfAssessment: null, errors: [String(e?.message ?? e)] }; }
      const briefing = r?.briefing && typeof r.briefing === 'object' ? r.briefing : null;
      const selfAssessment = r?.selfAssessment && typeof r.selfAssessment === 'object' ? r.selfAssessment : null;
      const known = !!(briefing || selfAssessment);
      health = { briefing, selfAssessment, known, errors: Array.isArray(r?.errors) ? r.errors : [] };
      if (known) mark('health_known', 'done');
      else mark('health_known', 'failed', health.errors[0] || 'health endpoints unreachable');
      push();
    })().finally(() => { healthInFlight = null; });
    return healthInFlight;
  }

  function surfaceReady() {
    mark('surface_ready', 'done');
    void refreshHealth();
    if (!voiceDeadlineArmed) {
      voiceDeadlineArmed = true;
      // ONE one-shot deadline (not a poll): voice stages still pending by then resolve honestly.
      schedule(() => {
        // Each still-pending stage is resolved with ITS OWN name, so the notice points at the slow runtime.
        const pending = LAUNCH_STAGES.filter((s) => s.voice && stages[s.key].state === 'pending');
        let muted = false;
        if (!armAttempted) { try { muted = isVoiceMuted() === true; } catch { muted = false; } }
        for (const s of pending) {
          if (muted) mark(s.key, 'skipped', VOICE_MUTED_REASON);
          else mark(s.key, 'failed', armAttempted ? voiceStageStillWarming(s.key, voiceDeadlineMs) : 'voice not armed');
        }
        if (pending.length && stages.model_warmed.state === 'pending') mark('model_warmed', 'skipped', 'runs after the voice arms');
        if (stages.model_warmed.state === 'pending') mark('model_warmed', 'failed', `not warm after ${Math.round(voiceDeadlineMs / 1000)}s`);
      }, voiceDeadlineMs);
    }
  }

  function failFatal(message) {
    fatal = String(message || 'startup failed').slice(0, 200);
    for (const s of LAUNCH_STAGES) if (stages[s.key].state === 'pending') { stages[s.key].state = 'failed'; stages[s.key].reason = s.core ? fatal : 'core did not start'; }
    log({ event: 'launch_fatal', reason: fatal });
    push();
  }

  function maybeFinish() {
    if (ready || finalizing || fatal || !allResolved()) return;
    finalizing = true;
    // One last health read so the list reflects the final state, then the single ready notice.
    void refreshHealth().finally(() => {
      finalizing = false;
      if (ready || fatal) return;
      ready = true;
      const offsets = Object.fromEntries(Object.entries(stages).filter(([, v]) => v.state === 'done' && v.atMs != null).map(([k, v]) => [k, v.atMs]));
      try { persist(appendLaunchRun(history, offsets)); } catch { /* timings are advisory */ }
      const broken = buildBrokenList({ briefing: health.briefing, selfAssessment: health.selfAssessment, stages, healthKnown: health.known, attention: [...attention.values()] });
      notice = broken.items.length === 0 ? READY_NOTICE_TITLE : `Solomon is ready — ${broken.items.length} not working`;
      if (noticeCount === 0) {
        noticeCount += 1;
        try { notify({ title: notice, body: broken.summary, silent: true }); } catch { /* bar still shows it */ }
      }
      log({ event: 'launch_ready', percent: 100, broken: broken.items.length, noticeCount });
      push();
    });
  }

  /** Raise (item) or clear (null) one owner-attention row by id; pushed at once, never spoken. */
  function setAttention(id, item) {
    const key = String(id ?? '');
    if (!key) return false;
    const before = JSON.stringify(attention.get(key) ?? null);
    if (item && typeof item === 'object') attention.set(key, { ...item, id: key }); else attention.delete(key);
    if (JSON.stringify(attention.get(key) ?? null) === before) return false;
    push();
    return true;
  }

  const api = {
    start, mark, surfaceReady, noteArmAttempt, noteArmProgress, noteArmResult, refreshHealth, failFatal, snapshot, setAttention,
    get noticeCount() { return noticeCount; },
    get plan() { return planned; },
  };
  return api;
}

// ── the pre-backend shell page: a dark backdrop (behind the CRM view) + the mini bar in the strip ──
export function createLaunchShellHtml({ productName = 'Solomon', title = '', body = '', snapshot = null } = {}) {
  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const initial = JSON.stringify(snapshot ?? null).replace(/</g, '\\u003c');
  const html = `<!doctype html>
<html><head><meta charset="utf-8" /><title>${esc(productName)}</title>
<style>
  html,body{margin:0;height:100%;background:#07090d;color:#d8e6e1;font:13px -apple-system,"Segoe UI",sans-serif;overflow:hidden}
  .msg{position:absolute;inset:0 0 ${LAUNCH_STRIP_PX}px 0;display:grid;place-content:center;text-align:center;gap:8px;padding:24px}
  .msg h1{margin:0;font-size:22px;color:#f4f1e8} .msg p{margin:0;color:#8fa9a1;white-space:pre-wrap;max-width:560px}
  #bar{position:fixed;left:0;right:0;bottom:0;height:${LAUNCH_STRIP_PX}px;display:flex;align-items:center;gap:10px;padding:0 12px;box-sizing:border-box;
    background:#04070a;border-top:1px solid #1d3a33;font:11px ui-monospace,Menlo,monospace;letter-spacing:.06em;text-transform:uppercase}
  #dot{width:8px;height:8px;border-radius:50%;background:#e0a84a;flex:0 0 auto}
  #track{flex:0 0 140px;height:4px;background:#14231f;position:relative;overflow:hidden}
  #fill{position:absolute;inset:0 auto 0 0;width:0;background:#e0a84a;transition:width .6s}
  #stage{flex:1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  #pct,#eta{color:#8fa9a1;white-space:nowrap}
</style></head>
<body>
  <div class="msg"><h1>${esc(title)}</h1><p>${esc(body)}</p></div>
  <div id="bar" role="status" aria-live="polite" data-launch-bar="shell">
    <span id="dot"></span><span id="stage">Waking Solomon</span><span id="track"><span id="fill"></span></span><span id="pct">0%</span><span id="eta"></span>
  </div>
<script>
  (function(){
    var snap = null, etaAt = 0;
    function fmt(ms){ var s=Math.max(0,Math.ceil(ms/1000)); if(!s) return ''; if(s<60) return '~'+s+'s left'; var m=Math.floor(s/60), r=s%60; return '~'+m+'m '+(r<10?'0':'')+r+'s left'; }
    function paint(){
      if(!snap) return;
      var col = snap.fatal ? '#ff6b7d' : snap.ready ? '#61e4b8' : '#e0a84a';
      document.getElementById('dot').style.background = col;
      document.getElementById('fill').style.background = col;
      document.getElementById('fill').style.width = (snap.percent||0)+'%';
      document.getElementById('pct').textContent = (snap.percent||0)+'%';
      document.getElementById('stage').textContent = snap.fatal ? ('Solomon could not start — '+snap.fatal) : (snap.notice || snap.stageLabel || '');
      var left = snap.ready || snap.fatal ? 0 : Math.max(1000, (snap.etaMs||0) - (Date.now()-etaAt));
      document.getElementById('eta').textContent = snap.ready || snap.fatal ? '' : (snap.overdue ? 'taking longer than usual' : fmt(left));
    }
    window.__solomonLaunch = function(next){ snap = next; etaAt = Date.now(); paint(); };
    // Local 1 s countdown between milestones (no IPC, no faster loop).
    setInterval(paint, 1000);
    var initial = ${initial};
    if (initial) window.__solomonLaunch(initial);
  })();
</script>
</body></html>`;
  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
}
