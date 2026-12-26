// Kingmaker-side governed K↔S channel (KINGMAKER role).
//
// Solomon's Capability Acquisition Engine (governed-ks-channel.ts) dials
// POST /ks/handshake/init on SOLOMON_KS_KINGMAKER_URL. This module is the matching
// listener: challenge-response pairing with a pre-shared join token that never
// crosses the wire, X25519 + AES-256-GCM sealed messages, and an allowlist that
// admits only sanitized capability/block reports.
//
// The channel stays off unless SOLOMON_KS_CHANNEL_ENABLED=1 or
// KINGMAKER_KS_CHANNEL_ENABLED=1 AND a join token is set. Existing deployments
// that leave those unset are unchanged.

import {
  createCipheriv, createDecipheriv, createHash, createHmac, createPublicKey,
  diffieHellman, generateKeyPairSync, randomBytes, timingSafeEqual,
} from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import { dirname, join } from 'node:path';
import { isPersonalGovernance, resolveGovernanceMode } from './governance-mode.mjs';

export const HANDSHAKE_INIT_PATH = '/ks/handshake/init';
export const HANDSHAKE_COMPLETE_PATH = '/ks/handshake/complete';
export const MESSAGE_PATH = '/ks/message';
export const KS_PATHS = Object.freeze([HANDSHAKE_INIT_PATH, HANDSHAKE_COMPLETE_PATH, MESSAGE_PATH]);

export const HANDSHAKE_TTL_MS = 30_000;
export const HANDSHAKE_RATE_MAX = 20;
export const HANDSHAKE_RATE_WINDOW_MS = 60_000;
const DEFAULT_MAX_HANDSHAKE_BODY_BYTES = 8 * 1024;
const DEFAULT_MAX_MESSAGE_BODY_BYTES = 256 * 1024;
const MAX_SELF_URL_LEN = 256;
const INIT_LABEL = 'KS-HANDSHAKE-INIT';
const COMPLETE_LABEL = 'KS-HANDSHAKE-COMPLETE';

const SKILL_ALLOWED_FIELDS = new Set(['kind', 'skillId', 'verdict', 'categories', 'sanitized']);
const FEDERATION_ALLOWED_FIELDS = new Set(['kind', 'installationId', 'skills', 'blockedCount', 'sanitized']);
const FEDERATED_SKILL_ALLOWED_FIELDS = new Set(['id', 'name', 'category', 'graduated']);

export class UnsanitizedAlertError extends Error {}
export class BodyTooLargeError extends Error {}
export class InvalidJsonError extends Error {}
export class PeerIdentityChangedError extends Error {}

export function ksChannelEnabled(env = process.env) {
  if (isPersonalGovernance(resolveGovernanceMode({ env }))) return false;
  return env.KINGMAKER_KS_CHANNEL_ENABLED === '1' || env.SOLOMON_KS_CHANNEL_ENABLED === '1';
}

export function ksJoinToken(env = process.env) {
  return String(env.KINGMAKER_KS_JOIN_TOKEN || env.SOLOMON_KS_JOIN_TOKEN || '').trim();
}

export function ksDedicatedPort(env = process.env) {
  const raw = String(env.KINGMAKER_KS_PORT || env.SOLOMON_KS_PORT || '').trim();
  if (!raw) return null;
  const n = Number(raw);
  return Number.isInteger(n) && n >= 0 && n <= 65535 ? n : null;
}

export function ksEnginePort(env = process.env, fallback = null) {
  for (const key of ['KINGMAKER_KS_ENGINE_PORT', 'SOL_GHOST_PORT', 'SOLOMON_PORT', 'PORT']) {
    const n = Number(env[key]);
    if (Number.isInteger(n) && n > 0 && n <= 65535) return n;
  }
  return fallback;
}

/** How this Kingmaker process should host the listener. Pure. */
export function ksListenPlan(env = process.env, { enginePort = null } = {}) {
  if (!ksChannelEnabled(env)) return { mode: 'off', reason: 'channel disabled' };
  const joinToken = ksJoinToken(env);
  if (!joinToken) return { mode: 'off', reason: 'join token unset' };
  const dedicated = ksDedicatedPort(env);
  const engine = ksEnginePort(env, enginePort);
  if (dedicated !== null && dedicated !== engine) {
    return { mode: 'dedicated', port: dedicated, joinToken, enginePort: engine };
  }
  return { mode: 'attach', port: engine, joinToken, enginePort: engine };
}

export function isKsPath(url) {
  const path = String(url || '').split('?')[0];
  return KS_PATHS.includes(path);
}

export function assertSanitizedAlert(item) {
  if (typeof item !== 'object' || item === null) throw new UnsanitizedAlertError('alert must be an object');
  if (item.sanitized !== true) throw new UnsanitizedAlertError('alert is missing sanitized:true — refusing to ship an unmarked item to Kingmaker');
  if (item.kind === 'skill') {
    for (const k of Object.keys(item)) {
      if (!SKILL_ALLOWED_FIELDS.has(k)) throw new UnsanitizedAlertError(`unsanitized field "${k}" on a skill alert — Solomon → Kingmaker carries abilities/blocks only`);
    }
    if (typeof item.skillId !== 'string' || (item.verdict !== 'ALLOWED' && item.verdict !== 'BLOCKED') || !Array.isArray(item.categories)) {
      throw new UnsanitizedAlertError('skill alert is missing a required sanitized field (skillId/verdict/categories)');
    }
    return;
  }
  if (item.kind === 'federation') {
    for (const k of Object.keys(item)) {
      if (!FEDERATION_ALLOWED_FIELDS.has(k)) throw new UnsanitizedAlertError(`unsanitized field "${k}" on a federation alert — Solomon → Kingmaker carries abilities/blocks only`);
    }
    if (typeof item.installationId !== 'string' || !Array.isArray(item.skills) || typeof item.blockedCount !== 'number') {
      throw new UnsanitizedAlertError('federation alert is missing a required sanitized field (installationId/skills/blockedCount)');
    }
    for (const s of item.skills) {
      if (typeof s !== 'object' || s === null) throw new UnsanitizedAlertError('a federated skill entry must be an object');
      for (const k of Object.keys(s)) {
        if (!FEDERATED_SKILL_ALLOWED_FIELDS.has(k)) throw new UnsanitizedAlertError(`unsanitized field "${k}" on a federated skill entry`);
      }
    }
    return;
  }
  throw new UnsanitizedAlertError(`unknown alert kind "${String(item.kind)}" — only "skill" and "federation" are sanitized Solomon → Kingmaker classes`);
}

export function generateNodeIdentity() {
  const { publicKey, privateKey } = generateKeyPairSync('x25519');
  return { idHex: publicKey.export({ type: 'spki', format: 'der' }).toString('hex'), publicKey, privateKey };
}

function publicKeyFromId(idHex) {
  return createPublicKey({ key: Buffer.from(idHex, 'hex'), format: 'der', type: 'spki' });
}

function channelKey(myPriv, peerIdHex, myIdHex) {
  const shared = diffieHellman({ privateKey: myPriv, publicKey: publicKeyFromId(peerIdHex) });
  const bind = [myIdHex, peerIdHex].sort().join(':');
  return createHash('sha256').update(shared).update(bind).digest();
}

export class SecureChannel {
  constructor(identity, trusted) {
    this.identity = identity;
    this.trusted = trusted;
    this.seen = new Set();
  }
  seal(peerIdHex, obj) {
    const key = channelKey(this.identity.privateKey, peerIdHex, this.identity.idHex);
    const nonce = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, nonce);
    const ct = Buffer.concat([cipher.update(JSON.stringify(obj), 'utf8'), cipher.final()]);
    return { fromHex: this.identity.idHex, nonceHex: nonce.toString('hex'), cipherHex: ct.toString('hex'), tagHex: cipher.getAuthTag().toString('hex') };
  }
  open(msg) {
    if (!this.trusted.has(msg.fromHex)) throw new Error('mesh secure link: sender is not a trusted peer');
    if (this.seen.has(msg.nonceHex)) throw new Error('mesh secure link: replayed message rejected');
    const key = channelKey(this.identity.privateKey, msg.fromHex, this.identity.idHex);
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(msg.nonceHex, 'hex'));
    decipher.setAuthTag(Buffer.from(msg.tagHex, 'hex'));
    const pt = Buffer.concat([decipher.update(Buffer.from(msg.cipherHex, 'hex')), decipher.final()]).toString('utf8');
    this.seen.add(msg.nonceHex);
    return JSON.parse(pt);
  }
}

export function isValidX25519IdHex(idHex) {
  if (typeof idHex !== 'string' || idHex.length === 0 || idHex.length > 512) return false;
  if (!/^[0-9a-f]+$/i.test(idHex) || idHex.length % 2 !== 0) return false;
  try {
    const key = createPublicKey({ key: Buffer.from(idHex, 'hex'), format: 'der', type: 'spki' });
    return key.asymmetricKeyType === 'x25519';
  } catch { return false; }
}

export function isHexNonce(v, byteLen = 16) {
  return typeof v === 'string' && v.length === byteLen * 2 && /^[0-9a-f]+$/i.test(v);
}

export function hmacProofHex(joinToken, role, parts) {
  return createHmac('sha256', joinToken).update(role).update('|').update(parts.join('|')).digest('hex');
}

export function proofMatches(expectedHex, gotHex) {
  if (typeof gotHex !== 'string' || !/^[0-9a-f]+$/i.test(gotHex)) return false;
  const a = Buffer.from(expectedHex, 'hex');
  const b = Buffer.from(gotHex, 'hex');
  return a.length > 0 && a.length === b.length && timingSafeEqual(a, b);
}

export function createMemoryPeerPinStore(initial = null) {
  let pinned = initial;
  return { get: () => pinned, set: (idHex) => { pinned = idHex; }, repair: () => { pinned = null; } };
}

export function createFilePeerPinStore(path) {
  const load = () => {
    try {
      const raw = JSON.parse(readFileSync(path, 'utf8'));
      return typeof raw.pinnedIdHex === 'string' ? raw.pinnedIdHex : null;
    } catch { return null; }
  };
  const save = (idHex) => {
    mkdirSync(dirname(path), { recursive: true });
    const tmp = `${path}.tmp-${process.pid}-${Date.now()}`;
    writeFileSync(tmp, JSON.stringify({ pinnedIdHex: idHex, at: new Date().toISOString() }));
    renameSync(tmp, path);
  };
  return { get: load, set: (idHex) => save(idHex), repair: () => save(null) };
}

export function enforcePin(store, candidateIdHex, onLog, who) {
  const pinned = store.get();
  if (pinned && pinned !== candidateIdHex) {
    onLog(`${who}: SECURITY — peer presented ${candidateIdHex.slice(0, 12)}… but the pinned fingerprint is ${pinned.slice(0, 12)}… — rejecting until an audited re-pair`);
    throw new PeerIdentityChangedError(`${who}: peer identity changed since pairing; call store.repair() (an audited re-pair) before accepting a new fingerprint`);
  }
  if (!pinned) {
    store.set(candidateIdHex);
    onLog(`${who}: pinned peer fingerprint ${candidateIdHex.slice(0, 12)}… (first successful pairing)`);
  }
}

class SlidingWindowLimiter {
  constructor(max, windowMs) {
    this.max = max;
    this.windowMs = windowMs;
    this.hits = new Map();
  }
  allow(key, nowMs = Date.now()) {
    const arr = (this.hits.get(key) ?? []).filter((t) => nowMs - t < this.windowMs);
    if (arr.length >= this.max) { this.hits.set(key, arr); return false; }
    arr.push(nowMs);
    this.hits.set(key, arr);
    return true;
  }
}

function isPlausibleUrl(v) {
  return typeof v === 'string' && v.length > 0 && v.length <= MAX_SELF_URL_LEN && (v.startsWith('http://') || v.startsWith('https://'));
}

export function readJsonBounded(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const ct = String(req.headers['content-type'] ?? '');
    if (ct && !ct.toLowerCase().includes('application/json')) {
      reject(new InvalidJsonError('content-type must be application/json'));
      return;
    }
    let total = 0;
    const chunks = [];
    let settled = false;
    const finish = (err, val) => {
      if (settled) return;
      settled = true;
      if (err) reject(err); else resolve(val);
    };
    req.on('data', (c) => {
      total += c.length;
      if (total > maxBytes) { finish(new BodyTooLargeError(`request body exceeds the ${maxBytes} byte ceiling`)); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      if (settled) return;
      const raw = Buffer.concat(chunks).toString('utf8');
      if (raw.length === 0) { finish(undefined, {}); return; }
      try { finish(undefined, JSON.parse(raw)); } catch { finish(new InvalidJsonError('malformed JSON body')); }
    });
    req.on('error', (e) => finish(e));
    req.on('aborted', () => finish(new Error('request aborted by client')));
  });
}

export function sendJson(res, code, body) {
  if (res.writableEnded || res.destroyed) return;
  const s = JSON.stringify(body);
  res.writeHead(code, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(s) });
  res.end(s);
}

export function statusForError(e) {
  if (e instanceof BodyTooLargeError) return 413;
  if (e instanceof InvalidJsonError) return 400;
  return 400;
}

export async function postJson(url, body, timeoutMs = 30_000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(url, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body), signal: controller.signal,
    });
    const text = await resp.text();
    if (!resp.ok) throw new Error(`mesh peer responded ${resp.status}: ${text.slice(0, 200)}`);
    return text ? JSON.parse(text) : {};
  } finally { clearTimeout(timer); }
}

function redactLog(message) {
  return String(message).replace(/[0-9a-f]{32,}/gi, (hex) => `${hex.slice(0, 12)}…`);
}

/**
 * One K↔S node. KINGMAKER listens (dedicated HTTP server, or attached to an
 * existing server). SOLOMON is the matching client used by tests and by
 * Solomon's own governed-ks-channel.ts.
 */
export async function startKsLanNode(opts) {
  if (!opts?.joinToken) throw new Error('governed-ks-channel: a joinToken is required (pre-shared secret)');
  const role = opts.role;
  if (role !== 'SOLOMON' && role !== 'KINGMAKER') throw new Error('governed-ks-channel: role must be SOLOMON or KINGMAKER');
  const identity = opts.identity ?? generateNodeIdentity();
  const trusted = new Set();
  const channel = new SecureChannel(identity, trusted);
  const log = (m) => { try { (opts.onLog ?? (() => {}))(redactLog(m)); } catch { /* never break the channel for a log line */ } };
  const pinStore = opts.pinStore ?? createMemoryPeerPinStore();
  const maxHandshakeBodyBytes = opts.maxHandshakeBodyBytes ?? DEFAULT_MAX_HANDSHAKE_BODY_BYTES;
  const maxMessageBodyBytes = opts.maxMessageBodyBytes ?? DEFAULT_MAX_MESSAGE_BODY_BYTES;
  const handshakeRate = new SlidingWindowLimiter(HANDSHAKE_RATE_MAX, HANDSHAKE_RATE_WINDOW_MS);
  const pending = new Map();
  let controlHandler = null;
  let alertHandler = null;
  let pairedPeerUrl = null;
  let pairedPeerIdHex = null;
  const receivedAlerts = [];

  const handle = async (req, res) => {
    try {
      const path = String(req.url || '').split('?')[0];
      if (req.method === 'POST' && path === HANDSHAKE_INIT_PATH) {
        if (!handshakeRate.allow(req.socket.remoteAddress ?? 'unknown')) { sendJson(res, 429, { error: 'too many handshake attempts — slow down' }); return; }
        const body = await readJsonBounded(req, maxHandshakeBodyBytes);
        if (!isValidX25519IdHex(body?.fromHex)) { sendJson(res, 400, { error: 'missing/invalid peer public key' }); return; }
        if (!isHexNonce(body?.nonceHex)) { sendJson(res, 400, { error: 'missing/invalid nonce' }); return; }
        if (!isPlausibleUrl(body?.selfUrl)) { sendJson(res, 400, { error: 'missing/invalid selfUrl — the initiator must advertise its own reachable URL so this node can pair back' }); return; }
        const selfNonceHex = randomBytes(16).toString('hex');
        pending.set(body.fromHex, { peerFromHex: body.fromHex, peerNonceHex: body.nonceHex, peerUrl: body.selfUrl, selfNonceHex, expiresAtMs: Date.now() + HANDSHAKE_TTL_MS });
        const proofHex = hmacProofHex(opts.joinToken, INIT_LABEL, [body.fromHex, body.nonceHex, identity.idHex, selfNonceHex]);
        log(`ks(${role}): handshake/init from ${body.fromHex.slice(0, 12)}…`);
        sendJson(res, 200, { idHex: identity.idHex, nonceHex: selfNonceHex, proofHex });
        return;
      }
      if (req.method === 'POST' && path === HANDSHAKE_COMPLETE_PATH) {
        if (!handshakeRate.allow(req.socket.remoteAddress ?? 'unknown')) { sendJson(res, 429, { error: 'too many handshake attempts — slow down' }); return; }
        const body = await readJsonBounded(req, maxHandshakeBodyBytes);
        if (!isValidX25519IdHex(body?.fromHex)) { sendJson(res, 400, { error: 'missing/invalid peer public key' }); return; }
        const challenge = pending.get(body.fromHex);
        pending.delete(body.fromHex);
        if (!challenge || challenge.expiresAtMs < Date.now()) { sendJson(res, 403, { error: 'no pending/expired challenge — restart pairing' }); return; }
        const expectedProof = hmacProofHex(opts.joinToken, COMPLETE_LABEL, [identity.idHex, challenge.selfNonceHex, body.fromHex, challenge.peerNonceHex]);
        if (!proofMatches(expectedProof, body?.proofHex)) { sendJson(res, 403, { error: 'join proof rejected' }); return; }
        try { enforcePin(pinStore, body.fromHex, log, `ks(${role})`); } catch (e) { sendJson(res, 409, { error: e.message }); return; }
        trusted.add(body.fromHex);
        pairedPeerUrl = challenge.peerUrl;
        pairedPeerIdHex = body.fromHex;
        log(`ks(${role}): peer ${body.fromHex.slice(0, 12)}… proved possession of the join secret — trusted and paired`);
        sendJson(res, 200, { ok: true });
        return;
      }
      if (req.method === 'POST' && path === MESSAGE_PATH) {
        const raw = await readJsonBounded(req, maxMessageBodyBytes);
        if (typeof raw?.fromHex !== 'string' || typeof raw?.nonceHex !== 'string' || typeof raw?.cipherHex !== 'string' || typeof raw?.tagHex !== 'string') {
          sendJson(res, 400, { error: 'malformed sealed envelope' }); return;
        }
        const envelope = channel.open(raw);
        if (envelope.type === 'CONTROL') {
          if (role !== 'SOLOMON') { sendJson(res, 400, { error: 'control messages are only accepted by the SOLOMON role' }); return; }
          if (!controlHandler) { sendJson(res, 503, { error: 'no control handler registered' }); return; }
          const authenticatedMsg = { ...envelope.msg, fromIdHex: raw.fromHex };
          const verdict = await controlHandler(authenticatedMsg);
          sendJson(res, 200, channel.seal(raw.fromHex, { verdict }));
          return;
        }
        if (envelope.type === 'ALERTS') {
          if (role !== 'KINGMAKER') { sendJson(res, 400, { error: 'sanitized alerts are only accepted by the KINGMAKER role' }); return; }
          envelope.items.forEach(assertSanitizedAlert);
          receivedAlerts.push(...envelope.items);
          if (alertHandler) await alertHandler(envelope.items);
          sendJson(res, 200, channel.seal(raw.fromHex, { delivered: envelope.items.length }));
          return;
        }
        sendJson(res, 400, { error: 'unknown message envelope type' });
        return;
      }
      sendJson(res, 404, { error: 'not found' });
    } catch (e) {
      sendJson(res, statusForError(e), { error: e.message });
    }
  };

  let server = null;
  let port = opts.port ?? 0;
  let url = opts.url ?? null;
  const bindHost = opts.bindHost ?? '127.0.0.1';

  if (!opts.attach) {
    server = http.createServer((req, res) => { void handle(req, res); });
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(opts.port ?? 0, bindHost, () => { server.off('error', reject); resolve(); });
    });
    const addr = server.address();
    port = typeof addr === 'object' && addr ? addr.port : Number(opts.port);
    const dialHost = bindHost === '0.0.0.0' || bindHost === '::' ? '127.0.0.1' : bindHost;
    url = `http://${dialHost}:${port}`;
    log(`ks(${role}): listening on ${bindHost}:${port} · id ${identity.idHex.slice(0, 12)}…`);
  } else {
    url = opts.url ?? `http://127.0.0.1:${port || 0}`;
    log(`ks(${role}): attached · id ${identity.idHex.slice(0, 12)}…`);
  }

  const pairWith = async (peerUrl) => {
    const selfNonceHex = randomBytes(16).toString('hex');
    const init = await postJson(`${peerUrl}${HANDSHAKE_INIT_PATH}`, { fromHex: identity.idHex, nonceHex: selfNonceHex, selfUrl: url });
    const peerIdHex = init?.idHex;
    if (!isValidX25519IdHex(peerIdHex)) throw new Error('governed-ks-channel: peer did not return a valid public key');
    if (!isHexNonce(init?.nonceHex)) throw new Error('governed-ks-channel: peer did not return a valid nonce');
    const expectedPeerProof = hmacProofHex(opts.joinToken, INIT_LABEL, [identity.idHex, selfNonceHex, peerIdHex, init.nonceHex]);
    if (!proofMatches(expectedPeerProof, init.proofHex)) throw new Error('governed-ks-channel: peer proof rejected — wrong join token or tampered handshake');
    const selfProof = hmacProofHex(opts.joinToken, COMPLETE_LABEL, [peerIdHex, init.nonceHex, identity.idHex, selfNonceHex]);
    await postJson(`${peerUrl}${HANDSHAKE_COMPLETE_PATH}`, { fromHex: identity.idHex, proofHex: selfProof });
    enforcePin(pinStore, peerIdHex, log, `ks(${role})`);
    trusted.add(peerIdHex);
    pairedPeerUrl = peerUrl;
    pairedPeerIdHex = peerIdHex;
    log(`ks(${role}): paired with ${peerIdHex.slice(0, 12)}… at ${peerUrl}`);
    return { peerIdHex };
  };

  const requirePaired = () => {
    if (!pairedPeerUrl || !pairedPeerIdHex) throw new Error('governed-ks-channel: call pairWith(peerUrl) before sending');
    return { peerUrl: pairedPeerUrl, peerIdHex: pairedPeerIdHex };
  };

  return {
    url, port, idHex: identity.idHex, role,
    get paired() { return Boolean(pairedPeerUrl && pairedPeerIdHex); },
    receivedAlerts: () => receivedAlerts.slice(),
    handle,
    pairWith,
    async sendSanitizedAlerts(items) {
      if (role !== 'SOLOMON') throw new Error('governed-ks-channel: only the SOLOMON role sends sanitized alerts');
      items.forEach(assertSanitizedAlert);
      const { peerUrl, peerIdHex } = requirePaired();
      const sealed = channel.seal(peerIdHex, { type: 'ALERTS', items });
      const sealedResult = await postJson(`${peerUrl}${MESSAGE_PATH}`, sealed);
      const opened = channel.open(sealedResult);
      return { delivered: opened.delivered };
    },
    async sendControl(partial) {
      if (role !== 'KINGMAKER') throw new Error('governed-ks-channel: only the KINGMAKER role sends control messages');
      const { peerUrl, peerIdHex } = requirePaired();
      const msg = {
        messageId: partial.messageId ?? randomBytes(8).toString('hex'),
        at: partial.at ?? new Date().toISOString(),
        fromIdHex: identity.idHex, domain: partial.domain, command: partial.command,
      };
      const sealed = channel.seal(peerIdHex, { type: 'CONTROL', msg });
      const sealedResult = await postJson(`${peerUrl}${MESSAGE_PATH}`, sealed);
      return channel.open(sealedResult).verdict;
    },
    onControl(handler) { controlHandler = handler; },
    onSanitizedAlerts(handler) { alertHandler = handler; },
    repairPin: () => { pinStore.repair(); log(`ks(${role}): pinned peer fingerprint cleared (audited re-pair)`); },
    close: () => server ? new Promise((resolve) => server.close(() => resolve())) : Promise.resolve(),
  };
}

const ATTACH_FLAG = Symbol.for('kingmaker.ksChannel.attached');
const SERVER_FLAG = Symbol.for('kingmaker.ksChannel.server');
let attachedListen = null;
let originalListen = null;

/** Steal /ks/* on HTTP servers as they listen; other routes pass through to the engine. */
export function attachKsChannelToHttp(node) {
  if (attachedListen) return node;
  originalListen = net.Server.prototype.listen;
  function wrappedListen(...args) {
    if (this instanceof http.Server && !this[SERVER_FLAG]) {
      this[SERVER_FLAG] = true;
      const existing = this.listeners('request');
      this.removeAllListeners('request');
      this.on('request', (req, res) => {
        if (isKsPath(req.url)) { void node.handle(req, res); return; }
        for (const listener of existing) listener.call(this, req, res);
      });
    }
    return originalListen.apply(this, args);
  }
  wrappedListen[ATTACH_FLAG] = node;
  attachedListen = wrappedListen;
  net.Server.prototype.listen = wrappedListen;
  return node;
}

export function detachKsChannelFromHttp() {
  if (originalListen) net.Server.prototype.listen = originalListen;
  attachedListen = null;
  originalListen = null;
}

export function pinStoreForState(state) {
  if (!state) return createMemoryPeerPinStore();
  return createFilePeerPinStore(join(state, 'ks-peer-pin.json'));
}

/**
 * Start the KINGMAKER-role host from env. Dedicated port → own HTTP server.
 * Otherwise attach to HTTP servers created later in this process (the engine).
 * Returns null when the channel is gated off.
 */
export async function startKingmakerKsHost({ env = process.env, enginePort = null, state = null, onLog = () => {}, attach = true } = {}) {
  const plan = ksListenPlan(env, { enginePort });
  if (plan.mode === 'off') return null;
  const pinStore = pinStoreForState(state);
  if (plan.mode === 'dedicated') {
    return startKsLanNode({
      role: 'KINGMAKER', port: plan.port, bindHost: env.KINGMAKER_KS_BIND || '127.0.0.1',
      joinToken: plan.joinToken, pinStore, onLog,
    });
  }
  if (!attach) return null;
  const node = await startKsLanNode({
    role: 'KINGMAKER', attach: true, port: plan.port ?? 0,
    url: plan.port ? `http://127.0.0.1:${plan.port}` : undefined,
    joinToken: plan.joinToken, pinStore, onLog,
  });
  attachKsChannelToHttp(node);
  return node;
}

/** Env the engine child needs so its preload can attach /ks to the engine server. */
export function ksChannelBackendEnv(env, { port, state } = {}) {
  const plan = ksListenPlan(env, { enginePort: port });
  if (plan.mode === 'off') return env;
  const next = {
    ...env,
    KINGMAKER_KS_ENGINE_PORT: String(port ?? ''),
    ...(state ? { KINGMAKER_KS_STATE: state } : {}),
  };
  if (plan.mode === 'dedicated') {
    next.KINGMAKER_KS_PARENT_HOST = '1';
    return next;
  }
  return next;
}

export function ksChannelPreloadOption(preloadPath) {
  return `--import=${preloadPath}`;
}

export function withKsChannelImport(env, preloadPath) {
  const plan = ksListenPlan(env, { enginePort: ksEnginePort(env) });
  if (plan.mode === 'off') return env;
  const flag = ksChannelPreloadOption(preloadPath);
  const existing = String(env.NODE_OPTIONS || '').trim();
  if (existing.split(/\s+/).includes(flag)) return env;
  return { ...env, NODE_OPTIONS: existing ? `${existing} ${flag}` : flag };
}
