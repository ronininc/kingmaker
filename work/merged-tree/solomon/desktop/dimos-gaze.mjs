// Camera gaze for the addressee check, powered by DimOS (server/voice-sidecar/dimos_gaze.py).
//
// OFF BY DEFAULT. Runs only while the operator has turned on "use the camera to see when I'm
// looking at Solomon" (voiceLoop.gazeAddressing) AND voice is armed. DimOS's webcam module
// and YOLO pose person detector run in DimOS's own managed venv, arm's-length (a separate
// process, JSON over stdio), and report a head-facing score only on CHANGE. While the worker
// runs, its last reading IS the current reading; when it is not running, gaze is unknown (null).

import { spawn as nodeSpawn } from 'node:child_process';
import { existsSync as nodeExistsSync } from 'node:fs';

/**
 * @param {object} deps
 * @param {string} deps.python  DimOS venv python
 * @param {string} deps.script  dimos_gaze.py
 * @param {(reading:{looking:boolean,confidence:number,people:number}) => void} [deps.onReading]
 * @param {(status:object) => void} [deps.onStatus]
 */
export function createDimosGaze({ python, script, spawn = nodeSpawn, existsSync = nodeExistsSync, now = () => Date.now(), onReading = () => {}, onStatus = () => {}, log = () => {} } = {}) {
  let child = null;
  let buffer = '';
  let reading = null; // { looking, confidence, people, atMs }
  let status = { state: 'off', reason: 'not_enabled' };

  const setStatus = (next) => { status = next; try { onStatus(status); } catch { /* presentation only */ } };

  function handleLine(line) {
    let msg;
    try { msg = JSON.parse(line); } catch { return; }
    if (msg?.event === 'ready') { setStatus({ state: 'watching', reason: 'dimos_pose', model: msg.model || null }); return; }
    if (msg?.event === 'error') { reading = null; setStatus({ state: 'error', reason: String(msg.reason || 'error'), detail: msg.detail ? String(msg.detail).slice(0, 160) : null }); log('[gaze]', { event: 'error', reason: msg.reason }); return; }
    if (msg?.event !== 'gaze') return;
    const confidence = Math.max(0, Math.min(1, Number(msg.confidence) || 0));
    reading = { looking: msg.looking === true, confidence, people: Number(msg.people) || 0, atMs: now() };
    try { onReading(reading); } catch { /* observation only */ }
  }

  function start() {
    if (child) return { ok: true, already: true };
    if (!python || !existsSync(python)) { setStatus({ state: 'unavailable', reason: 'dimos_not_installed' }); return { ok: false, reason: 'dimos_not_installed' }; }
    if (!script || !existsSync(script)) { setStatus({ state: 'unavailable', reason: 'gaze_worker_missing' }); return { ok: false, reason: 'gaze_worker_missing' }; }
    try {
      child = spawn(python, [script, '--hz', '1'], { stdio: ['pipe', 'pipe', 'ignore'], env: { ...process.env, PYTHONUNBUFFERED: '1', NO_COLOR: '1' } });
    } catch (e) { child = null; setStatus({ state: 'error', reason: 'spawn_failed' }); return { ok: false, reason: 'spawn_failed', detail: String(e?.message || e).slice(0, 120) }; }
    setStatus({ state: 'starting', reason: 'loading_dimos' });
    child.stdout?.setEncoding?.('utf8');
    child.stdout?.on('data', (chunk) => {
      buffer += String(chunk);
      let i;
      while ((i = buffer.indexOf('\n')) >= 0) { const line = buffer.slice(0, i); buffer = buffer.slice(i + 1); if (line.trim()) handleLine(line); }
    });
    child.on('exit', (code) => {
      child = null; buffer = ''; reading = null;
      if (status.state !== 'off') setStatus({ state: status.state === 'error' ? 'error' : 'stopped', reason: status.state === 'error' ? status.reason : `exited:${code ?? 'signal'}` });
      log('[gaze]', { event: 'worker_exit', code });
    });
    child.on('error', () => { child = null; reading = null; setStatus({ state: 'error', reason: 'spawn_error' }); });
    return { ok: true };
  }

  function stop(reason = 'disabled') {
    const c = child;
    child = null;
    reading = null;
    try { c?.stdin?.end(); } catch { /* */ }
    try { c?.kill?.(); } catch { /* */ }
    setStatus({ state: 'off', reason });
  }

  /** The current attention reading for the classifier: a score while the worker runs, else null. */
  function gaze() {
    if (!child || status.state !== 'watching' || !reading) return null;
    return reading.confidence;
  }

  return { start, stop, gaze, handleLine, status: () => ({ ...status, running: !!child, reading }) };
}
