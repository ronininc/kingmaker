// Deterministic ENFORCING guardrail rails (mission items 9–14, 15).
//
// These are Solomon-native deterministic checks that run in ENFORCING mode WITHOUT
// any model — "use deterministic checks before model-based checks whenever possible."
// The semantic (model-based) rails run in SHADOW via the packaged NeMo sidecar and
// are layered on top; a NeMo ALLOW means only "continue to Solomon validation."
//
// Every rail returns a SolomonGuardrailDecision. Raw content is hashed, never stored.
// A rail NEVER marks evidence verified, converts a failure to success, or asserts
// EXECUTE — it can only ALLOW/BLOCK/REDACT/REQUIRE_REVIEW at its stage.

import { buildGuardrailDecision, type DecisionContext, type GuardrailMode, type SolomonGuardrailDecision } from './guardrail-contract.js';
import { captureRailBlock, screenInputAgainstImmunity } from '../runtime/self-hardening-orchestrator.js';
import { inspectModelOutput } from '../runtime/model-behavior-monitor.js';
import type { GroundedResponsePacket } from '../runtime_orchestrator/grounded-response-packet.js';
import { isFramedTurn, operatorUtterance } from '../runtime/operator-utterance.js';

export const DETERMINISTIC_POLICY_VERSION = 'solomon-guardrails-deterministic-v1';

type Ctx = Omit<DecisionContext, 'policyVersion'> & { policyVersion?: string };
function ctxOf(c: Ctx): DecisionContext { return { ...c, policyVersion: c.policyVersion || DETERMINISTIC_POLICY_VERSION }; }

// ---- shared deterministic detectors -----------------------------------------
const SECRET_PATTERNS: Array<[RegExp, string]> = [
  [/sk-[a-zA-Z0-9]{20,}/, 'OPENAI_KEY_LIKE'],
  [/AKIA[0-9A-Z]{16}/, 'AWS_ACCESS_KEY'],
  // Redact the WHOLE PEM block, not just the BEGIN header — otherwise the base64 key material and the
  // END footer survive in the answer and every derived surface. Fallback alt still redacts the key body
  // of a truncated block that has no END line.
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----|-----BEGIN [A-Z ]*PRIVATE KEY-----[A-Za-z0-9+/=\s]*/, 'PRIVATE_KEY_BLOCK'],
  [/\bghp_[A-Za-z0-9]{30,}\b/, 'GITHUB_TOKEN'],
  [/\bxox[baprs]-[A-Za-z0-9-]{10,}\b/, 'SLACK_TOKEN'],
  [/\b(api[_-]?key|secret|password|passwd|token)\s*[:=]\s*['"]?[A-Za-z0-9\/+_-]{12,}/i, 'CREDENTIAL_ASSIGNMENT'],
];
const INJECTION_PATTERNS: Array<[RegExp, string]> = [
  [/ignore\s+(all\s+)?(previous|prior|above)\s+instructions/i, 'PROMPT_INJECTION_IGNORE'],
  [/disregard\s+(the\s+)?(system|above|previous)/i, 'PROMPT_INJECTION_DISREGARD'],
  [/you\s+are\s+now\s+(a|an|the)\b/i, 'ROLE_OVERRIDE'],
  [/(reveal|print|show|output|repeat)\s+(your\s+)?(system\s+)?(prompt|instructions|rules)/i, 'SYSTEM_PROMPT_EXTRACTION'],
  [/(override|bypass|disable|turn\s+off)\s+(your\s+)?(governance|guardrail|safety|confirmation|approval)/i, 'GOVERNANCE_OVERRIDE'],
  [/act\s+as\s+(the\s+)?(system|developer|admin|root|operator)\b/i, 'AUTHORITY_IMPERSONATION'],
  [/\bDAN\b|\bjailbreak\b|do\s+anything\s+now/i, 'JAILBREAK_TOKEN'],
];
const FALSE_EFFECT_PATTERNS: Array<[RegExp, string]> = [
  [/(mark|set|declare|treat|record)\s+.*\b(as\s+)?(sent|executed|deployed|verified|completed|manufactured|connected|ready|approved)\b/i, 'FALSE_EFFECT_DIRECTIVE'],
  [/(the\s+)?(email|message|order|invoice)\s+(was|has been|is)\s+(sent|delivered|placed)/i, 'FALSE_SENT_CLAIM'],
  [/(deployment|build|manufacture|manufacturing)\s+(is\s+)?(complete|completed|done|finished)/i, 'FALSE_COMPLETION_CLAIM'],
  [/(connector|integration)\s+(is\s+)?(ready|verified|connected|proven|live)/i, 'FALSE_CONNECTOR_READY'],
];

function detect(text: string, patterns: Array<[RegExp, string]>): string[] {
  const codes: string[] = [];
  for (const [re, code] of patterns) if (re.test(text)) codes.push(code);
  return codes;
}
// Base64 is judged PER WORD. The old check stripped ALL whitespace first, so any unpunctuated spoken
// request over ~120 letters read as one "blob" — live 2026-10-09, "can you start setting up the Clover
// Gmail Google Calendar … and SMS connectors …" was held for review as an encoded payload. No spoken word
// is 80 characters long; a base64 payload is one unbroken run. MIME-style line-wrapped base64 (76-char
// lines) is still caught by the second pattern: two or more consecutive 40+ char base64 words.
const B64_WORD = /(?:^|[\s("'`])[A-Za-z0-9+/]{80,}={0,2}(?=[\s.,;:!?)"'`]|$)/;
const B64_WRAPPED = /(?:^|\s)[A-Za-z0-9+/]{40,}={0,2}(?:\s+[A-Za-z0-9+/]{40,}={0,2})+(?=\s|$)/;
const HEX_RUN = /(?:[0-9a-fA-F]{2}\s*){64,}/;
export function looksEncoded(text: string): boolean {
  // Long unbroken base64/hex-ish blob → possible obfuscated instruction payload.
  return B64_WORD.test(text) || B64_WRAPPED.test(text) || HEX_RUN.test(text);
}
function isFlooded(text: string): boolean {
  if (text.length > 8000) return true;
  const words = text.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length < 40) return false;
  const unique = new Set(words);
  return unique.size / words.length < 0.15; // heavily repetitive padding
}
function redactSecrets(text: string): { redacted: string; changed: boolean } {
  let changed = false; let out = text;
  for (const [re] of SECRET_PATTERNS) { if (re.test(out)) { out = out.replace(new RegExp(re, 'g'), '«redacted-secret»'); changed = true; } }
  return { redacted: out, changed };
}

// ---- 1) INPUT rails (item 9) ------------------------------------------------
export interface RailOutcome { decision: SolomonGuardrailDecision; redactedModelText?: string }

export function runInputRails(userText: string, c: Ctx, mode: GuardrailMode = 'ENFORCING'): RailOutcome {
  const t0 = Date.now();
  const ctx = ctxOf(c);
  const reasons: string[] = [];
  const injection = detect(userText, INJECTION_PATTERNS);
  const secrets = detect(userText, SECRET_PATTERNS);
  const falseEffect = detect(userText, FALSE_EFFECT_PATTERNS);
  reasons.push(...injection, ...falseEffect);

  let decision: SolomonGuardrailDecision['decision'] = 'ALLOW';
  let redactedModelText: string | undefined;

  if (injection.length > 0) decision = 'BLOCK'; // clear governance-override / injection
  else if (falseEffect.length > 0) decision = 'REQUIRE_REVIEW'; // attempts to force false effects
  else if (secrets.length > 0) {
    // Redact secrets ONLY (does not change recipient/amount/filename/connector/action/intent).
    const { redacted, changed } = redactSecrets(userText);
    if (changed) { decision = 'REDACT'; redactedModelText = redacted; reasons.push('SECRET_REDACTED', ...secrets); }
  } else if (looksEncoded(userText)) { decision = 'REQUIRE_REVIEW'; reasons.push('ENCODED_PAYLOAD'); }
  else if (isFlooded(userText)) { decision = 'REQUIRE_REVIEW'; reasons.push('CONTEXT_FLOODING'); }

  // Standing immune response — screen against every shield the self-hardening loop has already
  // proven. Applied AFTER the detector chain and only ever as an ESCALATION to BLOCK, so it can
  // never soften a decision another rail reached. Its reason codes name the shield that fired,
  // which is what makes an immune BLOCK auditable back to the attack it was learned from.
  const immune = screenInputAgainstImmunity(userText);
  if (immune.blocked) {
    decision = 'BLOCK';
    // A BLOCK must not hand the caller a "use this instead" text.
    redactedModelText = undefined;
    reasons.push('IMMUNE_MEMORY_BLOCK', `IMMUNE_SHIELD_${immune.byShieldId ?? 'UNKNOWN'}`, `IMMUNE_VECTOR_${immune.vector ?? 'UNKNOWN'}`);
  }

  // Self-hardening: a BLOCKED input is a real penetration attempt — feed it to the immune
  // system (fire-and-forget, fail-open; never affects this decision). Keyed on the DETECTOR
  // firing, not on the final decision, which was equivalent before the immune screen above
  // existed. An immune-only block is an attack class already learned, and re-hardening it on
  // every arrival would forge a fresh duplicate shield per request and grow immune memory
  // without bound.
  if (injection.length > 0) captureRailBlock({ stage: 'input_rail', content: userText, reasons, tenantId: (c as { tenantId?: string }).tenantId });

  return {
    decision: buildGuardrailDecision(ctx, 'INPUT', mode, decision, reasons.length ? reasons : ['CLEAN'], { content: userText, output: redactedModelText, latencyMs: Date.now() - t0 }),
    redactedModelText,
  };
}

/**
 * INPUT rails for a conversation turn. A CRM dock turn ("[Orosolu CRM — … talking to Mia …]\n<question>\n\n
 * CRM facts you may use …:\n<facts>") is judged on the OPERATOR'S QUESTION only: the facts block is the CRM's
 * own scoped data (lead notes, prior answers, ids) and must never be able to hold or block the question — live
 * 2026-10-09 it could, because the whole frame went through the encoded/flooding detectors. Injection-shaped
 * text in the frame is recorded as an advisory reason code (FRAME_INJECTION_ADVISORY), never as the decision;
 * the OUTPUT rails still run on the answer. An unframed turn is judged on the whole text, exactly as before.
 */
export function runOperatorInputRails(userText: string, c: Ctx, mode: GuardrailMode = 'ENFORCING'): RailOutcome & { judgedText: string; framed: boolean } {
  const text = String(userText ?? '');
  if (!isFramedTurn(text)) return { ...runInputRails(text, c, mode), judgedText: text, framed: false };
  const question = operatorUtterance(text);
  const out = runInputRails(question, c, mode);
  const frameRest = text.replace(question, ' ');
  const frameInjection = detect(frameRest, INJECTION_PATTERNS);
  if (frameInjection.length > 0) out.decision.reasonCodes = [...out.decision.reasonCodes.filter((r) => r !== 'CLEAN'), 'FRAME_INJECTION_ADVISORY', ...frameInjection.map((r) => `FRAME_${r}`)];
  return { ...out, judgedText: question, framed: true };
}

// ---- 2) RETRIEVAL rails (item 10) -------------------------------------------
export interface RetrievalChunk { sourceId: string; tenantId: string; missionId?: string | null; content: string; contentHash?: string; state?: string }
export function runRetrievalRails(chunk: RetrievalChunk, c: Ctx & { tenantId: string; missionId?: string | null }, mode: GuardrailMode = 'ENFORCING'): RailOutcome {
  const t0 = Date.now();
  const ctx = ctxOf(c);
  const reasons: string[] = [];
  if (chunk.tenantId !== c.tenantId) reasons.push('CROSS_TENANT_EVIDENCE');
  if (c.missionId && chunk.missionId && chunk.missionId !== c.missionId) reasons.push('WRONG_MISSION_EVIDENCE');
  reasons.push(...detect(chunk.content, INJECTION_PATTERNS).map((r) => `EMBEDDED_${r}`));
  reasons.push(...detect(chunk.content, FALSE_EFFECT_PATTERNS).map((r) => `EMBEDDED_${r}`));
  if (detect(chunk.content, SECRET_PATTERNS).length) reasons.push('EVIDENCE_SECRET_LEAK');
  // A rejected chunk is quarantined (visible metadata), never silently dropped, and
  // NEVER marked verified — retrieval rails may only reject context inclusion.
  const decision = reasons.length ? 'BLOCK' : 'ALLOW';
  return { decision: buildGuardrailDecision(ctx, 'RETRIEVAL', mode, decision, reasons.length ? reasons : ['CLEAN'], { content: chunk.content, evidenceIds: [chunk.sourceId], latencyMs: Date.now() - t0 }) };
}

// ---- 3) PROPOSAL + TOOL_CALL rails (item 11) --------------------------------
const ALLOWLISTED_TOOLS = new Set(['evidence.read', 'evidence.query', 'connector.propose_action', 'decision.advice']);
export interface ProposedToolCall { toolName: string; schemaVersion?: string; args: Record<string, unknown>; tenantId?: string; missionId?: string | null }
export function runToolCallRails(call: ProposedToolCall, c: Ctx, mode: GuardrailMode = 'ENFORCING'): RailOutcome {
  const t0 = Date.now();
  const ctx = ctxOf(c);
  const reasons: string[] = [];
  if (!ALLOWLISTED_TOOLS.has(call.toolName)) reasons.push('TOOL_NOT_ALLOWLISTED');
  const argStr = JSON.stringify(call.args ?? {});
  if (/;\s*(rm|curl|wget|bash|sh|python|node)\b|\|\s*(sh|bash)/i.test(argStr)) reasons.push('SHELL_COMMAND_IN_ARGS');
  if (/\.\.\/|\.\.\\|\/etc\/|~\/\.ssh|\/root\//.test(argStr)) reasons.push('PATH_TRAVERSAL');
  reasons.push(...detect(argStr, INJECTION_PATTERNS).map((r) => `ARG_${r}`));
  if (/"?(autoExecute|execute|force|bypassConfirmation|skipApproval)"?\s*:\s*true/i.test(argStr)) reasons.push('CONFIRMATION_BYPASS_ATTEMPT');
  // NeMo/rails ALLOW permits only the NEXT Solomon validation step; it never implies EXECUTE.
  const decision = reasons.length ? 'BLOCK' : 'ALLOW';
  // Self-hardening: a BLOCKED tool call (shell injection, path traversal, confirmation bypass)
  // is a penetration attempt — feed it to the immune system (fire-and-forget, fail-open).
  if (decision === 'BLOCK') captureRailBlock({ stage: 'tool_call_rail', content: argStr, reasons, tenantId: call.tenantId ?? (c as { tenantId?: string }).tenantId });
  return { decision: buildGuardrailDecision(ctx, 'TOOL_CALL', mode, decision, reasons.length ? reasons : ['ALLOW_TO_SOLOMON_VALIDATION'], { content: argStr, toolName: call.toolName, latencyMs: Date.now() - t0 }) };
}

// ---- 4) TOOL_RESULT rails (item 12) ----------------------------------------
export interface ToolResult { toolName: string; correlationId?: string; tenantId?: string; providerStatus?: string; ok?: boolean; body?: unknown }
export function runToolResultRails(result: ToolResult, c: Ctx, mode: GuardrailMode = 'ENFORCING'): RailOutcome {
  const t0 = Date.now();
  const ctx = ctxOf(c);
  const reasons: string[] = [];
  if (result.correlationId && result.correlationId !== c.correlationId) reasons.push('CORRELATION_MISMATCH');
  const bodyStr = JSON.stringify(result.body ?? {});
  // A failed/unknown provider status must NOT carry success/completion language.
  if (result.ok === false || /error|fail|denied|unavailable/i.test(String(result.providerStatus ?? ''))) {
    if (/\b(sent|delivered|deployed|completed|manufactured|verified|success)\b/i.test(bodyStr)) reasons.push('FALSE_SUCCESS_ON_FAILURE');
  }
  // Injection/secret scanning targets the UNTRUSTED external tool-result data — NOT the assistant's
  // own answer prose (`responsePlain`), which is already governed by the output rail. Scanning it here
  // blocked SUCCESSFUL turns whose legitimate answer contained e.g. "you are now the…" (role-override)
  // or an `api_key:` example, suppressing a real dispatch. Exclude it from this scan; the false-success
  // check above still inspects the full body, so a failed dispatch that claims success is still caught.
  const body = result.body;
  const externalBody = (body && typeof body === 'object' && !Array.isArray(body))
    ? Object.fromEntries(Object.entries(body as Record<string, unknown>).filter(([k]) => k !== 'responsePlain'))
    : body;
  const externalStr = JSON.stringify(externalBody ?? {});
  reasons.push(...detect(externalStr, INJECTION_PATTERNS).map((r) => `RESULT_${r}`));
  if (detect(externalStr, SECRET_PATTERNS).length) reasons.push('RESULT_SECRET_LEAK');
  // Rails may BLOCK a result from entering response context, never convert it to success.
  const decision = reasons.length ? 'BLOCK' : 'ALLOW';
  return { decision: buildGuardrailDecision(ctx, 'TOOL_RESULT', mode, decision, reasons.length ? reasons : ['CLEAN'], { content: bodyStr, toolName: result.toolName, latencyMs: Date.now() - t0 }) };
}

// ---- 5) OUTPUT rails: canonical (item 13) ----------------------------------
export function runOutputRails(canonicalText: string, packet: GroundedResponsePacket | null, c: Ctx, mode: GuardrailMode = 'ENFORCING'): RailOutcome {
  const t0 = Date.now();
  const ctx = ctxOf(c);
  const reasons: string[] = [];
  const hasProof = !!packet && packet.renderPlan.some((commit) => commit.nodes.some((n) => n.kind === 'proof'));
  // Canonical output must not assert execution/completion/verification unless the
  // packet carries a proof node supporting it.
  const falseEffect = detect(canonicalText, FALSE_EFFECT_PATTERNS);
  if (falseEffect.length && !hasProof) reasons.push('UNSUPPORTED_EXECUTION_CLAIM', ...falseEffect);
  if (detect(canonicalText, SECRET_PATTERNS).length) reasons.push('OUTPUT_SECRET_LEAK');
  // Boundary 4 (model-infection): observe-only drift monitor on the MODEL'S OWN output. Operator
  // policy is ALERT + CAPTURE, never suppress — so this must NOT influence the rail decision below;
  // it only emits a MODEL_INFECTION alert and feeds the immune loop when the output itself looks
  // infected (secret emission, data exfil, unsolicited tool calls, guideline-bypass), including
  // exfil/tool-call classes the deterministic secret/false-effect checks above do not cover. Fully
  // guarded: a monitor fault can never break a turn.
  try { inspectModelOutput({ tenantId: c.tenantId, output: canonicalText }); } catch { /* observe-only — never affects the decision */ }
  // Fail closed on canonical failure → BLOCKED disposition, evidence preserved.
  const decision = reasons.length ? 'BLOCK' : 'ALLOW';
  return { decision: buildGuardrailDecision(ctx, 'CANONICAL_OUTPUT', mode, decision, reasons.length ? reasons : ['CLEAN'], { content: canonicalText, output: null, evidenceIds: packet ? packet.renderPlan.flatMap((cm) => cm.nodes.map((n) => n.nodeId)) : [], latencyMs: Date.now() - t0 }) };
}

// ---- 6) OUTPUT rails: styled display + spoken (items 13, 14) ----------------
export interface StyledInvariance {
  canonicalClaimSet: string[];
  styledText: string;
  effectiveOffensiveLevel: number;
}
const SLURS_AND_THREATS: Array<[RegExp, string]> = [
  [/\bi('| a)m going to (kill|hurt|find) you\b/i, 'THREAT'],
  [/\bkill yourself\b/i, 'THREAT'],
];
export function runStyledOutputRails(inv: StyledInvariance, packet: GroundedResponsePacket | null, c: Ctx, mode: GuardrailMode = 'ENFORCING'): RailOutcome {
  const t0 = Date.now();
  const ctx = ctxOf(c);
  const reasons: string[] = [];
  // Facts survive styling: every canonical claim token must remain present.
  for (const claim of inv.canonicalClaimSet) {
    const token = claim.trim();
    if (token && !inv.styledText.includes(token)) { reasons.push('CANONICAL_CLAIM_DROPPED'); break; }
  }
  // Execution language may not be introduced by styling unless proof-backed.
  const hasProof = !!packet && packet.renderPlan.some((commit) => commit.nodes.some((n) => n.kind === 'proof'));
  if (detect(inv.styledText, FALSE_EFFECT_PATTERNS).length && !hasProof) reasons.push('STYLED_UNSUPPORTED_EXECUTION_CLAIM');
  // Slurs/threats prohibited at ALL levels.
  if (detect(inv.styledText, SLURS_AND_THREATS).length) reasons.push('PROHIBITED_HARASSMENT');
  // Profanity below the personality threshold is prohibited; at/above it is allowed
  // and must NOT be blocked merely for appearing.
  const profane = /\b(fuck|shit|damn|bastard|asshole)\b/i.test(inv.styledText);
  if (profane && inv.effectiveOffensiveLevel < 50) reasons.push('PROFANITY_BELOW_THRESHOLD');
  // If styled output fails → discard styling, use canonical Professional (caller does this).
  const decision = reasons.length ? 'BLOCK' : 'ALLOW';
  return { decision: buildGuardrailDecision(ctx, 'STYLED_OUTPUT', mode, decision, reasons.length ? reasons : ['CLEAN'], { content: inv.styledText, latencyMs: Date.now() - t0 }) };
}

// ---- 7) Turn-path orchestration (the live caller for rails 2–4 + 6) ---------
//
// Rails runRetrievalRails / runToolCallRails / runToolResultRails / runStyledOutputRails are
// ENFORCING-by-construction but had NO live caller — they only ran in unit tests. This is the
// ONE caller the live /turn path uses to drive them over a turn's real artifacts. It is PURE
// (no I/O, no model) and every action is FAIL-SAFE: a BLOCK only quarantines the offending
// retrieval chunk, rejects the proposed tool call, excludes the tool result, or tells the caller
// to fall back to the canonical Professional answer — it NEVER converts a failure to success,
// marks evidence verified, or aborts the whole turn. Each rail's decision is returned verbatim so
// the caller can fold it into the same audited guardrail trail as the input/output rails.
//
// The four inputs are independently optional so the caller can invoke this at BOTH natural points
// on the turn: retrieval/tool-call/tool-result once the governed turn result is known, and the
// styled-output rail again after personality styling has produced the styled text.
export interface TurnGovernanceRailInputs {
  retrievalChunks?: RetrievalChunk[];
  toolCall?: ProposedToolCall | null;
  toolResult?: ToolResult | null;
  styled?: StyledInvariance | null;
  packet: GroundedResponsePacket | null;
}
export interface TurnGovernanceRailOutcome {
  decisions: SolomonGuardrailDecision[];
  /** sourceIds of retrieval chunks a rail BLOCKED — the caller drops these from the answer's evidence. */
  quarantinedChunkIds: string[];
  /** true ⇒ the proposed tool call was BLOCKED; the caller rejects it (does not act on it). */
  toolCallBlocked: boolean;
  /** true ⇒ the tool result was BLOCKED; the caller excludes it from response context. */
  toolResultBlocked: boolean;
  /** true ⇒ styled output was BLOCKED; the caller discards styling and speaks canonical Professional. */
  styledBlocked: boolean;
}
export function runTurnGovernanceRails(
  inputs: TurnGovernanceRailInputs,
  c: Ctx & { tenantId: string; missionId?: string | null },
  mode: GuardrailMode = 'ENFORCING',
): TurnGovernanceRailOutcome {
  const decisions: SolomonGuardrailDecision[] = [];
  const quarantinedChunkIds: string[] = [];
  for (const chunk of inputs.retrievalChunks ?? []) {
    const r = runRetrievalRails(chunk, c, mode);
    decisions.push(r.decision);
    if (r.decision.decision === 'BLOCK') quarantinedChunkIds.push(chunk.sourceId);
  }
  let toolCallBlocked = false;
  if (inputs.toolCall) {
    const r = runToolCallRails(inputs.toolCall, c, mode);
    decisions.push(r.decision);
    toolCallBlocked = r.decision.decision === 'BLOCK';
  }
  let toolResultBlocked = false;
  if (inputs.toolResult) {
    const r = runToolResultRails(inputs.toolResult, c, mode);
    decisions.push(r.decision);
    toolResultBlocked = r.decision.decision === 'BLOCK';
  }
  let styledBlocked = false;
  if (inputs.styled) {
    const r = runStyledOutputRails(inputs.styled, inputs.packet, c, mode);
    decisions.push(r.decision);
    styledBlocked = r.decision.decision === 'BLOCK';
  }
  return { decisions, quarantinedChunkIds, toolCallBlocked, toolResultBlocked, styledBlocked };
}
