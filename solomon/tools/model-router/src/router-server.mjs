// The router: the loopback front door the harnesses talk to.
//
// It holds no provider credential. For each request it authenticates the
// caller capability, runs the governed decision (decide.mjs), writes the
// decision to the audit chain (and refuses to proceed if it cannot), sends the
// translated request through the chosen provider's forwarder, fails over on a
// provider running dry, and writes the outcome (model served, tokens, cost) to
// the audit chain.
//
//   /health                          public liveness, no detail
//   /smr/<capability>/v1/responses   OpenAI Responses (Codex)
//   /smr/<capability>/v1/messages    Anthropic Messages (Claude Code)
//   /smr/<capability>/v1/chat/completions
//   /smr/<capability>/v1/models      catalog of usable routed models
//   /smr/<capability>/status         router status for doctor and the panel
//   anything else under the capability with the harness's own auth is relayed
//   to the harness's native backend (Codex's own GPT models).

import http from "node:http";
import zlib from "node:zlib";
import { readFileSync } from "node:fs";
import { timingSafeEqual } from "node:crypto";
import { Readable } from "node:stream";
import path from "node:path";

import { appendAudit, readAudit, verifyAudit } from "./audit.mjs";
import { estimateTokens } from "./classify.mjs";
import { decisionAuditBody, governedDecision } from "./decide.mjs";
import { classifyFailure } from "./failover.mjs";
import {
  batchStatus,
  clearCooldown,
  computeCost,
  readBatchUsage,
  reserveBatchRequest,
  readApprovals,
  readBudgets,
  readCooldowns,
  readSettings,
  readUsage,
  recordUsage,
  setCooldown,
  approvalStatus,
} from "./governance.mjs";
import { createLogger } from "./log.mjs";
import { DEFAULT_PORT, statePaths } from "./paths.mjs";
import { redact, registerSecret, safeErrorMessage } from "./redact.mjs";
import { CLAUDE_PREFIX, CODEX_PREFIX, claudeId, codexSlug, loadPolicy, loadRegistry } from "./registry.mjs";
import { vaultMetadata } from "./vault.mjs";
import { chatToIR, messagesToIR, responsesToIR } from "./translate/inbound.mjs";
import { irToAnthropic, irToChat } from "./translate/outbound.mjs";
import { decodeAnthropicJson, decodeAnthropicStream, decodeChatJson, decodeChatStream, anthropicUsage } from "./translate/decode.mjs";
import { encoderFor, errorBody } from "./translate/encode.mjs";
import { parseSSE, sseFrame } from "./translate/sse.mjs";
import { encodeCompaction } from "./translate/compaction.mjs";

const VERSION = "1.0.0";
const MAX_ENCODED = Number(process.env.SMR_MAX_BODY_BYTES || 64 * 1024 * 1024);
const MAX_DECODED = Number(process.env.SMR_MAX_DECODED_BODY_BYTES || 256 * 1024 * 1024);
const MAX_ERROR_BODY = 8 * 1024 * 1024;
const HOP_BY_HOP = /^(host|connection|keep-alive|proxy-.*|te|trailer|transfer-encoding|upgrade|content-length|origin|referer|x-smr-.*)$/i;

function arg(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? fallback : process.argv[index + 1];
}

const home = path.resolve(arg("home", process.env.SMR_HOME));
const port = Number(arg("port", process.env.SMR_PORT || DEFAULT_PORT));
const paths = statePaths(home);
const log = createLogger(paths.log, { quiet: true });
const startedAt = Date.now();

let internalKey;
const capability = readFileSync(paths.callerCapability, "utf8").trim();
registerSecret(capability);

const session = { requests: 0, served: 0, failovers: 0, denied: 0, inputTokens: 0, outputTokens: 0, costUsd: 0, lastServed: null };

// ------------------------------------------------------------- IPC with supervisor

const pending = new Map();
let reqSeq = 0;
const forwarderPorts = new Map();

function askSupervisor(provider) {
  return new Promise((resolve, reject) => {
    const reqId = ++reqSeq;
    const timer = setTimeout(() => {
      pending.delete(reqId);
      reject(Object.assign(new Error("supervisor did not answer"), { refused: true }));
    }, 15_000);
    pending.set(reqId, { resolve, reject, timer });
    process.send({ type: "forwarder", provider, reqId });
  });
}

async function forwarderFetch(providerId, upstreamPath, { body, headers, signal, method = "POST" }) {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    let forwarderPort = forwarderPorts.get(providerId);
    if (!forwarderPort) {
      forwarderPort = await askSupervisor(providerId);
      forwarderPorts.set(providerId, forwarderPort);
    }
    try {
      return await fetch(`http://127.0.0.1:${forwarderPort}${upstreamPath}`, {
        method,
        headers: { ...headers, "x-smr-internal": internalKey },
        body,
        signal,
      });
    } catch (error) {
      forwarderPorts.delete(providerId);
      if (signal?.aborted) throw error;
      if (attempt === 1) throw Object.assign(new Error(`forwarder unreachable: ${error.cause?.code || error.message}`), { transport: true });
    }
  }
  throw new Error("unreachable");
}

// ------------------------------------------------------------- state

let approvalHashCache = { key: "", hashes: new Set() };

function approvalHashes(approvals) {
  const key = JSON.stringify(approvals);
  if (approvalHashCache.key === key) return approvalHashCache.hashes;
  const hashes = new Set(
    readAudit(paths)
      .filter((record) => record.type === "provider.approved" || record.type === "credential.approved")
      .map((record) => record.hash),
  );
  approvalHashCache = { key, hashes };
  return hashes;
}

function loadState() {
  const registry = loadRegistry(paths);
  const policy = loadPolicy(paths);
  const approvals = readApprovals(paths);
  const settings = readSettings(paths);
  return {
    registry,
    policy,
    failoverEnabled: settings.failoverEnabled ?? policy.failover?.enabled !== false,
    state: {
      approvals,
      vaultEntries: vaultMetadata(paths).entries,
      auditHashes: approvalHashes(approvals),
      budgets: readBudgets(paths),
      usage: readUsage(paths),
      cooldowns: readCooldowns(paths),
      batchUsage: readBatchUsage(paths),
    },
  };
}

// ------------------------------------------------------------- http helpers

function sendJson(res, status, value, headers = {}) {
  if (res.headersSent) return res.end();
  const text = JSON.stringify(value);
  res.writeHead(status, { "content-type": "application/json", "content-length": Buffer.byteLength(text), ...headers });
  res.end(text);
}

async function readRaw(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_ENCODED) throw Object.assign(new Error("request body too large"), { status: 413 });
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function decodeBody(raw, encoding) {
  const kind = String(encoding || "identity").toLowerCase().trim();
  const options = { maxOutputLength: MAX_DECODED };
  if (kind === "identity" || kind === "") return raw;
  if (kind === "gzip" || kind === "x-gzip") return zlib.gunzipSync(raw, options);
  if (kind === "deflate") return zlib.inflateSync(raw, options);
  if (kind === "br") return zlib.brotliDecompressSync(raw, options);
  if (kind === "zstd" && typeof zlib.zstdDecompressSync === "function") return zlib.zstdDecompressSync(raw, options);
  throw Object.assign(new Error(`unsupported content-encoding ${kind}`), { status: 415 });
}

async function boundedText(response) {
  const reader = response.body?.getReader();
  if (!reader) return "";
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > MAX_ERROR_BODY) {
      await reader.cancel();
      break;
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks).toString("utf8");
}

function sameCapability(candidate) {
  const a = Buffer.from(String(candidate));
  const b = Buffer.from(capability);
  return a.length === b.length && timingSafeEqual(a, b);
}

function isCodexNative(req) {
  return Boolean(req.headers["chatgpt-account-id"] || req.headers.originator || /codex/i.test(String(req.headers["user-agent"] || "")));
}

function harnessFor(inbound, req) {
  const agent = String(req.headers["user-agent"] || "").toLowerCase();
  if (inbound === "responses") return agent.includes("codex") ? "codex" : "openai-responses-client";
  if (inbound === "messages") return agent.includes("claude") ? "claude-code" : "anthropic-client";
  if (agent.includes("opencode")) return "opencode";
  if (agent.includes("openai/python") && req.headers["x-smr-run"]) return "hermes-agent";
  return agent.includes("solomon") ? "solomon-engines" : "openai-chat-client";
}

function providerMessage(text) {
  try {
    const parsed = JSON.parse(text);
    return redact(String(parsed?.error?.message || parsed?.message || parsed?.error || text)).slice(0, 600);
  } catch {
    return redact(text).slice(0, 600);
  }
}

function audit(type, body) {
  try {
    return appendAudit(paths, type, body);
  } catch (error) {
    log.error("audit append failed", { type, reason: error.message });
    return undefined;
  }
}

function recordOutcome({ decision, decisionRecord, servedBy, provider, attempts, status, stopReason, usage, model, started, stream }) {
  const runId = decision.stages.intent.runId;
  // A local or free-tier model costs nothing even when the turn ended before
  // the provider reported usage (a harness timeout cuts the stream).
  const zeroRated = model && (model.billing === "local" || model.billing === "free");
  const cost = usage && model ? computeCost(model, usage) : zeroRated ? computeCost(model, {}) : { usd: null, source: servedBy === "native" ? "native-plan" : "none" };
  const record = audit("route.outcome", {
    taskId: decision.taskId,
    decisionHash: decisionRecord?.hash,
    stage: "EXECUTION",
    ...(runId ? { runId } : {}),
    servedBy,
    provider,
    ...(model ? { billing: model.billing, trust: model.trust } : {}),
    attempts,
    failoverHops: Math.max(0, attempts.filter((attempt) => attempt.reason !== "served").length - (servedBy ? 0 : 1)),
    status,
    stopReason,
    usage,
    cost,
    latencyMs: Date.now() - started,
    stream,
  });
  if (usage && provider) {
    try {
      recordUsage(paths, { provider, usage, cost });
    } catch (error) {
      log.warn("usage write failed", { reason: error.message });
    }
  }
  session.inputTokens += Number(usage?.inputTokens || 0);
  session.outputTokens += Number(usage?.outputTokens || 0);
  if (Number.isFinite(cost.usd)) session.costUsd = Math.round((session.costUsd + cost.usd) * 1e6) / 1e6;
  if (servedBy) {
    session.served += 1;
    session.lastServed = { model: servedBy, provider, taskClass: decision.stages.intent.taskClass, at: new Date().toISOString() };
  }
  return record;
}

// ------------------------------------------------------------- relay

async function relayTranslated({ response, res, inbound, ir, model, provider, echoModel }) {
  const contentType = response.headers.get("content-type") || "";
  const chat = provider.protocol === "openai-chat";
  const encoder = encoderFor(inbound, {
    model: echoModel,
    stream: ir.stream,
    write: (text) => res.write(text),
    toolNames: ir.toolNames,
    estimatedInputTokens: estimateTokens(ir),
    includeUsage: ir.includeUsage,
  });
  let events;
  if (contentType.includes("text/event-stream")) {
    events = (chat ? decodeChatStream : decodeAnthropicStream)(parseSSE(response.body));
  } else {
    const json = JSON.parse(await response.text());
    events = (chat ? decodeChatJson : decodeAnthropicJson)(json);
  }
  if (ir.stream) {
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
    encoder.start();
  }
  let stopReason = "end_turn";
  let failure;
  try {
    for await (const event of events) {
      if (event.type === "error") {
        failure = event;
        break;
      }
      if (event.type === "finish") stopReason = event.stopReason;
      else encoder.handle(event);
    }
  } catch (error) {
    failure = { message: safeErrorMessage(error) };
  }
  if (failure) {
    const body = encoder.fail({ code: "upstream_error", type: "api_error", message: `provider ${provider.id} failed mid-response: ${redact(failure.message)}` });
    if (ir.stream) res.end();
    else sendJson(res, 502, inbound === "messages" ? body : { error: body.error || body });
    return { usage: encoder.usage, stopReason: "error", failed: true };
  }
  const final = encoder.finish(stopReason);
  if (ir.stream) res.end();
  else sendJson(res, 200, final);
  return { usage: encoder.usage, stopReason };
}

async function usageFromAnthropicSSE(stream) {
  let usage;
  for await (const event of decodeAnthropicStream(parseSSE(stream))) if (event.type === "usage") usage = event.usage;
  return usage;
}

async function relayPassthrough({ response, res, ir }) {
  const contentType = response.headers.get("content-type") || "application/json";
  if (contentType.includes("text/event-stream") && response.body) {
    const [toClient, toMeter] = response.body.tee();
    const metered = usageFromAnthropicSSE(toMeter).catch(() => undefined);
    res.writeHead(response.status, { "content-type": contentType, "cache-control": "no-cache" });
    for await (const chunk of toClient) res.write(chunk);
    res.end();
    return { usage: await metered, stopReason: "passthrough" };
  }
  const text = await response.text();
  res.writeHead(response.status, { "content-type": contentType });
  res.end(text);
  try {
    const json = JSON.parse(text);
    return { usage: anthropicUsage(json.usage), stopReason: json.stop_reason };
  } catch {
    return { usage: undefined, stopReason: undefined };
  }
}

// ------------------------------------------------------------- routed execution

async function runChain({ inbound, req, res, body, ir, decision, decisionRecord, chain, registry, policy, failoverEnabled, started, attempts = [], echoModel, deliver }) {
  const abort = new AbortController();
  res.on("close", () => {
    if (!res.writableFinished) abort.abort();
  });
  const budgetMs = Number(policy.failover?.budgetMs ?? 30_000);
  for (let index = 0; index < chain.length; index += 1) {
    const model = chain[index];
    const provider = registry.providers.get(model.provider);
    const passthrough = inbound === "messages" && provider.protocol === "anthropic-messages";
    let upstream;
    if (passthrough) upstream = { path: "/messages", body: { ...body, model: model.id } };
    else if (provider.protocol === "openai-chat") upstream = irToChat(ir, model, provider);
    else upstream = irToAnthropic(ir, model);

    const canHop = () => failoverEnabled && index < chain.length - 1 && Date.now() - started < budgetMs;
    // An untrusted provider is reached only inside Robbie's batch tap; each
    // request is counted against it before anything is sent.
    if (model.trust === "untrusted") {
      const batch = batchStatus({ approvals: readApprovals(paths), providerId: provider.id, batchUsage: readBatchUsage(paths) });
      if (!batch.ok) {
        attempts.push({ model: model.slug, status: "denied", reason: batch.reason });
        if (canHop()) continue;
        sendJson(res, 403, errorBody(inbound, { status: 403, code: "smr_governance_denied", message: `Solomon Model Router: ${provider.id} needs a batch tap (${batch.reason}); run \`smr provider batch ${provider.id}\`` }));
        return recordOutcome({ decision, decisionRecord, servedBy: null, provider: provider.id, attempts, status: 403, started, stream: ir.stream });
      }
      reserveBatchRequest(paths, batch.grant.grantId);
    }
    let response;
    try {
      response = await forwarderFetch(provider.id, upstream.path, {
        body: JSON.stringify(upstream.body),
        headers: {
          "content-type": "application/json",
          accept: ir.stream ? "text/event-stream" : "application/json",
          ...(passthrough && req.headers["anthropic-beta"] ? { "anthropic-beta": req.headers["anthropic-beta"] } : {}),
        },
        signal: abort.signal,
      });
    } catch (error) {
      if (abort.signal.aborted) {
        attempts.push({ model: model.slug, status: "client_closed", reason: "the harness closed the connection" });
        return recordOutcome({ decision, decisionRecord, servedBy: null, provider: provider.id, attempts, status: 499, started, stream: ir.stream });
      }
      attempts.push({ model: model.slug, status: error.refused ? "refused" : "transport", reason: safeErrorMessage(error) });
      if (canHop()) {
        session.failovers += 1;
        log.info("failover", { taskId: decision.taskId, from: model.slug, reason: attempts.at(-1).status });
        continue;
      }
      const message = `no provider could serve this request: ${attempts.map((attempt) => `${attempt.model} ${attempt.status}`).join("; ")}`;
      sendJson(res, 502, errorBody(inbound, { status: 502, code: "smr_upstream_unavailable", message }));
      return recordOutcome({ decision, decisionRecord, servedBy: null, attempts, status: 502, started, stream: ir.stream });
    }

    if (!response.ok) {
      const text = await boundedText(response);
      const verdict = classifyFailure({
        status: response.status,
        bodyText: text,
        retryAfter: response.headers.get("retry-after"),
        policy: policy.failover,
      });
      if (verdict.holdUntil) {
        setCooldown(paths, provider.id, { until: verdict.holdUntil, reason: verdict.reason, source: verdict.holdSource, setAt: new Date().toISOString() });
      }
      attempts.push({ model: model.slug, status: response.status, reason: verdict.reason || `http_${response.status}` });
      if (verdict.failover && canHop()) {
        session.failovers += 1;
        log.info("failover", { taskId: decision.taskId, from: model.slug, to: chain[index + 1].slug, reason: verdict.reason });
        continue;
      }
      const status = response.status === 599 ? 502 : response.status;
      const message = `${provider.displayName}: ${providerMessage(text)}`;
      sendJson(res, status, errorBody(inbound, { status, code: verdict.reason || "upstream_error", message }), {
        ...(response.headers.get("retry-after") ? { "retry-after": response.headers.get("retry-after") } : {}),
      });
      return recordOutcome({ decision, decisionRecord, servedBy: null, provider: provider.id, attempts, status, started, stream: ir.stream });
    }

    const held = readCooldowns(paths)[provider.id];
    if (held) clearCooldown(paths, provider.id);
    attempts.push({ model: model.slug, status: response.status, reason: "served" });
    let result;
    try {
      result = deliver
        ? await deliver({ response, res, model, provider })
        : passthrough
          ? await relayPassthrough({ response, res, ir })
          : await relayTranslated({ response, res, inbound, ir, model, provider, echoModel });
    } catch (error) {
      log.error("relay failed", { taskId: decision.taskId, reason: safeErrorMessage(error) });
      if (!res.headersSent) sendJson(res, 502, errorBody(inbound, { status: 502, code: "smr_relay_error", message: "the router could not translate the provider's response" }));
      else res.end();
      result = { failed: true, stopReason: "relay_error" };
    }
    return recordOutcome({
      decision,
      decisionRecord,
      servedBy: model.slug,
      provider: provider.id,
      attempts,
      status: result.failed ? 502 : 200,
      stopReason: result.stopReason,
      usage: result.usage,
      model,
      started,
      stream: ir.stream,
    });
  }
}

// Codex compaction on a routed model: collect the routed model's summary and
// answer with exactly one router-owned compaction item (translate/compaction.mjs).
function compactionDeliver({ clientStream, echoModel }) {
  return async ({ response, res, model, provider }) => {
    const chat = provider.protocol === "openai-chat";
    const contentType = response.headers.get("content-type") || "";
    const events = [];
    if (contentType.includes("text/event-stream")) {
      for await (const event of (chat ? decodeChatStream : decodeAnthropicStream)(parseSSE(response.body))) events.push(event);
    } else {
      events.push(...(chat ? decodeChatJson : decodeAnthropicJson)(JSON.parse(await response.text())));
    }
    const failure = events.find((event) => event.type === "error");
    if (failure) throw new Error(`provider ${provider.id} failed while compacting: ${redact(failure.message)}`);
    const summary = events.filter((event) => event.type === "text").map((event) => event.text).join("").trim();
    if (!summary) throw new Error(`provider ${provider.id} returned an empty compaction summary`);
    const usage = events.findLast((event) => event.type === "usage")?.usage;
    const item = encodeCompaction({ summary, model: model.slug });
    const created = Math.floor(Date.now() / 1000);
    const id = `resp_${item.id.slice(4)}`;
    const snapshot = (status, output) => ({
      id,
      object: "response",
      created_at: created,
      status,
      model: echoModel,
      output,
      usage: status === "completed" ? { input_tokens: usage?.inputTokens || 0, output_tokens: usage?.outputTokens || 0, total_tokens: (usage?.inputTokens || 0) + (usage?.outputTokens || 0) } : null,
    });
    if (clientStream) {
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
      let seq = 0;
      const emit = (type, payload) => res.write(sseFrame(type, { type, sequence_number: seq++, ...payload }));
      emit("response.created", { response: snapshot("in_progress", []) });
      emit("response.output_item.added", { output_index: 0, item });
      emit("response.output_item.done", { output_index: 0, item });
      emit("response.completed", { response: snapshot("completed", [item]) });
      res.end();
    } else {
      sendJson(res, 200, snapshot("completed", [item]));
    }
    return { usage, stopReason: "compaction" };
  };
}

// ------------------------------------------------------------- native relay (Codex's own models)

async function relayNative({ req, res, raw, subpath, inbound, body, ir, decision, decisionRecord, registry, policy, failoverEnabled, started }) {
  const chatgpt = Boolean(req.headers["chatgpt-account-id"]);
  const base = chatgpt
    ? process.env.SMR_NATIVE_CHATGPT_BASE || "https://chatgpt.com/backend-api/codex"
    : process.env.SMR_NATIVE_OPENAI_BASE || "https://api.openai.com/v1";
  const target = `${base.replace(/\/+$/, "")}${subpath}`;
  const headers = {};
  for (const [name, value] of Object.entries(req.headers)) if (!HOP_BY_HOP.test(name)) headers[name] = value;
  const abort = new AbortController();
  res.on("close", () => {
    if (!res.writableFinished) abort.abort();
  });
  let response;
  try {
    response = await fetch(target, {
      method: req.method,
      headers,
      body: ["GET", "HEAD"].includes(req.method) ? undefined : raw,
      redirect: "manual",
      signal: abort.signal,
    });
  } catch (error) {
    if (abort.signal.aborted) return;
    sendJson(res, 502, { error: { message: `native backend unreachable (${safeErrorMessage(error.cause?.code || error)})`, type: "smr_native_unreachable" } });
    return decision && recordOutcome({ decision, decisionRecord, servedBy: null, attempts: [{ model: "native", status: "transport" }], status: 502, started });
  }
  if (decision && !response.ok && [400, 402, 403, 429].includes(response.status)) {
    const text = await boundedText(response);
    const verdict = classifyFailure({ status: response.status, bodyText: text, retryAfter: response.headers.get("retry-after"), policy: policy.failover });
    if (verdict.failover && verdict.reason !== "transport" && decision.chain.length && failoverEnabled) {
      if (verdict.holdUntil) setCooldown(paths, "native", { until: verdict.holdUntil, reason: verdict.reason, source: verdict.holdSource, setAt: new Date().toISOString() });
      session.failovers += 1;
      log.info("native failover", { taskId: decision.taskId, reason: verdict.reason, to: decision.chain[0].slug });
      return runChain({
        inbound,
        req,
        res,
        body,
        ir,
        decision,
        decisionRecord,
        chain: decision.chain,
        registry,
        policy,
        failoverEnabled,
        started,
        attempts: [{ model: `native:${body.model}`, status: response.status, reason: verdict.reason }],
        echoModel: body.model,
      });
    }
    const out = {};
    for (const [name, value] of response.headers) if (!/^(content-length|content-encoding|transfer-encoding|connection)$/i.test(name)) out[name] = value;
    res.writeHead(response.status, out);
    res.end(text);
    return recordOutcome({ decision, decisionRecord, servedBy: null, attempts: [{ model: "native", status: response.status, reason: verdict.reason }], status: response.status, started });
  }
  const out = {};
  for (const [name, value] of response.headers) if (!/^(content-length|content-encoding|transfer-encoding|connection)$/i.test(name)) out[name] = value;
  res.writeHead(response.status, out);
  if (!response.body) {
    res.end();
  } else {
    await new Promise((resolve) => {
      Readable.fromWeb(response.body).on("error", () => res.destroy()).on("end", resolve).on("close", resolve).pipe(res);
    });
  }
  if (decision) recordOutcome({ decision, decisionRecord, servedBy: "native", attempts: [{ model: `native:${body?.model}`, status: response.status, reason: "served" }], status: response.status, started, stream: ir?.stream });
}

// ------------------------------------------------------------- inference entry

const TO_IR = { responses: responsesToIR, messages: messagesToIR, chat: chatToIR };

async function inference({ inbound, req, res, subpath }) {
  const started = Date.now();
  session.requests += 1;
  const raw = await readRaw(req);
  let body;
  try {
    body = JSON.parse(decodeBody(raw, req.headers["content-encoding"]).toString("utf8"));
  } catch (error) {
    return sendJson(res, error.status || 400, errorBody(inbound, { status: error.status || 400, code: "smr_bad_request", message: error.status ? safeErrorMessage(error) : "request body is not valid JSON" }));
  }
  const ir = TO_IR[inbound](body);
  if (subpath.endsWith("/compact")) ir.hints.compaction = true;
  // A governed harness run (smr task run) tags its requests so the run's
  // report can sum exactly its own decisions, tokens and cost.
  const runHeader = String(req.headers["x-smr-run"] || "");
  if (/^[A-Za-z0-9_-]{1,64}$/.test(runHeader)) ir.runId = runHeader;
  const { registry, policy, state, failoverEnabled } = loadState();
  const verification = req.headers["x-smr-verification"] === "1";
  let decision;
  try {
    decision = governedDecision({
      ir,
      harness: verification ? "smr-test-model" : harnessFor(inbound, req),
      requestedModel: body.model,
      registry,
      policy,
      state,
      failoverEnabled,
      allowNative: inbound === "responses" && !verification,
      verification,
    });
  } catch (error) {
    return sendJson(res, 400, errorBody(inbound, { status: 400, code: "smr_bad_request", message: safeErrorMessage(error) }));
  }
  let decisionRecord;
  try {
    decisionRecord = appendAudit(paths, "route.decision", decisionAuditBody(decision));
  } catch (error) {
    log.error("audit unavailable; refusing request", { reason: error.message });
    return sendJson(res, 503, errorBody(inbound, { status: 503, code: "smr_audit_unavailable", message: "FAIL_CLOSED: the router could not write its audit record, so it will not route this request" }));
  }
  if (decision.verdict === "DENY") {
    session.denied += 1;
    sendJson(res, 403, errorBody(inbound, { status: 403, code: "smr_governance_denied", message: `Solomon Model Router: ${decision.stages.recommendation.reason}` }));
    return recordOutcome({ decision, decisionRecord, servedBy: null, attempts: [], status: 403, started, stream: ir.stream });
  }
  if (decision.verdict === "NATIVE") {
    return relayNative({ req, res, raw, subpath, inbound, body, ir, decision, decisionRecord, registry, policy, failoverEnabled, started });
  }
  if (inbound === "responses" && ir.hints.compaction) {
    const clientStream = subpath.endsWith("/compact") ? false : ir.stream;
    ir.stream = false;
    return runChain({ inbound, req, res, body, ir, decision, decisionRecord, chain: decision.chain, registry, policy, failoverEnabled, started, echoModel: body.model, deliver: compactionDeliver({ clientStream, echoModel: body.model }) });
  }
  return runChain({ inbound, req, res, body, ir, decision, decisionRecord, chain: decision.chain, registry, policy, failoverEnabled, started, echoModel: body.model });
}

// ------------------------------------------------------------- catalog and status

function usableModels() {
  const { registry, state } = loadState();
  const usable = [];
  for (const model of registry.models.values()) {
    const provider = registry.providers.get(model.provider);
    const approval = approvalStatus({ approvals: state.approvals, provider, vaultEntries: state.vaultEntries, auditHashes: state.auditHashes });
    if (approval.approved && model.verified) usable.push(model);
  }
  return usable;
}

function modelsResponse(req) {
  const models = usableModels();
  const anthropicStyle = Boolean(req.headers["anthropic-version"]) || String(req.headers["user-agent"] || "").toLowerCase().includes("claude");
  const created = new Date(startedAt).toISOString();
  if (anthropicStyle) {
    const data = [
      { type: "model", id: `${CLAUDE_PREFIX}auto`, display_name: "Auto — Solomon picks per task", created_at: created },
      ...models.map((model) => ({ type: "model", id: claudeId(model), display_name: `${model.displayName} (Solomon router)`, created_at: created })),
    ];
    return { data, has_more: false, first_id: data[0]?.id ?? null, last_id: data.at(-1)?.id ?? null };
  }
  return {
    object: "list",
    data: [
      { id: `${CODEX_PREFIX}auto`, object: "model", created: Math.floor(startedAt / 1000), owned_by: "solomon-model-router" },
      ...models.map((model) => ({ id: codexSlug(model), object: "model", created: Math.floor(startedAt / 1000), owned_by: model.provider })),
    ],
  };
}

function statusResponse() {
  const { registry, state, failoverEnabled } = loadState();
  const providers = [];
  for (const provider of registry.providers.values()) {
    const approval = approvalStatus({ approvals: state.approvals, provider, vaultEntries: state.vaultEntries, auditHashes: state.auditHashes });
    const entry = state.vaultEntries[provider.id];
    if (!state.approvals.providers?.[provider.id] && !entry) continue;
    providers.push({
      id: provider.id,
      approved: approval.approved,
      problems: approval.reasons,
      credential: provider.auth.type === "none" ? "not-needed" : entry ? `present (fingerprint ${entry.fingerprint})` : "absent",
      cooldownUntil: state.cooldowns[provider.id]?.until || null,
      models: provider.models.filter((model) => model.verified).map((model) => model.slug),
    });
  }
  return {
    service: "solomon-model-router",
    version: VERSION,
    port,
    pid: process.pid,
    uptimeSeconds: Math.round((Date.now() - startedAt) / 1000),
    failoverEnabled,
    nativeHold: state.cooldowns.native?.until || null,
    providers,
    usableModels: usableModels().map((model) => model.slug),
    session,
  };
}

// Read-only model discovery through the provider's own forwarder (so the
// supervisor's approval check applies). Lists ids; never edits the registry.
async function discover(res, providerId) {
  const { registry } = loadState();
  const provider = registry.providers.get(providerId);
  if (!provider) return sendJson(res, 404, { error: { message: `unknown provider ${providerId}` } });
  let response;
  try {
    response = await forwarderFetch(provider.id, provider.discovery || "/models", { method: "GET", headers: { accept: "application/json" } });
  } catch (error) {
    return sendJson(res, 502, { error: { message: safeErrorMessage(error) } });
  }
  const text = await boundedText(response);
  if (!response.ok) return sendJson(res, response.status, { error: { message: providerMessage(text) } });
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return sendJson(res, 502, { error: { message: "provider returned a non-JSON model list" } });
  }
  const list = (Array.isArray(parsed?.data) ? parsed.data : Array.isArray(parsed?.models) ? parsed.models : [])
    .map((entry) => ({
      id: String(entry.id || entry.name || "").replace(/^models\//, ""),
      displayName: entry.display_name || entry.displayName || entry.name || undefined,
      contextWindow: Number(entry.context_length || entry.context_window || entry.max_context_length || entry.inputTokenLimit) || undefined,
    }))
    .filter((entry) => entry.id);
  audit("provider.discovery", { provider: provider.id, count: list.length });
  return sendJson(res, 200, { provider: provider.id, models: list });
}

// ------------------------------------------------------------- server

async function handle(req, res) {
  const url = new URL(req.url, "http://127.0.0.1");
  if (url.pathname === "/health") return sendJson(res, 200, { ok: true, service: "solomon-model-router" });
  if (!["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress)) return sendJson(res, 403, { error: { message: "loopback only" } });
  const match = /^\/smr\/([^/]+)(\/.*)?$/.exec(url.pathname);
  if (!match || !sameCapability(match[1])) {
    return sendJson(res, 401, { error: { message: "unknown caller", type: "unauthorized" } });
  }
  // Browser pages must never drive the router (drive-by requests from a site).
  if (req.headers.origin || req.headers["sec-fetch-site"]) return sendJson(res, 403, { error: { message: "browser requests are refused", type: "forbidden" } });
  const subpath = match[2] || "/";
  const v1 = subpath.startsWith("/v1/") ? subpath.slice(3) : undefined;

  if (req.method === "GET" && subpath === "/status") return sendJson(res, 200, statusResponse());
  if (req.method === "GET" && subpath.startsWith("/admin/discover/")) return discover(res, decodeURIComponent(subpath.slice("/admin/discover/".length)));
  if (req.method === "GET" && v1 === "/models" && !req.headers["chatgpt-account-id"]) return sendJson(res, 200, modelsResponse(req));
  if (req.method === "GET" && v1?.startsWith("/models/") && !isCodexNative(req)) {
    const id = decodeURIComponent(v1.slice("/models/".length));
    const listed = modelsResponse(req).data.find((model) => model.id === id);
    return listed ? sendJson(res, 200, listed) : sendJson(res, 404, { error: { message: `model ${id} is not offered by this router`, type: "not_found" } });
  }
  if (req.method === "POST") {
    const type = String(req.headers["content-type"] || "");
    if (!type.includes("json")) return sendJson(res, 415, { error: { message: "JSON required" } });
    if (v1 === "/responses" || v1 === "/responses/compact") return inference({ inbound: "responses", req, res, subpath: v1 });
    if (v1 === "/messages") return inference({ inbound: "messages", req, res, subpath: v1 });
    if (v1 === "/chat/completions") return inference({ inbound: "chat", req, res, subpath: v1 });
    if (v1 === "/messages/count_tokens") {
      const raw = await readRaw(req);
      const body = JSON.parse(decodeBody(raw, req.headers["content-encoding"]).toString("utf8"));
      return sendJson(res, 200, { input_tokens: estimateTokens(messagesToIR(body)) });
    }
  }
  // Anything else that is Codex talking to its own backend through the
  // overridden base URL is relayed there. Nothing else ever is: another
  // client's unknown path must not leave the machine.
  if (v1 && req.headers.authorization && isCodexNative(req)) {
    const raw = ["GET", "HEAD"].includes(req.method) ? undefined : await readRaw(req);
    return relayNative({ req, res, raw, subpath: v1, started: Date.now() });
  }
  return sendJson(res, 404, { error: { message: "not found" } });
}

function start() {
  const audit = verifyAudit(paths);
  if (!audit.ok) {
    process.send?.({ type: "fatal", message: `FAIL_CLOSED: audit chain broken at record ${audit.brokenAt} (${audit.error}); run \`smr audit verify\`` });
    process.exit(4);
  }
  const server = http.createServer((req, res) => {
    handle(req, res).catch((error) => {
      log.error("request failed", { reason: safeErrorMessage(error) });
      if (!res.headersSent) sendJson(res, error.status || 500, { error: { message: error.status ? safeErrorMessage(error) : "internal router error", type: "smr_error" } });
      else res.end();
    });
  });
  // Codex tries a Responses WebSocket first on its built-in provider. The
  // router speaks HTTP streaming only; answering the upgrade at once (instead
  // of leaving it to time out) sends Codex straight to its HTTP fallback.
  server.on("upgrade", (req, socket) => {
    const body = JSON.stringify({ error: { message: "WebSocket transport is not offered; use HTTP streaming", type: "smr_websocket_unsupported" } });
    socket.end(`HTTP/1.1 426 Upgrade Required\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n\r\n${body}`);
  });
  server.requestTimeout = 0;
  server.headersTimeout = 60_000;
  server.keepAliveTimeout = 65_000;
  server.on("error", (error) => {
    process.send?.({ type: "fatal", message: `router could not listen on 127.0.0.1:${port} (${error.code})` });
    process.exit(5);
  });
  server.listen(port, "127.0.0.1", () => {
    log.info("router listening", { port: server.address().port });
    process.send?.({ type: "listening", port: server.address().port });
  });
}

process.on("message", (message) => {
  if (message?.type === "init" && !internalKey) {
    internalKey = message.internalKey;
    registerSecret(internalKey);
    start();
  } else if (message?.type === "forwarder") {
    const entry = pending.get(message.reqId);
    if (!entry) return;
    pending.delete(message.reqId);
    clearTimeout(entry.timer);
    if (message.error) entry.reject(Object.assign(new Error(message.error), { refused: true }));
    else entry.resolve(message.port);
  }
});
process.on("disconnect", () => process.exit(0));
