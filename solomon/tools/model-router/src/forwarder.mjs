// A credential forwarder: one process per approved provider, holding exactly
// one credential, which it received over IPC from the supervisor.
//
// It listens on an ephemeral loopback port, accepts only requests that carry
// the router's internal key, throws that key away, attaches its provider's
// credential, and sends the request to its provider's allow-listed host and
// nowhere else. It never follows a redirect (a 307 must not replay the key to
// another host), never logs a body, and exits when idle; the supervisor starts
// a fresh one on demand.

import http from "node:http";
import { Readable } from "node:stream";
import { timingSafeEqual } from "node:crypto";

import { TRANSPORT_MARKER } from "./failover.mjs";
import { registerSecret, safeErrorMessage } from "./redact.mjs";

const MAX_BODY = 64 * 1024 * 1024;
const RELAY_HEADERS = /^(content-type|retry-after|request-id|x-request-id|x-ratelimit-.*|anthropic-ratelimit-.*|openai-processing-ms)$/i;

let provider;
let credential;
let internalKey;
let idleTimer;
let inflight = 0;

function sameKey(candidate) {
  if (typeof candidate !== "string") return false;
  const a = Buffer.from(candidate);
  const b = Buffer.from(internalKey);
  return a.length === b.length && timingSafeEqual(a, b);
}

function armIdle() {
  clearTimeout(idleTimer);
  const idleMs = Number(process.env.SMR_FORWARDER_IDLE_MS || 15 * 60_000);
  idleTimer = setTimeout(() => {
    if (inflight === 0) process.exit(0);
    armIdle();
  }, idleMs);
  idleTimer.unref();
}

function reply(res, status, error) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify({ error }));
}

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw Object.assign(new Error("body too large"), { status: 413 });
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function handle(req, res) {
  armIdle();
  if (!["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress)) return reply(res, 403, { type: "forbidden" });
  if (!sameKey(req.headers["x-smr-internal"])) return reply(res, 401, { type: "unauthorized" });
  const path = String(req.url || "");
  if (!path.startsWith("/") || path.includes("..") || path.includes("//") || path.includes("://")) {
    return reply(res, 400, { type: "bad_path" });
  }
  const target = new URL(`${provider.baseUrl.replace(/\/+$/, "")}${path}`);
  if (!provider.allowedHosts.includes(target.hostname)) return reply(res, 403, { type: "egress_not_allowlisted" });

  const headers = { accept: req.headers.accept || "application/json", ...(provider.headers || {}) };
  if (req.method !== "GET") headers["content-type"] = "application/json";
  if (provider.protocol === "anthropic-messages" && req.headers["anthropic-beta"]) headers["anthropic-beta"] = req.headers["anthropic-beta"];
  if (credential) {
    if (provider.auth.inject === "x-api-key") headers["x-api-key"] = credential;
    else headers.authorization = `Bearer ${credential}`;
  }

  inflight += 1;
  const abort = new AbortController();
  res.on("close", () => abort.abort());
  try {
    const body = req.method === "GET" ? undefined : await readBody(req);
    let upstream;
    try {
      upstream = await fetch(target, { method: req.method, headers, body, redirect: "manual", signal: abort.signal });
    } catch (error) {
      // Nothing reached the caller yet: the router may safely try elsewhere.
      return reply(res, 599, { type: TRANSPORT_MARKER, message: safeErrorMessage(error.cause?.code || error.code || error.name) });
    }
    if (upstream.status >= 300 && upstream.status < 400) {
      return reply(res, 502, { type: "redirect_refused", message: `provider answered ${upstream.status}; redirects are never followed` });
    }
    const out = {};
    for (const [name, value] of upstream.headers) if (RELAY_HEADERS.test(name)) out[name] = value;
    res.writeHead(upstream.status, out);
    if (!upstream.body) return res.end();
    Readable.fromWeb(upstream.body).on("error", () => res.destroy()).pipe(res);
  } catch (error) {
    if (!res.headersSent) reply(res, error.status || 502, { type: "forwarder_error", message: safeErrorMessage(error) });
    else res.destroy();
  } finally {
    inflight -= 1;
  }
}

process.on("message", (message) => {
  if (message?.type === "init" && !provider) {
    provider = message.provider;
    credential = message.credential || undefined;
    internalKey = message.internalKey;
    registerSecret(credential);
    registerSecret(internalKey);
    const server = http.createServer((req, res) => {
      handle(req, res).catch(() => res.destroy());
    });
    server.listen(0, "127.0.0.1", () => {
      armIdle();
      process.send({ type: "ready", port: server.address().port });
    });
  } else if (message?.type === "shutdown") {
    process.exit(0);
  }
});

process.on("disconnect", () => process.exit(0));
