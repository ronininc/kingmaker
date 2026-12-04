// POE — an opt-in, governed EXTERNAL model provider (poe.com's official OpenAI-compatible API).
//
//   POST {base}/chat/completions   Authorization: Bearer <POE_API_KEY>   { model: <Poe bot name>, messages }
//   GET  {base}/models             (optional — only when the operator presses "List models")
//   base = https://api.poe.com/v1
//
// Poe is its OWN provider type ('poe'), never a repoint of OPENAI_BASE_URL (that would hijack the real
// OpenAI lane). Every Poe call — the connector fan-out lane (providers/adapters/poe.ts), the inference
// ladder tier (inference/reasoning-router.ts) and the delegation brain (providers/brain-runner.ts) —
// passes the SAME gate here before a byte leaves the machine:
//   1. operator opt-in: a Poe connector saved ENABLED with a key (Settings → Providers → Poe card);
//   2. network policy STANDARD (OFFLINE / SAFE_LOCAL always refuse — no localhost exemption: Poe is
//      external by definition) and the 'external-llm' outbound channel explicitly approved;
//   3. an approved external_llm frontier-consent grant for connector 'poe' (propose→confirm);
//   4. TLS to the destination (plain http only for a loopback test double).
// A refused gate or any Poe failure returns an honest reason and the caller keeps its local path.
//
// KEY HANDLING: the key is a provider credential. It is stored exactly like every other connector key —
// sealed storage, scope `connector_auth:<connectorId>`, secretType `apiKey` (config-store seals it on
// save; the .env mirror holds an empty string). POE_API_KEY in the runtime .env is accepted only as a
// bootstrap source that the Poe card seals on save. The key is NEVER logged, NEVER returned by any
// status/route payload (only keySet: boolean), and scrubbed from any error text Poe echoes back.

import { readEnvFile } from '../../providers/config-store.js';
import { isGovernanceStorageReady } from '../../storage/db.js';
import { getSealedSecret } from '../../storage/sealed-storage.js';
import {
  describeNetworkPolicy,
  getNetworkPolicyMode,
  isLocalhostUrl,
  outboundChannelApproved,
  type NetworkPolicyMode,
} from '../network-policy.js';
import { frontierEgressConsentStatus } from '../frontier-egress-consent.js';
import { assessEgressSafety } from './egress-guard.js';

export const POE_CONNECTOR_TYPE = 'poe';
export const POE_CONSENT_CONNECTOR_ID = 'poe';
export const POE_PRIMARY_CONNECTOR_ID = 'poe-primary';
export const POE_DEFAULT_BASE_URL = 'https://api.poe.com/v1';
export const POE_API_HOST = 'api.poe.com';
/** A cheap general bot as the out-of-box default. Poe bot names change — the operator can pick any bot
 *  (or press "List models"); nothing here promises a given bot exists. Override with POE_MODEL. */
export const POE_FALLBACK_MODEL = 'GPT-4o-Mini';
const DEFAULT_TIMEOUT_MS = 45_000;
const DEFAULT_MAX_TOKENS = 1024;

export function poeDefaultModel(env: NodeJS.ProcessEnv = process.env): string {
  return (env.POE_MODEL ?? '').trim() || POE_FALLBACK_MODEL;
}

export function normalizePoeBaseUrl(baseUrl?: string): string {
  return ((baseUrl ?? '').trim() || POE_DEFAULT_BASE_URL).replace(/\/+$/, '');
}

// ── Test seam: inject fetch so every path is provable with no network ──────────────────────────
type FetchImpl = typeof fetch;
let _fetch: FetchImpl | null = null;
export function __setPoeFetchForTests(f: FetchImpl | null): void { _fetch = f; }
function fetchImpl(): FetchImpl {
  const f = _fetch ?? (globalThis.fetch as FetchImpl | undefined);
  if (!f) throw new Error('poe-no-fetch: global fetch unavailable');
  return f;
}

// ── Runtime config (opt-in state) ─────────────────────────────────────────────────────────────────

interface StoredConnector {
  id?: string;
  type?: string;
  enabled?: boolean | string;
  model?: string;
  baseUrl?: string;
  auth?: Record<string, string>;
}

function storedConnectors(): StoredConnector[] {
  let raw = '';
  try { raw = (readEnvFile().SOLOMON_CONNECTORS ?? '').trim(); } catch { raw = ''; }
  if (!raw) raw = (process.env.SOLOMON_CONNECTORS ?? '').trim();
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed as StoredConnector[] : [];
  } catch {
    return [];
  }
}

function sealedPoeKey(connectorId: string): string {
  try {
    if (!isGovernanceStorageReady()) return '';
    return getSealedSecret({ scope: `connector_auth:${connectorId}`, secretType: 'apiKey' })?.clearText?.trim() ?? '';
  } catch {
    return '';
  }
}

export interface PoeRuntimeConfig {
  /** A Poe connector exists in the saved connector collection. */
  configured: boolean;
  /** The operator switched Poe ON (the ONLY opt-in). */
  enabled: boolean;
  connectorId: string;
  model: string;
  baseUrl: string;
  keySet: boolean;
  keySource: 'sealed' | 'env' | 'none';
}

/** Internal: the resolved config INCLUDING the key. Never serialize the return value of this. */
export function resolvePoeCredentials(env: NodeJS.ProcessEnv = process.env): PoeRuntimeConfig & { apiKey: string } {
  const all = storedConnectors().filter((c) => String(c.type ?? '').toLowerCase() === POE_CONNECTOR_TYPE);
  const entry = all.find((c) => c.enabled === true || c.enabled === 'true') ?? all[0];
  const connectorId = String(entry?.id ?? POE_PRIMARY_CONNECTOR_ID);
  const sealed = entry ? sealedPoeKey(connectorId) : '';
  const inline = String(entry?.auth?.apiKey ?? '').trim();
  const envKey = (env.POE_API_KEY ?? '').trim();
  const apiKey = sealed || inline || envKey;
  return {
    configured: !!entry,
    enabled: !!entry && (entry.enabled === true || entry.enabled === 'true'),
    connectorId,
    model: String(entry?.model ?? '').trim() || poeDefaultModel(env),
    baseUrl: normalizePoeBaseUrl(entry?.baseUrl),
    keySet: apiKey.length > 0,
    keySource: sealed || inline ? 'sealed' : envKey ? 'env' : 'none',
    apiKey,
  };
}

export function resolvePoeRuntimeConfig(env: NodeJS.ProcessEnv = process.env): PoeRuntimeConfig {
  const { apiKey: _omit, ...safe } = resolvePoeCredentials(env);
  return safe;
}

// ── The governance gate ──────────────────────────────────────────────────────────────────────────

export type PoeGateCode =
  | 'POE_ALLOWED'
  | 'POE_NOT_ENABLED'
  | 'POE_KEY_MISSING'
  | 'POE_BLOCKED_OFFLINE'
  | 'POE_BLOCKED_SAFE_LOCAL'
  | 'POE_CHANNEL_NOT_APPROVED'
  | 'POE_TLS_REQUIRED'
  | 'POE_CONSENT_REQUIRED';

export interface PoeGateResult {
  allowed: boolean;
  code: PoeGateCode;
  reason: string;
  networkMode: NetworkPolicyMode;
}

/** Network + consent gate for ANY Poe egress. Pure policy — does not check opt-in (see assessPoeUse). */
export function assessPoeEgress(input: { baseUrl: string; tenantId?: string }, env: NodeJS.ProcessEnv = process.env): PoeGateResult {
  const networkMode = getNetworkPolicyMode(env);
  if (networkMode === 'OFFLINE') {
    return { allowed: false, code: 'POE_BLOCKED_OFFLINE', networkMode, reason: `Poe is an external AI and ${describeNetworkPolicy(networkMode)} is on — nothing leaves this machine; the local model answers.` };
  }
  if (networkMode === 'SAFE_LOCAL') {
    return { allowed: false, code: 'POE_BLOCKED_SAFE_LOCAL', networkMode, reason: `Poe is an external AI and ${describeNetworkPolicy(networkMode)} is on — turn Online Mode on to allow it; the local model answers meanwhile.` };
  }
  if (!outboundChannelApproved('external-llm', env)) {
    return { allowed: false, code: 'POE_CHANNEL_NOT_APPROVED', networkMode, reason: 'The external-AI channel (external-llm) is not approved for this runtime, so Poe is not called; the local model answers.' };
  }
  let tlsOk = false;
  try { tlsOk = new URL(input.baseUrl).protocol === 'https:' || isLocalhostUrl(input.baseUrl); } catch { tlsOk = false; }
  if (!tlsOk) {
    return { allowed: false, code: 'POE_TLS_REQUIRED', networkMode, reason: 'Poe must be reached over https.' };
  }
  const consent = frontierEgressConsentStatus({ tenantId: input.tenantId, connectorId: POE_CONSENT_CONNECTOR_ID });
  if (consent.enforced && !consent.granted) {
    return { allowed: false, code: 'POE_CONSENT_REQUIRED', networkMode, reason: `Poe needs your OK to send prompts outside this machine (external AI consent for "Poe", status: ${consent.status}). Approve it in Permissions; until then the local model answers.` };
  }
  return { allowed: true, code: 'POE_ALLOWED', networkMode, reason: 'Poe is enabled and allowed by network policy and consent.' };
}

/** Opt-in + key + network + consent — the full "may Solomon use Poe right now?" answer. */
export function assessPoeUse(tenantId?: string, env: NodeJS.ProcessEnv = process.env): PoeGateResult {
  const cfg = resolvePoeRuntimeConfig(env);
  if (!cfg.enabled) {
    return { allowed: false, code: 'POE_NOT_ENABLED', networkMode: getNetworkPolicyMode(env), reason: 'Poe is not enabled. Turn it on in Settings → Providers → Poe.' };
  }
  if (!cfg.keySet) {
    return { allowed: false, code: 'POE_KEY_MISSING', networkMode: getNetworkPolicyMode(env), reason: 'Poe is enabled but no Poe API key is set. Paste it in Settings → Providers → Poe.' };
  }
  return assessPoeEgress({ baseUrl: cfg.baseUrl, tenantId }, env);
}

/** True only when the operator opted in AND policy + consent allow it. Used by the ladder + delegation. */
export function isPoeUsable(tenantId?: string, env: NodeJS.ProcessEnv = process.env): boolean {
  try { return assessPoeUse(tenantId, env).allowed; } catch { return false; }
}

// ── Honest error mapping ─────────────────────────────────────────────────────────────────────────

export type PoeErrorCode = 'POE_KEY_REJECTED' | 'POE_OUT_OF_POINTS_OR_RATE_LIMITED' | 'POE_BAD_MODEL' | 'POE_UPSTREAM_ERROR' | 'POE_NETWORK_ERROR' | 'POE_TIMEOUT' | 'POE_EMPTY_RESPONSE';

function scrub(text: string, secret: string): string {
  let out = String(text ?? '');
  if (secret) out = out.split(secret).join('[redacted]');
  return out.replace(/Bearer\s+[A-Za-z0-9._-]{8,}/gi, 'Bearer [redacted]').slice(0, 240);
}

export function mapPoeHttpError(status: number, detail = ''): { code: PoeErrorCode; message: string } {
  if (status === 401 || status === 403) {
    return { code: 'POE_KEY_REJECTED', message: `Poe key rejected (HTTP ${status}). Check the key at poe.com/api_key; the local model was used.` };
  }
  if (status === 402 || status === 429) {
    return { code: 'POE_OUT_OF_POINTS_OR_RATE_LIMITED', message: `Out of Poe points or rate-limited (HTTP ${status}) — try later; the local model was used.` };
  }
  if (status === 404 || status === 400) {
    return { code: 'POE_BAD_MODEL', message: `Poe refused the request (HTTP ${status}) — the bot name may not exist; press "List models" and pick one.${detail ? ` Poe said: ${detail}` : ''}` };
  }
  return { code: 'POE_UPSTREAM_ERROR', message: `Poe returned HTTP ${status}; the local model was used.${detail ? ` Poe said: ${detail}` : ''}` };
}

export interface PoeChatResult {
  ok: boolean;
  model: string;
  content: string;
  latencyMs: number;
  status?: number;
  code?: PoeErrorCode;
  error?: string;
  usage?: { inputTokens?: number; outputTokens?: number; totalTokens?: number };
}

/** One OpenAI-compatible chat completion against Poe. Never throws; never echoes the key. */
export async function poeChatCompletion(input: {
  baseUrl: string;
  apiKey: string;
  model: string;
  messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>;
  maxTokens?: number;
  timeoutMs?: number;
  temperature?: number;
}): Promise<PoeChatResult> {
  const started = Date.now();
  const model = input.model;
  const controller = new AbortController();
  const timeoutMs = Math.max(1000, Number(input.timeoutMs) || DEFAULT_TIMEOUT_MS);
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl()(`${normalizePoeBaseUrl(input.baseUrl)}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${input.apiKey}` },
      body: JSON.stringify({
        model,
        messages: input.messages,
        max_tokens: Math.max(1, Number(input.maxTokens) || DEFAULT_MAX_TOKENS),
        temperature: input.temperature ?? 0.2,
        stream: false,
      }),
      signal: controller.signal,
    });
    if (!res.ok) {
      const detail = scrub(await res.text().catch(() => ''), input.apiKey);
      const mapped = mapPoeHttpError(res.status, detail);
      return { ok: false, model, content: '', latencyMs: Date.now() - started, status: res.status, code: mapped.code, error: mapped.message };
    }
    const data = (await res.json().catch(() => null)) as {
      choices?: Array<{ message?: { content?: string } }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
    } | null;
    const content = String(data?.choices?.[0]?.message?.content ?? '').trim();
    const usage = { inputTokens: data?.usage?.prompt_tokens, outputTokens: data?.usage?.completion_tokens, totalTokens: data?.usage?.total_tokens };
    if (!content) {
      return { ok: false, model, content: '', latencyMs: Date.now() - started, status: res.status, code: 'POE_EMPTY_RESPONSE', error: 'Poe returned an empty answer; the local model was used.', usage };
    }
    return { ok: true, model, content, latencyMs: Date.now() - started, status: res.status, usage };
  } catch (error) {
    const aborted = controller.signal.aborted;
    const msg = scrub(error instanceof Error ? error.message : String(error), input.apiKey);
    return {
      ok: false,
      model,
      content: '',
      latencyMs: Date.now() - started,
      code: aborted ? 'POE_TIMEOUT' : 'POE_NETWORK_ERROR',
      error: aborted
        ? `Poe did not answer within ${timeoutMs}ms; the local model was used.`
        : `Could not reach Poe (${msg}); the local model was used.`,
    };
  } finally {
    clearTimeout(timer);
  }
}

/** List Poe bots via GET {base}/models — only ever called when the operator presses "List models". */
export async function poeListModels(input: { baseUrl: string; apiKey: string; timeoutMs?: number }): Promise<{ ok: boolean; models: string[]; code?: PoeErrorCode; error?: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(1000, Number(input.timeoutMs) || 15_000));
  try {
    const res = await fetchImpl()(`${normalizePoeBaseUrl(input.baseUrl)}/models`, {
      method: 'GET',
      headers: { authorization: `Bearer ${input.apiKey}`, accept: 'application/json' },
      signal: controller.signal,
    });
    if (!res.ok) {
      const mapped = mapPoeHttpError(res.status, scrub(await res.text().catch(() => ''), input.apiKey));
      return { ok: false, models: [], code: mapped.code, error: mapped.message.replace('; the local model was used.', '.') };
    }
    const data = (await res.json().catch(() => null)) as { data?: Array<{ id?: string }> } | null;
    const models = [...new Set((data?.data ?? []).map((m) => String(m?.id ?? '').trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b));
    return { ok: true, models };
  } catch (error) {
    return { ok: false, models: [], code: 'POE_NETWORK_ERROR', error: `Could not reach Poe (${scrub(error instanceof Error ? error.message : String(error), input.apiKey)}).` };
  } finally {
    clearTimeout(timer);
  }
}

// ── The governed reasoning call (inference ladder + delegation brain) ──────────────────────────

export interface PoeReasoningResult {
  ok: boolean;
  model: string;
  response: string;
  latencyMs: number;
  error?: string;
  code?: PoeGateCode | PoeErrorCode | 'POE_EGRESS_BLOCKED';
}

export async function runPoeReasoning(
  prompt: string,
  options: { model?: string; timeoutMs?: number; maxTokens?: number; system?: string; tenantId?: string } = {},
): Promise<PoeReasoningResult> {
  const cfg = resolvePoeCredentials();
  const model = (options.model || cfg.model).trim();
  const gate = assessPoeUse(options.tenantId);
  if (!gate.allowed) return { ok: false, model, response: '', latencyMs: 0, code: gate.code, error: gate.reason };
  // Secret/PII backstop on exactly what leaves (the ladder and the delegation spine gate first).
  const egress = assessEgressSafety(`${options.system ?? ''}\n${prompt}`);
  if (!egress.safe) {
    return { ok: false, model, response: '', latencyMs: 0, code: 'POE_EGRESS_BLOCKED', error: `Prompt held back from Poe: it looks like it carries a secret or personal data (${egress.reason}).` };
  }
  const messages: Array<{ role: 'system' | 'user'; content: string }> = [];
  if (options.system) messages.push({ role: 'system', content: options.system });
  messages.push({ role: 'user', content: prompt });
  const res = await poeChatCompletion({ baseUrl: cfg.baseUrl, apiKey: cfg.apiKey, model, messages, maxTokens: options.maxTokens, timeoutMs: options.timeoutMs });
  return { ok: res.ok, model, response: res.content, latencyMs: res.latencyMs, ...(res.ok ? {} : { code: res.code, error: res.error }) };
}

// ── Operator-facing status (safe to send to the renderer: no key, ever) ─────────────────────────

export interface PoeStatus {
  configured: boolean;
  enabled: boolean;
  keySet: boolean;
  keySource: 'sealed' | 'env' | 'none';
  model: string;
  defaultModel: string;
  usesDefaultBaseUrl: boolean;
  networkMode: NetworkPolicyMode;
  usable: boolean;
  gateCode: PoeGateCode;
  gateReason: string;
  disclosure: string;
  lanes: string[];
}

export const POE_DISCLOSURE = 'Prompts sent to Poe leave this machine (external AI, poe.com) and spend your Poe points. Customer data is withheld; the local model is used whenever Poe is off, blocked, or fails.';

export function poeStatus(tenantId?: string): PoeStatus {
  const cfg = resolvePoeRuntimeConfig();
  const gate = assessPoeUse(tenantId);
  return {
    configured: cfg.configured,
    enabled: cfg.enabled,
    keySet: cfg.keySet,
    keySource: cfg.keySource,
    model: cfg.model,
    defaultModel: poeDefaultModel(),
    usesDefaultBaseUrl: cfg.baseUrl === POE_DEFAULT_BASE_URL,
    networkMode: gate.networkMode,
    usable: gate.allowed,
    gateCode: gate.code,
    gateReason: gate.reason,
    disclosure: POE_DISCLOSURE,
    lanes: [
      'Answer reasoning (connector fan-out, alongside the local model)',
      'Overflow when the local model cannot answer (inference ladder, tried before Kimi/NIM)',
      'Delegated tasks ("ask poe to …", and auto-delegation when Poe is on)',
    ],
  };
}
