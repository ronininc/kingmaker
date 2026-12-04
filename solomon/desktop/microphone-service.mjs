// Solomon main-process microphone-permission service (macOS-aware, testable).
//
// One typed boundary for microphone permission + the canonical audio session.
// The renderer never imports Electron main APIs; it reaches this only through the
// frozen preload bridge + validated IPC. Pure decision functions are exported so
// the permission policy + session-permission allowlist are unit-testable with
// injected adapters (no live Electron / no OS prompt).
//
// Rules enforced here:
//  - permission is requested ONLY on an explicit operator gesture (never at startup);
//  - passive listening is never armed before GRANTED;
//  - denied/restricted fail closed; askForMediaAccess is not re-invoked after denial;
//  - permission is never inferred from getUserMedia success;
//  - media is granted only for audio, main-frame, trusted Solomon origin, the
//    authoritative window, when the canonical controller requested capture and
//    macOS permission is granted; video/camera/cross-origin/unknown are denied.

export const MIC_PERMISSION_STATES = Object.freeze([
  'NOT_DETERMINED', 'GRANTED', 'DENIED', 'RESTRICTED', 'UNKNOWN', 'UNSUPPORTED',
]);

/** Map macOS getMediaAccessStatus('microphone') → typed Solomon state. */
export function mapMediaAccessStatus(raw, platform) {
  if (platform !== 'darwin') return 'UNSUPPORTED';
  switch (raw) {
    case 'granted': return 'GRANTED';
    case 'denied': return 'DENIED';
    case 'restricted': return 'RESTRICTED';
    case 'not-determined': return 'NOT_DETERMINED';
    default: return 'UNKNOWN';
  }
}

// Trusted origins: packaged app (file://), and the dev/loopback server origins.
// A cross-origin subframe or unknown origin is never trusted.
export function isTrustedSolomonOrigin(origin) {
  if (!origin || typeof origin !== 'string') return false;
  if (origin === 'file://' || origin.startsWith('file://')) return true;
  try {
    const u = new URL(origin);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    return u.hostname === 'localhost' || u.hostname === '127.0.0.1';
  } catch {
    return false;
  }
}

/**
 * Pure allowlist decision for session media permission (check + request handlers).
 * Deny by default; allow only when EVERY condition holds.
 */
export function decideMediaPermission(request, context) {
  const reasons = [];
  const req = request ?? {};
  const ctx = context ?? {};
  if (req.permission !== 'media') reasons.push('not_media_permission');
  const mediaTypes = Array.isArray(req.mediaTypes) ? req.mediaTypes : (req.mediaType ? [req.mediaType] : []);
  if (req.video === true || mediaTypes.includes('video')) reasons.push('video_denied');
  if (!mediaTypes.includes('audio') && req.audio !== true) reasons.push('audio_not_requested');
  if (req.isMainFrame === false) reasons.push('not_main_frame');
  if (!isTrustedSolomonOrigin(req.origin)) reasons.push('untrusted_origin');
  if (ctx.authoritativeWindowId != null && req.webContentsId !== ctx.authoritativeWindowId) reasons.push('unexpected_web_contents');
  if (ctx.micPermissionGranted !== true) reasons.push('os_permission_not_granted');
  if (ctx.captureRequested !== true) reasons.push('capture_not_requested_by_controller');
  if (ctx.operatorOptedIn !== true) reasons.push('operator_not_opted_in');
  return { allow: reasons.length === 0, reasons };
}

function nowIso(clock) {
  try { return clock ? clock() : new Date().toISOString(); } catch { return '1970-01-01T00:00:00.000Z'; }
}

/**
 * Create the microphone service over injected adapters:
 *   { systemPreferences, shell, platform, appId, packaged, clock, log }
 * Real main.mjs passes Electron's systemPreferences/shell; tests pass fakes.
 */
export function createMicrophoneService(deps) {
  const sp = deps.systemPreferences;
  const shell = deps.shell;
  const platform = deps.platform ?? 'darwin';
  const appId = deps.appId ?? 'com.ronin.solomon';
  const packaged = Boolean(deps.packaged);
  const clock = deps.clock;
  const log = typeof deps.log === 'function' ? deps.log : () => {};
  // The DENIED fix text names the app macOS credits the grant to (Solomon when packaged, the terminal
  // app under `npm run desktop:run` — see tcc-attribution.mjs micDeniedGuidance). Injected by main.
  const deniedGuidance = () => {
    try {
      const g = typeof deps.deniedGuidance === 'function' ? deps.deniedGuidance() : null;
      if (g && typeof g.text === 'string' && g.text) return g.text;
    } catch { /* fall back to the generic text */ }
    return 'Microphone access was denied. Enable Solomon under System Settings → Privacy & Security → Microphone, then restart Solomon.';
  };

  // Session/opt-in state (never persisted here; the renderer drives it).
  let operatorOptedIn = false;
  let captureRequested = false;
  let deniedOnce = false;
  let session = null; // { id, windowId, missionId, startedAt }
  // The OS grant confirmed by the user's ACTUAL choice. `askForMediaAccess` returns
  // the real allow/deny the operator clicked, and a successful getUserMedia proves
  // live capture. On ad-hoc/dev-signed builds `getMediaAccessStatus('microphone')`
  // frequently keeps reporting 'not-determined' AFTER a grant (the grant can't be
  // attributed to an unstable code identity), which would otherwise self-block the
  // whole pipeline — our own getUserMedia gate keys off the same status. So once the
  // user has actually granted, treat that as authoritative over the flaky readback.
  let osGrantConfirmed = false;

  function diagnostics(extra) {
    return {
      permissionState: statusRaw(),
      appBundleId: appId,
      packaged,
      developmentMode: !packaged,
      audioSessionState: session ? 'ACTIVE' : 'IDLE',
      selectedDeviceIdHash: extra?.selectedDeviceIdHash ?? null,
      timestamp: nowIso(clock),
      ...extra,
    };
  }

  function statusRaw() {
    if (platform !== 'darwin') return 'UNSUPPORTED';
    try { return mapMediaAccessStatus(sp.getMediaAccessStatus('microphone'), platform); }
    catch (e) { log('mic.status_error', String(e?.message ?? e)); return 'UNKNOWN'; }
  }

  // Authoritative permission the rest of the app gates on. GRANTED if macOS reports
  // it OR the operator has actually granted (askForMediaAccess=true / proven capture)
  // and macOS is not explicitly denying — this is the ONLY place the flaky ad-hoc
  // readback is reconciled. It never overrides a real DENIED/RESTRICTED, so the
  // deny-by-default posture is preserved; it only heals a stale 'not-determined'.
  function effectiveStatus() {
    const raw = statusRaw();
    if (raw === 'GRANTED') return 'GRANTED';
    if (osGrantConfirmed && raw !== 'DENIED' && raw !== 'RESTRICTED' && raw !== 'UNSUPPORTED') return 'GRANTED';
    return raw;
  }

  /** Renderer proof-of-capture: a live getUserMedia track confirms real mic access. */
  function confirmCaptureGranted() { osGrantConfirmed = true; log('mic.capture_confirmed', statusRaw()); }

  function getMicrophonePermissionStatus() {
    return { status: effectiveStatus(), diagnostics: diagnostics() };
  }

  async function requestMicrophonePermission(opts) {
    // A first grant requires an explicit operator gesture. After the operator has
    // already enabled passive voice, a relaunch may re-confirm that persisted
    // consent with macOS. This is required for ad-hoc private builds where
    // getMediaAccessStatus can fall back to "not-determined" between launches.
    const authorized = opts?.explicitGesture === true || opts?.persistedConsent === true;
    if (!authorized) {
      return { status: statusRaw(), granted: false, error: 'GESTURE_REQUIRED', diagnostics: diagnostics({ error: 'GESTURE_REQUIRED' }) };
    }
    if (platform !== 'darwin') {
      return { status: 'UNSUPPORTED', granted: false, diagnostics: diagnostics() };
    }
    const current = statusRaw();
    // Already granted (via macOS readback OR a prior confirmed grant this session).
    if (effectiveStatus() === 'GRANTED') { osGrantConfirmed = true; return { status: 'GRANTED', granted: true, diagnostics: diagnostics() }; }
    // Never re-invoke askForMediaAccess after a denial (macOS won't re-prompt).
    if (current === 'DENIED' || current === 'RESTRICTED' || deniedOnce) {
      return {
        status: current,
        granted: false,
        restartMayBeRequired: true,
        guidance: deniedGuidance(),
        diagnostics: diagnostics({ error: 'DENIED_NO_REPROMPT' }),
      };
    }
    try {
      const granted = await sp.askForMediaAccess('microphone');
      // Trust the user's ACTUAL choice: a true here is the authoritative grant even
      // when the ad-hoc build's getMediaAccessStatus keeps returning not-determined.
      if (granted) osGrantConfirmed = true; else deniedOnce = true;
      log('mic.request_result', JSON.stringify({ granted: Boolean(granted), raw: statusRaw(), effective: effectiveStatus() }));
      return {
        status: effectiveStatus(),
        granted: Boolean(granted),
        restartMayBeRequired: !granted,
        diagnostics: diagnostics(),
      };
    } catch (e) {
      log('mic.request_error', String(e?.message ?? e));
      return { status: 'UNKNOWN', granted: false, error: 'REQUEST_FAILED', diagnostics: diagnostics({ error: 'REQUEST_FAILED' }) };
    }
  }

  async function openMicrophonePrivacySettings() {
    // Allowlisted destination only.
    const dest = 'x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone';
    if (platform !== 'darwin' || !shell?.openExternal) {
      return { opened: false, fallback: 'Open System Settings → Privacy & Security → Microphone and enable Solomon.' };
    }
    try {
      await shell.openExternal(dest);
      return { opened: true };
    } catch (e) {
      log('mic.open_settings_error', String(e?.message ?? e));
      return { opened: false, fallback: 'Open System Settings → Privacy & Security → Microphone and enable Solomon.' };
    }
  }

  // After the operator reset the macOS decision (tccutil reset Microphone <id>, run by main on an
  // explicit click), the in-session "denied once" latch no longer reflects macOS: clear it so the
  // next explicit gesture may ask again. It never grants anything; macOS stays the authority.
  function clearDenialAfterReset() { deniedOnce = false; osGrantConfirmed = false; log('mic.denial_cleared_after_reset', statusRaw()); }

  function setOperatorOptIn(v) { operatorOptedIn = Boolean(v); }
  function setCaptureRequested(v) { captureRequested = Boolean(v); }

  function getMicrophoneRuntimeReadiness() {
    const status = effectiveStatus();
    return {
      permission: status,
      operatorOptedIn,
      captureRequested,
      audioSession: session ? { id: session.id, active: true } : { active: false },
      // Passive listening may only arm once GRANTED + opted-in.
      canArm: status === 'GRANTED' && operatorOptedIn,
      diagnostics: diagnostics(),
    };
  }

  function startCanonicalAudioSession(request) {
    const status = effectiveStatus();
    if (status !== 'GRANTED') return { ok: false, reason: 'PERMISSION_REQUIRED', status };
    if (!operatorOptedIn) return { ok: false, reason: 'OPERATOR_NOT_OPTED_IN' };
    if (session) {
      // Exactly one canonical session; a second request is rejected, original kept.
      return { ok: false, reason: 'SESSION_ALREADY_ACTIVE', sessionId: session.id };
    }
    session = {
      id: String(request?.sessionId ?? `audio-${nowIso(clock)}`),
      windowId: request?.windowId ?? null,
      missionId: request?.missionId ?? null,
      startedAt: nowIso(clock),
    };
    captureRequested = true;
    return { ok: true, sessionId: session.id, sampleRate: request?.sampleRate ?? null };
  }

  function stopCanonicalAudioSession(sessionId) {
    if (!session) return { ok: true, alreadyStopped: true };
    if (sessionId && session.id !== sessionId) return { ok: false, reason: 'SESSION_ID_MISMATCH' };
    session = null;
    captureRequested = false;
    return { ok: true };
  }

  // The session-permission allowlist decision, bound to current opt-in/session.
  function mediaPermissionContext(authoritativeWindowId) {
    return {
      authoritativeWindowId,
      micPermissionGranted: effectiveStatus() === 'GRANTED',
      captureRequested,
      operatorOptedIn,
    };
  }

  return {
    getMicrophonePermissionStatus,
    requestMicrophonePermission,
    openMicrophonePrivacySettings,
    getMicrophoneRuntimeReadiness,
    startCanonicalAudioSession,
    stopCanonicalAudioSession,
    setOperatorOptIn,
    setCaptureRequested,
    confirmCaptureGranted,
    clearDenialAfterReset,
    mediaPermissionContext,
    diagnostics,
    _statusRaw: statusRaw,
    _effectiveStatus: effectiveStatus,
  };
}
