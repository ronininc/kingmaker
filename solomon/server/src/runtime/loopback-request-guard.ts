// SEC-001 (CRITICAL): DNS-rebinding + CSRF defense — the FIRST thing every request hits.
// In local (non-public-SaaS) mode the loopback owner is admitted as ROOT purely because
// the TCP peer is 127.0.0.1 (sovereign-local-session). Three BROWSER-driven vectors abuse
// that from a page the operator merely visits:
//   (a) DNS REBINDING — evil.com re-resolves to 127.0.0.1 and fetches its OWN origin, so
//       the request lands on loopback carrying `Host: evil.com` (same-origin ⇒ no CORS).
//   (b) plain CSRF — evil.com fetches http://127.0.0.1:3001 directly: `Host: 127.0.0.1`
//       but `Origin: https://evil.com` (a simple request skips preflight, so the ROOT
//       side effect fires blind even though the response is unreadable).
//   (c) OPAQUE-ORIGIN CSRF — a sandboxed iframe (no allow-same-origin), a file: page or a
//       data: page sends `Origin: null`. That is NOT an absent Origin: it is a browser
//       context we cannot attribute, and a simple form POST from it (e.g. a body-less
//       POST /api/connectivity/toggle) would otherwise reach the handler.
// Reject any request whose Host is not loopback (defeats a) OR whose Origin, when present,
// is not a loopback http(s) origin (defeats b and c). Same-origin/non-browser callers (the
// packaged renderer at http://127.0.0.1:3001, the Vite dev proxy at localhost, curl,
// in-process fetches, Electron main-process fetches) carry a loopback Host and a
// loopback-or-absent Origin, so they pass untouched. No first-party client sends
// `Origin: null`: first-party sandboxed iframes all keep allow-same-origin, and the only
// opaque-origin frames render UNTRUSTED/generated HTML — exactly what this must stop.
// CORS never lists 'null', so such a caller could not read a response anyway; rejecting
// it on every method loses nothing legitimate. CORS only gates READING a response — it
// never stops the request or its side effect, so it is not a CSRF defense.

const LOOPBACK_HOSTNAMES = new Set(['127.0.0.1', 'localhost', '::1']);

function bareHost(value: string): string {
  const h = String(value).trim();
  if (h.startsWith('[')) { const end = h.indexOf(']'); return (end > 0 ? h.slice(1, end) : h).toLowerCase(); }
  const colon = h.lastIndexOf(':');
  return (colon > -1 ? h.slice(0, colon) : h).toLowerCase();
}

export function isLoopbackOrigin(origin: string): boolean {
  try {
    const url = new URL(origin);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
    return LOOPBACK_HOSTNAMES.has(url.hostname.replace(/^\[|\]$/g, '').toLowerCase());
  } catch {
    return false;
  }
}

export function loopbackRequestGuard() {
  return (req: any, res: any, next: any) => {
    const host = String(req.headers?.host ?? '').trim();
    if (host !== '' && !LOOPBACK_HOSTNAMES.has(bareHost(host))) {
      res.status(403).json({ ok: false, error: 'FAIL_CLOSED: non-loopback Host rejected (DNS-rebinding defense).', externalActionTaken: false });
      return;
    }
    // `Origin: null` is deliberately NOT treated as absent — it falls through to
    // isLoopbackOrigin('null'), which is false, and is rejected (vector c).
    const origin = String(req.headers?.origin ?? '').trim();
    if (origin !== '' && !isLoopbackOrigin(origin)) {
      res.status(403).json({ ok: false, error: 'FAIL_CLOSED: cross-origin request rejected (CSRF defense).', externalActionTaken: false });
      return;
    }
    next();
  };
}
