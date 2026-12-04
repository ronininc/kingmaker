// The governed routing decision. Every request travels the Solomon chain:
//
//   INTENT          what was asked for, and what kind of task it is
//   EVIDENCE        what the router can actually reach right now
//   GOVERNANCE      per-candidate verdicts: approval, key, verification,
//                   budget, cooldown, capability, egress
//   RECOMMENDATION  (the Decision) the chosen model plus the ordered failover
//                   chain, with the reason in words
//   AUTHORIZATION   a task-scoped grant derived from Robbie's standing
//                   approvals, valid for this request's chain only
//   AUDIT           the whole record, hash-chained into audit.jsonl
//
// Each stage is hashed onto the previous one (stageHashes), so the record shows
// the order the stages were decided in, and the whole record is chained into
// the audit log. The EXECUTION and outcome follow as a second record that
// points back at this one.

import { randomBytes } from "node:crypto";

import { chainedHash, sha256, canonicalJson } from "./canonical.mjs";
import { classifyTask } from "./classify.mjs";
import { approvalStatus, batchStatus, budgetVerdict, providerHost } from "./governance.mjs";
import { parseRequestedModel } from "./registry.mjs";

const SOFT_REASONS = new Set(["cooldown", "budget_exceeded"]);
const STAGES = ["intent", "evidence", "governance", "recommendation", "authorization"];

function billingRank(policy, billing, classPolicy) {
  const order = classPolicy?.billingOrder || policy.billingOrder || ["subscription", "free", "metered"];
  const index = order.indexOf(billing);
  return index === -1 ? order.length : index;
}

function preferenceScore(model, classPolicy) {
  const prefer = classPolicy?.prefer || [];
  let score = 0;
  prefer.forEach((tag, index) => {
    if (model.tags.includes(tag)) score += prefer.length - index;
  });
  if (classPolicy?.minContextWindow && model.contextWindow >= classPolicy.minContextWindow) score += prefer.length + 1;
  return score;
}

// Governance verdict for one candidate.
export function evaluateCandidate(model, ctx) {
  const reasons = [];
  const provider = ctx.registry.providers.get(model.provider);
  const approval = approvalStatus({
    approvals: ctx.state.approvals,
    provider,
    vaultEntries: ctx.state.vaultEntries,
    auditHashes: ctx.state.auditHashes,
  });
  reasons.push(...approval.reasons);
  if (!model.verified) reasons.push("model_unverified");
  if (!provider.allowedHosts.includes(providerHost(provider))) reasons.push("egress_not_allowlisted");
  if (model.trust === "untrusted") {
    const batch = batchStatus({ approvals: ctx.state.approvals, providerId: model.provider, batchUsage: ctx.state.batchUsage, now: ctx.now });
    if (!batch.ok) reasons.push(batch.reason);
    if (ctx.classPolicy?.trustedOnly) reasons.push("untrusted_provider_for_this_task");
  }
  if (ctx.classPolicy?.requireTags?.some((tag) => !model.tags.includes(tag))) reasons.push(`missing_tag:${ctx.classPolicy.requireTags.join("+")}`);
  const hold = ctx.state.cooldowns?.[model.provider];
  if (hold) reasons.push("cooldown");
  const over = budgetVerdict({ usage: ctx.state.usage, budgets: ctx.state.budgets, provider: model.provider, now: ctx.now });
  if (over.length) reasons.push("budget_exceeded");
  if (ctx.intent.needs.images && !model.input.includes("image")) reasons.push("no_image_input");
  if (ctx.intent.needs.tools && !model.tools) reasons.push("no_tool_support");
  if (ctx.enforceContext && model.contextWindow < ctx.intent.estimatedTokens) reasons.push("context_window_too_small");
  return {
    slug: model.slug,
    allowed: reasons.length === 0,
    reasons,
    ...(hold ? { cooldownUntil: hold.until } : {}),
    ...(over.length ? { budget: over } : {}),
  };
}

function rankCandidates(models, { policy, taskClass, exclude = new Set(), excludeProvider }) {
  const classPolicy = policy.classes?.[taskClass] || {};
  const chain = policy.chains?.[taskClass];
  let pool = models.filter((model) => !exclude.has(model.slug) && model.provider !== excludeProvider);
  if (classPolicy.requireInput) pool = pool.filter((model) => classPolicy.requireInput.every((kind) => model.input.includes(kind)));
  if (Array.isArray(chain) && chain.length) {
    const bySlug = new Map(pool.map((model) => [model.slug, model]));
    return chain.map((slug) => bySlug.get(slug)).filter(Boolean);
  }
  // A model on this machine is picked automatically only where the policy
  // says so (allowLocal, set by the open-harness preset for routine work): its
  // runtime may not be running. Otherwise name it in a chain to use it.
  // costFirst classes rank by billing before preference: routine work goes to
  // the cheapest approved model that fits, frontier models only as fallback.
  const byPreference = (a, b) => preferenceScore(b, classPolicy) - preferenceScore(a, classPolicy);
  const byBilling = (a, b) => billingRank(policy, a.billing, classPolicy) - billingRank(policy, b.billing, classPolicy);
  return pool
    .filter((model) => (classPolicy.allowLocal || !model.local) && model.failoverCandidate)
    .sort(
      (a, b) =>
        (classPolicy.costFirst ? byBilling(a, b) || byPreference(a, b) : byPreference(a, b) || byBilling(a, b)) ||
        a.priority - b.priority ||
        a.slug.localeCompare(b.slug),
    );
}

export function newTaskId(sessionKey) {
  const suffix = randomBytes(6).toString("hex");
  return sessionKey ? `task_${sha256(String(sessionKey)).slice(0, 12)}_${suffix}` : `task_${suffix}`;
}

export function governedDecision({
  ir,
  harness,
  requestedModel,
  registry,
  policy,
  state,
  now = Date.now(),
  failoverEnabled = true,
  allowNative = false,
  verification = false,
}) {
  const requested = parseRequestedModel(requestedModel, registry);
  // A live verification run (smr test-model) may reach a model that is not
  // yet verified, but only that exact model, with no failover, and recorded
  // as a verification intent.
  if (verification) {
    if (requested.kind !== "explicit") throw new Error("verification requires an explicit routed model");
    failoverEnabled = false;
  }
  if (requested.kind === "native" && !allowNative) {
    // A harness without a native backend (Claude Code, chat clients) sent a
    // model name the router does not own: treat it as a per-task request.
    requested.kind = "auto";
    requested.unrecognized = true;
  }
  const classification = classifyTask(ir, { requested, policy });
  const taskId = newTaskId(ir.sessionKey);

  const intent = {
    harness,
    requestedModel: String(requestedModel || ""),
    mode: verification ? "verification" : requested.kind,
    taskClass: classification.taskClass,
    signals: classification.signals,
    estimatedTokens: classification.estimatedTokens,
    needs: classification.needs,
    stream: Boolean(ir.stream),
    ...(ir.runId ? { runId: ir.runId } : {}),
  };

  // Evidence: the models of approved providers, plus the explicitly requested one.
  const approvedProviders = new Set(
    Object.entries(state.approvals.providers || {})
      .filter(([, record]) => !record.revokedAt)
      .map(([id]) => id),
  );
  const considered = [...registry.models.values()].filter(
    (model) => approvedProviders.has(model.provider) || model.slug === requested.slug,
  );
  const evidence = {
    registryModels: registry.models.size,
    approvedProviders: [...approvedProviders].sort(),
    credentialsPresent: Object.keys(state.vaultEntries || {}).sort(),
    cooldowns: Object.fromEntries(Object.entries(state.cooldowns || {}).map(([id, hold]) => [id, hold.until])),
    candidates: considered.map((model) => ({
      slug: model.slug,
      verified: Boolean(model.verified),
      contextWindow: model.contextWindow,
      input: model.input,
      billing: model.billing,
      trust: model.trust,
      priced: Boolean(model.pricing),
    })),
  };

  const ctx = { registry, state, intent, now, enforceContext: true, classPolicy: policy.classes?.[classification.taskClass] };
  const verdicts = considered.map((model) => evaluateCandidate(model, ctx));
  const allowed = new Map(
    verdicts.filter((verdict) => verdict.allowed).map((verdict) => [verdict.slug, registry.models.get(verdict.slug)]),
  );
  const governance = {
    failoverEnabled,
    verdicts,
    allowedCount: allowed.size,
  };

  const maxHops = Number(policy.failover?.maxHops ?? 2);
  let recommendation;
  let verdict = "ROUTE";
  let chain = [];

  if (requested.kind === "unknown") {
    verdict = "DENY";
    recommendation = { primary: null, failover: [], reason: `unknown routed model "${requested.requested}"` };
  } else if (requested.kind === "native" && allowNative) {
    // Codex's own models stay on Codex's own credential. The router only
    // relays them; the failover chain covers a plan/weekly limit.
    const backups = failoverEnabled && policy.failover?.nativeQuotaFailover !== false
      ? rankCandidates([...allowed.values()], { policy, taskClass: intent.taskClass }).slice(0, maxHops + 1)
      : [];
    const nativeHold = state.cooldowns?.native;
    if (nativeHold && backups.length) {
      chain = backups;
      recommendation = {
        primary: backups[0].slug,
        failover: backups.slice(1).map((model) => model.slug),
        reason: `native plan limit reached (held until ${nativeHold.until}); serving ${backups[0].slug} as the best approved fit for a ${intent.taskClass} task`,
      };
    } else {
      verdict = "NATIVE";
      chain = backups;
      recommendation = {
        primary: `native:${requested.requested}`,
        failover: backups.map((model) => model.slug),
        reason: "native model served on the harness's own sign-in; approved providers stand by if its plan limit is reached",
      };
    }
  } else if (requested.kind === "explicit") {
    const model = registry.models.get(requested.slug);
    const own = verdicts.find((entry) => entry.slug === model.slug) ||
      evaluateCandidate(model, { ...ctx, enforceContext: false });
    // The operator's explicit choice is authority: context size is advisory for it.
    // Tag requirements and trusted-only are auto-routing preferences; an
    // explicit pick is still bound by approval, key, batch tap and budget.
    const hard = own.reasons.filter(
      (reason) =>
        !SOFT_REASONS.has(reason) &&
        reason !== "context_window_too_small" &&
        reason !== "untrusted_provider_for_this_task" &&
        !reason.startsWith("missing_tag:") &&
        !(verification && (reason === "model_unverified" || reason === "cooldown" || reason === "budget_exceeded")),
    );
    const backups = failoverEnabled
      ? rankCandidates([...allowed.values()], { policy, taskClass: intent.taskClass, exclude: new Set([model.slug]), excludeProvider: model.provider })
      : [];
    if (hard.length && requested.viaAlias && !verification) {
      // A harness's own default model name (e.g. Claude Code's background
      // haiku), not an operator choice: route it by task instead of failing.
      const ranked = rankCandidates([...allowed.values()], { policy, taskClass: intent.taskClass });
      if (ranked.length) {
        chain = [ranked[0], ...(failoverEnabled ? ranked.filter((entry) => entry.provider !== ranked[0].provider).slice(0, maxHops) : [])];
        recommendation = {
          primary: chain[0].slug,
          failover: chain.slice(1).map((entry) => entry.slug),
          reason: `harness default "${requested.requested}" is not usable (${hard.join(", ")}); routed by task to the best approved fit for a ${intent.taskClass} task`,
        };
      } else {
        verdict = "DENY";
        recommendation = { primary: null, failover: [], reason: `harness default "${requested.requested}" is not usable (${hard.join(", ")}) and no approved model fits` };
      }
    } else if (hard.length) {
      verdict = "DENY";
      recommendation = { primary: null, failover: [], reason: `requested model ${model.slug} is not usable: ${hard.join(", ")}` };
    } else if (!verification && own.reasons.some((reason) => SOFT_REASONS.has(reason))) {
      if (!backups.length) {
        verdict = "DENY";
        recommendation = { primary: null, failover: [], reason: `requested model ${model.slug} is held (${own.reasons.join(", ")}) and no approved alternative fits` };
      } else {
        chain = backups.slice(0, maxHops + 1);
        recommendation = {
          primary: chain[0].slug,
          failover: chain.slice(1).map((entry) => entry.slug),
          reason: `requested ${model.slug} is held (${own.reasons.join(", ")}); serving ${chain[0].slug} as the best approved fit for a ${intent.taskClass} task`,
        };
      }
    } else {
      chain = [model, ...backups.slice(0, maxHops)];
      recommendation = {
        primary: model.slug,
        failover: chain.slice(1).map((entry) => entry.slug),
        reason: verification
          ? `live verification of ${model.slug} requested by the operator (smr test-model)`
          : `explicitly requested ${requested.viaAlias ? `(${requested.requested})` : ""}`.trim(),
      };
    }
  } else {
    // auto or a harness tier alias: per-task selection.
    const ranked = rankCandidates([...allowed.values()], { policy, taskClass: intent.taskClass });
    if (!ranked.length) {
      verdict = "DENY";
      recommendation = {
        primary: null,
        failover: [],
        reason: allowed.size
          ? `no approved model fits a ${intent.taskClass} task (needs: ${JSON.stringify(intent.needs)}, ~${intent.estimatedTokens} tokens)`
          : "no approved, credentialed, verified model is available",
      };
    } else {
      chain = [ranked[0]];
      if (failoverEnabled) {
        const others = ranked.filter((model) => model.provider !== ranked[0].provider);
        chain.push(...others.slice(0, maxHops));
      }
      const top = ranked[0];
      recommendation = {
        primary: top.slug,
        failover: chain.slice(1).map((entry) => entry.slug),
        reason: `${requested.kind === "alias" ? `harness tier "${requested.tier}" mapped by task; ` : ""}${requested.unrecognized ? `unrecognized model "${requested.requested}" treated as auto; ` : ""}best approved fit for a ${intent.taskClass} task (tags ${top.tags.join("/") || "none"}, ${top.billing}, context ${top.contextWindow})`,
      };
    }
  }

  const providersInChain = [...new Set(chain.map((model) => model.provider))];
  const authorization =
    verdict === "DENY"
      ? { granted: false, kind: "task-scoped", taskId, reason: recommendation.reason }
      : {
          granted: true,
          kind: "task-scoped",
          authId: `auth_${randomBytes(8).toString("hex")}`,
          taskId,
          scope: { providers: providersInChain, models: chain.map((model) => model.slug), native: verdict === "NATIVE" },
          basis: providersInChain.map((id) => ({
            provider: id,
            standingApprovalAuditHash: state.approvals.providers[id]?.auditHash,
            ...(chain.some((model) => model.provider === id && model.trust === "untrusted")
              ? { batchGrant: state.approvals.batches?.[id]?.grantId, batchAuditHash: state.approvals.batches?.[id]?.auditHash }
              : {}),
          })),
          issuedAt: new Date(now).toISOString(),
          expiresAt: new Date(now + 30 * 60_000).toISOString(),
        };

  const stages = { intent, evidence, governance, recommendation, authorization };
  const stageHashes = {};
  let previous = sha256(`${taskId}`);
  for (const name of STAGES) {
    previous = chainedHash(previous, stages[name]);
    stageHashes[name] = previous;
  }
  return { taskId, verdict, chain, stages, stageHashes, requested };
}

export function decisionAuditBody(decision) {
  return {
    taskId: decision.taskId,
    verdict: decision.verdict,
    stages: decision.stages,
    stageHashes: decision.stageHashes,
    digest: sha256(canonicalJson(decision.stages)),
  };
}
