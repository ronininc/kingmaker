// lib/oauth-login.mjs — a REAL OAuth 2.0 login for a battery pack: authorization-code flow
// with PKCE (S256), the installed-app pattern (loopback redirect), against the provider's
// published endpoints. This module is provider-shaped, not provider-faked: the endpoints,
// scopes, and client identity come from the pack descriptor + configure-time client
// registration; the token exchange is the genuine protocol exchange — code, verifier,
// redirect binding — and the tokens it yields exist only sealed in the installation vault
// (lib/armor-vault.mjs) or in memory inside a draw.
//
// A login is a configure-time act: the owner registers the OAuth client with the provider
// (for Google: a "Desktop app" client in their own Cloud project) and signs in as themselves.
// Kingmaker ships blank — no client id, no secret, no token is baked into the build.

import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';

const b64url = (buf) => Buffer.from(buf).toString('base64url');

/** One PKCE pair: verifier (kept, in memory only) and its S256 challenge (sent). */
export function pkcePair() {
  const verifier = b64url(randomBytes(32));
  const challenge = b64url(createHash('sha256').update(verifier).digest());
  return { verifier, challenge, method: 'S256' };
}

const form = (obj) => new URLSearchParams(Object.entries(obj).filter(([, v]) => v !== undefined && v !== null)).toString();

/**
 * Create the login handle for one OAuth-capable pack descriptor.
 *   descriptor: carries oauth: { authorizationEndpoint, tokenEndpoint, scopes[] }.
 *   vault:      the installation vault; tokens seal into `slot`.
 *   clientId / clientSecret: the owner's configure-time client registration (a desktop
 *     client's secret is not treated as secret by Google, but it is still drawn from
 *     configuration, never shipped).
 *   fetchImpl:  the transport seam.
 *   now:        clock seam (expiry math is tested against it).
 *
 * → { begin({ redirectUri }) → { url, state }, complete({ code, state }) → result,
 *     credential() → { kind:'oauth', accessToken } | { ok:false, reason },
 *     revoke(), slot }
 * Refusals are values, never throws.
 */
export function createOAuthLogin(descriptor, { vault, slot, clientId, clientSecret = null, fetchImpl = fetch, now = () => Date.now() } = {}) {
  if (!descriptor?.oauth) throw new Error(`oauth-login: pack ${descriptor?.id ?? '?'} has no OAuth surface`);
  if (!vault) throw new Error('oauth-login: the installation vault is required');
  if (!clientId) throw new Error('oauth-login: a configure-time OAuth client id is required (Kingmaker ships blank)');
  const { authorizationEndpoint, tokenEndpoint, scopes } = descriptor.oauth;
  let pending = null; // { verifier, state, redirectUri } — memory only, one dance at a time

  function begin({ redirectUri } = {}) {
    if (!redirectUri) return { ok: false, reason: 'oauth: a redirect URI is required (the loopback listener\'s)' };
    const { verifier, challenge, method } = pkcePair();
    const state = b64url(randomBytes(16));
    pending = { verifier, state, redirectUri };
    const url = new URL(authorizationEndpoint);
    url.search = new URLSearchParams({
      response_type: 'code', client_id: clientId, redirect_uri: redirectUri,
      scope: scopes.join(' '), state, code_challenge: challenge, code_challenge_method: method,
      access_type: 'offline', prompt: 'consent',
    }).toString();
    return { ok: true, url: url.toString(), state };
  }

  async function tokenRequest(params) {
    let res;
    try {
      res = await fetchImpl(tokenEndpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: form(params),
      });
    } catch (e) {
      return { ok: false, reason: `oauth token request failed: ${String(e?.message ?? e).slice(0, 120)}` };
    }
    let json = null;
    try { json = await res.json(); } catch { json = null; }
    if (!res?.ok) return { ok: false, reason: `oauth token endpoint refused: HTTP ${res?.status ?? 'unknown'}${json?.error ? ` (${json.error})` : ''}` };
    return { ok: true, json };
  }

  const sealTokens = (json, previous = {}) => {
    const record = {
      accessToken: json.access_token,
      refreshToken: json.refresh_token ?? previous.refreshToken ?? null,
      expiresAt: now() + Math.max(0, Number(json.expires_in ?? 3600)) * 1000,
      scope: json.scope ?? scopes.join(' '),
      tokenType: json.token_type ?? 'Bearer',
    };
    vault.seal(slot, JSON.stringify(record));
    return record;
  };

  async function complete({ code, state } = {}) {
    if (!pending) return { ok: false, reason: 'oauth: no login in progress — begin() first' };
    if (!code) return { ok: false, reason: 'oauth: the callback carried no authorization code' };
    if (state !== pending.state) { pending = null; return { ok: false, reason: 'oauth: state mismatch — callback refused (possible forged callback)' }; }
    const { verifier, redirectUri } = pending;
    pending = null;
    const r = await tokenRequest({
      grant_type: 'authorization_code', code, redirect_uri: redirectUri, client_id: clientId,
      code_verifier: verifier, ...(clientSecret ? { client_secret: clientSecret } : {}),
    });
    if (!r.ok) return r;
    if (!r.json?.access_token) return { ok: false, reason: 'oauth: token endpoint returned no access token' };
    sealTokens(r.json);
    return { ok: true, docked: true, scope: r.json.scope ?? scopes.join(' ') };
  }

  /** The credential for one draw: unseal, refresh if expired, reseal. Memory only. */
  async function credential() {
    const raw = vault.unseal(slot);
    if (!raw) return { ok: false, reason: 'oauth: no sealed login in the vault' };
    let record;
    try { record = JSON.parse(raw); } catch { return { ok: false, reason: 'oauth: the sealed login does not parse' }; }
    if (record.accessToken && Number(record.expiresAt ?? 0) > now() + 30_000) {
      return { ok: true, kind: 'oauth', accessToken: record.accessToken };
    }
    if (!record.refreshToken) return { ok: false, reason: 'oauth: login expired and carries no refresh token — sign in again' };
    const r = await tokenRequest({
      grant_type: 'refresh_token', refresh_token: record.refreshToken, client_id: clientId,
      ...(clientSecret ? { client_secret: clientSecret } : {}),
    });
    if (!r.ok) { vault.revoke(slot); return { ok: false, reason: `oauth: refresh failed, login revoked — sign in again (${r.reason})` }; }
    const next = sealTokens(r.json, record);
    return { ok: true, kind: 'oauth', accessToken: next.accessToken };
  }

  function revoke() { pending = null; return vault.revoke(slot); }

  return { begin, complete, credential, revoke, slot, endpoints: { authorizationEndpoint, tokenEndpoint } };
}

/**
 * The loopback half of the installed-app flow: listen on 127.0.0.1 for the provider's
 * redirect, complete the exchange when it lands. → { url, redirectUri, result, close }
 * where `result` settles with complete()'s value (or a timeout refusal). The caller opens
 * `url` for the owner (their browser, their sign-in); Kingmaker never sees their password.
 */
export function startLoopbackLogin(login, { host = '127.0.0.1', port = 0, path = '/callback', timeoutMs = 180_000 } = {}) {
  let settle;
  const result = new Promise((resolve) => { settle = resolve; });
  const server = createServer(async (req, res) => {
    const u = new URL(req.url ?? '/', `http://${host}`);
    if (u.pathname !== path) { res.writeHead(404).end('not the callback'); return; }
    const error = u.searchParams.get('error');
    const done = error
      ? { ok: false, reason: `oauth: the provider returned an error at the callback (${error})` }
      : await login.complete({ code: u.searchParams.get('code'), state: u.searchParams.get('state') });
    res.writeHead(done.ok ? 200 : 400, { 'content-type': 'text/plain' })
      .end(done.ok ? 'Signed in. Your battery pack is docked — you can close this tab.' : `Sign-in failed: ${done.reason}`);
    settle(done);
    server.close();
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      const redirectUri = `http://${host}:${server.address().port}${path}`;
      const begun = login.begin({ redirectUri });
      if (!begun.ok) { server.close(); reject(new Error(begun.reason)); return; }
      const timer = setTimeout(() => { settle({ ok: false, reason: 'oauth: loopback login timed out waiting for the callback' }); server.close(); }, timeoutMs);
      timer.unref?.();
      resolve({ url: begun.url, redirectUri, result, close: () => { clearTimeout(timer); server.close(); } });
    });
  });
}
