// Governance state: Robbie's standing approvals, spend budgets, usage, and
// provider cooldowns.
//
// Approvals are the operator's tap. Each one binds a provider to the exact
// upstream host it was approved for and to the fingerprint of the exact key he
// approved, and is signed with a key derived from the vault's data key. The
// router (which cannot unlock the vault) checks that the approval exists,
// matches the current host and key, and appears in the audit chain. The
// supervisor (which can) also checks the signature before it releases a
// credential to a forwarder. A new provider, a changed host, or a new key each
// require a new tap. Routing within approved providers needs none.

import { createHmac, timingSafeEqual } from "node:crypto";

import { canonicalJson } from "./canonical.mjs";
import { readJson, readJsonStrict, writePrivateJson } from "./fsx.mjs";

// ---------------------------------------------------------------- approvals

function approvalPayload(record) {
  const { mac, ...rest } = record;
  return canonicalJson(rest);
}

export function signApproval(approvalKey, record) {
  return createHmac("sha256", approvalKey).update(approvalPayload(record)).digest("hex");
}

export function verifyApprovalMac(approvalKey, record) {
  if (!record?.mac) return false;
  const expected = Buffer.from(signApproval(approvalKey, record), "hex");
  const actual = Buffer.from(String(record.mac), "hex");
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

export function readApprovals(paths) {
  return readJsonStrict(paths.approvals) || { version: 1, providers: {} };
}

export function writeApprovals(paths, doc) {
  writePrivateJson(paths.approvals, doc);
}

export function providerHost(provider) {
  return new URL(provider.baseUrl).hostname;
}

// Router-side check (no vault key). Returns { approved, reasons[] }.
export function approvalStatus({ approvals, provider, vaultEntries, auditHashes }) {
  const reasons = [];
  const record = approvals.providers?.[provider.id];
  if (!record || record.revokedAt) {
    return { approved: false, reasons: ["provider_not_approved"] };
  }
  if (record.host !== providerHost(provider)) reasons.push("approved_host_changed");
  if (provider.auth.type !== "none") {
    const entry = vaultEntries?.[provider.id];
    if (!entry) reasons.push("no_credential");
    else if (!record.credentialFingerprint) reasons.push("credential_not_approved");
    else if (record.credentialFingerprint !== entry.fingerprint) reasons.push("credential_changed_since_approval");
  }
  if (auditHashes && !auditHashes.has(record.auditHash)) reasons.push("approval_not_in_audit_chain");
  return { approved: reasons.length === 0, reasons, record };
}

// ---------------------------------------------------------------- batch taps
//
// An untrusted provider (an aggregator, a free tier) is used only inside a
// batch Robbie approved at his terminal: at most N requests before an expiry
// time. The grant is signed like an approval; the router counts the requests
// it sends under it.

export function readBatchUsage(paths) {
  return readJson(paths.batchUsage, {});
}

export function reserveBatchRequest(paths, grantId) {
  const usage = readBatchUsage(paths);
  usage[grantId] = Number(usage[grantId] || 0) + 1;
  writePrivateJson(paths.batchUsage, usage);
  return usage[grantId];
}

export function batchStatus({ approvals, providerId, batchUsage = {}, now = Date.now() }) {
  const grant = approvals.batches?.[providerId];
  if (!grant || grant.revokedAt) return { ok: false, reason: "needs_batch_tap" };
  if (Date.parse(grant.expiresAt) <= now) return { ok: false, reason: "batch_expired", grant };
  const used = Number(batchUsage[grant.grantId] || 0);
  if (used >= Number(grant.maxRequests)) return { ok: false, reason: "batch_exhausted", grant, used };
  return { ok: true, grant, used, remaining: Number(grant.maxRequests) - used };
}

// ---------------------------------------------------------------- settings

export function readSettings(paths) {
  return readJson(paths.settings, {});
}

export function writeSettings(paths, settings) {
  writePrivateJson(paths.settings, settings);
}

// ---------------------------------------------------------------- budgets

export function readBudgets(paths) {
  return readJson(paths.budgets, { version: 1, global: {}, providers: {} });
}

export function writeBudgets(paths, doc) {
  writePrivateJson(paths.budgets, doc);
}

function dayKey(now) {
  return new Date(now).toISOString().slice(0, 10);
}

function monthKey(now) {
  return new Date(now).toISOString().slice(0, 7);
}

export function readUsage(paths) {
  return readJson(paths.usage, { version: 1, days: {}, months: {} });
}

function bucketTotals(bucket = {}) {
  const totals = { requests: 0, inputTokens: 0, outputTokens: 0, costUsd: 0, unpricedRequests: 0 };
  for (const entry of Object.values(bucket)) {
    for (const key of Object.keys(totals)) totals[key] += Number(entry[key] || 0);
  }
  return totals;
}

// Returns [] when within budget, else the list of exceeded limits.
export function budgetVerdict({ usage, budgets, provider, now = Date.now() }) {
  const exceeded = [];
  const day = usage.days?.[dayKey(now)] || {};
  const month = usage.months?.[monthKey(now)] || {};
  const limits = budgets.providers?.[provider] || {};
  const p = day[provider] || {};
  const pm = month[provider] || {};
  if (limits.dailyUsd != null && Number(p.costUsd || 0) >= limits.dailyUsd) exceeded.push("provider_daily_usd");
  if (limits.monthlyUsd != null && Number(pm.costUsd || 0) >= limits.monthlyUsd) exceeded.push("provider_monthly_usd");
  const tokens = Number(p.inputTokens || 0) + Number(p.outputTokens || 0);
  if (limits.dailyTokens != null && tokens >= limits.dailyTokens) exceeded.push("provider_daily_tokens");
  const global = budgets.global || {};
  if (global.dailyUsd != null && bucketTotals(day).costUsd >= global.dailyUsd) exceeded.push("global_daily_usd");
  if (global.monthlyUsd != null && bucketTotals(month).costUsd >= global.monthlyUsd) exceeded.push("global_monthly_usd");
  return exceeded;
}

export function computeCost(model, usage) {
  if (Number.isFinite(usage?.costUsd)) return { usd: usage.costUsd, source: "provider-reported" };
  // A model on this machine, or a provider account on its free tier, costs
  // nothing per token. Recorded as an explicit $0 with its reason, not as
  // "unpriced".
  if (model?.billing === "local") return { usd: 0, source: "local-model" };
  if (model?.billing === "free") return { usd: 0, source: "free-tier" };
  const price = model?.pricing;
  if (!price || !Number.isFinite(price.inputPerMTok) || !Number.isFinite(price.outputPerMTok)) {
    return { usd: null, source: "unpriced" };
  }
  const cached = Number(usage.cachedInputTokens || 0);
  const fresh = Math.max(0, Number(usage.inputTokens || 0) - cached);
  const cachedPrice = Number.isFinite(price.cachedInputPerMTok) ? price.cachedInputPerMTok : price.inputPerMTok;
  const usd =
    (fresh * price.inputPerMTok + cached * cachedPrice + Number(usage.outputTokens || 0) * price.outputPerMTok) / 1e6;
  return { usd: Math.round(usd * 1e6) / 1e6, source: "operator-price" };
}

export function recordUsage(paths, { provider, usage, cost, now = Date.now() }) {
  const doc = readUsage(paths);
  const add = (bucket) => {
    const entry = bucket[provider] || { requests: 0, inputTokens: 0, outputTokens: 0, costUsd: 0, unpricedRequests: 0 };
    entry.requests += 1;
    entry.inputTokens += Number(usage?.inputTokens || 0);
    entry.outputTokens += Number(usage?.outputTokens || 0);
    if (Number.isFinite(cost?.usd)) entry.costUsd = Math.round((entry.costUsd + cost.usd) * 1e6) / 1e6;
    else entry.unpricedRequests += 1;
    bucket[provider] = entry;
  };
  doc.days[dayKey(now)] ||= {};
  doc.months[monthKey(now)] ||= {};
  add(doc.days[dayKey(now)]);
  add(doc.months[monthKey(now)]);
  const oldest = dayKey(now - 62 * 86_400_000);
  for (const key of Object.keys(doc.days)) if (key < oldest) delete doc.days[key];
  writePrivateJson(paths.usage, doc);
  return doc;
}

// ---------------------------------------------------------------- cooldowns

export function readCooldowns(paths, now = Date.now()) {
  const doc = readJson(paths.cooldowns, {});
  const active = {};
  for (const [provider, hold] of Object.entries(doc)) {
    if (Date.parse(hold.until) > now) active[provider] = hold;
  }
  return active;
}

export function setCooldown(paths, provider, hold) {
  const doc = readJson(paths.cooldowns, {});
  doc[provider] = hold;
  writePrivateJson(paths.cooldowns, doc);
}

export function clearCooldown(paths, provider) {
  const doc = readJson(paths.cooldowns, {});
  if (provider) delete doc[provider];
  writePrivateJson(paths.cooldowns, provider ? doc : {});
}
