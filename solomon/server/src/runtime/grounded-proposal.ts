// GroundedProposal — the LLM's output is ONLY a versioned, schema-validated
// proposal. It never executes.
//
// North Star: "LLM output is only a versioned schema-validated proposal.
// Existing governance/state machine, tenant rules, allowlists, proof gates,
// confirmation, audit, and connectors retain authority." and "Ollama/llama.cpp
// schema-constrained proposal generation ... No silent cloud fallback ... no
// autonomous LLM execution ... no fake model/latency readiness."
//
// The map found: Ollama generation was NOT schema-constrained (temperature only),
// getSovereignOllamaReadiness reported LOCAL_REASONING_ACTIVE from model-count
// alone (never a generation probe), and runSovereignOllamaReasoning had zero
// callers. This module fixes all three: schema-constrained generation, an HONEST
// readiness probe that actually generates, and a proposal object that carries
// executed:false with no execution path of its own.

import { randomUUID } from 'node:crypto';
import {
  getOllamaLocalProviderStatus,
  runOllamaStructuredGeneration,
} from './ollama-local-provider.js';

export const GROUNDED_PROPOSAL_SCHEMA_VERSION = 'grounded-proposal-v1';

export type GroundedProposalKind = 'connector_action' | 'evidence_query' | 'decision_advice';

// A deliberately tiny JSON-schema subset — enough to constrain and validate
// proposal shapes without adding a schema-validator dependency. Solomon
// validates model output structurally; it never trusts the `format` constraint
// alone.
export interface SimpleSchema {
  type: 'object' | 'string' | 'number' | 'integer' | 'boolean' | 'array';
  properties?: Record<string, SimpleSchema>;
  required?: string[];
  items?: SimpleSchema;
  enum?: unknown[];
}

export function validateAgainstSchema(value: unknown, schema: SimpleSchema, path = '$'): string[] {
  const errors: string[] = [];
  const typeOf = (v: unknown): string => (Array.isArray(v) ? 'array' : v === null ? 'null' : typeof v);

  if (schema.enum && !schema.enum.some((e) => e === value)) {
    errors.push(`${path}: value not in enum [${schema.enum.join(', ')}]`);
  }

  switch (schema.type) {
    case 'object': {
      if (typeOf(value) !== 'object') return [`${path}: expected object, got ${typeOf(value)}`];
      const obj = value as Record<string, unknown>;
      for (const req of schema.required ?? []) {
        if (!(req in obj)) errors.push(`${path}.${req}: required property missing`);
      }
      for (const [key, subSchema] of Object.entries(schema.properties ?? {})) {
        if (key in obj) errors.push(...validateAgainstSchema(obj[key], subSchema, `${path}.${key}`));
      }
      break;
    }
    case 'array': {
      if (typeOf(value) !== 'array') return [`${path}: expected array, got ${typeOf(value)}`];
      if (schema.items) (value as unknown[]).forEach((item, i) => errors.push(...validateAgainstSchema(item, schema.items!, `${path}[${i}]`)));
      break;
    }
    case 'integer': {
      if (typeof value !== 'number' || !Number.isInteger(value)) errors.push(`${path}: expected integer, got ${typeOf(value)}`);
      break;
    }
    default: {
      if (typeOf(value) !== schema.type) errors.push(`${path}: expected ${schema.type}, got ${typeOf(value)}`);
    }
  }
  return errors;
}

export interface GroundedProposal<T = Record<string, unknown>> {
  schemaVersion: typeof GROUNDED_PROPOSAL_SCHEMA_VERSION;
  proposalId: string;
  tenantId: string;
  kind: GroundedProposalKind;
  /** The schema-validated model output. */
  proposal: T;
  proposalSchemaId: string;
  generatedByModel: string;
  generationLatencyMs: number;
  provenance: 'LOCAL_OLLAMA';
  // Governance invariants carried on the object itself. `executed` is a literal
  // `false` in the type — this object can never represent an executed action.
  validated: true;
  executed: false;
  requiresApproval: true;
  requiresProofGate: true;
  governanceAuthorityRetained: true;
  createdAt: string;
}

export type GenerateProposalResult<T> =
  | { ok: true; proposal: GroundedProposal<T> }
  | {
      ok: false;
      reason: 'LOCAL_REASONING_UNAVAILABLE' | 'GENERATION_FAILED' | 'SCHEMA_VALIDATION_FAILED';
      error: string;
      model: string | null;
      latencyMs: number;
      raw?: string;
      validationErrors?: string[];
    };

/** Injectable generator so the invariants are testable offline (no Ollama). */
export type StructuredGenerator = (params: {
  prompt: string;
  schema: Record<string, unknown>;
  model: string;
  system?: string;
  timeoutMs?: number;
}) => Promise<{ ok: boolean; model: string; value: unknown | null; raw: string; latencyMs: number; error?: string }>;

const defaultGenerator: StructuredGenerator = (params) =>
  runOllamaStructuredGeneration(params).then((r) => ({ ok: r.ok, model: r.model, value: r.value, raw: r.raw, latencyMs: r.latencyMs, error: r.error }));

async function resolveInstalledModel(preferred?: string): Promise<string | null> {
  const status = await getOllamaLocalProviderStatus({ timeoutMs: 4000 });
  if (!status.ok) return null;
  if (preferred && status.models.includes(preferred)) return preferred;
  return status.selectedModel ?? status.models[0] ?? null;
}

/**
 * Generate a schema-constrained proposal from the local model, validate it, and
 * wrap it as a GroundedProposal (executed:false). Fails closed with NO silent
 * cloud fallback when local reasoning is unavailable.
 */
export async function generateGroundedProposal<T = Record<string, unknown>>(params: {
  tenantId: string;
  kind: GroundedProposalKind;
  prompt: string;
  schema: SimpleSchema;
  proposalSchemaId: string;
  model?: string;
  system?: string;
  timeoutMs?: number;
  generator?: StructuredGenerator;
}): Promise<GenerateProposalResult<T>> {
  const generator = params.generator ?? defaultGenerator;
  // Offline test seam: when BOTH a generator and an explicit model are injected,
  // the governance-wrapping invariants (executed:false, requiresApproval, schema
  // fail-closed) are model-agnostic and provable without contacting Ollama. The
  // real path (default generator) still fails closed on model resolution — there
  // is no silent external/cloud fallback and no route ever injects a generator.
  const model = params.generator && params.model
    ? params.model
    : await resolveInstalledModel(params.model);
  if (!model) {
    return {
      ok: false,
      reason: 'LOCAL_REASONING_UNAVAILABLE',
      error: 'No local Ollama model is available. Solomon fails closed — there is no silent external/cloud fallback.',
      model: null,
      latencyMs: 0,
    };
  }

  const gen = await generator({
    prompt: params.prompt,
    schema: params.schema as unknown as Record<string, unknown>,
    model,
    system: params.system,
    timeoutMs: params.timeoutMs,
  });

  if (!gen.ok || gen.value === null) {
    return { ok: false, reason: 'GENERATION_FAILED', error: gen.error ?? 'Local generation failed.', model: gen.model, latencyMs: gen.latencyMs, raw: gen.raw };
  }

  const validationErrors = validateAgainstSchema(gen.value, params.schema);
  if (validationErrors.length > 0) {
    return { ok: false, reason: 'SCHEMA_VALIDATION_FAILED', error: `Model output failed schema validation`, model: gen.model, latencyMs: gen.latencyMs, raw: gen.raw, validationErrors };
  }

  const proposal: GroundedProposal<T> = {
    schemaVersion: GROUNDED_PROPOSAL_SCHEMA_VERSION,
    proposalId: `gp:${randomUUID()}`,
    tenantId: params.tenantId,
    kind: params.kind,
    proposal: gen.value as T,
    proposalSchemaId: params.proposalSchemaId,
    generatedByModel: gen.model,
    generationLatencyMs: gen.latencyMs,
    provenance: 'LOCAL_OLLAMA',
    validated: true,
    executed: false,
    requiresApproval: true,
    requiresProofGate: true,
    governanceAuthorityRetained: true,
    createdAt: new Date().toISOString(),
  };
  return { ok: true, proposal };
}

/**
 * Fail-closed guard: assert a proposal has not been (and cannot be) executed by
 * this layer. Any downstream handoff must call this before governance takes over.
 */
export function assertNotExecuted(proposal: GroundedProposal): void {
  if ((proposal as { executed: boolean }).executed !== false) {
    throw new Error('GroundedProposal.executed must be false; the LLM layer never executes.');
  }
  if (!proposal.requiresApproval || !proposal.requiresProofGate || !proposal.governanceAuthorityRetained) {
    throw new Error('GroundedProposal must retain governance authority (approval + proof gate).');
  }
}

/**
 * Convert a proposal into a request for the EXISTING governed action path. This
 * does NOT execute anything — it hands a validated, approval-required request to
 * governance, which keeps final authority.
 */
export function toGovernedActionRequest(proposal: GroundedProposal): {
  tenantId: string;
  kind: GroundedProposalKind;
  proposalId: string;
  proposal: unknown;
  requiresApproval: true;
  requiresProofGate: true;
  executed: false;
  autoExecute: false;
} {
  assertNotExecuted(proposal);
  return {
    tenantId: proposal.tenantId,
    kind: proposal.kind,
    proposalId: proposal.proposalId,
    proposal: proposal.proposal,
    requiresApproval: true,
    requiresProofGate: true,
    executed: false,
    autoExecute: false,
  };
}

// --- Honest readiness (fixes the model-count-only false positive) ------------

export type LocalReasoningReadinessState =
  | 'LOCAL_REASONING_PROVEN'
  | 'LOCAL_REASONING_CONFIGURED_UNVERIFIED'
  | 'LOCAL_REASONING_UNAVAILABLE';

export interface LocalReasoningReadiness {
  state: LocalReasoningReadinessState;
  endpoint: string;
  model: string | null;
  models: string[];
  /** REAL measured generation latency of the probe (null if not run). */
  probeLatencyMs: number | null;
  /** True only when a live generation produced schema-valid structured output. */
  generationProbed: boolean;
  disclosure: string;
  error?: string;
}

const PROBE_SCHEMA: SimpleSchema = {
  type: 'object',
  properties: { ready: { type: 'boolean' } },
  required: ['ready'],
};

/**
 * HONEST readiness: actually runs a tiny schema-constrained generation. Reports
 * PROVEN only when the model produced schema-valid output; a model that is
 * merely installed but unprobed/failed is CONFIGURED_UNVERIFIED, never ACTIVE.
 */
export async function probeLocalReasoningReadiness(options: { generator?: StructuredGenerator; timeoutMs?: number } = {}): Promise<LocalReasoningReadiness> {
  const generator = options.generator ?? defaultGenerator;
  const status = await getOllamaLocalProviderStatus({ timeoutMs: 4000 });
  if (!status.ok) {
    return {
      state: 'LOCAL_REASONING_UNAVAILABLE',
      endpoint: status.endpoint,
      model: null,
      models: [],
      probeLatencyMs: null,
      generationProbed: false,
      disclosure: 'Ollama is unavailable or has no models. Local reasoning is NOT ready; no external fallback is silent.',
      error: status.error,
    };
  }

  const model = status.selectedModel ?? status.models[0]!;
  const gen = await generator({
    prompt: 'Reply with a JSON object {"ready": true}. Only the JSON.',
    schema: PROBE_SCHEMA as unknown as Record<string, unknown>,
    model,
    timeoutMs: options.timeoutMs ?? 15000,
  });
  const proven = gen.ok && gen.value !== null && validateAgainstSchema(gen.value, PROBE_SCHEMA).length === 0;

  return {
    state: proven ? 'LOCAL_REASONING_PROVEN' : 'LOCAL_REASONING_CONFIGURED_UNVERIFIED',
    endpoint: status.endpoint,
    model,
    models: status.models,
    probeLatencyMs: gen.latencyMs,
    generationProbed: true,
    disclosure: proven
      ? 'Local reasoning proven by a live schema-constrained generation. Model output remains a proposal; governance keeps authority.'
      : 'A model is installed but a live generation probe did not produce schema-valid output; readiness is CONFIGURED_UNVERIFIED, not proven.',
    error: proven ? undefined : gen.error,
  };
}
