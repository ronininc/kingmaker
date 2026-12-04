// LOCAL SERVICE FETCH — a deliberately tiny door for services on this machine.
//
// fetchPublicPage refuses loopback absolutely, and that must not change: it is
// the guard that stops a crafted link steering Solomon at its own governance API.
// But a self-hosted search service (SearXNG) runs on 127.0.0.1, so Solomon needs
// SOME way to reach it.
//
// The answer is a second, separate door rather than a hole in the first one. This
// module is the opposite of the public fetcher in every respect:
//
//   - It talks ONLY to 127.0.0.1, as a literal. No hostname, so nothing to
//     resolve and nothing to rebind.
//   - It talks ONLY to one configured port, and refuses the ports Solomon's own
//     services listen on, so it can never be pointed at the governance API.
//   - It talks ONLY to one configured path prefix.
//   - It NEVER follows redirects. A redirect is how a local service would be
//     used to reach somewhere else, so a 3xx is simply refused.
//   - It is OFF unless explicitly configured.
//
// Because the address is a hardcoded literal rather than anything derived from
// input, this cannot be steered by a URL, a search result, or a fetched page.
// That is the property that makes a second door safe where widening the first
// would not have been.

import { request as httpRequest } from 'node:http';

/** Ports Solomon's own runtime uses. Never reachable through this door. */
const SOLOMON_RESERVED_PORTS = new Set([3000, 3001, 3011, 5173, 4173, 8080]);

export type LocalFetchCode =
  | 'NOT_CONFIGURED'
  | 'PORT_RESERVED'
  | 'PORT_INVALID'
  | 'PATH_NOT_ALLOWED'
  | 'REDIRECT_REFUSED'
  | 'SERVICE_DOWN'
  | 'HTTP_ERROR'
  | 'TIMEOUT';

export type LocalFetchResult =
  | { ok: true; status: number; body: string; byteLength: number }
  | { ok: false; code: LocalFetchCode; reason: string };

export interface LocalServiceConfig {
  port: number;
  /** Only paths beginning with this are reachable. */
  pathPrefix: string;
}

/**
 * Resolve the local search service configuration. Absent configuration means the
 * door does not exist, not that it is open.
 */
export function resolveLocalSearchService(env: NodeJS.ProcessEnv = process.env): { ok: true; config: LocalServiceConfig } | { ok: false; code: LocalFetchCode; reason: string } {
  const raw = String(env.SOLOMON_SEARXNG_PORT ?? '').trim();
  if (!raw) {
    return {
      ok: false,
      code: 'NOT_CONFIGURED',
      reason: 'SOLOMON_SEARXNG_PORT is not set, so no local search service is configured. Start SearXNG and set that variable to its port to enable unmetered search.',
    };
  }
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) {
    return { ok: false, code: 'PORT_INVALID', reason: `"${raw}" is not a usable port. Use a port above 1023.` };
  }
  if (SOLOMON_RESERVED_PORTS.has(port)) {
    // Refusing this is the whole point of the door being narrow.
    return {
      ok: false,
      code: 'PORT_RESERVED',
      reason: `Port ${port} is one of Solomon's own runtime ports. This lane exists to reach a search service, and must never be able to reach Solomon itself. Run SearXNG on a different port.`,
    };
  }
  return { ok: true, config: { port, pathPrefix: '/search' } };
}

export interface LocalFetchOptions {
  timeoutMs?: number;
  maxBytes?: number;
  env?: NodeJS.ProcessEnv;
  /** Injected for tests, so no socket is opened. */
  transport?: (req: { port: number; path: string; timeoutMs: number }) => Promise<{ status: number; body: string; headers: Record<string, string> }>;
}

const defaultTransport = (req: { port: number; path: string; timeoutMs: number }): Promise<{ status: number; body: string; headers: Record<string, string> }> =>
  new Promise((resolve, reject) => {
    // 127.0.0.1 is a LITERAL here. Nothing derived from input reaches this call,
    // so there is no hostname to resolve and no address to rebind.
    const client = httpRequest(
      { host: '127.0.0.1', port: req.port, path: req.path, method: 'GET', headers: { accept: 'application/json' } },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          const headers: Record<string, string> = {};
          for (const [k, v] of Object.entries(res.headers)) headers[k.toLowerCase()] = Array.isArray(v) ? v.join(', ') : String(v ?? '');
          resolve({ status: Number(res.statusCode ?? 0), body: Buffer.concat(chunks).toString('utf8'), headers });
        });
      },
    );
    const deadline = setTimeout(() => client.destroy(new Error('timed out')), req.timeoutMs);
    client.on('close', () => clearTimeout(deadline));
    client.on('error', (e) => { clearTimeout(deadline); reject(e); });
    client.end();
  });

/**
 * Fetch from the configured local service. `path` must begin with the allowed
 * prefix; everything else is refused before a socket is opened.
 */
export async function fetchLocalService(path: string, options: LocalFetchOptions = {}): Promise<LocalFetchResult> {
  const resolved = resolveLocalSearchService(options.env);
  if (!resolved.ok) return { ok: false, code: resolved.code, reason: resolved.reason };

  const requestPath = String(path ?? '');
  if (!requestPath.startsWith(resolved.config.pathPrefix)) {
    return {
      ok: false,
      code: 'PATH_NOT_ALLOWED',
      reason: `Only paths under "${resolved.config.pathPrefix}" are reachable on the local service lane. "${requestPath.slice(0, 40)}" is not.`,
    };
  }

  const transport = options.transport ?? defaultTransport;
  let response: { status: number; body: string; headers: Record<string, string> };
  try {
    response = await transport({ port: resolved.config.port, path: requestPath, timeoutMs: options.timeoutMs ?? 10_000 });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (/ECONNREFUSED/i.test(message)) {
      return {
        ok: false,
        code: 'SERVICE_DOWN',
        reason: `Nothing is listening on 127.0.0.1:${resolved.config.port}. SearXNG is configured but not running, so search is unavailable — I will not pretend otherwise.`,
      };
    }
    return { ok: false, code: /timed out/i.test(message) ? 'TIMEOUT' : 'SERVICE_DOWN', reason: `The local search service did not answer: ${message}` };
  }

  // A redirect is exactly how a local service would be used to reach somewhere
  // else. There is no legitimate reason for a search API to redirect us.
  if (response.status >= 300 && response.status < 400) {
    return {
      ok: false,
      code: 'REDIRECT_REFUSED',
      reason: `The local service answered with a ${response.status} redirect, which this lane never follows. A search API has no reason to redirect.`,
    };
  }
  if (response.status < 200 || response.status >= 300) {
    return { ok: false, code: 'HTTP_ERROR', reason: `The local search service returned HTTP ${response.status}.` };
  }

  const maxBytes = options.maxBytes ?? 4_000_000;
  const body = response.body.length > maxBytes ? response.body.slice(0, maxBytes) : response.body;
  return { ok: true, status: response.status, body, byteLength: Buffer.byteLength(body, 'utf8') };
}
