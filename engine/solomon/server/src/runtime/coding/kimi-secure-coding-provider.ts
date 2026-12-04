/**
 * Coding-via-KIMI — an EXTERNAL_OPTIONAL coding provider that generates code through KIMI‑K2 on
 * Ollama Cloud, behind the SAME secure code-egress envelope as the NIM lane (secure-code-egress.ts).
 *
 * This is the codegen half of the Kimi overflow booster: when the operator opts the external coding
 * lane in (SOLOMON_ENABLE_EXTERNAL_CODING) and an Ollama Cloud key is present, bulk code generation
 * runs on Kimi instead of burning Claude limits — every byte still goes through the egress classifier,
 * the pinned/TLS-strict socket, the integrity check, and the fail-closed tamper path (nothing applied,
 * replayable). Registered BEFORE the NIM lane so a Kimi-keyed operator prefers Kimi. OFF by default,
 * never a hidden fallback; deterministic + local providers are unchanged.
 */

import { createHash } from 'node:crypto';
import { parseModelFileManifest } from '../codegen-file-manifest.js';
import { resolveCodingNetworkBoundary, type CodingModelProvider, type CodingRequest, type CodingResult, type CodingProviderContext } from './coding-model-provider.js';
import { sendCodeToSecureNim } from '../inference/secure-code-egress.js';
import { isKimiConfigured, getKimiApiKey, getKimiBaseUrl, getKimiModel } from '../inference/kimi-provider.js';

const DEFAULT_TIMEOUT_MS = 45_000; // a large cloud model; more headroom than NIM

function fail(reason: string, diagnostics: string[] = [reason]): CodingResult {
  return {
    ok: false, providerId: 'kimi-secure', providerKind: 'EXTERNAL_OPTIONAL', authority: 'MODEL_ASSISTED',
    requiresExternalNetwork: true, usedExternalNetwork: false, changes: [], diagnostics, reason,
  };
}

function idempotencyKeyFor(r: CodingRequest): string {
  return createHash('sha256').update(`${r.intent}\x00${String(r.outputPath ?? '')}`).digest('hex').slice(0, 24);
}

// Route the secure envelope at Ollama Cloud instead of NVIDIA NIM (same hardening, different target).
const KIMI_EGRESS_DEPS = { nimConfigured: isKimiConfigured, apiKey: getKimiApiKey, baseUrl: getKimiBaseUrl, model: getKimiModel };

export const kimiSecureCodingProvider: CodingModelProvider = {
  id: 'kimi-secure',
  kind: 'EXTERNAL_OPTIONAL',
  label: 'Kimi‑K2 (Ollama Cloud) behind the secure code-egress envelope',
  requiresExternalNetwork: true,
  // Available ONLY when the operator has opted the external coding lane in AND a Kimi key is present.
  available: (ctx) => resolveCodingNetworkBoundary(ctx.env).externalLane === 'AVAILABLE_OPTIONAL' && isKimiConfigured(),
  handles: (r) => r.kind === 'GENERATE' && !r.template && !r.schema && !r.operatorContent && typeof r.intent === 'string' && r.intent.trim().length > 0,
  generate: () => fail('kimi-secure provider requires async invocation (invokeProvider / generateAsync)'),
  generateAsync: async (r: CodingRequest, _ctx: CodingProviderContext): Promise<CodingResult> => {
    const requestedPath = String(r.outputPath ?? '').trim();
    const instruction = `You are a code generator. Respond with ONLY a JSON object of the form {"files":[{"path":"<relative path>","content":"<full file contents>"}]}${requestedPath ? ` and include the file "${requestedPath}" with its complete contents` : ''}. No prose, no markdown fences. Task: ${r.intent}`;

    const outcome = await sendCodeToSecureNim({
      instruction,
      idempotencyKey: idempotencyKeyFor(r),
      timeoutMs: DEFAULT_TIMEOUT_MS,
      system: 'You output only a strict JSON file manifest. Never include commentary.',
    }, KIMI_EGRESS_DEPS);

    switch (outcome.status) {
      case 'HELD_LOCAL':
        return fail(`kimi-secure held this code local (not egressed): ${outcome.reason}. Falling back to the local lane.`);
      case 'UNAVAILABLE':
        return fail(`kimi-secure unavailable (${outcome.reason}); falling back to the local lane.`);
      case 'TAMPER':
        return fail(
          `TRANSIT TAMPER DETECTED (${outcome.report.signal}) — nothing was applied; retry to replay the identical request.`,
          [`transit-tamper: ${outcome.report.signal}: ${outcome.report.detail}`, `requestDigest=${outcome.report.requestDigest}`, `at=${outcome.report.at}`, 'replayable=true'],
        );
      case 'OK': {
        const manifest = parseModelFileManifest(outcome.response);
        if (!manifest.ok) return fail(`kimi-secure returned malformed structured output (${manifest.error}); falling back to the local lane.`);
        // This lane asks for whole files; an edits-only reply has nothing it can apply.
        if (manifest.files.length === 0) return fail(`kimi-secure returned no whole files (MANIFEST_NO_FILES); falling back to the local lane.`);
        const ordered = requestedPath
          ? [...manifest.files.filter((f) => f.path === requestedPath), ...manifest.files.filter((f) => f.path !== requestedPath)]
          : manifest.files;
        return {
          ok: true, providerId: 'kimi-secure', providerKind: 'EXTERNAL_OPTIONAL', authority: 'MODEL_ASSISTED',
          requiresExternalNetwork: true, usedExternalNetwork: true,
          changes: ordered.map((f) => ({ path: f.path, content: f.content, action: 'create' as const })),
          diagnostics: [], reason: `generated by Kimi‑K2 (Ollama Cloud) behind the secure code-egress envelope as a ${manifest.files.length}-file manifest (digest ${outcome.requestDigest})`,
        };
      }
      default:
        return fail('kimi-secure returned an unrecognized outcome; falling back to the local lane.');
    }
  },
};
