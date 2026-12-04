// Acceptance-mode gate — the single fail-closed decision that governs whether the
// shell/voice acceptance harness may activate. Item 1 of the packaged-speech
// directive: the acceptance harness must be "enabled only by explicit acceptance
// launch arg + isolated profile; fail closed in production." This module is the
// enforcement point, kept PURE (no I/O, all inputs injected) so the production-
// refusal cases can be unit-tested deterministically.
//
// Acceptance mode is granted ONLY when ALL of the following hold:
//   1. the explicit launch arg `--solomon-acceptance` is present, AND
//   2. the session is NOT a packaged/production Solomon.app (app.isPackaged), AND
//   3. NODE_ENV is not a real production runtime *unless* an isolated profile is
//      supplied (the harness runs the SERVER in production mode for realism, so a
//      production server env alone must not enable — the isolated profile does), AND
//   4. an isolated acceptance profile dir is supplied via SOLOMON_ACCEPTANCE_PROFILE
//      that (a) is an absolute path, (b) lives under the injected temp root, and
//      (c) is NOT the operator's real Solomon profile.
//
// Anything short of all four → DISABLED. The default (no arg) is DISABLED.

import path from 'node:path';

export const ACCEPTANCE_ARG = '--solomon-acceptance';
export const ACCEPTANCE_PROFILE_ENV = 'SOLOMON_ACCEPTANCE_PROFILE';

function isUnder(childPath, parentPath) {
  if (!childPath || !parentPath) return false;
  const rel = path.relative(path.resolve(parentPath), path.resolve(childPath));
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

/**
 * Decide whether acceptance mode may activate.
 *
 * @param {object} opts
 * @param {string[]} opts.argv          - process argv (or a slice of it)
 * @param {Record<string,string|undefined>} opts.env - environment
 * @param {boolean} opts.isPackaged     - Electron app.isPackaged (true = production Solomon.app)
 * @param {string}  opts.tmpRoot        - the OS temp root an isolated profile MUST live under
 * @param {string}  [opts.realProfileDir] - the operator's real Solomon profile dir (must differ)
 * @returns {{ enabled: boolean, reason: string, profile?: string }}
 */
export function resolveAcceptanceMode({ argv = [], env = {}, isPackaged = false, tmpRoot = '', realProfileDir = '' }) {
  // (1) explicit arg — fail-closed default.
  if (!argv.includes(ACCEPTANCE_ARG)) {
    return { enabled: false, reason: `disabled: ${ACCEPTANCE_ARG} launch arg absent (fail-closed default)` };
  }
  // (2) never in a packaged production Solomon.app, regardless of any other input.
  if (isPackaged) {
    return { enabled: false, reason: 'refused: packaged production Solomon.app cannot enter acceptance mode' };
  }
  // (4a) isolated profile must be provided.
  const profile = env[ACCEPTANCE_PROFILE_ENV];
  if (!profile) {
    return { enabled: false, reason: `refused: no isolated ${ACCEPTANCE_PROFILE_ENV} (acceptance requires a dedicated profile)` };
  }
  // (4b) must be an absolute path.
  if (!path.isAbsolute(profile)) {
    return { enabled: false, reason: `refused: ${ACCEPTANCE_PROFILE_ENV} must be an absolute isolated path` };
  }
  // (4c) must NOT be the operator's real Solomon profile.
  if (realProfileDir && path.resolve(profile) === path.resolve(realProfileDir)) {
    return { enabled: false, reason: 'refused: acceptance profile equals the real operator profile (would touch real data)' };
  }
  // (4d) must live under the injected temp root — an isolated, throwaway location.
  if (!tmpRoot || !isUnder(profile, tmpRoot)) {
    return { enabled: false, reason: `refused: acceptance profile is not under the isolated temp root (${tmpRoot || 'unset'})` };
  }
  return { enabled: true, reason: 'granted: explicit arg + non-packaged session + isolated temp profile', profile };
}
