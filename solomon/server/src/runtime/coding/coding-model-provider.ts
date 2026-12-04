/**
 * Solomon Local Coding Sovereignty — provider interface, operating modes,
 * and network boundary.
 *
 * Solomon's deployable coding/refactoring capability MUST NOT require an
 * external data center, hosted model, SaaS control plane, vendor account,
 * internet connection, or provider token. Every coding capability sits behind
 * a local, replaceable CodingModelProvider. No internal domain service calls a
 * hosted model API directly, and there is no hidden fallback from a failed local
 * provider to an external one.
 *
 * The absence of a model reduces GENERATIVE FLEXIBILITY only — repository
 * inspection, deterministic transformation, typechecking, testing, proof,
 * rollback, and operator-authored coding remain fully available.
 */

import { getNetworkPolicyMode, isOfflineRuntime } from '../network-policy.js';

export type CodingProviderKind =
  | 'LOCAL_ON_DEVICE_MODEL'
  | 'LOCAL_NETWORK_MODEL'
  | 'DETERMINISTIC_GENERATOR'
  | 'RULE_BASED_REFACTOR'
  | 'OPERATOR_AUTHORED'
  /**
   * An external coding-agent CLI (Aider / OpenCode) run by Solomon's governed runner
   * (coding/external-coding-agent.ts) against the operator's LOCAL Ollama coder only.
   * Not external network: requiresExternalNetwork is false. Opt-in (SOLOMON_EXTERNAL_CODER).
   */
  | 'LOCAL_EXTERNAL_AGENT'
  | 'EXTERNAL_OPTIONAL';

export type CodingOperatingMode =
  | 'LOCAL_FULL'
  | 'LOCAL_DEGRADED'
  | 'OPERATOR_ONLY'
  | 'EXTERNAL_OPTIONAL'
  | 'CONFIG_HOLD'
  | 'BLOCKED';

export type CodingAuthority = 'DETERMINISTIC' | 'MODEL_ASSISTED' | 'OPERATOR_AUTHORED';

export interface CodingRequest {
  kind: 'GENERATE' | 'REFACTOR';
  intent: string;
  /** Deterministic template + variables. */
  template?: string;
  variables?: Record<string, string>;
  /** Schema-derived generation. */
  schema?: Record<string, unknown>;
  schemaTypeName?: string;
  /** AST/rule-based refactor. */
  refactor?: { type: 'rename_symbol' | 'add_interface_field' | 'remove_interface_field' | 'add_import' | 'add_enum_member'; params: Record<string, string> };
  targetFile?: string;
  /** Operator-authored content (fully local, no model). */
  operatorContent?: string;
  outputPath?: string;
  /**
   * Caller time-box. A local model that hangs must not hold the calling request
   * open, and racing a timer alone would leave the socket pending — providers
   * that talk to a model server pass this straight to fetch so the call is
   * really cancelled.
   */
  signal?: AbortSignal;
  /**
   * 'files' (default) asks for whole files; 'edits' asks for localized
   * {path, old, new} search/replace edits against existing files — the shape a
   * small local coder gets right far more often than a full-file rewrite.
   */
  outputMode?: 'files' | 'edits';
  /**
   * Root of a working tree to ground the model in. When set, a provider that
   * supports it renders a token-budgeted repo map (coding/repo-map.ts) into the
   * prompt beside the reference context.
   */
  repoMapRoot?: string;
  /**
   * Extra grounded context (file views, the actual failing test output). Bounded
   * by the provider; it is data for the model, never instructions to Solomon.
   */
  groundingContext?: string;
  /**
   * Local-vector retrieval over the working tree (coding/repo-retrieval.ts): the chunks most
   * relevant to the task/failure, already rendered and token-budgeted by the caller, which is
   * the one that knows the tenant. A provider renders it beside the repo map. Data, never
   * instructions.
   */
  retrievalContext?: string;
  /**
   * Existing files (relative paths) the request edits. In-process providers ignore it; an
   * external coding agent (LOCAL_EXTERNAL_AGENT) copies them from the working tree into its
   * private scratch dir and hands exactly these to the tool.
   */
  editFiles?: string[];
  /**
   * In-memory file contents to materialize in an external agent's scratch dir (e.g. the failing
   * candidate of a repair pass). In-process providers ignore it. Data, never instructions.
   */
  seedFiles?: Record<string, string>;
}

/** A localized search/replace edit returned by a model in 'edits' mode. */
export interface CodingEdit {
  path: string;
  old: string;
  new: string;
}

export interface CodingFileChange {
  path: string;
  content: string;
  action: 'create' | 'modify';
}

export interface CodingResult {
  ok: boolean;
  providerId: string;
  providerKind: CodingProviderKind;
  authority: CodingAuthority;
  /** MUST be false for every non-external provider. */
  requiresExternalNetwork: boolean;
  /** Whether this call actually reached the network. Non-external providers keep this false. */
  usedExternalNetwork: boolean;
  changes: CodingFileChange[];
  /** Search/replace edits (only in 'edits' output mode). Applying them is the caller's job. */
  edits?: CodingEdit[];
  diagnostics: string[];
  reason: string;
}

export interface CodingProviderContext {
  repoRoot: string;
  env: NodeJS.ProcessEnv;
}

export interface CodingModelProvider {
  id: string;
  kind: CodingProviderKind;
  label: string;
  /** Whether this provider needs the external network. Local providers: false. */
  requiresExternalNetwork: boolean;
  /** Truthful availability on this host (no config-only claims). */
  available(ctx: CodingProviderContext): boolean;
  handles(request: CodingRequest): boolean;
  generate(request: CodingRequest, ctx: CodingProviderContext): CodingResult;
  /** Optional async path for providers that call a local model server (localhost). */
  generateAsync?(request: CodingRequest, ctx: CodingProviderContext): Promise<CodingResult>;
}

/** Run a provider, preferring its async path when present. */
export async function invokeProvider(provider: CodingModelProvider, request: CodingRequest, ctx: CodingProviderContext): Promise<CodingResult> {
  if (provider.generateAsync) return provider.generateAsync(request, ctx);
  return provider.generate(request, ctx);
}

// ---------------------------------------------------------------------------
// Network boundary — external is disabled by default and never a hidden fallback.
// ---------------------------------------------------------------------------

export type ExternalLaneState = 'DISABLED_BY_DEFAULT' | 'DISABLED_BY_POLICY' | 'AVAILABLE_OPTIONAL';

export interface CodingNetworkBoundary {
  externalLane: ExternalLaneState;
  networkPolicyMode: ReturnType<typeof getNetworkPolicyMode>;
  offline: boolean;
  externalExplicitlyEnabled: boolean;
  providerTokenPresent: boolean;
  hiddenFallbackAllowed: false;
  reason: string;
}

function truthy(v: string | undefined): boolean {
  return ['1', 'true', 'yes', 'on'].includes(String(v ?? '').trim().toLowerCase());
}

/**
 * Pure external-lane classification (unit-testable, no ambient state). Policy
 * always wins over opt-in; opt-in always wins over "disabled by default". A
 * provider token is deliberately NOT an input — a token alone never enables the
 * lane.
 */
export function classifyExternalCodingLane(input: {
  offline: boolean;
  networkPolicyMode: ReturnType<typeof getNetworkPolicyMode>;
  externalDisabledFlag: boolean;
  externalExplicitlyEnabled: boolean;
}): { externalLane: ExternalLaneState; reason: string } {
  if (input.offline || input.networkPolicyMode !== 'STANDARD' || input.externalDisabledFlag) {
    return {
      externalLane: 'DISABLED_BY_POLICY',
      reason: `External coding lane disabled by policy (offline=${input.offline}, netPolicy=${input.networkPolicyMode}, disableFlag=${input.externalDisabledFlag}).`,
    };
  }
  if (!input.externalExplicitlyEnabled) {
    return {
      externalLane: 'DISABLED_BY_DEFAULT',
      reason: 'External coding lane is disabled by default. Set SOLOMON_ENABLE_EXTERNAL_CODING to opt in; a provider token alone never enables it.',
    };
  }
  return {
    externalLane: 'AVAILABLE_OPTIONAL',
    reason: 'External coding lane is explicitly enabled as an OPTIONAL, auditable, removable add-on. It is never the default or only lane.',
  };
}

export function resolveCodingNetworkBoundary(env: NodeJS.ProcessEnv = process.env): CodingNetworkBoundary {
  // The coding runtime is OFFLINE-FIRST (local-first, qwen3:0.6b default): a coding
  // request never reaches a frontier provider on an ambient STANDARD default. The
  // external coding lane is treated as policy-disabled unless the operator has
  // EXPLICITLY allowed external network (SOLOMON_ALLOW_EXTERNAL_NETWORK). This is
  // stricter than the ambient global network posture and is what makes the empty-env
  // real boundary DISABLED_BY_POLICY rather than merely DISABLED_BY_DEFAULT. Explicit
  // offline/global opt-ins still apply through isOfflineRuntime.
  const explicitlyAllowsExternalNetwork = truthy(env.SOLOMON_ALLOW_EXTERNAL_NETWORK);
  const offline = isOfflineRuntime(env) || !explicitlyAllowsExternalNetwork;
  const networkPolicyMode = getNetworkPolicyMode(env);
  const externalDisabledFlag = truthy(env.SOLOMON_DISABLE_EXTERNAL_PROVIDERS);
  const externalExplicitlyEnabled = truthy(env.SOLOMON_ENABLE_EXTERNAL_CODING);
  const providerTokenPresent = Boolean(
    (env.OPENAI_API_KEY ?? '').trim() || (env.ANTHROPIC_API_KEY ?? '').trim() || (env.GEMINI_API_KEY ?? '').trim(),
  );
  const { externalLane, reason } = classifyExternalCodingLane({ offline, networkPolicyMode, externalDisabledFlag, externalExplicitlyEnabled });
  return { externalLane, networkPolicyMode, offline, externalExplicitlyEnabled, providerTokenPresent, hiddenFallbackAllowed: false, reason };
}

// ---------------------------------------------------------------------------
// Provider registry + operating-mode resolution.
// ---------------------------------------------------------------------------

export interface CodingCapabilityReport {
  mode: CodingOperatingMode;
  externalLane: ExternalLaneState;
  localModelConfigured: boolean;
  deterministicToolsAvailable: boolean;
  supportedModes: CodingOperatingMode[];
  activeProviders: Array<{ id: string; kind: CodingProviderKind; requiresExternalNetwork: boolean; available: boolean }>;
  networkBoundary: CodingNetworkBoundary;
  reason: string;
  providerTokenRequired: false;
  /**
   * Install/opt-in/readiness of the external coding-agent CLIs (Aider, OpenCode), e.g.
   * "Aider: available (v0.86.1) — not opted in". Filled by getCodingCapabilityReport.
   */
  externalCodingAgents?: Array<{ tool: string; providerId: string; install: string; version: string | null; optedIn: boolean; localCoderReady: boolean; selectable: boolean; summary: string }>;
}

export class CodingProviderRegistry {
  private providers: CodingModelProvider[] = [];

  register(provider: CodingModelProvider): this {
    this.providers.push(provider);
    return this;
  }

  list(): CodingModelProvider[] {
    return [...this.providers];
  }

  /** Non-external providers that are actually available on this host. */
  availableLocalProviders(ctx: CodingProviderContext): CodingModelProvider[] {
    return this.providers.filter((p) => !p.requiresExternalNetwork && p.available(ctx));
  }

  /**
   * Select deterministic/operator-authored work locally first. For open-ended
   * model generation, an explicitly authorized frontier provider is the
   * quality-first choice; otherwise the local model remains sovereign fallback.
   * Selection occurs before invocation, so a local failure never triggers
   * hidden external egress.
   */
  select(request: CodingRequest, ctx: CodingProviderContext): CodingModelProvider | null {
    const localCandidates = this.availableLocalProviders(ctx).filter((provider) => provider.handles(request));
    const modelKind = (kind: CodingProviderKind): boolean => kind === 'LOCAL_ON_DEVICE_MODEL' || kind === 'LOCAL_NETWORK_MODEL' || kind === 'LOCAL_EXTERNAL_AGENT';
    const deterministic = localCandidates.find((provider) => !modelKind(provider.kind));
    if (deterministic) return deterministic;

    // An external coding agent (Aider / OpenCode on the LOCAL coder) is chosen only when the
    // operator opted in (its available() is false without SOLOMON_EXTERNAL_CODER) and only for the
    // edit/repair-shaped requests its handles() accepts. It never replaces the local model
    // otherwise, and on failure it falls back to the local model itself, with a diagnostic.
    const externalAgent = localCandidates.find((provider) => provider.kind === 'LOCAL_EXTERNAL_AGENT');
    if (externalAgent) return externalAgent;

    const boundary = resolveCodingNetworkBoundary(ctx.env);
    if (boundary.externalLane === 'AVAILABLE_OPTIONAL') {
      const frontier = this.providers.find((provider) => provider.requiresExternalNetwork && provider.available(ctx) && provider.handles(request));
      if (frontier) return frontier;
    }

    return localCandidates.find((provider) => provider.kind !== 'LOCAL_EXTERNAL_AGENT') ?? null;
  }

  report(ctx: CodingProviderContext, localModelConfigured: boolean, deterministicToolsAvailable: boolean): CodingCapabilityReport {
    const boundary = resolveCodingNetworkBoundary(ctx.env);
    const active = this.providers.map((p) => ({
      id: p.id,
      kind: p.kind,
      requiresExternalNetwork: p.requiresExternalNetwork,
      available: p.available(ctx),
    }));

    const frontierAvailable = active.some((provider) => provider.kind === 'EXTERNAL_OPTIONAL' && provider.available);

    // External generation is active only after explicit operator opt-in and a
    // credential. Deterministic and operator-authored coding remain local.
    let mode: CodingOperatingMode;
    let reason: string;
    if (!deterministicToolsAvailable) {
      // Deterministic toolchain (git) missing; operator-authored edits may still work.
      const operatorAvailable = this.availableLocalProviders(ctx).some((p) => p.kind === 'OPERATOR_AUTHORED');
      if (operatorAvailable) { mode = 'OPERATOR_ONLY'; reason = 'Deterministic toolchain unavailable; operator-authored coding remains available.'; }
      else { mode = 'CONFIG_HOLD'; reason = 'Local coding toolchain is not yet resolvable on this host.'; }
    } else if (frontierAvailable) {
      mode = 'EXTERNAL_OPTIONAL';
      reason = 'The operator-authorized GPT-5.6 frontier lane is the quality-first generative provider; deterministic transformation, testing, proof, and rollback remain local.';
    } else if (localModelConfigured) {
      mode = 'LOCAL_FULL';
      reason = 'A local model plus deterministic tools are available. Full local coding capability with no external dependency.';
    } else {
      mode = 'LOCAL_DEGRADED';
      reason = 'No local model configured. Generative flexibility is reduced, but inspection, deterministic transformation, typechecking, testing, proof, rollback, and operator-authored coding are fully available — with no external dependency.';
    }

    const supportedModes: CodingOperatingMode[] = ['LOCAL_FULL', 'LOCAL_DEGRADED', 'OPERATOR_ONLY', 'EXTERNAL_OPTIONAL', 'CONFIG_HOLD', 'BLOCKED'];

    return {
      mode,
      externalLane: boundary.externalLane,
      localModelConfigured,
      deterministicToolsAvailable,
      supportedModes,
      activeProviders: active,
      networkBoundary: boundary,
      reason,
      providerTokenRequired: false,
    };
  }
}
