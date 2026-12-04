// TOOL GATE (WP1, contract cs-v2 §C5): the ONLY path to provider.execute().
//
//   1. Resolve the descriptor (the CS_KEYS.catalog service when registered, otherwise provider.listTools).
//   2. Recompute the EffectModel verdict for THIS call. PROHIBITED → REFUSED. A verdict higher than the one
//      the approval was minted for → REFUSED (the call escalated after it was approved).
//   3. Non-READ and private-READ calls consume a broker approval bound to {toolId, argsHash}. A null,
//      mismatched, expired or reused approval → REFUSED with ZERO provider calls. A money-tier call
//      (SOLOMON_MONEY_POLICY=spoken-second-confirm) needs the 'money_confirmed' approval of its spoken
//      second confirmation; any other approval → REFUSED.
//   4. Validate args against the descriptor's inputSchema (a minimal JSON-schema subset).
//   5. Execute under an AbortSignal a disarm aborts, then audit 'tool.executed' and publish the event.
// Nothing here trusts the provider's own claims: the observation text is clamped and `verified` is passed
// through only as the provider reported it (the provider must have OBSERVED the post-condition).

import {
  CS_KEYS, RISK_ORDER, argsHashOf, getControlService, listToolProviders,
  type ControlAuditEvent, type ControlEventBus, type EffectModel, type EffectVerdict, type JsonSchema, type Principal,
  type ToolCall, type ToolCatalog, type ToolDescriptor, type ToolGate, type ToolObservation, type ToolProvider,
} from '../contracts.js';
import type { ControlAudit } from './control-audit.js';
import type { DefaultActionBroker } from './broker.js';
import { isMoneyVerdict } from './money-policy.js';

const OBSERVATION_TEXT_MAX = 4000;

// ── Minimal JSON-schema validation (type, required, enum, string/number bounds, items, properties) ──────
function typeOfValue(v: unknown): string {
  if (v === null) return 'null';
  if (Array.isArray(v)) return 'array';
  if (typeof v === 'number') return Number.isInteger(v) ? 'integer' : 'number';
  return typeof v;
}

function typeMatches(value: unknown, want: string): boolean {
  const actual = typeOfValue(value);
  if (want === 'number') return actual === 'number' || actual === 'integer';
  return actual === want;
}

export function validateArgs(value: unknown, schema: JsonSchema | undefined, path = 'args', depth = 0): string[] {
  if (!schema || typeof schema !== 'object' || depth > 8) return [];
  const s = schema as Record<string, unknown>;
  const errors: string[] = [];
  const types = Array.isArray(s.type) ? (s.type as unknown[]).map(String) : typeof s.type === 'string' ? [s.type] : [];
  if (types.length > 0 && !types.some((t) => typeMatches(value, t))) {
    return [`${path}: expected ${types.join('|')}, got ${typeOfValue(value)}`];
  }
  if (Array.isArray(s.enum) && !(s.enum as unknown[]).some((e) => e === value)) errors.push(`${path}: not one of the allowed values`);
  if ('const' in s && s.const !== value) errors.push(`${path}: must equal the constant value`);
  if (typeof value === 'string') {
    if (typeof s.minLength === 'number' && value.length < s.minLength) errors.push(`${path}: shorter than ${s.minLength}`);
    if (typeof s.maxLength === 'number' && value.length > s.maxLength) errors.push(`${path}: longer than ${s.maxLength}`);
    if (typeof s.pattern === 'string') { try { if (!new RegExp(s.pattern, 'u').test(value)) errors.push(`${path}: does not match the pattern`); } catch { /* an invalid pattern is not enforced */ } }
  }
  if (typeof value === 'number') {
    if (typeof s.minimum === 'number' && value < s.minimum) errors.push(`${path}: below ${s.minimum}`);
    if (typeof s.maximum === 'number' && value > s.maximum) errors.push(`${path}: above ${s.maximum}`);
    if (typeof s.exclusiveMinimum === 'number' && value <= s.exclusiveMinimum) errors.push(`${path}: not above ${s.exclusiveMinimum}`);
    if (typeof s.exclusiveMaximum === 'number' && value >= s.exclusiveMaximum) errors.push(`${path}: not below ${s.exclusiveMaximum}`);
  }
  if (Array.isArray(value)) {
    if (typeof s.minItems === 'number' && value.length < s.minItems) errors.push(`${path}: fewer than ${s.minItems} items`);
    if (typeof s.maxItems === 'number' && value.length > s.maxItems) errors.push(`${path}: more than ${s.maxItems} items`);
    if (s.items && typeof s.items === 'object' && !Array.isArray(s.items)) value.forEach((item, i) => errors.push(...validateArgs(item, s.items as JsonSchema, `${path}[${i}]`, depth + 1)));
  }
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const obj = value as Record<string, unknown>;
    const props = (s.properties && typeof s.properties === 'object') ? s.properties as Record<string, JsonSchema> : {};
    for (const req of Array.isArray(s.required) ? (s.required as unknown[]).map(String) : []) {
      if (!(req in obj) || obj[req] === undefined) errors.push(`${path}.${req}: required`);
    }
    for (const [key, sub] of Object.entries(props)) if (key in obj && obj[key] !== undefined) errors.push(...validateArgs(obj[key], sub, `${path}.${key}`, depth + 1));
    if (s.additionalProperties === false) {
      for (const key of Object.keys(obj)) if (!(key in props)) errors.push(`${path}.${key}: not allowed`);
    }
  }
  return errors;
}

export interface ToolGateDeps {
  broker: () => DefaultActionBroker | undefined;
  effect: () => EffectModel | undefined;
  audit: ControlAudit;
  events: ControlEventBus;
  nowIso: () => string;
  providers?: () => ToolProvider[];
  catalog?: () => ToolCatalog | undefined;
}

function refused(text: string, provenance = 'control-surface'): ToolObservation {
  return { status: 'REFUSED', text, untrusted: false, provenance, verified: false };
}

function combineSignals(signals: Array<AbortSignal | undefined>): AbortSignal | undefined {
  const present = signals.filter((s): s is AbortSignal => !!s);
  if (present.length === 0) return undefined;
  if (present.length === 1) return present[0];
  const controller = new AbortController();
  for (const s of present) {
    if (s.aborted) { controller.abort(s.reason); break; }
    s.addEventListener('abort', () => controller.abort(s.reason), { once: true });
  }
  return controller.signal;
}

export class DefaultToolGate implements ToolGate {
  private readonly providers: () => ToolProvider[];
  private readonly catalog: () => ToolCatalog | undefined;
  constructor(private readonly deps: ToolGateDeps) {
    this.providers = deps.providers ?? listToolProviders;
    this.catalog = deps.catalog ?? (() => getControlService<ToolCatalog>(CS_KEYS.catalog));
  }

  private async resolve(tenantId: string, toolId: string): Promise<{ descriptor: ToolDescriptor; provider: ToolProvider } | null> {
    const catalog = this.catalog();
    if (catalog) {
      try {
        const descriptor = await catalog.get(tenantId, toolId);
        const provider = descriptor ? (catalog.providerFor(toolId) ?? this.providers().find((p) => p.providerId === descriptor.providerId) ?? null) : null;
        if (descriptor && provider) return { descriptor, provider };
      } catch { /* fall through to the providers */ }
    }
    for (const provider of this.providers()) {
      let tools: ToolDescriptor[] = [];
      try { tools = await provider.listTools({ tenantId }); } catch { continue; }
      const descriptor = tools.find((t) => t.toolId === toolId);
      if (descriptor) return { descriptor, provider };
    }
    return null;
  }

  async execute(input: { tenantId: string; userId: string; runId: string; call: ToolCall; approvalId: string | null; principal: Principal; signal?: AbortSignal }): Promise<ToolObservation> {
    const { tenantId, call } = input;
    const toolId = String(call?.toolId ?? '');
    const argsHash = argsHashOf({ toolId, args: call?.args ?? {} });
    const auditBase = { tenantId, userId: input.userId, toolId, argsHash, approvalId: input.approvalId, principal: input.principal };
    const refuse = (reason: string, text: string, tier: EffectVerdict['tier'] | null = null): ToolObservation => {
      this.deps.audit.record({ ...auditBase, event: 'tool.refused', tier, status: 'REFUSED', reason });
      return refused(text);
    };

    const broker = this.deps.broker();
    const effect = this.deps.effect();
    if (!broker || !effect) return refuse('authority_unavailable', 'The control authority is not available, so I did not run that.');
    const resolved = await this.resolve(tenantId, toolId);
    if (!resolved) return refuse('unknown_tool', `I don't have a tool called ${toolId.slice(0, 60)}.`);
    const { descriptor, provider } = resolved;
    if (!descriptor.enabled) return refuse('tool_disabled', `${descriptor.title} is turned off.`);

    const verdict = effect.classify(descriptor, { toolId, args: call.args ?? {} });
    if (verdict.tier === 'PROHIBITED') return refuse('prohibited', 'That step is one I never perform. I stopped right before it so you can finish it yourself.', verdict.tier);
    if (verdict.tier !== 'READ' && !broker.isArmed(tenantId)) return refuse('disarmed', 'Device control is stood down.', verdict.tier);

    const needsApproval = verdict.tier !== 'READ' || descriptor.touchesPrivateData;
    if (needsApproval) {
      const approved = broker.approvalVerdict(input.approvalId);
      if (approved && RISK_ORDER[verdict.tier] > RISK_ORDER[approved.tier]) {
        return refuse('tier_escalated', `That step became riskier (${verdict.tier}) than what was approved (${approved.tier}), so I did not run it.`, verdict.tier);
      }
      // A money-tier call (SOLOMON_MONEY_POLICY=spoken-second-confirm) runs only on the approval its yes + spoken
      // second confirmation minted, whatever verdict another approval was minted for.
      const money = isMoneyVerdict(verdict);
      const consumed = broker.consumeApproval({ tenantId, approvalId: String(input.approvalId ?? ''), toolId, argsHash, ...(money ? { requireMoney: true } : {}) });
      if (!consumed.ok) {
        return refuse(consumed.reason, consumed.reason === 'money_second_confirmation_required'
          ? 'That moves money and has not had your spoken second confirmation, so I did not run it.'
          : 'That action has no valid approval, so I did not run it.', verdict.tier);
      }
    }

    const errors = validateArgs(call.args ?? {}, descriptor.inputSchema);
    if (errors.length > 0) return refuse('invalid_args', `The arguments for ${descriptor.title} are invalid: ${errors.slice(0, 3).join('; ')}`.slice(0, 300), verdict.tier);

    const run = broker.openRun(tenantId, combineSignals([input.signal, broker.signalForApproval(input.approvalId)]));
    let observation: ToolObservation;
    try {
      observation = await provider.execute({ toolId, args: call.args ?? {}, servesGoalId: call.servesGoalId ?? null, rationale: call.rationale, expect: call.expect ?? null }, {
        tenantId, userId: input.userId, runId: input.runId,
        approvalId: needsApproval ? input.approvalId : (input.approvalId ?? null),
        principal: input.principal,
        signal: run.controller.signal,
        audit: (event: ControlAuditEvent) => {
          this.deps.audit.record({ ...auditBase, event: `tool.${String(event?.kind ?? 'event').slice(0, 40)}`, proposalId: event?.proposalId ?? null, tier: verdict.tier, status: 'NOTE', preview: event?.detail ?? null });
        },
      });
    } catch (error) {
      observation = { status: 'FAILED', text: `The ${descriptor.title} step failed: ${error instanceof Error ? error.message : String(error)}`, untrusted: false, provenance: descriptor.providerId, verified: false };
    } finally {
      run.close();
    }
    const safe: ToolObservation = {
      ...observation,
      text: String(observation?.text ?? '').slice(0, OBSERVATION_TEXT_MAX),
      verified: observation?.verified === true,
      untrusted: observation?.untrusted === true || descriptor.untrustedDescription === true,
    };
    this.deps.audit.record({ ...auditBase, event: 'tool.executed', tier: verdict.tier, status: safe.status, reason: safe.status === 'OK' ? 'ok' : 'not_ok', verified: safe.verified, preview: safe.text });
    this.deps.events.publish({ type: 'tool.executed', tenantId, at: this.deps.nowIso(), data: { toolId, runId: input.runId, status: safe.status, verified: safe.verified, tier: verdict.tier } });
    return safe;
  }
}

export function createToolGate(deps: ToolGateDeps): DefaultToolGate {
  return new DefaultToolGate(deps);
}
