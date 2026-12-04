// ── Governed K↔S channel — the PRODUCTION contract between Solomon and Kingmaker (F1) ──────────────
//
// Before this module, capability-acquisition.ts said outright "Kingmaker does not exist yet" and the
// secure LAN transport (mesh-lan-transport.ts) was only ever driven from a script + a loopback test — no
// runtime wired it into either side of the loop. This module IS the wiring: a small, typed contract with
// exactly TWO message classes, and two adapters that implement the same contract so the capstone proof
// runs identically whether Solomon and Kingmaker share one 8GB box (Proof A) or sit on two separate
// devices across a real LAN (Proof B).
//
//   1. CONTROL  (Kingmaker → Solomon): an authenticated command. Governance here is the SAME advisory
//      doctrine as everywhere else in Solomon — warn → commit → advise-with-options — via veto-collapse's
//      one-veto rule. The ONLY hard refusal this channel ever issues is the ONE sanctioned veto: a command
//      that would gate Solomon's own ability to alert Kingmaker, or force a self-alteration of Solomon
//      under command. Every other control message proceeds, at worst with a logged warning and options.
//
//   2. SANITIZED ALERTS (Solomon → Kingmaker): the existing capability-acquisition-loop outbox
//      (KingmakerSkillReport / KingmakerFederationReport) — abilities/blocks ONLY, never a payload. This
//      module enforces that by an ALLOWLIST (assertSanitizedAlert), not a blocklist: an alert item may
//      carry ONLY the exact fields those two report shapes define; a raw request/transcript/evidence/
//      credential/model-state field — or ANY field this module does not already know about — is a hard
//      throw before the item leaves this process, never a silent pass-through.
//
// Kingmaker is a SEPARATE program (never imported here, never sharing an object graph with Solomon). The
// in-process adapter proves the contract on a single machine by giving "Solomon" and "Kingmaker" their
// OWN X25519 identities and SecureChannel, sealing/opening every message exactly as the LAN adapter does
// — the only difference is the transport underneath, matching secureLoopbackTransport's own doctrine in
// mesh-secure-link.ts. The LAN adapter reuses mesh-lan-transport.ts's hardened pairing primitives (the
// SAME challenge-response handshake, body-size ceilings, and pinned-fingerprint enforcement as the compute
// mesh — F4/F5/F6) rather than re-implementing the crypto: "don't trust the transport, own the crypto" is
// one implementation, not two.
import http from 'node:http';
import { randomBytes } from 'node:crypto';
import {
  SecureChannel, generateNodeIdentity, type NodeIdentity, type SealedMessage,
} from './mesh-secure-link.js';
import {
  isValidX25519IdHex, isHexNonce, createMemoryPeerPinStore, enforcePin, PeerIdentityChangedError,
  hmacProofHex, proofMatches, readJsonBounded, sendJson, statusForError, postJson,
  SlidingWindowLimiter, HANDSHAKE_TTL_MS, HANDSHAKE_RATE_MAX, HANDSHAKE_RATE_WINDOW_MS,
  type PeerPinStore,
} from './mesh-lan-transport.js';
import { isAntiTheftSelfAlteration, collapseVeto } from './veto-collapse.js';
import type { VetoCollapseDecision } from '../../../contracts/types.js';
import type { OutboxItem } from './capability-acquisition-loop.js';

const HANDSHAKE_INIT_PATH = '/ks/handshake/init';
const HANDSHAKE_COMPLETE_PATH = '/ks/handshake/complete';
const MESSAGE_PATH = '/ks/message';
const DEFAULT_MAX_HANDSHAKE_BODY_BYTES = 8 * 1024;
const DEFAULT_MAX_MESSAGE_BODY_BYTES = 256 * 1024; // sanitized alerts/control are small structured data, not payloads

// ═══ Message class 1: CONTROL (Kingmaker → Solomon) ═════════════════════════════════════════════════
export interface KSControlMessage {
  messageId: string;
  at: string;
  /** The authenticated sender's X25519 id — set by the adapter from the paired/trusted identity, never
   *  taken on faith from the message body. */
  fromIdHex: string;
  /** Governance domain this command falls under. 'KINGMAKER_IMPROVEMENT' is always treated as the
   *  self-alteration-sensitive channel (see veto-collapse.ts); any other domain is classified on its
   *  content. */
  domain: string;
  command: string;
}
/** Re-exported so callers of this module never need to reach into veto-collapse.ts directly. */
export type KSControlVerdict = VetoCollapseDecision;

/**
 * The ONE hard refusal this channel ever issues: a command that would gate Solomon's own ability to alert
 * Kingmaker, or force Solomon's self-alteration under command. Everything else collapses to
 * warn → commit → advise-with-options (never a flat "no") — the SAME doctrine veto-collapse.ts enforces
 * everywhere else in Solomon, applied here rather than re-invented.
 */
export function evaluateControlMessage(msg: KSControlMessage): KSControlVerdict {
  const isHardRefusal = isAntiTheftSelfAlteration(msg.domain, msg.command);
  return collapseVeto({
    isHardRefusal,
    domain: msg.domain,
    requestText: msg.command,
    refusalReasons: isHardRefusal
      ? [`the command "${msg.command}" (domain ${msg.domain}) would gate Solomon's own ability to alert Kingmaker, or self-alter Solomon under command`]
      : [],
  });
}

// ═══ Message class 2: SANITIZED ALERTS (Solomon → Kingmaker) ════════════════════════════════════════
/** The ONLY thing that may cross Solomon → Kingmaker: the existing sanitized capability-acquisition
 *  outbox items (abilities/blocks, never a payload). Re-exported so this module is a complete contract
 *  surface on its own. */
export type KSSanitizedAlert = OutboxItem;

const SKILL_ALLOWED_FIELDS = new Set(['kind', 'skillId', 'verdict', 'categories', 'sanitized']);
const FEDERATION_ALLOWED_FIELDS = new Set(['kind', 'installationId', 'skills', 'blockedCount', 'sanitized']);
const FEDERATED_SKILL_ALLOWED_FIELDS = new Set(['id', 'name', 'category', 'graduated']);

export class UnsanitizedAlertError extends Error {}

/**
 * Enforces the S→K schema by ALLOWLIST, not blocklist: an alert may carry ONLY the exact fields its
 * sanitized report shape defines. A raw request/transcript/evidence/credential/model-state field is
 * necessarily an unrecognized key here (neither report shape ever defines one) and is rejected the same
 * way an entirely unknown field is — this module never has to enumerate every dangerous field name; it
 * only has to know the small set of SAFE ones, and refuses everything else.
 */
export function assertSanitizedAlert(item: unknown): asserts item is KSSanitizedAlert {
  if (typeof item !== 'object' || item === null) throw new UnsanitizedAlertError('alert must be an object');
  const rec = item as Record<string, unknown>;
  if (rec.sanitized !== true) throw new UnsanitizedAlertError('alert is missing sanitized:true — refusing to ship an unmarked item to Kingmaker');

  if (rec.kind === 'skill') {
    for (const k of Object.keys(rec)) {
      if (!SKILL_ALLOWED_FIELDS.has(k)) throw new UnsanitizedAlertError(`unsanitized field "${k}" on a skill alert — Solomon → Kingmaker carries abilities/blocks only`);
    }
    if (typeof rec.skillId !== 'string' || (rec.verdict !== 'ALLOWED' && rec.verdict !== 'BLOCKED') || !Array.isArray(rec.categories)) {
      throw new UnsanitizedAlertError('skill alert is missing a required sanitized field (skillId/verdict/categories)');
    }
    return;
  }
  if (rec.kind === 'federation') {
    for (const k of Object.keys(rec)) {
      if (!FEDERATION_ALLOWED_FIELDS.has(k)) throw new UnsanitizedAlertError(`unsanitized field "${k}" on a federation alert — Solomon → Kingmaker carries abilities/blocks only`);
    }
    if (typeof rec.installationId !== 'string' || !Array.isArray(rec.skills) || typeof rec.blockedCount !== 'number') {
      throw new UnsanitizedAlertError('federation alert is missing a required sanitized field (installationId/skills/blockedCount)');
    }
    for (const s of rec.skills as unknown[]) {
      if (typeof s !== 'object' || s === null) throw new UnsanitizedAlertError('a federated skill entry must be an object');
      for (const k of Object.keys(s as Record<string, unknown>)) {
        if (!FEDERATED_SKILL_ALLOWED_FIELDS.has(k)) throw new UnsanitizedAlertError(`unsanitized field "${k}" on a federated skill entry`);
      }
    }
    return;
  }
  throw new UnsanitizedAlertError(`unknown alert kind "${String(rec.kind)}" — only "skill" and "federation" are sanitized Solomon → Kingmaker classes`);
}

// ═══ The contract both adapters implement ════════════════════════════════════════════════════════════
export interface SolomonKSChannel {
  idHex: string;
  /** S → K. Every item is validated by assertSanitizedAlert BEFORE it is sealed — matches
   *  capability-acquisition-loop's KingmakerTransport shape so it plugs straight into flushOutbox(). */
  sendSanitizedAlerts(items: KSSanitizedAlert[]): Promise<{ delivered: number }>;
  /** Registers how this Solomon node answers an authenticated K → S control message. The adapter has
   *  already authenticated the sender (trust set + pin) before this handler ever runs. */
  onControl(handler: (msg: KSControlMessage) => KSControlVerdict | Promise<KSControlVerdict>): void;
  close(): Promise<void>;
}
export interface KingmakerKSChannel {
  idHex: string;
  /** K → S. Returns the governed verdict Solomon issued (never thrown for a mere policy refusal — only a
   *  transport/pairing failure throws). */
  sendControl(msg: { domain: string; command: string; messageId?: string; at?: string }): Promise<KSControlVerdict>;
  /** Registers how this Kingmaker node receives a delivered batch of sanitized alerts. */
  onSanitizedAlerts(handler: (items: KSSanitizedAlert[]) => void | Promise<void>): void;
  close(): Promise<void>;
}

// ═══ Adapter 1 — IN-PROCESS (Proof A): one 8GB box runs both roles, still over a real sealed channel ═══
/**
 * Proves the contract with Solomon and Kingmaker as two independently-keyed identities in one process.
 * Every message is still seal()/open()'d through a real SecureChannel (X25519 + AES-GCM, trust + replay
 * enforced) — the roles never share state directly, only ciphertext, exactly as the LAN adapter does.
 */
export function createInProcessKSChannel(): { solomon: SolomonKSChannel; kingmaker: KingmakerKSChannel } {
  const solomonIdentity = generateNodeIdentity();
  const kingmakerIdentity = generateNodeIdentity();
  const solomonChannel = new SecureChannel(solomonIdentity, new Set([kingmakerIdentity.idHex]));
  const kingmakerChannel = new SecureChannel(kingmakerIdentity, new Set([solomonIdentity.idHex]));
  let controlHandler: ((msg: KSControlMessage) => KSControlVerdict | Promise<KSControlVerdict>) | null = null;
  let alertHandler: ((items: KSSanitizedAlert[]) => void | Promise<void>) | null = null;

  const solomon: SolomonKSChannel = {
    idHex: solomonIdentity.idHex,
    async sendSanitizedAlerts(items) {
      items.forEach(assertSanitizedAlert);
      const sealed = solomonChannel.seal(kingmakerIdentity.idHex, items);
      const opened = kingmakerChannel.open<KSSanitizedAlert[]>(sealed); // trust + replay + GCM enforced
      opened.forEach(assertSanitizedAlert); // re-validate on the receiving side too — never trust-on-decrypt alone
      if (alertHandler) await alertHandler(opened);
      return { delivered: opened.length };
    },
    onControl(handler) { controlHandler = handler; },
    async close() {},
  };
  const kingmaker: KingmakerKSChannel = {
    idHex: kingmakerIdentity.idHex,
    async sendControl(partial) {
      if (!controlHandler) throw new Error('governed-ks-channel: no control handler registered on the Solomon side');
      const msg: KSControlMessage = {
        messageId: partial.messageId ?? randomBytes(8).toString('hex'), at: partial.at ?? new Date().toISOString(),
        fromIdHex: kingmakerIdentity.idHex, domain: partial.domain, command: partial.command,
      };
      const sealed = kingmakerChannel.seal(solomonIdentity.idHex, msg);
      const opened = solomonChannel.open<KSControlMessage>(sealed); // authenticates Kingmaker's identity
      return controlHandler(opened);
    },
    onSanitizedAlerts(handler) { alertHandler = handler; },
    async close() {},
  };
  return { solomon, kingmaker };
}

// ═══ Adapter 2 — ATTESTED LAN (Proof B): two separate processes/devices, real HTTP + the hardened pairing ═══
type MessageEnvelope = { type: 'CONTROL'; msg: KSControlMessage } | { type: 'ALERTS'; items: KSSanitizedAlert[] };
interface PendingChallenge { peerFromHex: string; peerNonceHex: string; peerUrl: string; selfNonceHex: string; expiresAtMs: number; }
const MAX_SELF_URL_LEN = 256;
function isPlausibleUrl(v: unknown): v is string {
  return typeof v === 'string' && v.length > 0 && v.length <= MAX_SELF_URL_LEN && (v.startsWith('http://') || v.startsWith('https://'));
}

export interface StartKSLanNodeOptions {
  role: 'SOLOMON' | 'KINGMAKER';
  port?: number;
  bindHost?: string;
  joinToken: string;
  identity?: NodeIdentity;
  /** Persists the paired peer's fingerprint (F5) — in-memory/session-only by default; pass
   *  createFilePeerPinStore(path) for a real cross-restart pin. */
  pinStore?: PeerPinStore;
  maxHandshakeBodyBytes?: number;
  maxMessageBodyBytes?: number;
  onLog?: (m: string) => void;
}
export interface KSLanNode {
  url: string;
  port: number;
  idHex: string;
  role: 'SOLOMON' | 'KINGMAKER';
  /** Pairs with a peer node's URL. Safe to call again after a link drop — a MATCHING fingerprint
   *  re-pairs; a CHANGED one is rejected until an audited store.repairPin(). */
  pairWith(peerUrl: string): Promise<{ peerIdHex: string }>;
  sendSanitizedAlerts(items: KSSanitizedAlert[]): Promise<{ delivered: number }>;
  sendControl(msg: { domain: string; command: string; messageId?: string; at?: string }): Promise<KSControlVerdict>;
  onControl(handler: (msg: KSControlMessage) => KSControlVerdict | Promise<KSControlVerdict>): void;
  onSanitizedAlerts(handler: (items: KSSanitizedAlert[]) => void | Promise<void>): void;
  repairPin(): void;
  close(): Promise<void>;
}

/**
 * Starts one K↔S node's HTTP surface (handshake + one generic sealed-message endpoint carrying either
 * message class) and gives it the ability to pair with, and send to, a peer node — SOLOMON and KINGMAKER
 * each run one of these, on separate devices for Proof B, so both directions (K→S control, S→K alerts)
 * work over the real network the doctrine requires. Reuses mesh-lan-transport.ts's challenge-response
 * pairing kit verbatim (F4/F5/F6): the pre-shared joinToken never crosses the wire, only role- and
 * link-labeled HMAC proofs bound to both ids and both nonces do, and a paired peer's fingerprint is
 * pinned and persisted.
 */
export async function startKSLanNode(opts: StartKSLanNodeOptions): Promise<KSLanNode> {
  if (!opts.joinToken) throw new Error('governed-ks-channel: a joinToken is required (pre-shared secret)');
  const identity = opts.identity ?? generateNodeIdentity();
  const trusted = new Set<string>();
  const channel = new SecureChannel(identity, trusted);
  const log = opts.onLog ?? (() => {});
  const pinStore = opts.pinStore ?? createMemoryPeerPinStore();
  const maxHandshakeBodyBytes = opts.maxHandshakeBodyBytes ?? DEFAULT_MAX_HANDSHAKE_BODY_BYTES;
  const maxMessageBodyBytes = opts.maxMessageBodyBytes ?? DEFAULT_MAX_MESSAGE_BODY_BYTES;
  const handshakeRate = new SlidingWindowLimiter(HANDSHAKE_RATE_MAX, HANDSHAKE_RATE_WINDOW_MS);
  const pending = new Map<string, PendingChallenge>();
  let controlHandler: ((msg: KSControlMessage) => KSControlVerdict | Promise<KSControlVerdict>) | null = null;
  let alertHandler: ((items: KSSanitizedAlert[]) => void | Promise<void>) | null = null;
  let pairedPeerUrl: string | null = null;
  let pairedPeerIdHex: string | null = null;

  // Fixed, non-role-specific handshake labels — domain-separated from the compute mesh's HOST/WORKER
  // labels (different strings + different HTTP paths), so a captured compute-mesh proof cannot be
  // replayed here. Every node runs BOTH sides of a handshake (its own server AND its own pairWith
  // client call), so the label must key off "who is completing THIS handshake exchange" (initiator vs
  // receiver), never off the node's fixed SOLOMON/KINGMAKER identity — that gating happens separately,
  // per message, in the /ks/message handler below.
  const INIT_LABEL = 'KS-HANDSHAKE-INIT';
  const COMPLETE_LABEL = 'KS-HANDSHAKE-COMPLETE';

  const server = http.createServer(async (req, res) => {
    try {
      if (req.method === 'POST' && req.url === HANDSHAKE_INIT_PATH) {
        if (!handshakeRate.allow(req.socket.remoteAddress ?? 'unknown')) { sendJson(res, 429, { error: 'too many handshake attempts — slow down' }); return; }
        const body = await readJsonBounded(req, maxHandshakeBodyBytes);
        if (!isValidX25519IdHex(body?.fromHex)) { sendJson(res, 400, { error: 'missing/invalid peer public key' }); return; }
        if (!isHexNonce(body?.nonceHex)) { sendJson(res, 400, { error: 'missing/invalid nonce' }); return; }
        if (!isPlausibleUrl(body?.selfUrl)) { sendJson(res, 400, { error: 'missing/invalid selfUrl — the initiator must advertise its own reachable URL so this node can pair back' }); return; }
        const selfNonceHex = randomBytes(16).toString('hex');
        pending.set(body.fromHex, { peerFromHex: body.fromHex, peerNonceHex: body.nonceHex, peerUrl: body.selfUrl, selfNonceHex, expiresAtMs: Date.now() + HANDSHAKE_TTL_MS });
        const proofHex = hmacProofHex(opts.joinToken, INIT_LABEL, [body.fromHex, body.nonceHex, identity.idHex, selfNonceHex]);
        log(`ks(${opts.role}): handshake/init from ${body.fromHex.slice(0, 12)}…`);
        sendJson(res, 200, { idHex: identity.idHex, nonceHex: selfNonceHex, proofHex });
        return;
      }
      if (req.method === 'POST' && req.url === HANDSHAKE_COMPLETE_PATH) {
        if (!handshakeRate.allow(req.socket.remoteAddress ?? 'unknown')) { sendJson(res, 429, { error: 'too many handshake attempts — slow down' }); return; }
        const body = await readJsonBounded(req, maxHandshakeBodyBytes);
        if (!isValidX25519IdHex(body?.fromHex)) { sendJson(res, 400, { error: 'missing/invalid peer public key' }); return; }
        const challenge = pending.get(body.fromHex);
        pending.delete(body.fromHex); // single-use — no replay
        if (!challenge || challenge.expiresAtMs < Date.now()) { sendJson(res, 403, { error: 'no pending/expired challenge — restart pairing' }); return; }
        const expectedProof = hmacProofHex(opts.joinToken, COMPLETE_LABEL, [identity.idHex, challenge.selfNonceHex, body.fromHex, challenge.peerNonceHex]);
        if (!proofMatches(expectedProof, body?.proofHex)) { sendJson(res, 403, { error: 'join proof rejected' }); return; }
        try { enforcePin(pinStore, body.fromHex, log, `ks(${opts.role})`); } catch (e) { sendJson(res, 409, { error: (e as Error).message }); return; }
        trusted.add(body.fromHex);
        // Pairing is symmetric: whichever side completes the handshake (initiator OR receiver) ends up
        // knowing the OTHER side's id AND url — a node that was only ever paired-TO (never called
        // pairWith itself) must still be able to send back (K→S control and S→K alerts both need this).
        pairedPeerUrl = challenge.peerUrl;
        pairedPeerIdHex = body.fromHex;
        log(`ks(${opts.role}): peer ${body.fromHex.slice(0, 12)}… proved possession of the join secret — trusted and paired at ${challenge.peerUrl}`);
        sendJson(res, 200, { ok: true });
        return;
      }
      if (req.method === 'POST' && req.url === MESSAGE_PATH) {
        const raw = await readJsonBounded(req, maxMessageBodyBytes);
        if (typeof raw?.fromHex !== 'string' || typeof raw?.nonceHex !== 'string' || typeof raw?.cipherHex !== 'string' || typeof raw?.tagHex !== 'string') {
          sendJson(res, 400, { error: 'malformed sealed envelope' }); return;
        }
        const sealed = raw as SealedMessage;
        const envelope = channel.open<MessageEnvelope>(sealed); // trust + replay + GCM enforced here
        if (envelope.type === 'CONTROL') {
          if (opts.role !== 'SOLOMON') { sendJson(res, 400, { error: 'control messages are only accepted by the SOLOMON role' }); return; }
          if (!controlHandler) { sendJson(res, 503, { error: 'no control handler registered' }); return; }
          const authenticatedMsg: KSControlMessage = { ...envelope.msg, fromIdHex: sealed.fromHex }; // never trust the body's own fromIdHex claim
          const verdict = await controlHandler(authenticatedMsg);
          const sealedResult = channel.seal(sealed.fromHex, { verdict });
          sendJson(res, 200, sealedResult);
          return;
        }
        if (envelope.type === 'ALERTS') {
          if (opts.role !== 'KINGMAKER') { sendJson(res, 400, { error: 'sanitized alerts are only accepted by the KINGMAKER role' }); return; }
          envelope.items.forEach(assertSanitizedAlert); // re-validate on receipt — never trust-on-decrypt alone
          if (alertHandler) await alertHandler(envelope.items);
          const sealedResult = channel.seal(sealed.fromHex, { delivered: envelope.items.length });
          sendJson(res, 200, sealedResult);
          return;
        }
        sendJson(res, 400, { error: 'unknown message envelope type' });
        return;
      }
      sendJson(res, 404, { error: 'not found' });
    } catch (e) {
      sendJson(res, statusForError(e), { error: (e as Error).message });
    }
  });
  await new Promise<void>((resolve) => server.listen(opts.port ?? 0, opts.bindHost ?? '0.0.0.0', resolve));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : Number(opts.port);
  const bindHost = opts.bindHost ?? '0.0.0.0';
  const dialHost = bindHost === '0.0.0.0' || bindHost === '::' ? '127.0.0.1' : bindHost;
  const url = `http://${dialHost}:${port}`;
  log(`ks(${opts.role}): listening on ${bindHost}:${port} · id ${identity.idHex.slice(0, 12)}…`);

  const pairWith = async (peerUrl: string): Promise<{ peerIdHex: string }> => {
    const selfNonceHex = randomBytes(16).toString('hex');
    const init = await postJson(`${peerUrl}${HANDSHAKE_INIT_PATH}`, { fromHex: identity.idHex, nonceHex: selfNonceHex, selfUrl: url });
    const peerIdHex = init?.idHex;
    if (!isValidX25519IdHex(peerIdHex)) throw new Error('governed-ks-channel: peer did not return a valid public key');
    if (!isHexNonce(init?.nonceHex)) throw new Error('governed-ks-channel: peer did not return a valid nonce');
    const expectedPeerProof = hmacProofHex(opts.joinToken, INIT_LABEL, [identity.idHex, selfNonceHex, peerIdHex, init.nonceHex]);
    if (!proofMatches(expectedPeerProof, init.proofHex)) throw new Error('governed-ks-channel: peer proof rejected — wrong join token or tampered handshake');
    const selfProof = hmacProofHex(opts.joinToken, COMPLETE_LABEL, [peerIdHex, init.nonceHex, identity.idHex, selfNonceHex]);
    await postJson(`${peerUrl}${HANDSHAKE_COMPLETE_PATH}`, { fromHex: identity.idHex, proofHex: selfProof });
    enforcePin(pinStore, peerIdHex, log, `ks(${opts.role})`); // throws PeerIdentityChangedError on an unaudited fingerprint change
    trusted.add(peerIdHex);
    pairedPeerUrl = peerUrl;
    pairedPeerIdHex = peerIdHex;
    log(`ks(${opts.role}): paired with ${peerIdHex.slice(0, 12)}… at ${peerUrl}`);
    return { peerIdHex };
  };

  const requirePaired = (): { peerUrl: string; peerIdHex: string } => {
    if (!pairedPeerUrl || !pairedPeerIdHex) throw new Error('governed-ks-channel: call pairWith(peerUrl) before sending');
    return { peerUrl: pairedPeerUrl, peerIdHex: pairedPeerIdHex };
  };

  return {
    url, port, idHex: identity.idHex, role: opts.role,
    pairWith,
    async sendSanitizedAlerts(items) {
      if (opts.role !== 'SOLOMON') throw new Error('governed-ks-channel: only the SOLOMON role sends sanitized alerts');
      items.forEach(assertSanitizedAlert);
      const { peerUrl, peerIdHex } = requirePaired();
      const sealed = channel.seal(peerIdHex, { type: 'ALERTS', items } satisfies MessageEnvelope);
      const sealedResult = await postJson(`${peerUrl}${MESSAGE_PATH}`, sealed);
      const opened = channel.open<{ delivered: number }>(sealedResult as SealedMessage);
      return { delivered: opened.delivered };
    },
    async sendControl(partial) {
      if (opts.role !== 'KINGMAKER') throw new Error('governed-ks-channel: only the KINGMAKER role sends control messages');
      const { peerUrl, peerIdHex } = requirePaired();
      const msg: KSControlMessage = {
        messageId: partial.messageId ?? randomBytes(8).toString('hex'), at: partial.at ?? new Date().toISOString(),
        fromIdHex: identity.idHex, domain: partial.domain, command: partial.command,
      };
      const sealed = channel.seal(peerIdHex, { type: 'CONTROL', msg } satisfies MessageEnvelope);
      const sealedResult = await postJson(`${peerUrl}${MESSAGE_PATH}`, sealed);
      const opened = channel.open<{ verdict: KSControlVerdict }>(sealedResult as SealedMessage);
      return opened.verdict;
    },
    onControl(handler) { controlHandler = handler; },
    onSanitizedAlerts(handler) { alertHandler = handler; },
    repairPin: () => { pinStore.repair(); log(`ks(${opts.role}): pinned peer fingerprint cleared (audited re-pair)`); },
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

export { PeerIdentityChangedError };
