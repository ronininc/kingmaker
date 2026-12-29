import { createHash } from 'node:crypto';
import { createGovernedHermesIssuer } from './governed-hermes-issuer.mjs';
const digest = s => createHash('sha256').update(s).digest('hex');

// runNative launches the pinned worker in the existing Studio sandbox. observe
// belongs to the independent observer, whose public key the issuer verifies.
// Neither callback comes from job input or from Hermes-generated text.
export function createStudioWebsiteIssuer({ runNative, observe, previewAdvisory = null, serial = null, ...authority }) {
  if (typeof runNative !== 'function' || typeof observe !== 'function') throw Error('UNCONFIGURED_STUDIO_TRANSPORT');
  return createGovernedHermesIssuer({
    ...authority,
    ...(serial ? { runSerial: serial.runExclusive } : {}),
    async runObserved({ signal, text, authorizationExpiresAt, providerApproval, ...scope }) {
      // The governed issuer already consumed and verified the exact owner approval.
      // Any preview advice is non-executable and does not change the Hermes draft.
      if (previewAdvisory) await previewAdvisory(Object.freeze(scope), { signal, authorizationExpiresAt });
      if (signal.aborted || (previewAdvisory && authorizationExpiresAt <= (authority.now ?? Date.now)())) throw Error('STUDIO_WEBSITE_DRAFT_ABORTED');
      if (serial && previewAdvisory) await serial.assertOllamaEmpty(signal);
      let result;
      try {
        result = await runNative(Object.freeze({
          scope: 'website-draft-only', id: scope.jobId, orderId: scope.orderId, text, requestHash: scope.textSha256, approval: providerApproval,
        }), { signal });
      } catch (error) {
        // A failed Hermes run is a draft failure with one stable code; the OpenBot fallback checks this code.
        if (signal.aborted) throw error;
        throw Error('HERMES_DRAFT_FAILED: ' + String(error?.message ?? error).slice(0, 200));
      } finally {
        // A cancelled or invalid completion can still leave a resident model.
        // No other managed job may start until the slot is known empty.
        if (serial) {
          try { await serial.assertOllamaEmpty(); }
          catch (err) { serial.quarantine(); throw err; }
        }
      }
      const rows = result?.native?.results;
      const row = rows?.[0];
      let draft;
      try { draft = JSON.parse(row?.summary).value; } catch { throw Error('INVALID_HERMES_DRAFT'); }
      if (signal.aborted || result.id !== scope.jobId || result.requestHash !== scope.textSha256 ||
          result.model !== 'qwen3:4b' || rows?.length !== 1 || row.task_index !== 0 ||
          row.model !== result.model || row.api_calls !== 1 || row.status !== 'completed' ||
          row.exit_reason !== 'completed' || row.truncated !== false || !Array.isArray(row.tool_trace) ||
          row.tool_trace.length || typeof draft !== 'string' || !draft || draft.length > 12000 ||
          digest(draft) !== result.outputSha256) throw Error('UNVERIFIED_HERMES_DRAFT');
      const receipt = await observe({ ...scope, result }, { signal });
      if (signal.aborted || receipt?.outputSha256 !== result.outputSha256) throw Error('OBSERVER_DRAFT_MISMATCH');
      return receipt;
    },
  });
}
