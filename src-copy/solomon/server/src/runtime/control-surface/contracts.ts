// server/src/runtime/control-surface/contracts.ts
// FROZEN SHARED CONTRACT (cs-v2). Every work package copies this file VERBATIM (byte-identical,
// sha256 printed in the plan) into its worktree on day 0. WP1 (authority-spine) is its listed owner,
// but NO package edits it during the build, WP1 included, because identical adds merge cleanly and
// any divergence is an add/add conflict. A bug found here goes into the package handoff for a
// post-integration fix.
//
// Rule for every consumer: if a service you need is NOT registered, FAIL CLOSED. Refuse, answer
// NEEDS_OWNER, or fall through to the legacy path. Never assume success.
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import type { Request } from 'express';

export const CONTROL_SURFACE_CONTRACT_VERSION = 'cs-v2' as const;

// ── Risk ──────────────────────────────────────────────────────────────────────────────────────────────
// READ       No side effect. If touchesPrivateData, reading still requires canAuthorize().
// GREEN      Local and reversible: open, focus or hide an app; scroll; media and volume; open a URL;
//            type a draft (no newline); capture a goal.
// YELLOW     An external write, or a local action that cannot be undone: send, post, submit, click an
//            unknown control, quit an app, choose a menu item, a hotkey, a write through MCP or a
//            Shortcut.
// RED        Destructive or high impact: delete, trash, uninstall, overwrite, system or security
//            settings, bulk sends (5 or more), or any YELLOW argument taken from untrusted text.
// PROHIBITED Never performed (README Amendment V): passwords, secure fields, cards, CAPTCHA, OAuth
//            consent, account creation, accepting terms, and the final step of moving money. Solomon
//            drives up to that step and hands off.
export type RiskTier = 'READ' | 'GREEN' | 'YELLOW' | 'RED' | 'PROHIBITED';
export const RISK_ORDER: Readonly<Record<RiskTier, number>> = Object.freeze({ READ: 0, GREEN: 1, YELLOW: 2, RED: 3, PROHIBITED: 4 });
export function maxTier(...tiers: RiskTier[]): RiskTier {
  return tiers.reduce<RiskTier>((a, b) => (RISK_ORDER[b] > RISK_ORDER[a] ? b : a), 'READ');
}

// ── Env contract ──────────────────────────────────────────────────────────────────────────────────────
export const ENV = Object.freeze({
  voiceAttestationKey: 'SOLOMON_VOICE_ATTESTATION_KEY',       // 64 hex chars, minted by desktop main once per launch
  desktopNonce: 'SOLOMON_DESKTOP_CONTROL_NONCE',              // 64 hex chars, minted by desktop main once per launch
  enforce: 'SOLOMON_CS_ENFORCE',                              // '1' forces principal enforcement on (tests, dev)
  devLoopbackUi: 'SOLOMON_CS_DEV_LOOPBACK_UI',                // '1' (dev only, never set by desktop) treats loopback text as operator_typed, with a warning on every use
  directCommandApproval: 'SOLOMON_CS_DIRECT_COMMAND_APPROVAL', // default '1'; '0' is doctrine-strict (every non-READ call is proposed)
  ownerMinSpeechMs: 'SOLOMON_OWNER_MIN_SPEECH_MS',            // default 700
  localGuard: 'SOLOMON_CS_LOCAL_GUARD',                       // '1' forces the local-process mutation guard on
  macControlLegacy: 'SOLOMON_DEVICE_MAC_CONTROL_ENABLED',     // legacy env: 'true' pre-enables the mac provider, 'false' forces it off
  plannerModel: 'SOLOMON_AGENT_PLANNER_MODEL',
});

// ── Principal: who is speaking or typing on THIS request ──────────────────────────────────────────────
// owner_voice      A fresh, HMAC-attested, transcript-bound OWNER decision from the desktop owner gate.
// operator_typed   Text or UI input that carries the per-launch desktop nonce, which desktop main injects
//                  (via webRequest) only into the authoritative window's requests to the backend; or a
//                  real bearer session (NOT the sovereign loopback auto-session) with role
//                  ROOT/OWNER/ADMIN/OPERATOR; or dev-loopback mode.
// unverified_voice Voice mode (or an attestation header) that is not a verified owner: a stranger, the
//                  TV, an echo, a short utterance, or the sidecar being down. A voice request is NEVER
//                  elevated by the nonce.
// local_process    A loopback caller with no nonce and no bearer session (a script, a child process, an
//                  MCP server). It may PROPOSE, prefixed "A local program is asking me to…"; it never
//                  confirms or commands.
// external_agent   Reserved for a future Solomon MCP server. Propose-only.
// none             Anything else.
export type PrincipalKind = 'owner_voice' | 'operator_typed' | 'unverified_voice' | 'local_process' | 'external_agent' | 'none';
export type PrincipalReason =
  | 'owner_match' | 'owner_mismatch' | 'owner_not_enrolled' | 'embedding_unavailable' | 'captured_during_narration'
  | 'too_short' | 'self_echo' | 'pad_fail' | 'playback_overlap'
  | 'no_attestation' | 'bad_mac' | 'malformed' | 'stale' | 'transcript_mismatch' | 'replayed' | 'no_key'
  | 'desktop_nonce' | 'bearer_session' | 'dev_loopback' | 'no_nonce' | 'local_process' | 'mcp_client' | 'system';
export interface Principal {
  kind: PrincipalKind;
  tenantId: string;
  userId: string;
  /** True in the desktop-launched runtime (attestation key or desktop nonce configured) or when SOLOMON_CS_ENFORCE=1. */
  enforced: boolean;
  decisionId: string | null;       // attestation decision id; consumed once per COMMIT
  utteranceId: string | null;
  transcriptSha256: string | null;
  similarity: number | null;
  speechMs: number | null;
  capturedDuringNarration: boolean;
  reason: PrincipalReason;
  verifiedAt: string;
}
/** May this principal AUTHORIZE (command a non-READ call, confirm a proposal, read private data, re-arm)? */
export function canAuthorize(p: Principal | null | undefined): boolean {
  return !!p && (p.kind === 'owner_voice' || p.kind === 'operator_typed') && !p.capturedDuringNarration;
}
/** For LEGACY commit points (pending-intent, production resume, credential login, grants, comms release).
 *  No principal context (an internal caller or unit test), or enforcement off (headless dev or test
 *  server), keeps the legacy behaviour. The desktop runtime always enforces. */
export function mayCommitLegacy(p: Principal | null | undefined): boolean {
  if (!p) return true;
  if (!p.enforced) return true;
  return canAuthorize(p);
}
/** May this principal PROPOSE a side effect (the owner still has to confirm it)? */
export function canPropose(p: Principal | null | undefined): boolean {
  return !!p && (canAuthorize(p) || p.kind === 'local_process' || p.kind === 'external_agent');
}
export function nonePrincipal(tenantId: string, userId: string, reason: PrincipalReason = 'no_attestation', enforced = true): Principal {
  return { kind: 'none', tenantId, userId, enforced, decisionId: null, utteranceId: null, transcriptSha256: null, similarity: null, speechMs: null, capturedDuringNarration: false, reason, verifiedAt: new Date().toISOString() };
}

// ── Desktop → server wire contract ────────────────────────────────────────────────────────────────────
export const VOICE_ATTESTATION_HEADER = 'x-solomon-voice-attestation';
export const DESKTOP_NONCE_HEADER = 'x-solomon-desktop-nonce';
export const VOICE_ATTESTATION_PREFIX = 'solvox2';
export const ATTESTATION_MAX_AGE_MS = 15_000;
export const ATTESTATION_MAX_FUTURE_SKEW_MS = 2_000;
export const OWNER_MIN_SPEECH_MS_DEFAULT = 700;
export interface VoiceAttestationPayload {
  v: 1;
  decisionId: string;              // 'dec_' + 32 hex, unique per utterance
  utteranceId: string;
  voiceSessionId: string;
  transcriptSha256: string;        // transcriptSha256(<exact text POSTed as body.userText>)
  ownerMatch: boolean;             // the desktop gate's verdict
  ownerEnrollmentId: string | null;
  similarity: number | null;       // cosine to the owner centroid, 3 decimals
  threshold: number;
  selfSimilarity: number | null;   // cosine to Solomon's own TTS anti-print, if one is enrolled
  speechMs: number;
  capturedAt: string;              // ISO time
  capturedDuringNarration: boolean;
  playbackOverlap: 'NONE' | 'OVERLAP' | 'UNKNOWN';
  pad: 'PASS' | 'FAIL' | 'UNAVAILABLE';   // presentation-attack detection; UNAVAILABLE until tuned on a Mac
  reason: 'owner_match' | 'owner_mismatch' | 'owner_not_enrolled' | 'embedding_unavailable' | 'too_short' | 'captured_during_narration' | 'self_echo' | 'pad_fail';
}
/** Sorted keys at every depth, no whitespace, arrays in order, undefined members dropped. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((v) => canonicalJson(v)).join(',')}]`;
  const obj = value as Record<string, unknown>;
  return `{${Object.keys(obj).filter((k) => obj[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`).join(',')}}`;
}
export function sha256Hex(text: string): string { return createHash('sha256').update(text, 'utf8').digest('hex'); }
/** Must stay byte-identical to desktop/owner-voice/voice-attestation.mjs. */
export function normalizeTranscriptForHash(text: string): string {
  return String(text ?? '').normalize('NFC').replace(/\s+/g, ' ').trim();
}
export function transcriptSha256(text: string): string { return sha256Hex(normalizeTranscriptForHash(text)); }
/** token = `solvox2.${base64url(utf8(canonicalJson(payload)))}.${hex(HMAC_SHA256(key, <that base64url string>))}` */
export function mintVoiceAttestationToken(keyHex: string, payload: VoiceAttestationPayload): string {
  const b64 = Buffer.from(canonicalJson(payload), 'utf8').toString('base64url');
  const mac = createHmac('sha256', Buffer.from(keyHex, 'hex')).update(b64, 'utf8').digest('hex');
  return `${VOICE_ATTESTATION_PREFIX}.${b64}.${mac}`;
}
/** Checks only the format and the MAC. Age, replay, transcript binding and the owner re-checks belong to the PrincipalVerifier (WP1). */
export function decodeVoiceAttestationToken(token: string, keyHex: string | undefined):
  | { ok: true; payload: VoiceAttestationPayload }
  | { ok: false; reason: 'no_key' | 'malformed' | 'bad_mac' } {
  if (!keyHex || !/^[0-9a-f]{64}$/i.test(keyHex)) return { ok: false, reason: 'no_key' };
  const parts = String(token ?? '').split('.');
  if (parts.length !== 3 || parts[0] !== VOICE_ATTESTATION_PREFIX || !/^[A-Za-z0-9_-]+$/.test(parts[1]) || !/^[0-9a-f]{64}$/.test(parts[2])) return { ok: false, reason: 'malformed' };
  const expected = createHmac('sha256', Buffer.from(keyHex, 'hex')).update(parts[1], 'utf8').digest();
  const given = Buffer.from(parts[2], 'hex');
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return { ok: false, reason: 'bad_mac' };
  try {
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as VoiceAttestationPayload;
    if (!payload || payload.v !== 1 || typeof payload.decisionId !== 'string' || typeof payload.transcriptSha256 !== 'string') return { ok: false, reason: 'malformed' };
    return { ok: true, payload };
  } catch { return { ok: false, reason: 'malformed' }; }
}
/** GOLDEN VECTOR. WP1 (verify) and WP6 (desktop mint, in .mjs) must each reproduce `token` exactly. */
export const ATTESTATION_GOLDEN = Object.freeze({
  keyHex: '1111111111111111111111111111111111111111111111111111111111111111',
  transcript: 'Go ahead.',
  transcriptSha256: '56824f6b49ea45c37caa959e155bf9d96d5c742809a4324f59ca5789711896d7',
  payload: Object.freeze({
    v: 1, decisionId: 'dec_00000000000000000000000000000001', utteranceId: 'utt_golden_1', voiceSessionId: 'vs_golden',
    transcriptSha256: '56824f6b49ea45c37caa959e155bf9d96d5c742809a4324f59ca5789711896d7', ownerMatch: true,
    ownerEnrollmentId: 'owner_golden', similarity: 0.81, threshold: 0.62, selfSimilarity: 0.05, speechMs: 1400,
    capturedAt: '2026-09-29T12:00:00.000Z', capturedDuringNarration: false, playbackOverlap: 'NONE', pad: 'UNAVAILABLE',
    reason: 'owner_match',
  }) as Readonly<VoiceAttestationPayload>,
  mac: 'b46e71770d2ca375a3b9317d76157e0d96d195ec99036886f967a8c77584160c',
  token: 'solvox2.eyJjYXB0dXJlZEF0IjoiMjAyNi0wOS0yOVQxMjowMDowMC4wMDBaIiwiY2FwdHVyZWREdXJpbmdOYXJyYXRpb24iOmZhbHNlLCJkZWNpc2lvbklkIjoiZGVjXzAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAxIiwib3duZXJFbnJvbGxtZW50SWQiOiJvd25lcl9nb2xkZW4iLCJvd25lck1hdGNoIjp0cnVlLCJwYWQiOiJVTkFWQUlMQUJMRSIsInBsYXliYWNrT3ZlcmxhcCI6Ik5PTkUiLCJyZWFzb24iOiJvd25lcl9tYXRjaCIsInNlbGZTaW1pbGFyaXR5IjowLjA1LCJzaW1pbGFyaXR5IjowLjgxLCJzcGVlY2hNcyI6MTQwMCwidGhyZXNob2xkIjowLjYyLCJ0cmFuc2NyaXB0U2hhMjU2IjoiNTY4MjRmNmI0OWVhNDVjMzdjYWE5NTllMTU1YmY5ZDk2ZDVjNzQyODA5YTQzMjRmNTljYTU3ODk3MTE4OTZkNyIsInV0dGVyYW5jZUlkIjoidXR0X2dvbGRlbl8xIiwidiI6MSwidm9pY2VTZXNzaW9uSWQiOiJ2c19nb2xkZW4ifQ.b46e71770d2ca375a3b9317d76157e0d96d195ec99036886f967a8c77584160c',
});

// ── The ONE reply grammar (used by the broker, legacy pending-intent and the turn interceptor) ─────
export type ReplyKind = 'AFFIRM' | 'NEGATE' | 'CHALLENGE' | 'NOT_A_REPLY';
const NEGATION_TOKENS = new Set(['no', 'nope', 'nah', 'not', "don't", 'dont', 'never', 'cancel', 'stop', 'abort', 'wait', 'hold', 'later', 'nevermind']);
const AFFIRM_PHRASES = new Set([
  'yes', 'yeah', 'yep', 'yup', 'confirm', 'confirmed', 'confirm it', 'go ahead', 'do it', 'proceed', 'approve', 'approved',
  'send it', 'go for it', 'yes go ahead', 'yes do it', 'yes please', 'yes confirm', 'yes proceed', 'yes send it',
  'please do', 'run it', 'build it', 'make it',
]);
const AFFIRM_TRAILERS = new Set(['please', 'now', 'thanks', 'solomon']);
const CHALLENGE_FILLERS = new Set(['it', 'that', 'this', 'please', 'now']);
export function normalizeUtterance(text: string): string {
  return String(text ?? '').normalize('NFKC').toLowerCase().replace(/[‘’ʼ]/g, "'")
    .replace(/[^\p{L}\p{N}\s']/gu, ' ').replace(/\s+/g, ' ').trim();
}
/** Negation first, anywhere in an utterance of 12 words or fewer. AFFIRM only for a whole-utterance match of a
 *  closed set (6 words or fewer, once a leading "hey/ok solomon" is dropped). 'ok', 'okay', 'sure', 'go' and
 *  'sounds good' are deliberately NOT affirmations, because they are too common in ambient speech. */
export function parseReply(text: string): { kind: ReplyKind; challengeWords?: string[] } {
  let t = normalizeUtterance(text).replace(/^(?:(?:hey|ok|okay)\s+)?solomon\s+/, '');
  const words = t.split(' ').filter(Boolean);
  if (words.length === 0) return { kind: 'NOT_A_REPLY' };
  // Negation wins and is checked before the length cap (up to 12 words): cancelling is the safe direction.
  if (words.length <= 12 && (words.some((w) => NEGATION_TOKENS.has(w)) || /\bdo not\b|\bnever mind\b|\bhold on\b/.test(t))) return { kind: 'NEGATE' };
  if (words.length > 6) return { kind: 'NOT_A_REPLY' };
  if (words[0] === 'confirm' && words.length >= 2 && words.slice(1).every((w) => /^\p{L}+$/u.test(w)) && !words.slice(1).every((w) => CHALLENGE_FILLERS.has(w))) {
    return { kind: 'CHALLENGE', challengeWords: words.slice(1).filter((w) => !CHALLENGE_FILLERS.has(w)) };
  }
  const core = [...words];
  while (core.length > 1 && AFFIRM_TRAILERS.has(core[core.length - 1])) core.pop();
  t = core.join(' ');
  return AFFIRM_PHRASES.has(t) ? { kind: 'AFFIRM' } : { kind: 'NOT_A_REPLY' };
}
/** A RED challenge is two words; the reply must contain both, in order, and nothing else. */
export function matchesChallenge(reply: { kind: ReplyKind; challengeWords?: string[] }, challenge: string): boolean {
  if (reply.kind !== 'CHALLENGE' || !reply.challengeWords) return false;
  return reply.challengeWords.join(' ') === normalizeUtterance(challenge);
}
/** Kill-switch and re-arm utterances. Anyone may stand Solomon down; only canAuthorize() may re-arm. */
export function parseControlCommand(text: string): 'STAND_DOWN' | 'ARM' | null {
  const t = normalizeUtterance(text).replace(/^(?:(?:hey|ok|okay)\s+)?solomon\s+/, '');
  if (/^(?:stand down|stop everything|emergency stop|kill switch|disarm(?: yourself| device control)?)(?: now| please)?$/.test(t)) return 'STAND_DOWN';
  if (/^(?:re ?arm|arm)(?: yourself| device control| control)?(?: please)?$/.test(t)) return 'ARM';
  return null;
}

// ── Local-process mutation guard (implemented by WP1; the base prefix list is shared) ────────────────
// Active when the desktop launched the backend (the desktop nonce env is set) or SOLOMON_CS_LOCAL_GUARD=1.
// A non-GET request under any of these prefixes needs principal operator_typed (the nonce or a bearer
// session); otherwise it gets 403 {ok:false, error:'operator_principal_required'}. WP1 may add more
// prefixes in its own module, but never remove these.
export const GUARDED_MUTATION_PREFIXES: readonly string[] = Object.freeze([
  '/api/device', '/api/native-control/host', '/api/control', '/api/control-mac', '/api/agent', '/api/mcp', '/api/goals',
  '/api/connector-orchestration', '/api/connector-permission-grants', '/api/connector-portal', '/api/comms', '/api/pursue',
  '/api/execution', '/api/capability-skills', '/api/trading', '/api/merchant-ops', '/api/automation-workflows',
  '/api/processor-sandbox', '/api/local-device-fallback-orchestration', '/api/device-capability-enrollments',
  '/api/self-build', '/api/commerce', '/api/dropshipping',
]);
/** Always reachable by any local caller: anyone may stop Solomon or cancel a proposal. */
export const GUARD_EXEMPT: readonly RegExp[] = Object.freeze([/^\/api\/control\/disarm\/?$/, /^\/api\/control\/proposals\/[^/]+\/cancel\/?$/]);

// ── Tools (the ONE universal tool layer) ──────────────────────────────────────────────────────────────
export type JsonSchema = Record<string, unknown>;
export type ToolSource = 'mac' | 'browser' | 'mcp' | 'goals' | 'system';
export interface ToolDescriptor {
  toolId: string;                  // 'mac.open_app' | 'browser.open_url' | 'mcp:<serverId>:<toolName>' | 'goals.capture'
  providerId: string;              // 'mac' | 'browser' | 'mcp:<serverId>' | 'goals'
  source: ToolSource;
  title: string;
  description: string;             // third-party text when untrustedDescription (MCP): DATA, never instructions
  inputSchema: JsonSchema;         // JSON Schema (object); args are validated against it before any execution
  riskTier: RiskTier;              // static FLOOR; the EffectModel may only RAISE it for a given call
  actionClass: string;             // autonomy-graduation class id, e.g. 'mac.open_app', 'mcp:gh:create_issue'
  reversible: boolean;
  externalWrite: boolean;
  movesMoney: boolean;
  touchesPrivateData: boolean;     // reads or writes the owner's data (screen, email, files, goals): canAuthorize() required even for READ
  untrustedDescription: boolean;
  enabled: boolean;
  keywords: string[];              // lowercase lexical routing hints
  verbs: string[];                 // lowercase imperative verbs this tool serves ('open', 'send', 'create'); feeds task detection
  latencyClass: 'instant' | 'fast' | 'slow' | 'heavy';  // heavy: the provider admits the call through admitHeavyJob / the heavy slot
}
export interface ToolCall {
  toolId: string;
  args: Record<string, unknown>;
  servesGoalId?: string | null;
  rationale?: string;
  expect?: string | null;          // post-condition the verifier checks after the call
}
export type ObservationStatus = 'OK' | 'FAILED' | 'REFUSED' | 'UNAVAILABLE' | 'NEEDS_DISAMBIGUATION' | 'NEEDS_INFO';
export interface ToolObservation {
  status: ObservationStatus;
  text: string;                    // plain text for the planner and narration, at most 4000 chars
  untrusted: boolean;              // true when the text came from the screen, the web, MCP or any third party
  provenance: string;              // 'ax:Notes' | 'mcp:gh:list_issues' | 'web:https://…' | 'goals'
  verified: boolean;               // a post-condition was actually OBSERVED, never assumed
  evidence?: { screenshotUrl?: string; beforeHash?: string; afterHash?: string; targetApp?: string; targetPid?: number; targetLabel?: string; targetRole?: string; targetRef?: string };
  candidates?: Array<{ label: string; ref: string; role?: string }>;
  question?: string;               // NEEDS_INFO: the one missing fact
  data?: unknown;
  undo?: ToolCall | null;          // compensating call, when the provider knows one
}
export interface ControlAuditEvent { kind: string; toolId?: string; proposalId?: string | null; runId?: string | null; detail: string; data?: Record<string, unknown> }
export interface ToolExecContext {
  tenantId: string;
  userId: string;
  runId: string;
  /** Approval id the broker minted (AUTO or CONFIRMED), ALREADY CONSUMED by the ToolGate. A provider REFUSES any non-READ call when this is null. */
  approvalId: string | null;
  principal: Principal;
  signal?: AbortSignal;
  audit(event: ControlAuditEvent): void;
}
export interface EffectContext { appName?: string; targetLabel?: string; targetRole?: string; url?: string; text?: string; argsFromUntrusted?: boolean; untrustedArgKeys?: string[]; recipients?: number }
export interface EffectHint { tier: RiskTier; reasons: string[]; context?: EffectContext }
export interface ToolProvider {
  providerId: string;
  source: ToolSource;
  listTools(ctx: { tenantId: string }): Promise<ToolDescriptor[]>;
  /** Called ONLY by the ToolGate (WP1). */
  execute(call: ToolCall, ctx: ToolExecContext): Promise<ToolObservation>;
  /** Provider-specific floor for THIS call (for example, type_text containing '\n' is YELLOW). Never lowers the tier. */
  classifyCall?(call: ToolCall, descriptor: ToolDescriptor): EffectHint;
  /** Current state for the observe step: the front app plus a compact AX outline, a page aria snapshot, and so on. Always untrusted. */
  observe?(ctx: { tenantId: string; signal?: AbortSignal }): Promise<ToolObservation>;
  /** Deterministic phrase frames owned by the provider (no LLM). Return calls ONLY when every required argument is
   *  bound from the utterance itself; otherwise return null. */
  grammar?(input: { tenantId: string; userId: string; utterance: string }): Promise<ToolCall[] | null>;
  status?(): Promise<{ available: boolean; state: 'LIVE' | 'DISABLED' | 'CONFIG_HOLD' | 'UNSUPPORTED'; detail: string }>;
  shutdown?(): Promise<void>;      // kill switch: close sessions, browsers and child processes
}
export interface EffectVerdict { tier: RiskTier; reasons: string[]; reversible: boolean; externalWrite: boolean; movesMoney: boolean; actionClass: string }
export interface EffectModel { classify(descriptor: ToolDescriptor, call: ToolCall, context?: EffectContext): EffectVerdict }

// ── Proposals and the broker (the ONE confirmation authority) ─────────────────────────────────────────
export type PlannerSource = 'grammar' | 'retrieval' | 'local_llm' | 'legacy_lane' | 'external_agent' | 'ui';
export type ProposalStatus = 'PENDING' | 'CONFIRMED' | 'CANCELLED' | 'EXPIRED' | 'EXECUTED' | 'FAILED' | 'REFUSED' | 'SUPERSEDED';
export interface ActionProposal {
  proposalId: string;
  tenantId: string;
  userId: string;
  conversationId: string | null;
  origin: string;                  // continuation key: 'agent' | 'mac-control' | 'comms-release' | 'credential-login' | 'grant' | 'pursue' | …
  runId: string | null;
  toolCall: ToolCall;
  argsHash: string;                // sha256Hex(canonicalJson({toolId, args})), bound at propose time
  riskTier: RiskTier;
  actionClass: string;
  summary: string;                 // what Solomon says and shows; contains exact targets; NEVER a reply-grammar phrase
  evidence?: ToolObservation['evidence'];
  challenge: string | null;        // RED only: two words the owner must say ("confirm amber river") or type
  requester: Principal;
  plannerSource: PlannerSource;
  untrustedInputsUsed: boolean;
  createdAt: string;
  expiresAt: string;
  status: ProposalStatus;
}
export function argsHashOf(call: Pick<ToolCall, 'toolId' | 'args'>): string { return sha256Hex(canonicalJson({ toolId: call.toolId, args: call.args })); }
export interface ProposeInput {
  tenantId: string; userId: string; conversationId: string | null; origin: string; runId?: string | null;
  toolCall: ToolCall; descriptor: ToolDescriptor; verdict: EffectVerdict; summary: string;
  evidence?: ActionProposal['evidence']; requester: Principal; plannerSource: PlannerSource; untrustedInputsUsed?: boolean;
}
export type ProposeDecision =
  | { kind: 'AUTO_APPROVED'; approvalId: string; reason: 'read' | 'direct_command' | 'graduated' }
  | { kind: 'PROPOSED'; proposal: ActionProposal; spoken: string }
  | { kind: 'NEEDS_OWNER'; spoken: string }
  | { kind: 'REFUSED'; reason: string; spoken: string };
export type ReplyOutcome = 'NOT_A_REPLY' | 'NO_PENDING' | 'CONFIRMED' | 'CANCELLED' | 'NEEDS_OWNER' | 'NEEDS_CHALLENGE' | 'EXPIRED' | 'DISARMED' | 'RATE_LIMITED' | 'AMBIGUOUS' | 'AUDIT_UNAVAILABLE';
export interface ContinuationResult { spoken: string; status: 'EXECUTED' | 'FAILED' | 'AWAITING_CONFIRMATION' | 'NEEDS_INFO' | 'REFUSED'; verified: boolean; data?: unknown }
export type ProposalContinuation = (proposal: ActionProposal, approvalId: string, principal: Principal) => Promise<ContinuationResult>;
export interface ReplyResult { outcome: ReplyOutcome; proposal?: ActionProposal; spoken: string; continuation?: ContinuationResult }
export interface ActionBroker {
  propose(input: ProposeInput): Promise<ProposeDecision>;
  /** A spoken or typed reply in a conversation. Resolves AT MOST ONE proposal. */
  resolveReply(input: { tenantId: string; userId: string; conversationId: string | null; utterance: string; principal: Principal }): Promise<ReplyResult>;
  confirmById(input: { tenantId: string; proposalId: string; principal: Principal; typedChallenge?: string }): Promise<ReplyResult>;
  cancel(input: { tenantId: string; proposalId: string; principal: Principal; reason?: string }): Promise<boolean>;
  /** Single use: true exactly once for an unexpired approval id minted for this toolId and argsHash. */
  consumeApproval(input: { tenantId: string; approvalId: string; toolId: string; argsHash: string }): { ok: boolean; reason: string };
  markOutcome(input: { tenantId: string; proposalId: string | null; approvalId: string; actionClass: string; status: 'EXECUTED' | 'FAILED'; verified: boolean; detail: string }): Promise<void>;
  registerContinuation(origin: string, fn: ProposalContinuation): void;
  isArmed(tenantId: string): boolean;
  setArmed(input: { tenantId: string; armed: boolean; principal: Principal; reason: string }): { ok: boolean; spoken: string };
  pending(tenantId: string, userId?: string): ActionProposal[];
}
/** The single execution choke point. It recomputes the EffectModel verdict, consumes the approval, runs the provider and writes the audit. */
export interface ToolGate {
  execute(input: { tenantId: string; userId: string; runId: string; call: ToolCall; approvalId: string | null; principal: Principal; signal?: AbortSignal }): Promise<ToolObservation>;
}
export interface PrincipalVerifier {
  /** For /api/conversation/turn: hash the RAW body.userText, before any transcript correction. */
  fromTurn(input: { req: Request; tenantId: string; userId: string; mode: 'voice' | 'text'; rawUserText: string }): Principal;
  /** For every other route (confirm-by-id, settings, MCP/goals mutations, legacy commit routes). */
  fromHttpRequest(req: Request, ids: { tenantId: string; userId: string }): Principal;
  /** Single-use consumption of an attestation decision for a COMMIT; false if it was already consumed. */
  consumeDecision(decisionId: string): boolean;
}
/** Helper for routes owned by other packages. With no verifier registered, this answers 503 (fail closed). */
export function requireOperatorTyped(req: Request, ids: { tenantId: string; userId: string }):
  | { ok: true; principal: Principal }
  | { ok: false; status: 403 | 503; error: 'operator_principal_required' | 'authority_unavailable' } {
  const verifier = getControlService<PrincipalVerifier>(CS_KEYS.principal);
  if (!verifier) return { ok: false, status: 503, error: 'authority_unavailable' };
  const principal = verifier.fromHttpRequest(req, ids);
  return principal.kind === 'operator_typed' ? { ok: true, principal } : { ok: false, status: 403, error: 'operator_principal_required' };
}

// ── Catalog, planner and agent ────────────────────────────────────────────────────────────────────────
export interface ToolCatalog {
  list(tenantId: string, opts?: { includeDisabled?: boolean }): Promise<ToolDescriptor[]>;
  get(tenantId: string, toolId: string): Promise<ToolDescriptor | null>;
  search(tenantId: string, text: string, k: number, opts?: { goalKeywords?: string[] }): Promise<Array<{ descriptor: ToolDescriptor; score: number }>>;
  providerFor(toolId: string): ToolProvider | null;
  invalidate(tenantId?: string): void;
}
export interface PlannerModel {
  available(): Promise<{ ok: boolean; model: string | null; degraded: boolean; detail: string }>;
  generate(params: { prompt: string; system?: string; schema: JsonSchema; timeoutMs: number }): Promise<{ ok: boolean; value: unknown; model: string; latencyMs: number; error?: string }>;
}
export interface AppDirectory {
  listInstalledApps(): Promise<string[]>;
  resolveApp(spoken: string): Promise<{ app: string | null; candidates: string[]; score: number }>;
}
export type AgentStatus = 'COMPLETED' | 'AWAITING_CONFIRMATION' | 'NEEDS_INFO' | 'NEEDS_OWNER' | 'REFUSED' | 'NO_TOOL' | 'FAILED' | 'DISARMED';
export interface AgentTurnInput { tenantId: string; userId: string; conversationId: string | null; utterance: string; mode: 'voice' | 'text'; principal: Principal; regexRoute?: string | null }
export interface AgentStepRecord { call: ToolCall; tier: RiskTier; observation?: ToolObservation; proposalId?: string | null; approvalId?: string | null }
export interface AgentTurnResult { status: AgentStatus; spoken: string; runId: string; steps: AgentStepRecord[]; proposal?: ActionProposal; plannerSource: PlannerSource | 'none'; plannerModel: string | null; verified: boolean; servesGoalId?: string | null }
export interface AgentLoop {
  /** Deterministic and cheap: should the control surface own this utterance instead of the legacy route? */
  claims(input: { tenantId: string; utterance: string; regexRoute?: string | null }): Promise<{ claimed: boolean; reason: string }>;
  runTurn(input: AgentTurnInput): Promise<AgentTurnResult>;
}
export interface ControlTurnResult { handled: true; kind: 'reply' | 'agent' | 'arming' | 'owner_required'; spoken: string; executed: boolean; verified: boolean; status: string; proposal?: ActionProposal | null; runId?: string | null }
export interface ControlTurnInterceptor {
  intercept(input: { tenantId: string; userId: string; conversationId: string | null; utterance: string; mode: 'voice' | 'text'; principal: Principal; regexRoute: string | null }): Promise<ControlTurnResult | null>;
}

// ── Goals ─────────────────────────────────────────────────────────────────────────────────────────────
export type GoalStatus = 'active' | 'paused' | 'done' | 'dropped';
export interface GoalSummary { goalId: string; title: string; horizon: string | null; dueAt: string | null; priority: number; status: GoalStatus; keywords: string[] }
export interface GoalContextProvider {
  activeGoals(tenantId: string, userId: string, limit?: number): Promise<GoalSummary[]>;
  recordOutcome(input: { tenantId: string; userId: string; goalId: string; runId: string; outcome: 'advanced' | 'failed' | 'neutral'; note: string }): Promise<void>;
}

// ── Events ────────────────────────────────────────────────────────────────────────────────────────────
export type ControlEventType = 'proposal.created' | 'proposal.resolved' | 'arming.changed' | 'run.updated' | 'tool.executed' | 'catalog.changed' | 'goal.changed' | 'reminder.due';
export interface ControlEvent { type: ControlEventType; tenantId: string; at: string; data: Record<string, unknown> }
export interface ControlEventBus { publish(event: ControlEvent): void; subscribe(tenantId: string, fn: (event: ControlEvent) => void): () => void }

// ── Service registry (process-wide) and the per-turn principal context ────────────────────────────────
export const CS_KEYS = Object.freeze({
  broker: 'authority.broker',             // ActionBroker           (WP1)
  gate: 'authority.gate',                 // ToolGate               (WP1)
  principal: 'authority.principal',       // PrincipalVerifier      (WP1)
  effect: 'authority.effect',             // EffectModel            (WP1)
  events: 'authority.events',             // ControlEventBus        (WP1)
  catalog: 'agent.catalog',               // ToolCatalog            (WP2)
  agent: 'agent.loop',                    // AgentLoop              (WP2)
  plannerModel: 'agent.plannerModel',     // PlannerModel           (WP2)
  appDirectory: 'actuators.appDirectory', // AppDirectory           (WP3)
  goals: 'goals.context',                 // GoalContextProvider    (WP5)
  interceptor: 'turn.interceptor',        // ControlTurnInterceptor (WP5)
});
type Registry = { services: Map<string, unknown>; providers: Map<string, ToolProvider>; als: AsyncLocalStorage<Principal> };
const REG_SYMBOL = Symbol.for('solomon.controlSurface.registry.v2');
function registry(): Registry {
  const g = globalThis as unknown as Record<symbol, Registry | undefined>;
  if (!g[REG_SYMBOL]) g[REG_SYMBOL] = { services: new Map(), providers: new Map(), als: new AsyncLocalStorage<Principal>() };
  return g[REG_SYMBOL] as Registry;
}
export function registerControlService<T>(key: string, impl: T): void { registry().services.set(key, impl); }
export function getControlService<T>(key: string): T | undefined { return registry().services.get(key) as T | undefined; }
export function registerToolProvider(provider: ToolProvider): void { registry().providers.set(provider.providerId, provider); }
export function unregisterToolProvider(providerId: string): void { registry().providers.delete(providerId); }
export function listToolProviders(): ToolProvider[] { return [...registry().providers.values()]; }
export function runWithTurnPrincipal<T>(principal: Principal, fn: () => T): T { return registry().als.run(principal, fn); }
/** undefined means there is no HTTP turn context (an internal caller or a test), so legacy semantics apply. HTTP turns ALWAYS set one. */
export function currentTurnPrincipal(): Principal | undefined { return registry().als.getStore(); }
export function resetControlSurfaceForTests(): void { const r = registry(); r.services.clear(); r.providers.clear(); }
