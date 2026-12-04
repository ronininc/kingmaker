/**
 * Solomon Local Coding Sovereignty — provider implementations.
 *
 * Local providers require no network and no provider token. The external
 * adapter is disabled by default and fails closed: it NEVER silently calls a
 * hosted model, and it is never a fallback from a failed local provider.
 */

import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import {
  type CodingModelProvider,
  type CodingRequest,
  type CodingResult,
  type CodingProviderContext,
  type CodingCapabilityReport,
  CodingProviderRegistry,
  resolveCodingNetworkBoundary,
} from './coding-model-provider.js';
import {
  generateFromTemplate,
  generateInterfaceFromSchema,
  renameSymbolInSource,
  addInterfaceFieldInSource,
  removeInterfaceFieldInSource,
  addImportInSource,
  addEnumMemberInSource,
  gitAvailable,
  type RefactorOutcome,
} from './local-coding-runtime.js';
import { localModelCodingProvider } from './local-model-provider.js';
import { aiderLocalCodingProvider, opencodeLocalCodingProvider } from './external-agent-providers.js';
import { externalCodingAgentReadiness } from './external-coding-agent.js';
import { nimSecureCodingProvider } from './nim-secure-coding-provider.js';
import { kimiSecureCodingProvider } from './kimi-secure-coding-provider.js';
import {
  SOLOMON_OPENAI_DEFAULT_MODEL,
  resolveOpenAIReasoningEffort,
} from '../../providers/openai-intelligence-profile.js';
import { assertOutboundChannelAllowed, outboundChannelApproved } from '../network-policy.js';

const LOCAL_OK = { requiresExternalNetwork: false as const, usedExternalNetwork: false as const };

export const deterministicTemplateProvider: CodingModelProvider = {
  id: 'deterministic-template',
  kind: 'DETERMINISTIC_GENERATOR',
  label: 'Deterministic template generator (offline)',
  requiresExternalNetwork: false,
  available: () => true,
  handles: (r) => r.kind === 'GENERATE' && typeof r.template === 'string',
  generate: (r, _ctx): CodingResult => {
    const content = generateFromTemplate(String(r.template ?? ''), r.variables ?? {});
    return {
      ok: true, providerId: 'deterministic-template', providerKind: 'DETERMINISTIC_GENERATOR', authority: 'DETERMINISTIC',
      ...LOCAL_OK,
      changes: [{ path: r.outputPath ?? 'generated.txt', content, action: 'create' }],
      diagnostics: [], reason: 'Template rendered deterministically with no model.',
    };
  },
};

export const schemaDerivedProvider: CodingModelProvider = {
  id: 'schema-derived',
  kind: 'DETERMINISTIC_GENERATOR',
  label: 'Schema-derived code generator (offline)',
  requiresExternalNetwork: false,
  available: () => true,
  handles: (r) => r.kind === 'GENERATE' && typeof r.schema === 'object' && r.schema !== null,
  generate: (r, _ctx): CodingResult => {
    const content = generateInterfaceFromSchema(r.schema ?? {}, r.schemaTypeName ?? 'Generated');
    return {
      ok: true, providerId: 'schema-derived', providerKind: 'DETERMINISTIC_GENERATOR', authority: 'DETERMINISTIC',
      ...LOCAL_OK,
      changes: [{ path: r.outputPath ?? 'generated.ts', content, action: 'create' }],
      diagnostics: [], reason: 'TypeScript interface derived deterministically from schema.',
    };
  },
};

export const astRefactorProvider: CodingModelProvider = {
  id: 'ast-refactor',
  kind: 'RULE_BASED_REFACTOR',
  label: 'AST-based deterministic refactor (offline)',
  requiresExternalNetwork: false,
  available: () => true,
  handles: (r) => r.kind === 'REFACTOR' && Boolean(r.refactor) && typeof r.targetFile === 'string',
  generate: (r, ctx): CodingResult => {
    const fail = (reason: string): CodingResult => ({
      ok: false, providerId: 'ast-refactor', providerKind: 'RULE_BASED_REFACTOR', authority: 'DETERMINISTIC',
      ...LOCAL_OK, changes: [], diagnostics: [reason], reason,
    });
    if (!r.refactor || !r.targetFile) return fail('refactor and targetFile are required');
    const abs = join(ctx.repoRoot, r.targetFile);
    let source: string;
    try { source = readFileSync(abs, 'utf8'); } catch { return fail(`cannot read ${r.targetFile}`); }
    const p = r.refactor.params;
    let outcome: RefactorOutcome;
    switch (r.refactor.type) {
      case 'rename_symbol': outcome = renameSymbolInSource(source, String(p.from), String(p.to), r.targetFile); break;
      case 'add_interface_field': outcome = addInterfaceFieldInSource(source, String(p.interface), String(p.field), String(p.fieldType), r.targetFile); break;
      case 'remove_interface_field': outcome = removeInterfaceFieldInSource(source, String(p.interface), String(p.field), r.targetFile); break;
      case 'add_import': outcome = addImportInSource(source, String(p.name), String(p.module), r.targetFile); break;
      case 'add_enum_member': outcome = addEnumMemberInSource(source, String(p.enum), String(p.member), r.targetFile); break;
      default: outcome = { ok: false, text: source, edits: 0, reason: `unknown refactor ${r.refactor.type}` };
    }
    if (!outcome.ok) return fail(outcome.reason);
    return {
      ok: true, providerId: 'ast-refactor', providerKind: 'RULE_BASED_REFACTOR', authority: 'DETERMINISTIC',
      ...LOCAL_OK,
      changes: [{ path: r.targetFile, content: outcome.text, action: 'modify' }],
      diagnostics: [], reason: outcome.reason,
    };
  },
};

export const operatorAuthoredProvider: CodingModelProvider = {
  id: 'operator-authored',
  kind: 'OPERATOR_AUTHORED',
  label: 'Operator-authored change (offline)',
  requiresExternalNetwork: false,
  available: () => true,
  handles: (r) => typeof r.operatorContent === 'string',
  generate: (r, _ctx): CodingResult => ({
    ok: true, providerId: 'operator-authored', providerKind: 'OPERATOR_AUTHORED', authority: 'OPERATOR_AUTHORED',
    ...LOCAL_OK,
    changes: [{ path: r.outputPath ?? r.targetFile ?? 'operator.txt', content: String(r.operatorContent ?? ''), action: r.targetFile ? 'modify' : 'create' }],
    diagnostics: [], reason: 'Operator-authored content applied with no model and no network.',
  }),
};

function externalFailure(reason: string, attempted: boolean): CodingResult {
  return {
    ok: false,
    providerId: 'openai-frontier',
    providerKind: 'EXTERNAL_OPTIONAL',
    authority: 'MODEL_ASSISTED',
    requiresExternalNetwork: true,
    usedExternalNetwork: attempted,
    changes: [],
    diagnostics: [reason],
    reason,
  };
}

/**
 * Quality-first frontier coding adapter. It is part of Solomon's owned coding
 * runtime, but remains DISABLED BY DEFAULT and FAIL-CLOSED: the operator must
 * explicitly enable external coding and provide a credential. Selection is
 * decided before invocation, so a failed local call never silently spills a
 * prompt to this provider.
 */
export const externalOptionalProvider: CodingModelProvider = {
  id: 'openai-frontier',
  kind: 'EXTERNAL_OPTIONAL',
  label: 'OpenAI GPT-5.6 Sol frontier coding (operator-authorized)',
  requiresExternalNetwork: true,
  available: (ctx) => resolveCodingNetworkBoundary(ctx.env).externalLane === 'AVAILABLE_OPTIONAL'
    && outboundChannelApproved('external-llm', ctx.env)
    && Boolean(String(ctx.env.OPENAI_API_KEY ?? '').trim()),
  handles: (request) => request.kind === 'GENERATE'
    && !request.template
    && !request.schema
    && !request.operatorContent
    && typeof request.intent === 'string'
    && request.intent.trim().length > 0,
  generate: (_r, ctx): CodingResult => {
    const boundary = resolveCodingNetworkBoundary(ctx.env);
    if (boundary.externalLane !== 'AVAILABLE_OPTIONAL') {
      throw new Error('FAIL_CLOSED: external coding lane is disabled; it is never a hidden fallback from local providers.');
    }
    return externalFailure('OpenAI frontier coding requires async invocation (invokeProvider / generateAsync).', false);
  },
  generateAsync: async (request, ctx): Promise<CodingResult> => {
    const boundary = resolveCodingNetworkBoundary(ctx.env);
    if (boundary.externalLane !== 'AVAILABLE_OPTIONAL') {
      throw new Error('FAIL_CLOSED: external coding lane is disabled; it is never a hidden fallback from local providers.');
    }
    const apiKey = String(ctx.env.OPENAI_API_KEY ?? '').trim();
    if (!apiKey) return externalFailure('OPENAI_API_KEY is required for authorized frontier coding.', false);
    try {
      assertOutboundChannelAllowed('external-llm', 'https://api.openai.com/v1/responses', ctx.env);
    } catch (error) {
      return externalFailure(error instanceof Error ? error.message : String(error), false);
    }

    const model = String(
      ctx.env.SOLOMON_FRONTIER_CODING_MODEL
        ?? ctx.env.OPENAI_MODEL
        ?? SOLOMON_OPENAI_DEFAULT_MODEL,
    ).trim() || SOLOMON_OPENAI_DEFAULT_MODEL;
    let effort;
    try {
      effort = resolveOpenAIReasoningEffort(
        ctx.env.SOLOMON_FRONTIER_REASONING_EFFORT ?? ctx.env.OPENAI_REASONING_EFFORT,
      );
    } catch (error) {
      return externalFailure(error instanceof Error ? error.message : String(error), false);
    }

    let OpenAI: any;
    try {
      OpenAI = (await import('openai')).default;
    } catch {
      return externalFailure('OpenAI SDK is unavailable in the Solomon server runtime.', false);
    }

    try {
      const client = new OpenAI({ apiKey });
      const response = await client.responses.create({
        model,
        reasoning: { effort },
        store: false,
        max_output_tokens: 32_000,
        input: [
          {
            role: 'developer',
            content: 'You are Solomon\'s frontier coding engine. Return only the requested file contents with no markdown fences or explanation. Obey the exact file and export contract in the request.',
          },
          { role: 'user', content: request.intent },
        ],
      }, request.signal ? { signal: request.signal } : undefined);
      const content = String(response.output_text ?? '').trim();
      if (!content) return externalFailure(`OpenAI model "${model}" returned empty source.`, true);
      return {
        ok: true,
        providerId: 'openai-frontier',
        providerKind: 'EXTERNAL_OPTIONAL',
        authority: 'MODEL_ASSISTED',
        requiresExternalNetwork: true,
        usedExternalNetwork: true,
        changes: [{ path: request.outputPath ?? 'generated.ts', content, action: 'create' }],
        diagnostics: [`model=${model}`, `reasoning_effort=${effort}`, 'endpoint=responses'],
        reason: `generated by explicitly authorized OpenAI model "${model}" with reasoning effort "${effort}" through the Responses API`,
      };
    } catch (error) {
      const detail = request.signal?.aborted
        ? 'OpenAI frontier coding call cancelled by the caller time box.'
        : `OpenAI frontier coding failed: ${error instanceof Error ? error.message : String(error)}`;
      return externalFailure(detail, true);
    }
  },
};

export function createDefaultCodingRegistry(): CodingProviderRegistry {
  return new CodingProviderRegistry()
    .register(localModelCodingProvider)
    .register(deterministicTemplateProvider)
    .register(schemaDerivedProvider)
    .register(astRefactorProvider)
    .register(operatorAuthoredProvider)
    // External coding-agent CLIs on the LOCAL Ollama coder (Aider first, then OpenCode). OPT-IN via
    // SOLOMON_EXTERNAL_CODER=aider|opencode|auto; only for edit/repair-shaped requests; a failed or
    // diff-less run falls back to the local model provider with a diagnostic. Never external network.
    .register(aiderLocalCodingProvider)
    .register(opencodeLocalCodingProvider)
    // Coding overflow boosters — the preferred external lanes when opted in, before the OpenAI frontier.
    // Kimi‑K2 (Ollama Cloud) is registered FIRST so a Kimi-keyed operator prefers it; NIM is the
    // secondary. Both ride the SAME secure code-egress envelope, are OFF by default, and are never a
    // hidden fallback (gated by SOLOMON_ENABLE_EXTERNAL_CODING + the respective key).
    .register(kimiSecureCodingProvider)
    .register(nimSecureCodingProvider)
    .register(externalOptionalProvider);
}

/** A local model is configured when the sovereign local-model provider is available. */
export function localCodingModelConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  return localModelCodingProvider.available({ repoRoot: process.cwd(), env });
}

/**
 * Deterministic patch/rollback is ALWAYS available: git is preferred, but a
 * filesystem-snapshot fallback (local-coding-runtime snapshot*) provides the
 * same capability with only fs. So this is not gated on git.
 */
export function deterministicCodingToolsAvailable(): boolean {
  return true;
}

/** Which patch/rollback backend is active on this host. */
export function codingPatchBackend(): 'git' | 'snapshot' {
  return gitAvailable() ? 'git' : 'snapshot';
}

export function getCodingCapabilityReport(repoRoot: string = process.cwd(), env: NodeJS.ProcessEnv = process.env): CodingCapabilityReport {
  const registry = createDefaultCodingRegistry();
  const report = registry.report({ repoRoot, env }, localCodingModelConfigured(env), deterministicCodingToolsAvailable());
  let externalCodingAgents: CodingCapabilityReport['externalCodingAgents'] = [];
  try {
    externalCodingAgents = externalCodingAgentReadiness(env).map((row) => ({
      tool: row.tool, providerId: row.providerId, install: row.install, version: row.version,
      optedIn: row.optedIn, localCoderReady: row.localCoderReady, selectable: row.selectable, summary: row.summary,
    }));
  } catch { /* discovery failure never breaks the capability report */ }
  return { ...report, externalCodingAgents };
}

export type { CodingProviderContext, CodingRequest, CodingResult };
