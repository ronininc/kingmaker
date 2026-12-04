// Call detection for the addressee check — "is the operator on a call right now?"
//
// The packaged helper `solomon-audio-activity` (server/voice-sidecar/audio_activity.swift)
// reports, as EVENTS, which processes are running audio input / output (Core Audio process
// objects, macOS 14.2+). A call — Zoom, Meet in a browser, FaceTime, Teams, WhatsApp,
// Discord — is a process OTHER than Solomon capturing the microphone while playing audio.
// Input alone (Siri listening, dictation, a voice memo) is not a call.
//
// No audio is read; only process ids, bundle ids and two booleans. Unknown (no helper, older
// macOS, helper died) is `onCall: null`, which the classifier treats as "not known to be on a call".

import { spawn as nodeSpawn } from 'node:child_process';
import { existsSync as nodeExistsSync } from 'node:fs';

/**
 * Pure: the call state from the helper's process rows.
 * @param {Array<{pid:number,bundle?:string,input?:boolean,output?:boolean}>} processes
 * @param {{ownPids?: Set<number>, ownBundlePrefixes?: string[]}} own  Solomon's own processes
 */
export function callStateFrom(processes, { ownPids = new Set(), ownBundlePrefixes = [] } = {}) {
  const rows = Array.isArray(processes) ? processes : [];
  const others = rows.filter((p) => p && Number.isFinite(p.pid) && !ownPids.has(p.pid)
    && !ownBundlePrefixes.some((prefix) => prefix && String(p.bundle || '').startsWith(prefix)));
  const duplex = others.filter((p) => p.input === true && p.output === true);
  return {
    onCall: duplex.length > 0,
    apps: [...new Set(duplex.map((p) => p.bundle || `pid:${p.pid}`))].sort(),
    micInUseElsewhere: others.some((p) => p.input === true),
  };
}

/**
 * Supervise the helper. `onChange(state)` fires only when the call state changes.
 * @param {object} deps
 * @param {string} deps.executable
 * @param {() => Set<number>} [deps.ownPids]
 * @param {string[]} [deps.ownBundlePrefixes]
 */
export function createAudioActivityMonitor({ executable, spawn = nodeSpawn, existsSync = nodeExistsSync, ownPids = () => new Set(), ownBundlePrefixes = [], onChange = () => {}, log = () => {} } = {}) {
  const UNKNOWN = Object.freeze({ onCall: null, apps: [], micInUseElsewhere: null });
  let child = null;
  let buffer = '';
  let state = UNKNOWN;
  let reason = 'not_started';

  const set = (next) => {
    const changed = next.onCall !== state.onCall || next.apps.join('|') !== state.apps.join('|');
    state = next;
    if (changed) { try { onChange(state); } catch { /* observation only */ } }
  };

  function handleLine(line) {
    let msg;
    try { msg = JSON.parse(line); } catch { return; }
    if (msg?.event === 'unsupported') { reason = String(msg.reason || 'unsupported'); log('[call]', { event: 'unsupported', reason }); set(UNKNOWN); return; }
    if (msg?.event !== 'audio_activity') return;
    let pids = new Set();
    try { pids = ownPids() || new Set(); } catch { /* exclude nothing extra */ }
    reason = 'watching';
    set(callStateFrom(msg.processes, { ownPids: pids, ownBundlePrefixes }));
  }

  function start() {
    if (child) return { ok: true, already: true };
    if (!executable || !existsSync(executable)) { reason = 'helper_not_installed'; set(UNKNOWN); return { ok: false, reason }; }
    try {
      child = spawn(executable, [], { stdio: ['pipe', 'pipe', 'ignore'] });
    } catch (e) { child = null; reason = 'spawn_failed'; return { ok: false, reason, detail: String(e?.message || e).slice(0, 120) }; }
    reason = 'starting';
    child.stdout?.setEncoding?.('utf8');
    child.stdout?.on('data', (chunk) => {
      buffer += String(chunk);
      let i;
      while ((i = buffer.indexOf('\n')) >= 0) { const line = buffer.slice(0, i); buffer = buffer.slice(i + 1); if (line.trim()) handleLine(line); }
    });
    child.on('exit', (code) => { child = null; buffer = ''; reason = `exited:${code ?? 'signal'}`; set(UNKNOWN); log('[call]', { event: 'helper_exit', code }); });
    child.on('error', () => { child = null; reason = 'spawn_error'; set(UNKNOWN); });
    return { ok: true };
  }

  function stop() {
    const c = child;
    child = null;
    try { c?.stdin?.end(); } catch { /* */ }
    try { c?.kill?.(); } catch { /* */ }
    reason = 'stopped';
    set(UNKNOWN);
  }

  return { start, stop, handleLine, state: () => state, status: () => ({ running: !!child, reason, ...state }) };
}
