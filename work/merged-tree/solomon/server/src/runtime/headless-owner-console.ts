// HEADLESS OWNER CONSOLE — who the owner is when Solomon runs with no window.
//
// Operator rule (2026-10-07): whoever installed Sol Ghost and holds its console is the owner. A headless
// launcher mints a per-launch secret, SOLOMON_DESKTOP_CONTROL_NONCE, and only the owner's console holds it:
// Sol Ghost keeps it in the memory of the `sol-ghost start` process; desktop/headless-server.mjs (the Linux
// service) mints it when nobody handed one in and leaves it in a 0600 file in the runtime home for a local
// owner CLI.
//
// While SOLOMON_HEADLESS=1 the owner-only routes (HEADLESS_OWNER_ONLY_ROUTES) admit one caller without a
// login: a DIRECT local peer (loopback socket, no relay header) whose x-solomon-desktop-nonce equals that
// secret (constant-time). It is authenticated as the local owner: the primary ROOT account, in its own
// tenant. Every other caller is refused there with 403 owner_console_required — including every other
// loopback program (`sol-ghost say`, an MCP client, a browser tab), which sovereign local mode would
// otherwise admit as ROOT with no credentials at all. A hosted profile (SOLOMON_DEPLOYMENT_PROFILE=
// public-saas) never takes the nonce path; a login-required install keeps its credential wall.
//
// This opens a route, never an approval: money, outbound messages, connector writes and every proposal
// still need the owner's word through the control surface, exactly as before. The window app
// (SOLOMON_HEADLESS unset) is untouched: these routes keep their existing middleware there.

import { createHash, timingSafeEqual } from 'node:crypto';
import type { Request } from 'express';
import { DESKTOP_NONCE_HEADER, ENV } from './control-surface/contracts.js';
import { isDirectLocalPeer } from './local-peer.js';

/** The owner-only route prefixes that need the owner console in headless mode (index.ts mounts them). */
export const HEADLESS_OWNER_ONLY_ROUTES: readonly string[] = Object.freeze([
  '/api/vault',
  '/api/cli-anything',
  '/api/skill-reverse-engineering',
  '/api/capability-acquisition',
  '/api/capability-search',
  '/api/feature-watch',
  '/api/key-handoff',
  '/api/kingmaker-approver',
]);

export const OWNER_CONSOLE_REQUIRED = 'owner_console_required';
/** A launcher's nonce is 64 hex chars; anything shorter is not a launch secret and admits nobody. */
const MIN_NONCE_LENGTH = 32;

export function headlessRuntime(env: NodeJS.ProcessEnv = process.env): boolean {
  return String(env.SOLOMON_HEADLESS ?? '').trim() === '1';
}

function hostedProfile(env: NodeJS.ProcessEnv): boolean {
  return String(env.SOLOMON_DEPLOYMENT_PROFILE ?? '').trim().toLowerCase() === 'public-saas';
}

/** Equal-length digests, so neither the length nor the content of the secret leaks through timing. */
function sameSecret(given: string, expected: string): boolean {
  const a = createHash('sha256').update(given, 'utf8').digest();
  const b = createHash('sha256').update(expected, 'utf8').digest();
  return timingSafeEqual(a, b);
}

/**
 * Is this request the headless owner console? SOLOMON_HEADLESS=1, a configured launch nonce, not a hosted
 * profile, a direct local peer, and exactly one x-solomon-desktop-nonce header equal to the nonce.
 */
export function isHeadlessOwnerConsoleRequest(req: Pick<Request, 'headers' | 'socket'>, env: NodeJS.ProcessEnv = process.env): boolean {
  if (!headlessRuntime(env) || hostedProfile(env)) return false;
  const expected = String(env[ENV.desktopNonce] ?? '').trim();
  if (expected.length < MIN_NONCE_LENGTH) return false;
  if (!isDirectLocalPeer(req)) return false;
  const raw = req.headers?.[DESKTOP_NONCE_HEADER];
  if (typeof raw !== 'string') return false; // missing, or repeated (an array): never the console
  const given = raw.trim();
  return given.length > 0 && sameSecret(given, expected);
}
