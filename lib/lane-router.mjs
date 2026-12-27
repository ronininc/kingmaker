// lib/lane-router.mjs — the task ladder (2026-12-27). "Use the full stack only when needed": try the smallest lane
// that can do the work, check the result against the Oracle (pass/fail, binary), and move up one lane only on a fail.
//
//   reflex      deterministic / decision question; no model generation
//   jev         Open Jev picks a known method (lib/open-jev.mjs)
//   local-model the device's local chat brain (lib/profile.mjs tiers)
//   solomon     the governed runtime on top (TSS server, when installed)
//   dispatch    specialty levels under Kingmaker (Hermes agent, OpenBot) — the last resort
//
// A lane with no handler is skipped. A lane whose result passes the Oracle ends the ladder; higher lanes are never
// called. Enforcement lives in the caller's gates (money, outbound messages, connector writes, proposals) and is not
// weakened here.
//
// The Oracle: `oracle({ request, lane, result, prior })` returns true/false, or `{ pass, reason }`. The default
// oracle only rejects an empty or `{ ok: false }` result; it does NOT measure a quality metric. Pass a real oracle
// (README "The Oracle") when the requirement names a standard.

export const LANES = Object.freeze(['reflex', 'jev', 'local-model', 'solomon', 'dispatch']);

export const LANE_ROLES = Object.freeze({
  reflex: 'deterministic or decision question; no model generation',
  jev: 'Open Jev method route over known methods',
  'local-model': 'the device local chat brain',
  solomon: 'the governed runtime on top (TSS), when installed',
  dispatch: 'specialty levels (Hermes agent, OpenBot); last resort',
});

/** True when a lane result is usable at all (not null, not an empty string, not `{ ok: false }`). */
export function usableResult(result) {
  if (typeof result === 'string') return result.trim().length > 0;
  if (result === null || result === undefined || result === false) return false;
  if (typeof result === 'object' && result.ok === false) return false;
  return true;
}

/** Default oracle: usable-result only. Honest label recorded on every verdict. */
export function defaultOracle(result) {
  return usableResult(result) ? { pass: true, kind: 'usable-result' } : { pass: false, kind: 'usable-result', reason: 'empty result' };
}

/**
 * Run the ladder. Returns `{ ok, lane, result, oracle, attempts, reason }`.
 * `attempts` is the ordered evidence: every lane tried, with its state and why it failed.
 */
export async function runLaneLadder({ request, handlers = {}, available = {}, oracle = defaultOracle, lanes = LANES, log = () => {} } = {}) {
  const attempts = [];
  for (const lane of lanes) {
    const handler = handlers[lane];
    if (typeof handler !== 'function') { attempts.push({ lane, state: 'skipped', reason: 'no handler' }); continue; }
    if (available[lane] === false) { attempts.push({ lane, state: 'skipped', reason: 'not available' }); continue; }
    let result;
    try {
      result = await handler({ request, lane, prior: attempts });
    } catch (e) {
      attempts.push({ lane, state: 'error', reason: String(e?.message ?? e) });
      log('lane_error', { lane, error: String(e?.message ?? e) });
      continue;
    }
    let verdict;
    try {
      verdict = oracle === defaultOracle ? defaultOracle(result) : await oracle({ request, lane, result, prior: attempts });
    } catch (e) {
      verdict = { pass: false, reason: `oracle error: ${String(e?.message ?? e)}`, kind: 'oracle-error' };
    }
    const pass = verdict === true || (verdict && typeof verdict === 'object' && verdict.pass === true);
    const kind = verdict && typeof verdict === 'object' && verdict.kind ? verdict.kind : oracle === defaultOracle ? 'usable-result' : 'oracle';
    const why = verdict && typeof verdict === 'object' && verdict.reason ? String(verdict.reason) : null;
    if (pass) {
      attempts.push({ lane, state: 'pass', oracle: kind });
      log('lane_pass', { lane, oracle: kind });
      return { ok: true, lane, result, oracle: kind, attempts };
    }
    attempts.push({ lane, state: 'fail', oracle: kind, ...(why ? { reason: why } : {}) });
    log('lane_fail', { lane, oracle: kind, ...(why ? { reason: why } : {}) });
  }
  const anyTried = attempts.some((a) => a.state === 'pass' || a.state === 'fail' || a.state === 'error');
  const reason = anyTried ? `no lane passed the oracle (${attempts.filter((a) => a.state !== 'skipped').map((a) => a.lane).join(' → ')})` : 'no lane available';
  return { ok: false, lane: null, result: null, oracle: oracle === defaultOracle ? 'usable-result' : 'oracle', attempts, reason };
}
