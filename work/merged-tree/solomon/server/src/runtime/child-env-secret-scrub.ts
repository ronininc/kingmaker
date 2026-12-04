// [WP7] CHILD-ENV SECRET SCRUB — keep the per-launch control-surface authority roots out of
// every child process the backend spawns.
//
// The desktop mints two per-launch secrets and hands them to the backend it spawns:
//   - SOLOMON_VOICE_ATTESTATION_KEY: the HMAC key an owner_voice attestation (solvox2) is signed
//     with. Whoever holds it can mint a valid owner-voice token for ANY transcript.
//   - SOLOMON_DESKTOP_CONTROL_NONCE: a loopback TEXT request carrying it resolves to
//     operator_typed/desktop_nonce (architecture B2(b)) — i.e. it can arm and confirm.
// The backend's principal verifier (WP1) and turn integration (WP5) read both LIVE from
// process.env, so they must stay in the backend's own environment. But the backend also spawns
// children that inherit process.env — including MODEL-WRITTEN code (codegen `node --test` and
// `--self-test` via generatedNodeOptions = {...process.env}), third-party MCP binaries, npx
// wrangler, engine sidecars. Any of those holding either value can forge the owner.
//
// This module wraps every spawning export of node:child_process (spawn, spawnSync, exec,
// execSync, execFile, execFileSync, fork) so the env a child actually receives never contains
// those keys — whether the caller passed an explicit env ({...process.env}), or none (Node's
// default is process.env). It then calls module.syncBuiltinESMExports() so ESM named imports
// (`import { execFileSync } from 'node:child_process'`) see the wrapped functions too.
//
// ORDERING CONSTRAINT: install before any module captures a child_process function by value
// (e.g. top-level `const { spawn } = require('child_process')`) and before any child spawns.
// server/src/index.ts imports ./runtime/child-env-secret-scrub-install.js as its FIRST import.
// ESM named-import bindings and `cp.spawn(...)` property calls are live, so they are covered
// regardless of order; by-value captures are not — hence first.
//
// Known limit: worker_threads Workers share the parent env by default and are not wrapped here
// (no model-written code runs in a Worker today). The stronger fix — a private boot channel that
// lets the backend drop both keys from process.env entirely — needs WP1's verifier to read them
// from a boot-captured store instead of process.env; recorded in the WP7 handoff.
import childProcess from 'node:child_process';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { promisify } from 'node:util';

/** Env keys that must never reach a child process of the backend. */
export const CHILD_ENV_SECRET_KEYS: readonly string[] = Object.freeze([
  'SOLOMON_VOICE_ATTESTATION_KEY',
  'SOLOMON_DESKTOP_CONTROL_NONCE',
  // Drives the operator's live, logged-in web views (live-web control): never for model-written children.
  'SOLOMON_LIVE_WEB_CONTROL_TOKEN',
]);

/** Belt-and-braces pattern for any future variant of the same authority roots. */
export const CHILD_ENV_SECRET_PATTERN = /(?:VOICE_ATTESTATION|CONTROL_NONCE)/i;

export function isChildEnvSecretKey(key: string): boolean {
  const upper = String(key).toUpperCase();
  return CHILD_ENV_SECRET_KEYS.includes(upper) || CHILD_ENV_SECRET_PATTERN.test(upper);
}

/** A copy of `env` (default process.env) without the control-surface secrets. */
export function scrubChildEnv(env: NodeJS.ProcessEnv | Record<string, string | undefined> = process.env): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const key of Object.keys(env)) {
    if (isChildEnvSecretKey(key)) continue;
    out[key] = env[key];
  }
  return out;
}

type AnyFn = (...args: unknown[]) => unknown;
const WRAPPED = Symbol.for('solomon.childEnvSecretScrub.wrapped');
// exec/execSync take (command, options?, callback?); the rest take (file, args?, options?, cb?).
const WRAPPED_EXPORTS = ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork'] as const;

function isOptionsObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Rewrite a child_process call's arguments so the options carry a scrubbed env. */
export function scrubSpawnArguments(name: string, args: unknown[]): unknown[] {
  const next = args.slice();
  const takesArgv = name !== 'exec' && name !== 'execSync';
  let index = 1;
  // (file, args, ...) or (file, undefined|null, options, ...): options sit after the argv slot.
  if (takesArgv && (Array.isArray(next[1]) || ((next[1] === undefined || next[1] === null) && next.length > 2))) index = 2;
  const candidate = next[index];
  if (isOptionsObject(candidate)) {
    next[index] = { ...candidate, env: scrubChildEnv((candidate.env as NodeJS.ProcessEnv | undefined) ?? process.env) };
  } else if (candidate === undefined || candidate === null) {
    next[index] = { env: scrubChildEnv(process.env) };
  } else if (typeof candidate === 'function') {
    next.splice(index, 0, { env: scrubChildEnv(process.env) });
  } else {
    // Unrecognised shape: leave it to Node's own validation (it will throw).
    return args;
  }
  return next;
}

let installed = false;

/** Idempotently wrap node:child_process so no child ever inherits the control-surface secrets. */
export function installChildEnvSecretScrub(): void {
  if (installed) return;
  const cjs = createRequire(import.meta.url)('node:child_process') as Record<string, AnyFn & { [WRAPPED]?: true }>;
  const targets = new Set<Record<string, AnyFn & { [WRAPPED]?: true }>>([cjs, childProcess as unknown as Record<string, AnyFn & { [WRAPPED]?: true }>]);
  for (const target of targets) {
    for (const name of WRAPPED_EXPORTS) {
      const original = target[name];
      if (typeof original !== 'function' || original[WRAPPED]) continue;
      const wrapped = function scrubbedChildProcessCall(this: unknown, ...callArgs: unknown[]) {
        return original.apply(this, scrubSpawnArguments(name, callArgs));
      } as AnyFn & { [WRAPPED]?: true };
      wrapped[WRAPPED] = true;
      // util.promisify(exec/execFile) uses a custom symbol that closes over Node's ORIGINAL
      // function; re-point it through the scrub so the promisified form is covered too.
      const custom = (original as unknown as Record<symbol, AnyFn | undefined>)[promisify.custom];
      if (typeof custom === 'function') {
        (wrapped as unknown as Record<symbol, AnyFn>)[promisify.custom] = (...promiseArgs: unknown[]) => custom(...scrubSpawnArguments(name, promiseArgs));
      }
      Object.defineProperty(wrapped, 'name', { value: original.name });
      target[name] = wrapped;
    }
  }
  syncBuiltinESMExports();
  installed = true;
}

export function childEnvSecretScrubInstalled(): boolean {
  return installed;
}
