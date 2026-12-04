// The provider registry: shipped config/providers.json, merged with the
// operator's local additions, discovered model ids, and live-verification
// records. Validated on every load; an invalid registry fails closed.

import { SHIPPED_POLICY, SHIPPED_REGISTRY } from "./paths.mjs";
import { readJson, readJsonStrict } from "./fsx.mjs";

export const PROTOCOLS = new Set(["openai-chat", "anthropic-messages"]);
export const AUTH_TYPES = new Set(["api-key", "bearer-token", "none"]);
export const BILLING = new Set(["subscription", "free", "metered", "local"]);
export const TRUST = new Set(["trusted", "untrusted"]);
const ID = /^[a-z0-9][a-z0-9-]{1,40}$/;
const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:\-/]{0,120}$/;

export const CODEX_PREFIX = "smr/";
export const CLAUDE_PREFIX = "smr-anthropic/";
export const AUTO = "auto";

function isLoopbackHost(host) {
  return host === "127.0.0.1" || host === "localhost" || host === "[::1]";
}

// Upstreams the open-harness skill excludes outright: never installed, never
// routed through, never offered. A provider entry that names one is invalid.
const EXCLUDED_UPSTREAMS = [/omni[-_ ]?route/i];

export function validateProvider(provider, where = "provider") {
  const errors = [];
  const at = `${where} ${provider?.id ?? "?"}`;
  if (!provider || typeof provider !== "object") return [`${where}: not an object`];
  if (!ID.test(String(provider.id))) errors.push(`${at}: id must match ${ID}`);
  if (!PROTOCOLS.has(provider.protocol)) errors.push(`${at}: protocol must be one of ${[...PROTOCOLS].join(", ")}`);
  let url;
  try {
    url = new URL(provider.baseUrl);
  } catch {
    errors.push(`${at}: baseUrl is not a URL`);
  }
  if (url) {
    // Plain http can only ever reach this machine; anything remote must be TLS.
    if (url.protocol === "http:" && !isLoopbackHost(url.hostname)) {
      errors.push(`${at}: plain http is allowed only on loopback`);
    }
    if (url.protocol !== "https:" && url.protocol !== "http:") errors.push(`${at}: baseUrl must be http(s)`);
    if (!Array.isArray(provider.allowedHosts) || !provider.allowedHosts.includes(url.hostname)) {
      errors.push(`${at}: allowedHosts must include the baseUrl host (${url.hostname})`);
    }
    if (url.username || url.password) errors.push(`${at}: baseUrl must not embed credentials`);
  }
  if (!provider.auth || !AUTH_TYPES.has(provider.auth.type)) errors.push(`${at}: auth.type must be one of ${[...AUTH_TYPES].join(", ")}`);
  if (provider.auth?.type !== "none" && !["bearer", "x-api-key"].includes(provider.auth?.inject)) {
    errors.push(`${at}: auth.inject must be bearer or x-api-key`);
  }
  if (provider.auth?.type === "none" && !provider.local) errors.push(`${at}: only a local provider may be keyless`);
  if (provider.billing && !BILLING.has(provider.billing)) errors.push(`${at}: billing must be one of ${[...BILLING].join(", ")}`);
  if (provider.trust && !TRUST.has(provider.trust)) errors.push(`${at}: trust must be trusted or untrusted`);
  if (provider.aggregator !== undefined && typeof provider.aggregator !== "boolean") errors.push(`${at}: aggregator must be true or false`);
  if ([provider.id, provider.displayName, provider.baseUrl].some((value) => EXCLUDED_UPSTREAMS.some((pattern) => pattern.test(String(value || ""))))) {
    errors.push(`${at}: this upstream is excluded by the open-harness skill and may not be registered`);
  }
  if (provider.aggregator && provider.trust === "trusted") errors.push(`${at}: an aggregator forwards prompts to third parties and cannot be marked trusted`);
  for (const [name] of Object.entries(provider.headers || {})) {
    if (/^(authorization|x-api-key|cookie)$/i.test(name)) errors.push(`${at}: headers may not set ${name}`);
  }
  for (const model of provider.models || []) {
    if (!MODEL_ID.test(String(model.id))) errors.push(`${at}: model id "${model.id}" is not valid`);
    if (!(Number(model.contextWindow) > 0)) errors.push(`${at}/${model.id}: contextWindow must be positive`);
  }
  return errors;
}

// Who may see the prompts. A model on this machine is trusted. An aggregator
// (it relays prompts to whichever third party it picks) and any free tier
// (free plans commonly carry data-use terms) are untrusted unless the operator
// says otherwise; untrusted providers need Robbie's per-batch tap.
export function providerTrust(provider) {
  if (provider.aggregator) return "untrusted";
  if (provider.trust) return provider.trust;
  if (provider.local) return "trusted";
  return provider.billing === "free" ? "untrusted" : "trusted";
}

function mergeProviders(shipped, local) {
  const merged = new Map(shipped.map((provider) => [provider.id, structuredClone(provider)]));
  for (const provider of local) {
    const base = merged.get(provider.id);
    if (!base) {
      merged.set(provider.id, { ...structuredClone(provider), source: "local" });
      continue;
    }
    const models = new Map((base.models || []).map((model) => [model.id, model]));
    for (const model of provider.models || []) models.set(model.id, { ...(models.get(model.id) || {}), ...model });
    merged.set(provider.id, { ...base, ...provider, models: [...models.values()], source: "shipped+local" });
  }
  return merged;
}

export function loadRegistry(paths, { registryPath = SHIPPED_REGISTRY } = {}) {
  const shipped = readJsonStrict(registryPath);
  if (!shipped || !Array.isArray(shipped.providers)) {
    throw new Error(`FAIL_CLOSED: registry ${registryPath} is missing or malformed`);
  }
  const local = paths ? readJsonStrict(paths.localProviders)?.providers || [] : [];
  const discovered = paths ? readJson(paths.discovered, {}) : {};
  const verified = paths ? readJson(paths.verified, {}) : {};

  const merged = mergeProviders(shipped.providers, local);
  const errors = [];
  const providers = new Map();
  const models = new Map();
  for (const provider of merged.values()) {
    const problems = validateProvider(provider);
    if (problems.length) {
      errors.push(...problems);
      continue;
    }
    const entries = new Map((provider.models || []).map((model) => [model.id, { ...model, source: provider.source || "shipped" }]));
    for (const found of discovered[provider.id] || []) {
      if (!entries.has(found.id) && MODEL_ID.test(String(found.id))) {
        entries.set(found.id, {
          id: found.id,
          displayName: found.displayName || found.id,
          contextWindow: Number(found.contextWindow) || 128000,
          input: found.input || ["text"],
          tools: true,
          tags: [],
          source: "discovered",
        });
      }
    }
    const providerRecord = { ...provider, billing: provider.billing || "metered", trust: providerTrust(provider), models: [] };
    for (const entry of entries.values()) {
      const slug = `${provider.id}/${entry.id}`;
      const check = verified[slug];
      const model = {
        slug,
        provider: provider.id,
        id: entry.id,
        displayName: entry.displayName || entry.id,
        contextWindow: Number(check?.contextWindow || entry.contextWindow),
        maxOutput: Number(entry.maxOutput) || 8192,
        input: entry.input || ["text"],
        tools: entry.tools !== false,
        tags: entry.tags || [],
        priority: Number(entry.priority ?? 50),
        billing: entry.billing || providerRecord.billing,
        pricing: entry.pricing || null,
        failoverCandidate: entry.failoverCandidate !== false,
        local: Boolean(provider.local),
        trust: providerRecord.trust,
        aggregator: Boolean(provider.aggregator),
        source: entry.source,
        verified: check?.ok ? { at: check.at, checks: check.checks } : null,
      };
      providerRecord.models.push(model);
      models.set(slug, model);
    }
    providers.set(provider.id, providerRecord);
  }
  if (errors.length) {
    const error = new Error(`FAIL_CLOSED: registry invalid:\n  ${errors.join("\n  ")}`);
    error.registryErrors = errors;
    throw error;
  }
  return { providers, models };
}

export function loadPolicy(paths) {
  const shipped = readJsonStrict(SHIPPED_POLICY);
  const local = paths ? readJsonStrict(paths.policy) : undefined;
  if (!local) return shipped;
  return {
    ...shipped,
    ...local,
    classes: { ...shipped.classes, ...(local.classes || {}) },
    chains: { ...shipped.chains, ...(local.chains || {}) },
    failover: { ...shipped.failover, ...(local.failover || {}) },
  };
}

export function codexSlug(model) {
  return `${CODEX_PREFIX}${model.slug}`;
}

export function claudeId(model) {
  return `${CLAUDE_PREFIX}${model.slug}`;
}

// What did the caller ask for?
//   auto      -> per-task selection
//   explicit  -> a specific routed model
//   alias     -> a Claude Code built-in tier name (haiku/sonnet/opus)
//   native    -> a model the router does not own (Codex native GPT)
export function parseRequestedModel(raw, registry) {
  const name = String(raw || "").trim();
  let bare = name;
  if (bare.startsWith(CLAUDE_PREFIX)) bare = bare.slice(CLAUDE_PREFIX.length);
  else if (bare.startsWith(CODEX_PREFIX)) bare = bare.slice(CODEX_PREFIX.length);
  if (bare === AUTO || bare === "") return { kind: "auto", requested: name };
  if (registry.models.has(bare)) return { kind: "explicit", slug: bare, requested: name };
  if (name.startsWith(CLAUDE_PREFIX) || name.startsWith(CODEX_PREFIX)) {
    return { kind: "unknown", requested: name };
  }
  const anthropic = registry.models.get(`anthropic/${name}`);
  if (anthropic) return { kind: "explicit", slug: anthropic.slug, requested: name, viaAlias: true };
  const tier = /claude.*\b(haiku|sonnet|opus|fable)\b/i.exec(name)?.[1]?.toLowerCase() ||
    /^(haiku|sonnet|opus|fable)$/i.exec(name)?.[1]?.toLowerCase();
  if (tier) return { kind: "alias", tier, requested: name };
  return { kind: "native", requested: name };
}
