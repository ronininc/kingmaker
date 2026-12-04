// Background presence for the hands-free desktop (tray, global shortcuts, app menu,
// sleep/wake re-arm, close-to-hide, login item), the control-surface event
// subscription, the local-reasoner (Ollama) supervisor, and the System Settings
// privacy-pane allowlist.
//
// No `electron` import: the Electron modules are injected ({app, Tray, Menu,
// globalShortcut, powerMonitor, powerSaveBlocker, nativeImage}) so
// tests/desktop-shell-controls can drive every path with a fake. Every action goes
// through the injected `facade`; nothing here actuates the machine itself.

import { connect } from 'node:net';
import { darwinAppMenuItem } from './app-identity.mjs';

// ── Global shortcuts ─────────────────────────────────────────────────────────
// Work while ANOTHER app is frontmost (the page keydown handler only worked while
// the Solomon window had focus). The period key is written '.' — that is the
// accelerator token Electron parses for it ("Period" is the key's name).
export const SHELL_SHORTCUTS = Object.freeze([
  Object.freeze({ id: 'commit', accelerator: 'CommandOrControl+Shift+Space', label: 'Send what I said / talk' }),
  Object.freeze({ id: 'interrupt', accelerator: 'CommandOrControl+Shift+.', label: 'Interrupt Solomon' }),
  Object.freeze({ id: 'privacyMute', accelerator: 'CommandOrControl+Shift+M', label: 'Privacy mute' }),
  Object.freeze({ id: 'standDown', accelerator: 'CommandOrControl+Shift+Escape', label: 'Stand down' }),
]);

// The app menu spells out "Solomon": role 'appMenu' alone labels its items with app.name, which is the
// npm name "solomon-desktop" (the Electron app is deliberately not renamed — see app-identity.mjs).
const APP_MENU = darwinAppMenuItem();
export const DARWIN_APP_MENU_TEMPLATE = Object.freeze([
  Object.freeze({ ...APP_MENU, submenu: Object.freeze(APP_MENU.submenu.map((entry) => Object.freeze(entry))) }),
  Object.freeze({ role: 'editMenu' }),
  Object.freeze({ role: 'windowMenu' }),
]);

// ── System Settings privacy panes (shell.openExternal allowlist) ─────────────
const PANE_BASE = 'x-apple.systempreferences:com.apple.preference.security?';
export const PERMISSION_PANES = Object.freeze({
  microphone: `${PANE_BASE}Privacy_Microphone`,
  camera: `${PANE_BASE}Privacy_Camera`,
  accessibility: `${PANE_BASE}Privacy_Accessibility`,
  screen: `${PANE_BASE}Privacy_ScreenCapture`,
  automation: `${PANE_BASE}Privacy_Automation`,
  fullDiskAccess: `${PANE_BASE}Privacy_AllFiles`,
  inputMonitoring: `${PANE_BASE}Privacy_ListenEvent`,
  speechRecognition: `${PANE_BASE}Privacy_SpeechRecognition`,
});
const PANE_URIS = new Set(Object.values(PERMISSION_PANES));

/** An allowlisted Privacy_* URI for a pane id (or an exact allowlisted URI), else null. */
export function resolvePermissionPane(id) {
  const value = String(id ?? '').trim();
  if (Object.prototype.hasOwnProperty.call(PERMISSION_PANES, value)) return PERMISSION_PANES[value];
  return PANE_URIS.has(value) ? value : null;
}

// ── Operator-click link opening (replaces the retired orchestrate:execute) ───
// orchestrate:execute used to open any http(s) URL for the renderer, and the renderer's
// voice path (transcript → "Say yes" proposal → next transcript isConfirmation → execute)
// reached it with no owner check: a stranger or a TV saying "go to evil.example" then
// "no, don't do it" (a negation the renderer counted as a yes) opened the page. It is
// now retired for every kind. The operator-CLICK flows (connector OAuth consent, setup
// portals, evidence-source links) use solomon:shell:open-link instead, which opens a
// link only when main itself observed a REAL input gesture (mouseDown / Enter / Space on
// the main window) within LINK_GESTURE_WINDOW_MS, consumes that gesture once, and treats
// any voice transcript delivered after the gesture as voiding it — so a spoken "yes"
// can never ride a stale click. Every decision is appended to a local audit log (host +
// sha256 of the URL, never the URL itself).
export const LINK_GESTURE_WINDOW_MS = 15_000;
const GESTURE_KEYS = new Set(['Enter', ' ', 'Space', 'Spacebar']);

/** Main-side user-gesture token for link opening. `now` is injectable for tests. */
export function createLinkOpenGate({ now = () => Date.now(), windowMs = LINK_GESTURE_WINDOW_MS } = {}) {
  let lastGestureAt = 0;
  return {
    /** Feed every Electron 'input-event' of the authoritative window here. */
    noteInput(input) {
      const type = String(input?.type || '');
      if (type === 'mouseDown' || (type === 'keyDown' && GESTURE_KEYS.has(String(input?.key || '')))) lastGestureAt = now();
    },
    /** A voice transcript reached the renderer: any earlier gesture no longer counts. */
    noteVoiceTranscript() { lastGestureAt = 0; },
    /**
     * Single use: {ok:true, gestureAgeMs} once per gesture, else {ok:false, reason}.
     * `maxAgeMs` can only TIGHTEN the gate's window (window.open uses a shorter one).
     */
    consume({ maxAgeMs } = {}) {
      if (!lastGestureAt) return { ok: false, reason: 'NO_OPERATOR_GESTURE' };
      const age = now() - lastGestureAt;
      lastGestureAt = 0;
      const limit = Number.isFinite(maxAgeMs) && maxAgeMs >= 0 ? Math.min(windowMs, maxAgeMs) : windowMs;
      if (age < 0 || age > limit) return { ok: false, reason: 'OPERATOR_GESTURE_EXPIRED' };
      return { ok: true, gestureAgeMs: age };
    },
  };
}

function looksLikeCustomerData(text) {
  const t = String(text || '');
  return /\b[\w.+-]+@[\w-]+\.[\w.-]+\b/.test(t)
    || /\b\d{3}-\d{2}-\d{4}\b/.test(t)
    || /\b(?:\d[ -]?){13,16}\b/.test(t)
    || /\b\+?\d[\d ().-]{9,}\d\b/.test(t)
    || /customer\s*(context|tier|record)|tenant[_-]?id|risk\s*profile/i.test(t);
}

/**
 * Validate a link action (pure). oauth-authorize: https with a PKCE S256 authorization-code
 * shape (state and code_challenge ≥ 32 chars). open-url: http(s), no credentials, and no
 * customer/personal data in the URL. Anything else is retired to the governed turn.
 */
export function validateLinkAction(action) {
  const a = action && typeof action === 'object' ? action : {};
  const kind = String(a.kind || '');
  if (kind !== 'oauth-authorize' && kind !== 'open-url') return { ok: false, kind: kind.slice(0, 40), reason: 'retired_use_governed_turn' };
  const url = String(a.url || '');
  if (url.length > 4096) return { ok: false, kind, reason: 'BAD_URL' };
  let parsed;
  try { parsed = new URL(url); } catch { return { ok: false, kind, reason: 'BAD_URL' }; }
  if (parsed.username || parsed.password) return { ok: false, kind, reason: 'BAD_URL' };
  if (kind === 'oauth-authorize') {
    if (parsed.protocol !== 'https:'
      || parsed.searchParams.get('response_type') !== 'code'
      || String(parsed.searchParams.get('state') || '').length < 32
      || String(parsed.searchParams.get('code_challenge') || '').length < 32
      || parsed.searchParams.get('code_challenge_method') !== 'S256') return { ok: false, kind, reason: 'BAD_OAUTH_AUTHORIZATION_URL' };
    return { ok: true, kind, url, host: parsed.host, privateWindow: false };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return { ok: false, kind, reason: 'BAD_SCHEME' };
  if (looksLikeCustomerData(url)) return { ok: false, kind, reason: 'PII_BLOCKED' };
  return { ok: true, kind, url, host: parsed.host, privateWindow: true };
}

/**
 * Decide + perform one operator-click link open. `open(url, {privateWindow})` and
 * `audit(row)` are injected; `sha256(text)` hashes the URL for the audit row.
 */
export async function openOperatorLink({ action, gate, open, audit, sha256, isAuthoritative = true, auditContext = null } = {}) {
  const context = auditContext && typeof auditContext === 'object' ? auditContext : {};
  const record = (row) => { try { audit?.({ at: new Date().toISOString(), ...context, ...row }); } catch { /* audit is best-effort local */ } };
  if (!isAuthoritative) { record({ outcome: 'refused', reason: 'UNAUTHORIZED_WINDOW' }); return { ok: false, reason: 'UNAUTHORIZED_WINDOW' }; }
  const checked = validateLinkAction(action);
  const urlSha256 = typeof sha256 === 'function' && typeof action?.url === 'string' ? sha256(action.url) : null;
  if (!checked.ok) {
    record({ outcome: 'refused', kind: checked.kind, reason: checked.reason, urlSha256 });
    return checked.reason === 'retired_use_governed_turn'
      ? { ok: false, error: 'retired_use_governed_turn', reason: 'retired_use_governed_turn' }
      : { ok: false, reason: checked.reason };
  }
  const gesture = gate?.consume ? gate.consume() : { ok: false, reason: 'NO_OPERATOR_GESTURE' };
  if (!gesture.ok) {
    record({ outcome: 'refused', kind: checked.kind, host: checked.host, urlSha256, reason: gesture.reason });
    return { ok: false, reason: gesture.reason };
  }
  let opened;
  try { opened = await open(checked.url, { privateWindow: checked.privateWindow, kind: checked.kind }); } catch (error) {
    record({ outcome: 'failed', kind: checked.kind, host: checked.host, urlSha256, gestureAgeMs: gesture.gestureAgeMs, reason: 'OPEN_FAILED' });
    return { ok: false, reason: checked.kind === 'oauth-authorize' ? 'OAUTH_OPEN_FAILED' : 'OPEN_FAILED', message: String(error?.message || error).slice(0, 120) };
  }
  const privateWindow = opened?.private === true;
  record({ outcome: 'opened', kind: checked.kind, host: checked.host, urlSha256, gestureAgeMs: gesture.gestureAgeMs, private: privateWindow });
  return checked.kind === 'oauth-authorize' ? { ok: true, oauthHost: checked.host, private: false } : { ok: true, host: checked.host, private: privateWindow };
}

// ── window.open from the main window (and its allow-popups iframes) ─────────
// The main window never spawns a child window. A window.open / target=_blank request used to
// go straight to shell.openExternal for any http(s) URL — no gesture, no audit — so an evidence
// iframe carrying sandbox 'allow-popups' could open arbitrary sites by itself. It now goes
// through openOperatorLink as an open-url with the SAME main-observed gesture gate (voided by
// any voice transcript, single use), but a much fresher gesture: a popup a real click triggers
// arrives within milliseconds, so a timer that waits for some later unrelated click is refused.
export const WINDOW_OPEN_GESTURE_WINDOW_MS = 2_000;

/**
 * Electron setWindowOpenHandler body for the authoritative main window. Always returns
 * {action:'deny'} synchronously; the gated open (and its audit row, channel 'window-open',
 * frame top|sub|unknown) runs asynchronously and its result is passed to `onResult`.
 */
export function handleWindowOpenRequest(details, { gate, open, audit, sha256, isAuthoritative = true, onResult } = {}) {
  const url = typeof details?.url === 'string' ? details.url : '';
  const frame = details?.frame ? (details.frame.parent ? 'sub' : 'top') : 'unknown';
  const freshGate = { consume: () => (gate?.consume ? gate.consume({ maxAgeMs: WINDOW_OPEN_GESTURE_WINDOW_MS }) : { ok: false, reason: 'NO_OPERATOR_GESTURE' }) };
  void openOperatorLink({ action: { kind: 'open-url', url }, gate: freshGate, open, audit, sha256, isAuthoritative, auditContext: { channel: 'window-open', frame } })
    .then((result) => { try { onResult?.(result); } catch { /* observer only */ } }, () => { try { onResult?.({ ok: false, reason: 'OPEN_FAILED' }); } catch { /* observer only */ } });
  return { action: 'deny' };
}

// ── Control-surface events (SSE) ─────────────────────────────────────────────
const TIER_RANK = Object.freeze({ READ: 0, GREEN: 1, YELLOW: 2, RED: 3, PROHIBITED: 4 });

/** Split an SSE text buffer into complete events ({event, data}) and the unconsumed rest. */
export function parseSseEvents(buffer) {
  const events = [];
  const text = String(buffer || '').replace(/\r\n/g, '\n');
  const frames = text.split('\n\n');
  const rest = frames.pop() ?? '';
  for (const frame of frames) {
    let event = null; const data = [];
    for (const line of frame.split('\n')) {
      if (!line || line.startsWith(':')) continue;
      const i = line.indexOf(':');
      const field = i === -1 ? line : line.slice(0, i);
      const value = i === -1 ? '' : line.slice(i + 1).replace(/^ /, '');
      if (field === 'event') event = value;
      else if (field === 'data') data.push(value);
    }
    if (event || data.length) events.push({ event, data: data.join('\n') });
  }
  return { events, rest };
}

/** The ControlEvent carried by one SSE frame, or null. Tolerant of either framing. */
export function controlEventFromSse(frame) {
  if (!frame) return null;
  let body = null;
  try { body = frame.data ? JSON.parse(frame.data) : null; } catch { body = null; }
  const type = (body && typeof body.type === 'string' && body.type) || frame.event || null;
  if (!type) return null;
  return { type, data: body && typeof body.data === 'object' && body.data ? body.data : (body || {}) };
}

/** A new proposal at YELLOW or above needs the evidence card on screen. */
export function proposalNeedsAttention(event) {
  if (!event || event.type !== 'proposal.created') return false;
  const d = event.data || {};
  const tier = String(d.riskTier ?? d.tier ?? d.proposal?.riskTier ?? d.proposal?.tier ?? '').toUpperCase();
  return (TIER_RANK[tier] ?? -1) >= TIER_RANK.YELLOW;
}

/**
 * Subscribe to GET /api/control/events. Reconnects with backoff; a 404 (control
 * surface absent) is reported honestly and retried slowly. `headers` may be a function,
 * evaluated on every (re)connect, so the stream follows the currently armed tenant; call
 * restart() when that scope changes to drop the old stream and reconnect at once.
 * Returns { stop, restart, status }.
 */
export function subscribeControlEvents({ fetchImpl = globalThis.fetch, url, headers = {}, onEvent, onRefused, log, backoffMs = [1000, 2000, 5000, 15000, 60000], wait } = {}) {
  let stopped = false;
  let controller = null;
  let attempt = 0;
  let state = 'CONNECTING';
  let restartRequested = false;
  let wakeSleep = null;
  const baseSleep = typeof wait === 'function' ? wait : (ms) => new Promise((r) => { const t = setTimeout(r, ms); t.unref?.(); });
  // A restart (or stop) cuts any backoff sleep short.
  const sleep = (ms) => new Promise((resolve) => {
    wakeSleep = resolve;
    Promise.resolve(baseSleep(ms)).then(resolve, resolve);
  }).finally(() => { wakeSleep = null; });
  const currentHeaders = () => {
    try { return (typeof headers === 'function' ? headers() : headers) || {}; } catch { return {}; }
  };
  const say = (data) => { try { log?.('[control-events]', data); } catch { /* */ } };
  const run = async () => {
    while (!stopped) {
      controller = new AbortController();
      const requestController = controller;
      restartRequested = false;
      try {
        const response = await fetchImpl(url, { headers: { accept: 'text/event-stream', ...currentHeaders() }, signal: controller.signal });
        if (stopped || restartRequested) {
          try { await response.body?.cancel(); } catch { /* closed */ }
          if (stopped) break;
          continue;
        }
        if (response.status === 401 || response.status === 403) {
          stopped = true; state = 'REFUSED';
          try { await response.body?.cancel(); } catch { /* nothing to drain */ }
          if (controller !== requestController || state !== 'REFUSED') break;
          say({ event: 'authority_refused', status: response.status });
          try { onRefused?.(response.status); } catch { /* observation only */ }
          break;
        }
        if (response.status === 404) { state = 'UNAVAILABLE'; say({ event: 'unavailable', status: 404 }); if (!restartRequested) await sleep(backoffMs[backoffMs.length - 1]); continue; }
        if (!response.ok || !response.body) { state = 'RETRYING'; say({ event: 'http_error', status: response.status }); if (!restartRequested) await sleep(backoffMs[Math.min(attempt++, backoffMs.length - 1)]); continue; }
        state = 'LIVE'; attempt = 0; say({ event: 'connected' });
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          if (stopped || restartRequested) break;
          buffer += decoder.decode(value, { stream: true });
          const parsed = parseSseEvents(buffer);
          buffer = parsed.rest;
          for (const frame of parsed.events) {
            if (stopped || restartRequested) break;
            const ev = controlEventFromSse(frame);
            if (ev) { try { onEvent?.(ev); } catch { /* a consumer bug never kills the stream */ } }
          }
        }
        if (stopped) break;
        if (restartRequested) continue;
        state = 'RETRYING';
      } catch (error) {
        if (stopped) break;
        state = 'RETRYING';
        if (!restartRequested) say({ event: 'stream_error', reason: String(error?.name || error?.message || error).slice(0, 60) });
      }
      if (restartRequested) { say({ event: 'resubscribing' }); continue; }
      if (!stopped) await sleep(backoffMs[Math.min(attempt++, backoffMs.length - 1)]);
    }
  };
  void run();
  return {
    stop() { stopped = true; state = 'STOPPED'; try { controller?.abort(); } catch { /* */ } try { wakeSleep?.(); } catch { /* */ } },
    /** Drop the current stream and reconnect now with freshly evaluated headers. */
    restart() {
      // Refusal is terminal for automatic retry, but an explicit new owner scope
      // can establish a new connection. A deliberately stopped stream stays stopped.
      if (stopped) {
        if (state !== 'REFUSED') return;
        stopped = false; attempt = 0; state = 'CONNECTING';
        void run();
        return;
      }
      restartRequested = true; attempt = 0; state = 'CONNECTING';
      try { controller?.abort(); } catch { /* */ }
      try { wakeSleep?.(); } catch { /* */ }
    },
    status: () => state,
  };
}

// ── Local reasoner (Ollama) supervision ──────────────────────────────────────
export const OLLAMA_PORT = 11434;
export const OLLAMA_CANDIDATES = Object.freeze(['/opt/homebrew/bin/ollama', '/usr/local/bin/ollama']);

/** Resolves true when something accepts a TCP connection on 127.0.0.1:port. */
export function probeLoopbackPort(port = OLLAMA_PORT, timeoutMs = 600) {
  return new Promise((resolve) => {
    let settled = false;
    const done = (value) => { if (settled) return; settled = true; try { socket.destroy(); } catch { /* */ } resolve(value); };
    const socket = connect({ host: '127.0.0.1', port });
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
    socket.setTimeout(timeoutMs, () => done(false));
  });
}

/**
 * Supervise `ollama serve` ONLY when the binary is installed and nothing already
 * listens on 11434. It never pulls a model (the only argv is ['serve']), binds
 * loopback only, and caps resident models at one (8 GB budget).
 */
export function createOllamaSupervisor({ spawn, existsSync, probe = () => probeLoopbackPort(), env = {}, log, candidates, maxRestarts = 3, wait } = {}) {
  const list = [env.SOLOMON_OLLAMA_BIN, ...(candidates || OLLAMA_CANDIDATES)].filter(Boolean);
  const sleep = typeof wait === 'function' ? wait : (ms) => new Promise((r) => { const t = setTimeout(r, ms); t.unref?.(); });
  const say = (data) => { try { log?.('[ollama]', data); } catch { /* */ } };
  let child = null; let stopping = false; let restarts = 0; let lastReason = null; let binary = null;
  const disabled = () => String(env.SOLOMON_OLLAMA_SUPERVISE ?? '') === '0';
  function findBinary() { return list.find((p) => { try { return existsSync(p); } catch { return false; } }) || null; }
  function launch() {
    const proc = spawn(binary, ['serve'], {
      shell: false,
      stdio: ['ignore', 'ignore', 'pipe'],
      env: { ...env, OLLAMA_HOST: `127.0.0.1:${OLLAMA_PORT}`, OLLAMA_MAX_LOADED_MODELS: '1', OLLAMA_NUM_PARALLEL: '1' },
    });
    child = proc;
    say({ event: 'spawned', pid: proc?.pid ?? null });
    proc?.stderr?.on?.('data', () => { /* drained; never logged (may contain prompts) */ });
    proc?.on?.('error', (e) => { lastReason = `spawn_error:${String(e?.code || e?.message || e).slice(0, 40)}`; say({ event: 'spawn_error', code: e?.code ?? null }); });
    proc?.on?.('exit', (code, signal) => {
      if (child === proc) child = null;
      say({ event: 'exited', code, signal, stopping });
      if (stopping || restarts >= maxRestarts) { if (!stopping) lastReason = 'ollama_exited_repeatedly'; return; }
      restarts += 1;
      void (async () => {
        await sleep(1000 * restarts);
        if (stopping || child) return;
        if (await probe()) return; // someone else started one; do not fight it
        launch();
      })();
    });
    return proc;
  }
  async function ensure() {
    if (disabled()) { lastReason = 'supervision_disabled'; return status(); }
    if (child) return status();
    if (await probe()) { lastReason = null; return status(); }
    binary = findBinary();
    if (!binary) { lastReason = 'ollama_not_installed'; say({ event: 'not_installed' }); return status(); }
    stopping = false;
    launch();
    return status();
  }
  async function status() {
    const listening = await probe().catch(() => false);
    const state = disabled() && !listening ? 'DISABLED'
      : listening ? 'LIVE'
        : child ? 'STARTING'
          : 'UNAVAILABLE';
    return { state, listening, managed: !!child, binary: binary || findBinary(), pid: child?.pid ?? null, restarts, reason: listening ? null : lastReason, port: OLLAMA_PORT };
  }
  function stop() {
    stopping = true;
    const proc = child; child = null;
    try { proc?.kill?.('SIGTERM'); } catch { /* */ }
    return !!proc;
  }
  return { ensure, status, stop };
}

// ── Tray, shortcuts, menu, power, window presence ────────────────────────────
/**
 * @param {object} args
 * @param {object} args.electron   {app, Tray, Menu, globalShortcut, powerMonitor, powerSaveBlocker, nativeImage}
 * @param {object} args.facade     {commitOrTalk, interrupt, togglePrivacyMute, standDown, rearm, openWindow,
 *                                  isArmed, isListening, isPrivacyMuted}
 * @param {() => any} args.getMainWindow
 * @param {() => object} args.prefs   voiceLoop prefs getter ({openAtLogin})
 * @param {(tag:string, data:object) => void} [args.log]
 * @param {string} [args.platform]
 * @param {string} [args.iconPath]
 * @param {object} [args.controlEvents]  {url, headers, fetchImpl} — omit to skip the SSE subscription.
 *   headers may be a function (re-read on every connect) so the stream follows the armed tenant;
 *   call resubscribeControlEvents() when that tenant changes.
 */
export function installShellControls({ electron, facade, getMainWindow, prefs, log, platform = process.platform, iconPath = '', controlEvents = null } = {}) {
  const { app, Tray, Menu, globalShortcut, powerMonitor, powerSaveBlocker, nativeImage } = electron || {};
  const say = (data) => { try { log?.('[shell]', data); } catch { /* */ } };
  const darwin = platform === 'darwin';
  const call = (name, ...args) => { try { return facade?.[name]?.(...args); } catch (e) { say({ event: 'facade_error', name, reason: String(e?.message ?? e).slice(0, 80) }); return undefined; } };
  let quitting = false;
  let tray = null;
  let blockerId = null;
  let events = null;
  const registered = [];
  const attached = new WeakSet();

  // App menu (darwin): without Edit roles, Cmd+C/V/X/A/Z do nothing in text fields,
  // and without the app menu Cmd+Q does nothing.
  if (darwin && Menu?.buildFromTemplate && Menu?.setApplicationMenu) {
    try { Menu.setApplicationMenu(Menu.buildFromTemplate(DARWIN_APP_MENU_TEMPLATE.map((i) => (i.submenu ? { ...i, submenu: i.submenu.map((entry) => ({ ...entry })) } : { ...i })))); } catch (e) { say({ event: 'menu_failed', reason: String(e?.message ?? e).slice(0, 80) }); }
  }

  function trayTemplate() {
    const listening = call('isListening') === true;
    const muted = call('isPrivacyMuted') === true;
    const armed = call('isArmed') === true;
    return [
      { id: 'status', label: !armed ? 'Voice off' : muted ? 'Muted' : listening ? 'Listening' : 'Voice warming', enabled: false },
      { type: 'separator' },
      { id: 'mute', label: muted ? 'Unmute microphone' : 'Mute microphone', click: () => { call('togglePrivacyMute'); refresh(); } },
      { id: 'standDown', label: 'Stand down', click: () => { call('standDown', 'tray'); refresh(); } },
      { type: 'separator' },
      { id: 'open', label: 'Open Solomon', click: () => call('openWindow') },
      { id: 'quit', label: 'Quit Solomon', click: () => { quitting = true; try { app?.quit?.(); } catch { /* */ } } },
    ];
  }

  function refresh() {
    if (tray && Menu?.buildFromTemplate) {
      try {
        tray.setContextMenu(Menu.buildFromTemplate(trayTemplate()));
        const muted = call('isPrivacyMuted') === true;
        tray.setToolTip?.(muted ? 'Solomon — muted' : call('isListening') === true ? 'Solomon — listening' : 'Solomon');
      } catch (e) { say({ event: 'tray_refresh_failed', reason: String(e?.message ?? e).slice(0, 80) }); }
    }
    // Keep the process out of App Nap while it is actually listening.
    const listening = call('isListening') === true;
    if (listening && blockerId === null && powerSaveBlocker?.start) {
      try { blockerId = powerSaveBlocker.start('prevent-app-suspension'); } catch { blockerId = null; }
    } else if (!listening && blockerId !== null) {
      try { powerSaveBlocker.stop(blockerId); } catch { /* */ }
      blockerId = null;
    }
  }

  if (Tray) {
    try {
      let image = null;
      if (nativeImage) {
        image = iconPath ? nativeImage.createFromPath(iconPath) : null;
        if (!image || image.isEmpty?.()) image = nativeImage.createEmpty();
        else if (image.resize) image = image.resize({ width: 18, height: 18 });
      }
      tray = new Tray(image);
      if (darwin && (!image || image.isEmpty?.())) tray.setTitle?.('Solomon');
      tray.setToolTip?.('Solomon');
    } catch (e) { tray = null; say({ event: 'tray_unavailable', reason: String(e?.message ?? e).slice(0, 80) }); }
  }

  const shortcutHandlers = {
    commit: () => call('commitOrTalk'),
    interrupt: () => call('interrupt'),
    privacyMute: () => { call('togglePrivacyMute'); refresh(); },
    standDown: () => { call('standDown', 'hotkey'); refresh(); },
  };
  for (const s of SHELL_SHORTCUTS) {
    let ok = false;
    try { ok = globalShortcut?.register?.(s.accelerator, shortcutHandlers[s.id]) === true; } catch { ok = false; }
    if (ok) registered.push(s.accelerator);
    say({ event: ok ? 'shortcut_registered' : 'shortcut_unavailable', id: s.id, accelerator: s.accelerator });
  }

  const onResume = (why) => () => { say({ event: 'rearm', why }); call('rearm', why); refresh(); };
  const onBeforeQuit = () => { quitting = true; };
  try { powerMonitor?.on?.('resume', onResume('resume')); } catch { /* */ }
  try { powerMonitor?.on?.('unlock-screen', onResume('unlock-screen')); } catch { /* */ }
  try { app?.on?.('before-quit', onBeforeQuit); } catch { /* */ }

  function applyLoginItem() {
    if (!(darwin || platform === 'win32') || !app?.setLoginItemSettings) return false;
    const openAtLogin = (() => { try { return prefs?.()?.openAtLogin === true; } catch { return false; } })();
    try { app.setLoginItemSettings({ openAtLogin, openAsHidden: true }); return openAtLogin; } catch { return false; }
  }
  applyLoginItem();

  /** Called by main for every (re)created main window. */
  function attachWindow(win) {
    if (!win || attached.has(win)) return;
    attached.add(win);
    try { win.webContents?.setBackgroundThrottling?.(false); } catch { /* */ }
    if (darwin) {
      // Close hides while voice is armed, so "Hey Solomon" keeps working windowless.
      // Cmd+Q and tray Quit set `quitting` first and really quit.
      win.on?.('close', (event) => {
        if (quitting) return;
        if (call('isArmed') === true) {
          try { event.preventDefault(); } catch { /* */ }
          try { win.hide(); } catch { /* */ }
          say({ event: 'window_hidden_voice_armed' });
        }
      });
    }
  }

  if (controlEvents?.url) {
    events = subscribeControlEvents({
      fetchImpl: controlEvents.fetchImpl,
      url: controlEvents.url,
      headers: controlEvents.headers,
      log,
      wait: controlEvents.wait,
      onEvent: (ev) => {
        if (!proposalNeedsAttention(ev)) return;
        const win = getMainWindow?.();
        // showInactive: bring the evidence card on screen without stealing focus from the app the operator is in.
        try { if (win && !win.isDestroyed?.()) { if (win.isMinimized?.()) win.restore?.(); win.showInactive?.(); } } catch { /* */ }
        say({ event: 'proposal_surfaced', tier: String(ev.data?.riskTier ?? ev.data?.tier ?? ev.data?.proposal?.riskTier ?? '') });
      },
    });
  }

  refresh();

  return {
    refresh,
    attachWindow,
    applyLoginItem,
    isQuitting: () => quitting,
    markQuitting: () => { quitting = true; },
    registeredShortcuts: () => [...registered],
    controlEventsStatus: () => events?.status?.() ?? 'OFF',
    /** Reconnect the control-events stream with freshly evaluated headers (tenant changed). */
    resubscribeControlEvents: () => { try { events?.restart?.(); } catch { /* */ } },
    dispose() {
      for (const acc of registered.splice(0)) { try { globalShortcut?.unregister?.(acc); } catch { /* */ } }
      if (blockerId !== null) { try { powerSaveBlocker?.stop?.(blockerId); } catch { /* */ } blockerId = null; }
      try { tray?.destroy?.(); } catch { /* */ }
      tray = null;
      try { events?.stop(); } catch { /* */ }
    },
  };
}
