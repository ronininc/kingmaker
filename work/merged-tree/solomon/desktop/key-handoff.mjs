// API-key handoff — the desktop shell's half. Runs in the Electron MAIN process only.
//
// The backend decides WHEN (the operator said "get me a GitHub key" or "connect my CRM", then "got it");
// this module is the only thing that ever touches the key:
//   open    → show the provider's key page in the governed live-web view
//   capture → read the clipboard ONCE, shape-check it here, and post it straight to
//             the backend's shell-only /seal endpoint; then clear the clipboard if it
//             still holds that exact value
//   close   → take the key page down
//
// The key is never sent to the renderer, never logged (log lines carry ids and
// outcomes only), never retried, and never kept after the seal call returns.
// Clipboard, fetch, the browser view and the logger are injected so the whole path
// runs in a plain Node test with a canary key.

// Shape rules match server/src/connectors/live-capability-probes.ts. A clipboard
// that fails them is never sent anywhere — it is probably not a key at all.
export const KEY_HANDOFF_SHAPES = Object.freeze({
  github: /^(?:ghp|gho|ghu|ghs|ghr|github_pat)_[A-Za-z0-9_]+$/,
  stripe: /^(?:sk|rk)_(?:live|test)_[A-Za-z0-9]+$/,
  // The CRM's Kingmaker master key (ronin_admin_ + 64 hex, one key for everything) or its "Issue Solomon token"
  // (ronin_solomon_ + 64 hex).
  'ronin-crm': /^ronin_(?:solomon|admin)_[0-9a-f]{64}$/i,
  // Kingmaker's three seats, each its own slot (server/src/runtime/ronin-seats.ts). Never ronin_king_ (the diode).
  'ronin-approver': /^ronin_approver_[0-9a-f]{64}$/i,
  'ronin-seeker': /^ronin_seeker_[0-9a-f]{64}$/i,
  'ronin-local': /^ronin_local_[0-9a-f]{64}$/i,
});

export function clipboardLooksLikeKey(provider, value) {
  const shape = KEY_HANDOFF_SHAPES[provider];
  const text = typeof value === 'string' ? value.trim() : '';
  return !!shape && text.length >= 20 && text.length <= 255 && !/\s/.test(text) && shape.test(text);
}

const DIRECTIVE_PATH = '/api/key-handoff/shell/directives';
const SEAL_PATH = '/api/key-handoff/shell/seal';
const MISS_PATH = '/api/key-handoff/shell/miss';

/**
 * @param {object} deps
 * @param {string} deps.backendUrl
 * @param {string} deps.token        per-launch SOLOMON_KEY_HANDOFF_TOKEN
 * @param {{ readText(): string, clear(): void }} deps.clipboard
 * @param {(service: string, handoffId: string) => unknown} deps.openKeyPage
 * @param {(handoffId: string) => unknown} deps.closeKeyPage
 * @param {typeof fetch} [deps.fetchImpl]
 * @param {(tag: string, data: object) => void} [deps.log]  never receives key material
 * @param {(ms: number) => Promise<void>} [deps.sleep]
 */
export function createKeyHandoffShell(deps) {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const log = deps.log ?? (() => {});
  const sleep = deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  const headers = { 'content-type': 'application/json', 'x-solomon-key-handoff-token': deps.token };
  const inFlight = new Set();
  let controller = null;
  let stopped = true;

  async function post(path, body) {
    const response = await fetchImpl(`${deps.backendUrl}${path}`, { method: 'POST', headers, body: JSON.stringify(body), signal: AbortSignal.timeout(15_000) });
    const json = await response.json().catch(() => null);
    return { ok: response.ok && json?.ok === true, status: response.status, data: json?.data ?? null, error: typeof json?.error === 'string' ? json.error : null };
  }

  /** Exactly one clipboard read per capture directive. Returns a key-free outcome. */
  async function capture(directive) {
    const { handoffId, tenantId, provider } = directive;
    if (inFlight.has(handoffId)) return { outcome: 'ALREADY_CAPTURING' };
    inFlight.add(handoffId);
    try {
      let raw = '';
      try { raw = String(deps.clipboard.readText() ?? ''); } catch { raw = ''; }
      if (!raw.trim()) {
        await post(MISS_PATH, { tenantId, handoffId, reason: 'CLIPBOARD_EMPTY' }).catch(() => null);
        log('[key-handoff]', { event: 'capture_miss', handoffId, provider, reason: 'CLIPBOARD_EMPTY' });
        return { outcome: 'CLIPBOARD_EMPTY' };
      }
      if (!clipboardLooksLikeKey(provider, raw)) {
        // Not a key → not ours to send or to clear. The operator's clipboard is left alone.
        raw = '';
        await post(MISS_PATH, { tenantId, handoffId, reason: 'CLIPBOARD_NOT_A_KEY' }).catch(() => null);
        log('[key-handoff]', { event: 'capture_miss', handoffId, provider, reason: 'CLIPBOARD_NOT_A_KEY' });
        return { outcome: 'CLIPBOARD_NOT_A_KEY' };
      }
      let sealed;
      try {
        sealed = await post(SEAL_PATH, { tenantId, handoffId, secret: raw.trim() });
      } catch {
        sealed = { ok: false, status: 0, data: null, error: 'SEAL_REQUEST_FAILED' };
      }
      if (sealed.ok) {
        // Clear only if the clipboard still holds exactly what we read — anything the
        // operator copied since is theirs.
        try { if (String(deps.clipboard.readText() ?? '') === raw) deps.clipboard.clear(); } catch { /* best effort */ }
      }
      raw = '';
      log('[key-handoff]', { event: sealed.ok ? 'sealed' : 'seal_failed', handoffId, provider, status: sealed.status, error: sealed.ok ? null : sealed.error });
      return sealed.ok
        ? { outcome: 'SEALED', fingerprint: sealed.data?.fingerprint ?? null }
        : { outcome: 'SEAL_FAILED', error: sealed.error };
    } finally {
      inFlight.delete(handoffId);
    }
  }

  async function handleDirective(directive) {
    if (!directive || typeof directive !== 'object' || typeof directive.handoffId !== 'string') return null;
    if (directive.op === 'open' && typeof directive.liveWebService === 'string') {
      log('[key-handoff]', { event: 'open', handoffId: directive.handoffId, provider: directive.provider });
      return deps.openKeyPage(directive.liveWebService, directive.handoffId);
    }
    if (directive.op === 'close') {
      log('[key-handoff]', { event: 'close', handoffId: directive.handoffId });
      return deps.closeKeyPage(directive.handoffId);
    }
    if (directive.op === 'capture' && typeof directive.tenantId === 'string' && typeof directive.provider === 'string') {
      return capture(directive);
    }
    return null;
  }

  function parseEvents(buffer, onEvent) {
    let rest = buffer;
    let index;
    while ((index = rest.indexOf('\n\n')) >= 0) {
      const block = rest.slice(0, index);
      rest = rest.slice(index + 2);
      const data = block.split('\n').filter((line) => line.startsWith('data:')).map((line) => line.slice(5).trimStart()).join('\n');
      if (!data) continue;
      try { onEvent(JSON.parse(data)); } catch { /* malformed event: skip */ }
    }
    return rest;
  }

  async function listenOnce() {
    controller = new AbortController();
    const response = await fetchImpl(`${deps.backendUrl}${DIRECTIVE_PATH}`, { headers: { 'x-solomon-key-handoff-token': deps.token, accept: 'text/event-stream' }, signal: controller.signal });
    if (!response.ok || !response.body) throw new Error(`KEY_HANDOFF_STREAM_${response.status}`);
    log('[key-handoff]', { event: 'stream_connected' });
    const decoder = new TextDecoder();
    let buffer = '';
    for await (const chunk of response.body) {
      buffer = parseEvents(buffer + decoder.decode(chunk, { stream: true }), (directive) => { void handleDirective(directive); });
    }
  }

  async function run() {
    let backoff = 1_000;
    while (!stopped) {
      try {
        await listenOnce();
        backoff = 1_000;
      } catch (error) {
        if (stopped) break;
        log('[key-handoff]', { event: 'stream_retry', reason: String(error?.message ?? error).slice(0, 80), backoffMs: backoff });
      }
      if (!stopped) { await sleep(backoff); backoff = Math.min(backoff * 2, 30_000); }
    }
  }

  return {
    start() { if (!stopped) return; stopped = false; void run(); },
    stop() { stopped = true; try { controller?.abort(); } catch { /* ignore */ } },
    handleDirective,
    capture,
  };
}
