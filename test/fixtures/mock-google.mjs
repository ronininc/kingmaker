// test/fixtures/mock-google.mjs — a local stand-in for Google's OAuth 2.0 server AND the
// Gemini API, faithful to the published protocol surface (NOT a stub of our own client):
//   • GET  /o/oauth2/v2/auth — validates the authorization request (client, S256 challenge,
//     redirect), "consents" instantly, and 302s to the redirect URI with a code + state.
//   • POST /token — the real exchange rules: an authorization_code grant succeeds ONLY with
//     the code_verifier whose S256 hash matches the challenge from /authorize (a wrong
//     verifier is refused invalid_grant, exactly as Google refuses it); a refresh_token
//     grant mints a fresh access token.
//   • POST /v1beta/models/<model>:generateContent — the Gemini API shape, gated on a live
//     Bearer access token this server issued.
// Every request is logged ({ method, path, headers, body }) so tests assert on what the
// client actually sent. Tokens are distinctive strings so hygiene tests can grep for them.

import { createHash } from 'node:crypto';
import { createServer } from 'node:http';

const s256 = (verifier) => createHash('sha256').update(verifier).digest('base64url');

export async function createMockGoogle({ clientId = 'mock-desktop-client', expiresIn = 3600 } = {}) {
  const requests = [];
  const pending = new Map(); // code → { challenge, redirectUri }
  const accessTokens = new Set();
  const refreshTokens = new Set();
  let minted = 0;
  const mint = () => {
    minted += 1;
    const access = `mock-access-token-${minted}`;
    const refresh = `mock-refresh-token-${minted}`;
    accessTokens.add(access);
    refreshTokens.add(refresh);
    return { access, refresh };
  };

  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = Buffer.concat(chunks).toString('utf8');
    const u = new URL(req.url ?? '/', 'http://mock');
    requests.push({ method: req.method, path: u.pathname, headers: req.headers, body });
    const json = (status, obj) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(obj));

    if (req.method === 'GET' && u.pathname === '/o/oauth2/v2/auth') {
      const q = u.searchParams;
      if (q.get('client_id') !== clientId) return json(400, { error: 'invalid_client' });
      if (q.get('response_type') !== 'code') return json(400, { error: 'unsupported_response_type' });
      if (q.get('code_challenge_method') !== 'S256' || !q.get('code_challenge')) return json(400, { error: 'invalid_request', error_description: 'PKCE S256 required' });
      const code = `mock-auth-code-${pending.size + 1}`;
      pending.set(code, { challenge: q.get('code_challenge'), redirectUri: q.get('redirect_uri') });
      const back = new URL(q.get('redirect_uri'));
      back.searchParams.set('code', code);
      back.searchParams.set('state', q.get('state') ?? '');
      res.writeHead(302, { location: back.toString() }).end();
      return;
    }

    if (req.method === 'POST' && u.pathname === '/token') {
      const p = new URLSearchParams(body);
      if (p.get('client_id') !== clientId) return json(400, { error: 'invalid_client' });
      if (p.get('grant_type') === 'authorization_code') {
        const grant = pending.get(p.get('code'));
        if (!grant) return json(400, { error: 'invalid_grant', error_description: 'unknown code' });
        if (p.get('redirect_uri') !== grant.redirectUri) return json(400, { error: 'invalid_grant', error_description: 'redirect_uri mismatch' });
        if (s256(p.get('code_verifier') ?? '') !== grant.challenge) return json(400, { error: 'invalid_grant', error_description: 'PKCE verification failed' });
        pending.delete(p.get('code'));
        const t = mint();
        return json(200, { access_token: t.access, refresh_token: t.refresh, expires_in: expiresIn, token_type: 'Bearer', scope: 'https://www.googleapis.com/auth/generative-language' });
      }
      if (p.get('grant_type') === 'refresh_token') {
        if (!refreshTokens.has(p.get('refresh_token'))) return json(400, { error: 'invalid_grant', error_description: 'unknown refresh token' });
        const t = mint();
        return json(200, { access_token: t.access, expires_in: expiresIn, token_type: 'Bearer', scope: 'https://www.googleapis.com/auth/generative-language' });
      }
      return json(400, { error: 'unsupported_grant_type' });
    }

    const gen = u.pathname.match(/^\/v1beta\/models\/(.+):generateContent$/);
    if (req.method === 'POST' && gen) {
      const auth = req.headers.authorization ?? '';
      if (!accessTokens.has(auth.replace(/^Bearer /, ''))) return json(401, { error: { message: 'invalid or expired access token' } });
      const model = decodeURIComponent(gen[1]);
      return json(200, {
        modelVersion: model,
        candidates: [{ content: { parts: [{ text: 'mock gemini answer' }] } }],
        usageMetadata: { promptTokenCount: 14, candidatesTokenCount: 3 },
      });
    }

    return json(404, { error: 'not_found', path: u.pathname });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    base, requests, accessTokens, refreshTokens,
    endpoints: {
      authorizationEndpoint: `${base}/o/oauth2/v2/auth`,
      tokenEndpoint: `${base}/token`,
      apiBase: base,
    },
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}
