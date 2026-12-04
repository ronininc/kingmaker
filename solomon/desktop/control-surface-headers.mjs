// Desktop control-surface header transport (architecture E2). No Electron import:
// the session object is injected.
//
// THE DESKTOP NONCE (x-solomon-desktop-nonce) is a per-launch secret that the
// backend compares (timingSafeEqual) to SOLOMON_DESKTOP_CONTROL_NONCE. A TEXT
// request that carries it from a direct local peer is treated as the typed
// operator (operator_typed/desktop_nonce). It therefore reaches exactly:
//   • requests from the AUTHORITATIVE main window's own MAIN FRAME (the app shell,
//     never an <iframe> — same-origin or not) to `${backend}/api/…`
//     (added here by onBeforeSendHeaders — the renderer never sees the value), and
//   • main's own non-voice backend helpers.
// That per-request check is only sound together with installUntrustedDocumentSandbox:
// a same-origin preview's script could otherwise call parent.fetch(...) — a request
// Chromium attributes to the shell's own main frame. Every non-shell backend document
// (/api/…, /generated-media/…, /evidence-screenshots/…) is therefore served into the
// main window's session as an opaque origin that cannot reach window.parent.
// It is NEVER added to a voice request: a voice turn's authority comes only from the
// owner-voice attestation (x-solomon-voice-attestation), and the server never
// elevates a voice request by the nonce.
//
// Every other webContents (the live-web WebContentsView, the splash, any child)
// gets both control headers STRIPPED, so page content can neither borrow nor forge
// them.

export const DESKTOP_NONCE_HEADER = 'x-solomon-desktop-nonce';
export const VOICE_ATTESTATION_HEADER = 'x-solomon-voice-attestation';
const CONTROL_HEADERS = new Set([DESKTOP_NONCE_HEADER, VOICE_ATTESTATION_HEADER]);

/**
 * Pure decision: inject the nonce only for the authoritative window's OWN MAIN FRAME
 * requests to the local backend API.
 *
 * Every <iframe> in the main window shares its webContentsId, and the app shell is
 * served from the backend origin, so webContentsId + URL prefix alone would hand
 * the operator's authority to any subframe — a foreign page, or model-generated
 * same-origin content such as the codegen live preview (/api/codegen/preview/…),
 * which could then POST /api/control/arm or …/confirm as operator_typed. So the
 * request must ALSO (fail closed on anything missing):
 *   • not be a frame navigation (resourceType 'subFrame' / 'mainFrame'),
 *   • come from a frame that has no parent (the top-level document) and, when the
 *     caller can supply it, IS the authoritative window's mainFrame object,
 *   • have that frame's document on the app shell (backend origin, outside /api/),
 *   • carry no referrer other than the app shell.
 */
export function shouldInjectDesktopNonce(details, { authoritativeWebContentsId, backendOrigin, authoritativeMainFrame } = {}) {
  if (!details || typeof details !== 'object') return false;
  const id = details.webContentsId;
  if (typeof id !== 'number' || typeof authoritativeWebContentsId !== 'number' || id !== authoritativeWebContentsId) return false;
  const origin = String(backendOrigin || '').replace(/\/+$/, '');
  if (!/^https?:\/\/[^/]+$/.test(origin)) return false;
  const url = String(details.url || '');
  if (!url.startsWith(`${origin}/api/`)) return false;
  const resourceType = String(details.resourceType || '');
  if (resourceType === 'subFrame' || resourceType === 'mainFrame') return false;
  const isAppShell = (value) => isAppShellDocumentUrl(value, origin);
  const frame = details.frame;
  if (!frame || typeof frame !== 'object') return false;
  let parent;
  try { parent = frame.parent; } catch { return false; }
  if (parent !== null && parent !== undefined) return false;
  if (authoritativeMainFrame !== undefined && !sameFrame(frame, authoritativeMainFrame)) return false;
  let frameUrl;
  try { frameUrl = frame.url; } catch { return false; }
  if (!isAppShell(frameUrl)) return false;
  const referrer = String(details.referrer || '');
  if (referrer && !isAppShell(referrer)) return false;
  return true;
}

/**
 * Backend path prefixes whose responses are NOT the app shell: API routes (including the
 * model-generated codegen live preview, /api/codegen/preview/…) and the produced-media /
 * evidence-screenshot static lanes. A document from any of these must never run with the
 * shell's origin (see installUntrustedDocumentSandbox) and never counts as the shell here.
 */
export const NON_SHELL_DOCUMENT_PREFIXES = Object.freeze(['/api/', '/generated-media/', '/evidence-screenshots/']);

/**
 * True only for the SPA's own document: `${origin}` / `${origin}/` / `${origin}/index.html`,
 * or a client-side route (`/workspace`, `/evidence-stage?tab=x`) — a path outside every
 * NON_SHELL_DOCUMENT_PREFIXES entry whose last segment is not a file name (no '.'). Any other
 * backend document (a shipped static .html such as /pair.html, generated media, an /api/
 * response) is not the shell. Fails closed on anything unparsable.
 */
export function isAppShellDocumentUrl(value, backendOrigin) {
  const origin = String(backendOrigin || '').replace(/\/+$/, '');
  if (!/^https?:\/\/[^/]+$/.test(origin)) return false;
  const text = String(value || '');
  if (text === origin) return true;
  if (!text.startsWith(`${origin}/`)) return false;
  let pathname;
  try {
    const parsed = new URL(text);
    if (parsed.origin !== origin) return false;
    pathname = parsed.pathname;
  } catch { return false; }
  let decoded;
  try { decoded = decodeURIComponent(pathname); } catch { return false; }
  for (const candidate of [pathname, decoded]) {
    const lower = candidate.toLowerCase();
    if (NON_SHELL_DOCUMENT_PREFIXES.some((prefix) => lower.startsWith(prefix) || lower === prefix.slice(0, -1))) return false;
    if (lower.includes('/../') || lower.endsWith('/..')) return false;
  }
  const last = pathname.split('/').pop() || '';
  return last === '' || last === 'index.html' || !last.includes('.');
}

/**
 * The CSP applied to every non-shell backend document in the main window's session. `sandbox`
 * WITHOUT allow-same-origin makes the document an OPAQUE origin even inside an
 * <iframe sandbox="allow-scripts allow-same-origin"> (the iframe attribute and the CSP flags
 * intersect), so its script can no longer reach window.parent / parent.document / parent.fetch.
 * That matters because a request issued through parent.fetch runs in the SHELL's realm: Chromium
 * attributes it to the main frame with the shell as referrer, and no per-request check in
 * shouldInjectDesktopNonce can tell it apart from the operator's own click. The isolation has to
 * be at the document level, before the nonce is trusted.
 */
export const UNTRUSTED_DOCUMENT_CSP = 'sandbox allow-scripts allow-forms';

/**
 * Pure decision: does this backend response need the opaque-origin sandbox? True for any
 * response from `${backendOrigin}` under NON_SHELL_DOCUMENT_PREFIXES (by raw or percent-decoded
 * path), except application/pdf — Chromium renders a PDF in its out-of-process viewer (no DOM
 * access to the parent) and refuses to render one in a sandboxed document at all. A missing or
 * unknown content type is sandboxed (fail closed).
 */
export function shouldSandboxBackendResponse(details, { backendOrigin } = {}) {
  if (!details || typeof details !== 'object') return false;
  const origin = String(backendOrigin || '').replace(/\/+$/, '');
  if (!/^https?:\/\/[^/]+$/.test(origin)) return false;
  const url = String(details.url || '');
  if (!url.startsWith(`${origin}/`)) return false;
  let pathname;
  try {
    const parsed = new URL(url);
    if (parsed.origin !== origin) return false;
    pathname = parsed.pathname;
  } catch { return true; }
  let decoded = pathname;
  try { decoded = decodeURIComponent(pathname); } catch { /* keep raw */ }
  const underPrefix = [pathname, decoded].some((candidate) => {
    const lower = candidate.toLowerCase();
    return NON_SHELL_DOCUMENT_PREFIXES.some((prefix) => lower.startsWith(prefix));
  });
  if (!underPrefix) return false;
  const contentType = headerValues(details.responseHeaders, 'content-type').join(',').toLowerCase();
  if (/^\s*application\/pdf\b/.test(contentType)) return false;
  return true;
}

function headerValues(headers, name) {
  const out = [];
  for (const [key, value] of Object.entries(headers || {})) {
    if (String(key).toLowerCase() !== name) continue;
    if (Array.isArray(value)) out.push(...value.map(String)); else if (value !== undefined && value !== null) out.push(String(value));
  }
  return out;
}

/** Copy of `responseHeaders` with UNTRUSTED_DOCUMENT_CSP added (existing CSPs are kept; CSPs intersect). */
export function withUntrustedDocumentCsp(responseHeaders) {
  const out = {};
  let cspKey = null;
  for (const [key, value] of Object.entries(responseHeaders || {})) {
    out[key] = Array.isArray(value) ? [...value] : (value === undefined || value === null ? [] : [String(value)]);
    if (String(key).toLowerCase() === 'content-security-policy' && cspKey === null) cspKey = key;
  }
  if (cspKey === null) cspKey = 'Content-Security-Policy';
  out[cspKey] = [...(out[cspKey] || []), UNTRUSTED_DOCUMENT_CSP];
  return out;
}

/**
 * Install the opaque-origin sandbox on the main window's session (session.webRequest
 * .onHeadersReceived). This must be installed on every session that also injects the desktop
 * nonce: the nonce is only as trustworthy as the guarantee that nothing but the app shell runs
 * with the shell's origin. Returns an uninstall function.
 */
export function installUntrustedDocumentSandbox({ session, backendOrigin, log } = {}) {
  if (!session?.webRequest?.onHeadersReceived) return () => {};
  let sandboxed = 0;
  session.webRequest.onHeadersReceived((details, callback) => {
    try {
      if (shouldSandboxBackendResponse(details, { backendOrigin })) {
        sandboxed += 1;
        callback({ responseHeaders: withUntrustedDocumentCsp(details.responseHeaders) });
        return;
      }
    } catch { /* fall through: never block a response over header bookkeeping */ }
    callback({});
  });
  try { log?.('[control-headers]', { event: 'sandbox_installed' }); } catch { /* */ }
  return () => {
    try { session.webRequest.onHeadersReceived(null); } catch { /* */ }
    try { log?.('[control-headers]', { event: 'sandbox_uninstalled', sandboxed }); } catch { /* */ }
  };
}

/** Same WebFrameMain: identity, or the same (processId, routingId) pair. Fails closed. */
function sameFrame(a, b) {
  if (!a || !b) return false;
  if (a === b) return true;
  try {
    return Number.isInteger(a.processId) && Number.isInteger(a.routingId)
      && a.processId === b.processId && a.routingId === b.routingId;
  } catch { return false; }
}

/** Copy of `headers` without either control header (case-insensitive). */
export function stripControlHeaders(headers) {
  const out = {};
  for (const [key, value] of Object.entries(headers || {})) {
    if (CONTROL_HEADERS.has(String(key).toLowerCase())) continue;
    out[key] = value;
  }
  return out;
}

/**
 * Install the nonce transport on an Electron session. Returns an uninstall function.
 * `getAuthoritativeWebContentsId` is read per request (the main window can be recreated).
 * Pass `nonce: ''` (or getAuthoritativeWebContentsId → null) for a strip-only session
 * such as the live-web partitions.
 */
export function installDesktopNonceInjection({ session, getAuthoritativeWebContentsId, getAuthoritativeMainFrame, backendOrigin, nonce, log } = {}) {
  if (!session?.webRequest?.onBeforeSendHeaders) return () => {};
  const secret = typeof nonce === 'string' ? nonce : '';
  let injected = 0; let stripped = 0;
  session.webRequest.onBeforeSendHeaders((details, callback) => {
    let requestHeaders = details?.requestHeaders || {};
    try {
      const before = Object.keys(requestHeaders).length;
      requestHeaders = stripControlHeaders(requestHeaders);
      if (Object.keys(requestHeaders).length !== before) stripped += 1;
      const authoritativeWebContentsId = typeof getAuthoritativeWebContentsId === 'function' ? getAuthoritativeWebContentsId() : null;
      const decision = { authoritativeWebContentsId, backendOrigin };
      if (typeof getAuthoritativeMainFrame === 'function') decision.authoritativeMainFrame = getAuthoritativeMainFrame() ?? null;
      if (secret && shouldInjectDesktopNonce(details, decision)) {
        requestHeaders[DESKTOP_NONCE_HEADER] = secret;
        injected += 1;
      }
    } catch { /* never block a request over header bookkeeping */ }
    callback({ requestHeaders });
  });
  const injecting = secret.length > 0; // only this boolean is ever logged, never the value
  try { log?.('[control-headers]', { event: 'installed', injecting }); } catch { /* */ }
  return () => {
    try { session.webRequest.onBeforeSendHeaders(null); } catch { /* */ }
    try { log?.('[control-headers]', { event: 'uninstalled', injected, stripped }); } catch { /* */ }
  };
}

/** Headers for main's own NON-voice backend calls. */
export function desktopNonceHeaders(nonce) {
  return typeof nonce === 'string' && nonce ? { [DESKTOP_NONCE_HEADER]: nonce } : {};
}

/**
 * Merge caller headers for a VOICE request. Only the attestation (and ordinary
 * headers) pass; a desktop nonce is removed even if a caller supplied one.
 */
export function voiceRequestHeaders(baseHeaders = {}, extraHeaders = {}) {
  const merged = { ...baseHeaders, ...(extraHeaders && typeof extraHeaders === 'object' ? extraHeaders : {}) };
  for (const key of Object.keys(merged)) if (String(key).toLowerCase() === DESKTOP_NONCE_HEADER) delete merged[key];
  return merged;
}

/**
 * POST /api/control/disarm {reason}. Anyone may disarm (GUARD_EXEMPT); main sends
 * the nonce so the ledger records the desktop operator. 404-tolerant (the control
 * surface may be absent): returns {ok:false, status:404}.
 */
export async function postControlDisarm({ fetchImpl = globalThis.fetch, backendUrl, nonce, tenantId, userId, reason = 'voice_keyword', timeoutMs = 4000 } = {}) {
  try {
    const response = await fetchImpl(`${String(backendUrl).replace(/\/+$/, '')}/api/control/disarm`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(tenantId ? { 'x-solomon-tenant': tenantId, 'x-tenant-id': tenantId } : {}),
        ...(userId ? { 'x-solomon-user': userId } : {}),
        ...desktopNonceHeaders(nonce),
      },
      body: JSON.stringify({ reason: String(reason || 'voice_keyword').slice(0, 60) }),
      signal: typeof AbortSignal?.timeout === 'function' ? AbortSignal.timeout(timeoutMs) : undefined,
    });
    return { ok: response.ok, status: response.status };
  } catch (error) {
    return { ok: false, status: 0, error: String(error?.name || error?.message || error).slice(0, 60) };
  }
}
