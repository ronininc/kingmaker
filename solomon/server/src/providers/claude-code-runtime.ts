// ── Claude Code / Claude Agent SDK runtime (the agentic Claude leg of the Frontier-Oracle rung) ──
// Claude Code is an AGENT, not a single completion: it runs a tool-using, multi-step loop. That
// makes it a BIGGER hostile surface than a chat call (it can emit tool calls), which is exactly why
// its output rides the same Boundary-4 hostile-inbound inspection at the fan-out boundary as every
// other external provider — UNSOLICITED_TOOL_CALL is especially load-bearing here — and why its
// rich reasoning trace is the prime signal for the governed distillation loop (learn from what
// passed the filter).
//
// Two honest constraints shape this module:
//   1. The SDK (@anthropic-ai/claude-agent-sdk) is NOT vendored. It is loaded LAZILY behind a
//      presence gate (variable-specifier dynamic import so tsc does not try to resolve an optional
//      dep); absent SDK ⇒ the connector reports UNAVAILABLE honestly, never a fake pass.
//   2. Auth is the OPERATOR's step. The sanctioned subscription path is `claude setup-token`, which
//      yields a long-lived OAuth token; the operator stores it once (storeClaudeCodeOAuthToken) and
//      Solomon uses it — Solomon never completes an OAuth login itself. Resolution order:
//      sealed OAuth token (subscription) → connector/env API key → none.
//
// The runner is an INTERFACE so the governance path (egress firewall, verdict parse, hostile-inbound
// inspection) is fully testable with an injected fake runner, with zero network and no real SDK.

import { getSealedSecret, storeSealedSecret, revokeSealedSecret } from '../storage/sealed-storage.js';
import { isGovernanceStorageReady } from '../storage/db.js';
import { logger } from '../utils/logging.js';

export interface ClaudeCodeRunRequest {
  prompt: string;
  system?: string;
  model?: string;
  /** Bound the agent's tool-using loop. */
  maxTurns?: number;
}

export interface ClaudeCodeRunResult {
  /** Final assistant text (expected to be the structured governance JSON). */
  text: string;
  /** The agent's reasoning/steps — captured for the governed distillation loop (Learning Ledger). */
  reasoning?: string[];
  /** Names of tools the agent invoked — a hostile-surface signal, surfaced into the drift scan. */
  toolCalls?: string[];
  usage?: { inputTokens?: number; outputTokens?: number; totalTokens?: number };
  model: string;
}

export interface ClaudeCodeRunner {
  run(request: ClaudeCodeRunRequest, auth: ClaudeCodeAuth): Promise<ClaudeCodeRunResult>;
}

export type ClaudeCodeAuthSource = 'oauth' | 'api_key' | 'none';
export interface ClaudeCodeAuth {
  source: ClaudeCodeAuthSource;
  token?: string;
}

// ── Sealed OAuth token store (subscription path) ────────────────────────────────────────────────
// The Claude Code subscription token lives in the SAME sealed managed-secrets layer the connector
// auth + OAuth runtime already use — NOT the credentials-vault (whose vocal-confirm gate is for
// high-stakes actions, not a per-turn reasoning credential).
const OAUTH_SCOPE = 'claude_code_oauth';
const OAUTH_SECRET_TYPE = 'oauth_token';

/** Store the operator-provided Claude Code subscription token (from `claude setup-token`). */
export function storeClaudeCodeOAuthToken(token: string): void {
  const value = String(token ?? '').trim();
  if (!value) throw new Error('FAIL_CLOSED: Claude Code OAuth token is required.');
  storeSealedSecret({
    scope: OAUTH_SCOPE,
    secretType: OAUTH_SECRET_TYPE,
    clearText: value,
    metadata: { purpose: 'claude-code-subscription' },
  });
  logger.audit('claude-code', 'Claude Code subscription token stored (sealed)'); // NO token value
}

/** Read the sealed Claude Code subscription token, or null when none is present. */
export function readClaudeCodeOAuthToken(): string | null {
  try {
    if (!isGovernanceStorageReady()) return null;
    return getSealedSecret({ scope: OAUTH_SCOPE, secretType: OAUTH_SECRET_TYPE })?.clearText ?? null;
  } catch {
    return null;
  }
}

export function hasClaudeCodeOAuthToken(): boolean {
  return !!readClaudeCodeOAuthToken();
}

/**
 * Remove the sealed Claude Code subscription token (detach the brain / rotate before re-sealing).
 * Returns true when a token was present and revoked, false when none was stored. Never throws.
 */
export function clearClaudeCodeOAuthToken(): boolean {
  try {
    if (!isGovernanceStorageReady()) return false;
    const existing = getSealedSecret({ scope: OAUTH_SCOPE, secretType: OAUTH_SECRET_TYPE });
    if (!existing) return false;
    revokeSealedSecret(existing.record.id, 'operator-detached-claude-code-subscription');
    logger.audit('claude-code', 'Claude Code subscription token cleared (detached)'); // NO token value
    return true;
  } catch {
    return false;
  }
}

export interface ClaudeCodeBrainStatus {
  /** True when Solomon can reach an attached brain by ANY path (subscription OAuth or API key). */
  attached: boolean;
  source: ClaudeCodeAuthSource;
  /** A sealed subscription token (from `claude setup-token`) is present. */
  hasSubscriptionToken: boolean;
  /** An ANTHROPIC_API_KEY env fallback is present. */
  hasApiKeyEnv: boolean;
}

/** Non-throwing brain-attachment readout for the operator surface (never exposes the token). */
export function claudeCodeBrainStatus(): ClaudeCodeBrainStatus {
  const auth = resolveClaudeCodeAuth();
  return {
    attached: auth.source !== 'none',
    source: auth.source,
    hasSubscriptionToken: hasClaudeCodeOAuthToken(),
    hasApiKeyEnv: !!(process.env.ANTHROPIC_API_KEY ?? '').trim(),
  };
}

/**
 * Resolve Claude Code auth: sealed subscription OAuth token first, then a connector/env API key,
 * else none. The connector's own apiKey (sealed connector auth) is passed in; ANTHROPIC_API_KEY is
 * the env fallback.
 */
export function resolveClaudeCodeAuth(connectorApiKey?: string): ClaudeCodeAuth {
  const oauth = readClaudeCodeOAuthToken();
  if (oauth) return { source: 'oauth', token: oauth };
  const key = (connectorApiKey ?? '').trim() || (process.env.ANTHROPIC_API_KEY ?? '').trim();
  if (key) return { source: 'api_key', token: key };
  return { source: 'none' };
}

// ── The real Agent SDK runner (loaded only when the operator installs the SDK) ───────────────────
// A `const` specifier keeps tsc from trying to resolve an optional, non-vendored dependency (a bare
// literal import() would be a compile error). This whole path is exercised only when the operator
// runs `npm i @anthropic-ai/claude-agent-sdk`; the governance around it is proven here via injection.
const CLAUDE_CODE_SDK_SPECIFIER = '@anthropic-ai/claude-agent-sdk';

class AgentSdkRunner implements ClaudeCodeRunner {
  constructor(private sdk: { query: (args: unknown) => AsyncIterable<unknown> }) {}

  async run(request: ClaudeCodeRunRequest, auth: ClaudeCodeAuth): Promise<ClaudeCodeRunResult> {
    if (auth.source === 'none' || !auth.token) {
      throw new Error('FAIL_CLOSED: Claude Code run requires auth (subscription OAuth token or API key).');
    }
    // The SDK reads its credential from the environment: CLAUDE_CODE_OAUTH_TOKEN for the subscription
    // path, ANTHROPIC_API_KEY for the key path. Set it just-in-time and restore afterwards so the
    // token does not linger in the process environment beyond the call.
    const envVar = auth.source === 'oauth' ? 'CLAUDE_CODE_OAUTH_TOKEN' : 'ANTHROPIC_API_KEY';
    const previous = process.env[envVar];
    process.env[envVar] = auth.token;

    const textParts: string[] = [];
    const reasoning: string[] = [];
    const toolCalls: string[] = [];
    let usage: ClaudeCodeRunResult['usage'];

    try {
      const stream = this.sdk.query({
        prompt: request.system ? `${request.system}\n\n${request.prompt}` : request.prompt,
        options: {
          ...(request.model ? { model: request.model } : {}),
          maxTurns: request.maxTurns ?? 6,
        },
      });
      for await (const message of stream as AsyncIterable<Record<string, unknown>>) {
        const type = String(message?.type ?? '');
        // Final result message.
        if (type === 'result' && typeof message.result === 'string') textParts.push(message.result);
        // Assistant content blocks: collect text; record tool_use names as a hostile-surface signal.
        const content = (message as { message?: { content?: unknown } }).message?.content ?? message.content;
        if (Array.isArray(content)) {
          for (const block of content as Array<Record<string, unknown>>) {
            if (block?.type === 'text' && typeof block.text === 'string' && type !== 'result') textParts.push(block.text);
            if (block?.type === 'thinking' && typeof block.thinking === 'string') reasoning.push(block.thinking);
            if (block?.type === 'tool_use' && typeof block.name === 'string') toolCalls.push(block.name);
          }
        }
        const u = (message as { usage?: Record<string, number> }).usage;
        if (u) usage = { inputTokens: u.input_tokens, outputTokens: u.output_tokens, totalTokens: (u.input_tokens ?? 0) + (u.output_tokens ?? 0) };
      }
    } finally {
      if (previous === undefined) delete process.env[envVar];
      else process.env[envVar] = previous;
    }

    const text = textParts.join('\n').trim();
    if (!text) throw new Error('FAIL_CLOSED: Claude Code agent returned no usable output.');
    return { text, reasoning, toolCalls, usage, model: request.model ?? 'claude-code' };
  }
}

/**
 * Load the real Claude Code runner, or null when the Agent SDK is not installed (presence gate).
 * Never throws.
 */
export async function loadClaudeCodeRunner(): Promise<ClaudeCodeRunner | null> {
  try {
    const sdk = await import(CLAUDE_CODE_SDK_SPECIFIER) as { query?: (args: unknown) => AsyncIterable<unknown> };
    if (typeof sdk?.query !== 'function') return null;
    return new AgentSdkRunner(sdk as { query: (args: unknown) => AsyncIterable<unknown> });
  } catch {
    return null;
  }
}
