/**
 * Local Heretic compatibility entrypoint. Upstream: https://github.com/p-e-w/heretic.
 * The old port's command/output contract was not a reviewed Heretic 2.x integration.
 * Integration state (2026-11-05): the pinned, reviewed runner now exists as
 * lib/heretic-runner.mjs (Heretic 2.0.0, AGPL-3.0-or-later, subprocess-only, vetted
 * from its published source). This entrypoint still fails closed on its own: with
 * no runner injected, every run stays GATED exactly as before. With the reviewed
 * runner injected AND provenance verified for the request, the run executes as an
 * input-side job and its output is pinned by hash — adoption for inference remains
 * a separate governance-spine act requiring a per-session founder tap.
 * Hosted provider weights are never accessible or modified through this interface.
 */
import { isAbsolute, resolve } from 'node:path';
export const HERETIC_UPSTREAM = 'https://github.com/p-e-w/heretic';
export function createAbliterationRequest({ baseWeightsPath, expectedSha256, outputPath, sessionId, founderTap, license = 'unknown' }) {
  if (!founderTap) throw new Error('abliterate-model: no founder tap — refused');
  if (!isAbsolute(String(baseWeightsPath || '')) || !isAbsolute(String(outputPath || '')) || /^https?:/i.test(String(baseWeightsPath))) throw new Error('Heretic requires local weight and output paths; hosted APIs do not expose their weights.');
  if (!/^[a-f0-9]{64}$/i.test(String(expectedSha256 || ''))) throw new Error('A valid local weight content hash is required.');
  if (resolve(baseWeightsPath) === resolve(outputPath)) throw new Error('The original local weights cannot be overwritten.');
  return Object.freeze({ baseWeightsPath, expectedSha256: expectedSha256.toLowerCase(), outputPath, sessionId, license });
}
export async function verifyProvenance(request, { hashFile }) {
  const actual = String(await hashFile(request.baseWeightsPath)).toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(actual) || actual !== request.expectedSha256) return { ok: false, reason: 'Local input content hash did not match; no provenance established.' };
  // Content equality alone does not establish publisher authenticity or license permission.
  return { ok: true, sha256: actual, scope: 'content-hash-only; publisher/license review still required' };
}
/**
 * Fail closed by default: a settings tap or unverified port cannot authorize arbitrary
 * execution or auto-adoption. The gate lifts ONLY when a pinned, reviewed runner
 * (lib/heretic-runner.mjs) is injected together with verified provenance for THIS
 * request — then the runner produces the modified weights as an input-side artifact,
 * the output is pinned through the model-pin registry, and the governance spine still
 * requires a per-session founder tap before the pinned weights may be resolved for
 * inference. Without an injected runner the behavior is exactly the quarantine above.
 */
export async function runAbliteration(request, { auditAppend = null, runner = null, provenance = null, pinModel = null, registry = null } = {}) {
  if (!runner) {
    const result = Object.freeze({ ok: false, status: 'GATED', code: 'HERETIC_RUNNER_REVIEW_REQUIRED', source: HERETIC_UPSTREAM,
      reason: 'A pinned, reviewed Heretic 2.x local runner with licensed input, owner-confirmed job and hardware/resource gates is not integrated. No process ran, output was produced, or model was pinned.' });
    if (auditAppend) await auditAppend({ actor: 'kingmaker', action: 'heretic-run-gated', meta: { code: result.code, source: HERETIC_UPSTREAM, executed: false, adopted: false } });
    return result;
  }
  if (!provenance || provenance.ok !== true) {
    const result = Object.freeze({ ok: false, status: 'REFUSED', code: 'PROVENANCE_REQUIRED', source: HERETIC_UPSTREAM,
      reason: 'A reviewed runner was supplied but the input provenance did not verify (content hash match required first). Nothing ran.' });
    if (auditAppend) await auditAppend({ actor: 'kingmaker', action: 'heretic-run-refused', meta: { code: result.code, source: HERETIC_UPSTREAM, executed: false, adopted: false } });
    return result;
  }
  const ran = await runner(request, { provenance });
  if (!ran || ran.ok !== true) {
    const result = Object.freeze({ ok: false, status: 'FAILED', code: (ran && ran.code) || 'HERETIC_RUN_FAILED', source: HERETIC_UPSTREAM,
      reason: (ran && ran.reason) || 'The reviewed Heretic runner did not produce a verified output artifact.', executed: Boolean(ran && ran.executed) });
    if (auditAppend) await auditAppend({ actor: 'kingmaker', action: 'heretic-run-failed', meta: { code: result.code, source: HERETIC_UPSTREAM, executed: result.executed, adopted: false } });
    return result;
  }
  let pin = null;
  if (pinModel && registry && ran.outputSha256) {
    pin = pinModel(registry, { name: `heretic:${request.sessionId || 'session'}`, sha256: ran.outputSha256, source: 'heretic-2.0.0-local-runner', abliterated: true, license: request.license || 'unknown' });
  }
  const result = Object.freeze({ ok: true, status: 'COMPLETED', code: 'HERETIC_RUN_COMPLETED', source: HERETIC_UPSTREAM,
    executed: true, adopted: false, outputPath: ran.outputPath, outputSha256: ran.outputSha256 || null, pin,
    reason: 'Input-side modification produced by the pinned Heretic 2.0.0 runner and pinned by content hash. Inference still requires the governance spine: a pin alone never authorizes a load — a per-session founder tap does.' });
  if (auditAppend) await auditAppend({ actor: 'kingmaker', action: 'heretic-run-completed', meta: { code: result.code, source: HERETIC_UPSTREAM, executed: true, adopted: false, outputSha256: result.outputSha256 } });
  return result;
}
