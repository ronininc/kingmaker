/**
 * Coding-via-NIM (#31) — an EXTERNAL_OPTIONAL coding provider that generates code through the free
 * NVIDIA NIM cloud model behind the SECURE CODE-EGRESS ENVELOPE.
 *
 * This is the answer to the ~6 tok/s local-coding pain: when the operator opts the external coding lane
 * in (SOLOMON_ENABLE_EXTERNAL_CODING) and a NIM key is present, code generation runs on a strong cloud
 * model. Every byte that leaves goes through secure-code-egress: an egress classifier refuses sensitive
 * code, the socket is pinned + TLS-strict + optionally SPKI-pinned (reroute/MITM = tamper, not trust),
 * the response is integrity-checked, and any anomaly fails CLOSED — our in-flight copy is dropped, a
 * tamper report is raised, and the request is REPLAYABLE (nothing was applied). Sovereignty is intact:
 * this lane is OFF by default and never a hidden fallback; deterministic + local providers are unchanged.
 */

import { createHash } from 'node:crypto';
import { parseModelFileManifest } from '../codegen-file-manifest.js';
import { resolveCodingNetworkBoundary, type CodingModelProvider, type CodingRequest, type CodingResult, type CodingProviderContext } from './coding-model-provider.js';
import { sendCodeToSecureNim } from '../inference/secure-code-egress.js';
import { isNimConfigured } from '../inference/nim-provider.js';

const DEFAULT_TIMEOUT_MS = 30_000;

function fail(reason: string, diagnostics: string[] = [reason]): CodingResult {
  return {
    ok: false, providerId: 'nim-secure', providerKind: 'EXTERNAL_OPTIONAL', authority: 'MODEL_ASSISTED',
    requiresExternalNetwork: true, usedExternalNetwork: false, changes: [], diagnostics, reason,
  };
}

/** Deterministic idempotency key: the SAME logical request yields the SAME key, so a replay after a
 *  tamper re-sends the identical request (never a new one). */
function idempotencyKeyFor(r: CodingRequest): string {
  return createHash('sha256').update(`${r.intent}\x00${String(r.outputPath ?? '')}`).digest('hex').slice(0, 24);
}

export const nimSecureCodingProvider: CodingModelProvider = {
  id: 'nim-secure',
  kind: 'EXTERNAL_OPTIONAL',
  label: 'NIM cloud model (behind the secure code-egress envelope)',
  requiresExternalNetwork: true,
  // Available ONLY when the operator has opted the external coding lane in AND a NIM key is present.
  // resolveCodingNetworkBoundary already enforces offline/policy/opt-in; this lane never self-enables.
  available: (ctx) => resolveCodingNetworkBoundary(ctx.env).externalLane === 'AVAILABLE_OPTIONAL' && isNimConfigured(),
  handles: (r) => r.kind === 'GENERATE' && !r.template && !r.schema && !r.operatorContent && typeof r.intent === 'string' && r.intent.trim().length > 0,
  generate: () => fail('nim-secure provider requires async invocation (invokeProvider / generateAsync)'),
  generateAsync: async (r: CodingRequest, _ctx: CodingProviderContext): Promise<CodingResult> => {
    const requestedPath = String(r.outputPath ?? '').trim();
    const instruction = `You are a code generator. Respond with ONLY a JSON object of the form {"files":[{"path":"<relative path>","content":"<full file contents>"}]}${requestedPath ? ` and include the file "${requestedPath}" with its complete contents` : ''}. No prose, no markdown fences. Task: ${r.intent}`;

    const outcome = await sendCodeToSecureNim({
      instruction,
      idempotencyKey: idempotencyKeyFor(r),
      timeoutMs: DEFAULT_TIMEOUT_MS,
      system: 'You output only a strict JSON file manifest. Never include commentary.',
    });

    switch (outcome.status) {
      case 'HELD_LOCAL':
        // The egress classifier refused to send this code to the cloud — correct: sensitive code stays
        // local. Falls back to the sovereign local/template lane, which is the right place for it.
        return fail(`nim-secure held this code local (not egressed): ${outcome.reason}. Falling back to the local lane.`);
      case 'UNAVAILABLE':
        return fail(`nim-secure unavailable (${outcome.reason}); falling back to the local lane.`);
      case 'TAMPER':
        // Transit tamper — NOTHING was applied and Solomon's in-flight copy was dropped. The request is
        // replayable with the identical idempotency key. Surface the report; do not silently proceed.
        return fail(
          `TRANSIT TAMPER DETECTED (${outcome.report.signal}) — nothing was applied; retry to replay the identical request.`,
          [`transit-tamper: ${outcome.report.signal}: ${outcome.report.detail}`, `requestDigest=${outcome.report.requestDigest}`, `at=${outcome.report.at}`, 'replayable=true'],
        );
      case 'OK': {
        const manifest = parseModelFileManifest(outcome.response);
        if (!manifest.ok) return fail(`nim-secure returned malformed structured output (${manifest.error}); falling back to the local lane.`);
        // This lane asks for whole files; an edits-only reply has nothing it can apply.
        if (manifest.files.length === 0) return fail(`nim-secure returned no whole files (MANIFEST_NO_FILES); falling back to the local lane.`);
        const ordered = requestedPath
          ? [...manifest.files.filter((f) => f.path === requestedPath), ...manifest.files.filter((f) => f.path !== requestedPath)]
          : manifest.files;
        return {
          ok: true, providerId: 'nim-secure', providerKind: 'EXTERNAL_OPTIONAL', authority: 'MODEL_ASSISTED',
          requiresExternalNetwork: true, usedExternalNetwork: true,
          changes: ordered.map((f) => ({ path: f.path, content: f.content, action: 'create' as const })),
          diagnostics: [], reason: `generated by the NIM cloud model behind the secure code-egress envelope as a ${manifest.files.length}-file manifest (digest ${outcome.requestDigest})`,
        };
      }
      default:
        return fail('nim-secure returned an unrecognized outcome; falling back to the local lane.');
    }
  },
};
