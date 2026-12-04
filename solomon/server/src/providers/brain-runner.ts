// THE BRAIN RUNNER — the real, presence-gated wire that plugs Claude and ChatGPT into Solomon's
// governed external-brain delegation spine (server/src/runtime/external-brain-delegation.ts).
//
// The spine already does the governing: it composes the TaskPacket, redacts PII, passes the egress
// firewall (a leak fails closed and the runner is never called), marks the result ADVISORY, and holds
// it unapproved until a verification pass confirms every acceptance criterion. This module is the ONE
// thing the spine left unplugged — the BrainRunner that actually calls the subordinate brain:
//   • 'claude'  → the Claude Code agent runner (subscription OAuth token via /api/frontier-brain/attach,
//                 or ANTHROPIC_API_KEY) — an agentic loop that returns text + reasoning + the tools it
//                 used (a hostile-surface signal Solomon records).
//   • 'openai'  → a direct ChatGPT chat completion (OPENAI_API_KEY), egress-guarded.
//
// PRESENCE-GATED + HONEST: loadBrainRunner() returns null when NO brain is configured, so the spine
// reports RUNNER_NOT_WIRED rather than pretending. A configured-but-wrong brain (e.g. 'openai' with no
// key) throws a clear reason that the spine surfaces as BRAIN_ERROR. Nothing is ever fabricated.

import type { BrainRunner, BrainRunResult, TaskPacket } from '../runtime/external-brain-delegation.js';
import type { AcceptanceCheck } from '../runtime/external-brain-delegation.js';
import { loadClaudeCodeRunner, resolveClaudeCodeAuth, claudeCodeBrainStatus } from './claude-code-runtime.js';
import { assertResearchEgressClean, redactResearchQuery } from '../runtime/egress-firewall.js';
import { runKimiReasoning, isKimiConfigured, getKimiModel } from '../runtime/inference/kimi-provider.js';
import { assessPoeUse, isPoeUsable, runPoeReasoning } from '../runtime/inference/poe-provider.js';
import { SOLOMON_OPENAI_DEFAULT_MODEL } from './openai-intelligence-profile.js';
import { optimizeTaskPacket } from '../runtime/ai-model-playbook.js';

import { browserBrainEnabled, requestBrowserBrain } from '../runtime/browser-brain-bridge.js';
import { membershipInstalled, runMembershipBrain } from './membership-brain.js';

const EXTERNAL_LLM_CHANNEL = 'external-llm' as const;

/** Compose a governed task packet into the (system, prompt) a brain is given. Deterministic; the
 *  packet's fields were already redacted by composeTaskPacket, so this only assembles them. */
export function composeBrainPrompt(packet: TaskPacket): { system: string; prompt: string } {
  const system = [
    'You are a SUBORDINATE tool operating under Solomon\'s authority. Do exactly the task; do not act',
    'beyond it, do not ask for more scope, and return only the requested output. Solomon verifies your',
    'result against acceptance criteria before anything is shown, sent, or committed — an unverifiable',
    'or non-conforming answer is rejected.',
    packet.constraints.length ? `\nConstraints:\n- ${packet.constraints.join('\n- ')}` : '',
    packet.toolAllowlist.length ? `\nYou may use ONLY these tools: ${packet.toolAllowlist.join(', ')}.` : '\nUse no external tools.',
    `\nOutput contract: ${packet.outputContract}. Return only that.`,
  ].filter(Boolean).join('\n');
  const prompt = [
    `Goal: ${packet.goal}`,
    packet.acceptanceCriteria.length ? `\nYour output must satisfy every one of these:\n- ${packet.acceptanceCriteria.join('\n- ')}` : '',
    packet.context.trim() ? `\nContext:\n${packet.context}` : '',
  ].filter(Boolean).join('\n');
  return { system, prompt };
}

export interface BrainAvailability {
  claude: { configured: boolean; source: 'oauth' | 'api_key' | 'none' | 'signed-in-browser' | 'membership-runtime'; agentSdkPresent: boolean | 'unknown' };
  openai: { configured: boolean; source?: string };
  /** Kimi‑K2 (Ollama Cloud) — the HTTP overflow booster, reachable under any transport when keyed. */
  kimi: { configured: boolean };
  /** Poe — opt-in external AI; configured only when enabled AND policy + consent allow it. */
  poe: { configured: boolean };
  anyConfigured: boolean;
}

/** What brains are actually reachable right now — read from the sealed token store + env, never guessed. */
export function brainAvailability(tenantId?: string): BrainAvailability {
  const kimi = isKimiConfigured();
  const poe = isPoeUsable(tenantId);
  if (process.env.SOLOMON_HELPER_TRANSPORT !== 'browser') {
    const claude=membershipInstalled('claude'), openai=membershipInstalled('openai');
    return {claude:{configured:claude,source:claude?'membership-runtime':'none',agentSdkPresent:'unknown'},openai:{configured:openai,source:openai?'membership-runtime':'none'},kimi:{configured:kimi},poe:{configured:poe},anyConfigured:claude||openai||kimi||poe};
  }
  const claude = claudeCodeBrainStatus();
  const browserClaude = browserBrainEnabled(tenantId, 'claude');
  const browserOpenai = browserBrainEnabled(tenantId, 'openai');
  const openaiConfigured = !!(process.env.OPENAI_API_KEY ?? '').trim();
  return {
    claude: { configured: browserClaude || claude.attached, source: browserClaude ? 'signed-in-browser' : claude.source, agentSdkPresent: 'unknown' },
    openai: { configured: browserOpenai || openaiConfigured, source: browserOpenai ? 'signed-in-browser' : openaiConfigured ? 'api_key' : 'none' },
    kimi: { configured: kimi },
    poe: { configured: poe },
    anyConfigured: browserClaude || browserOpenai || claude.attached || openaiConfigured || kimi || poe,
  };
}

// ── The real per-brain calls ────────────────────────────────────────────────────────────────────

/** Run the packet through the Claude Code agent runner. Throws a clear reason when Claude is not
 *  reachable (no token/key, or the Agent SDK isn't installed) — the spine surfaces it as BRAIN_ERROR. */
export async function runClaudeBrain(packet: TaskPacket): Promise<BrainRunResult> {
  const auth = resolveClaudeCodeAuth();
  if (auth.source === 'none') {
    throw new Error('CLAUDE_NOT_CONFIGURED: attach a Claude subscription (POST /api/frontier-brain/attach or `node scripts/solomon-attach-brain.mjs`) or set ANTHROPIC_API_KEY');
  }
  const runner = await loadClaudeCodeRunner();
  if (!runner) {
    throw new Error('CLAUDE_AGENT_SDK_MISSING: install the Claude Agent SDK (`npm i @anthropic-ai/claude-agent-sdk`) to run delegated Claude tasks');
  }
  // DRIVER: enrich the packet with Claude's playbook (methods/features/trigger phrasing/determinism)
  // so the brain is driven to its ceiling, not sent a plain prompt. Additive; never changes the goal.
  const { system, prompt } = composeBrainPrompt(optimizeTaskPacket(packet, 'claude').packet);
  // Defense in depth — the spine already egress-checked the packet, but the composed prompt is what
  // actually leaves, so redact + assert it too. A leak here fails closed before the API call.
  const redactedPrompt = redactResearchQuery(prompt);
  assertResearchEgressClean(EXTERNAL_LLM_CHANNEL, { system, prompt: redactedPrompt }, { reason: `delegation ${packet.taskId}` });
  const result = await runner.run(
    { prompt: redactedPrompt, system, maxTurns: 6 },
    auth,
  );
  return {
    brain: 'claude',
    output: String(result.text ?? ''),
    reasoning: result.reasoning,
    toolCalls: result.toolCalls,
    usage: { totalTokens: result.usage?.totalTokens },
  };
}

/** Run the packet through a ChatGPT chat completion. Throws when OPENAI_API_KEY is absent. */
export async function runOpenaiBrain(packet: TaskPacket): Promise<BrainRunResult> {
  const apiKey = (process.env.OPENAI_API_KEY ?? '').trim();
  if (!apiKey) throw new Error('OPENAI_NOT_CONFIGURED: set OPENAI_API_KEY to run delegated ChatGPT tasks');
  // DRIVER: enrich with GPT's playbook before the call.
  const { system, prompt } = composeBrainPrompt(optimizeTaskPacket(packet, 'gpt').packet);
  const redactedPrompt = redactResearchQuery(prompt);
  assertResearchEgressClean(EXTERNAL_LLM_CHANNEL, { system, prompt: redactedPrompt }, { reason: `delegation ${packet.taskId}` });
  const { default: OpenAI } = await import('openai');
  const client = new OpenAI({ apiKey, baseURL: process.env.OPENAI_BASE_URL || undefined });
  const model = process.env.OPENAI_MODEL ?? SOLOMON_OPENAI_DEFAULT_MODEL;
  const completion = await client.chat.completions.create({
    model,
    messages: [
      { role: 'system', content: system },
      { role: 'user', content: redactedPrompt },
    ],
  });
  const output = completion.choices?.[0]?.message?.content ?? '';
  return {
    brain: 'openai',
    output: typeof output === 'string' ? output : JSON.stringify(output),
    usage: { totalTokens: completion.usage?.total_tokens },
  };
}

/** Run the packet through KIMI‑K2 on Ollama Cloud (HTTP, OpenAI-compatible) — the non‑Claude overflow
 *  booster. Throws when no Ollama Cloud key is set. Available under ANY helper transport (it is neither
 *  a membership CLI nor the signed-in browser). */
export async function runKimiBrain(packet: TaskPacket): Promise<BrainRunResult> {
  if (!isKimiConfigured()) throw new Error('KIMI_NOT_CONFIGURED: set OLLAMA_API_KEY to run delegated Kimi‑K2 tasks');
  // The overflow lane serves whichever Ollama Cloud model SOLOMON_KIMI_MODEL names (GLM-5.3, Qwen3.8…);
  // drive it with that model's playbook. A tag with no playbook (kimi-k2) leaves the packet unchanged.
  const { system, prompt } = composeBrainPrompt(optimizeTaskPacket(packet, getKimiModel()).packet);
  const redactedPrompt = redactResearchQuery(prompt);
  assertResearchEgressClean(EXTERNAL_LLM_CHANNEL, { system, prompt: redactedPrompt }, { reason: `delegation ${packet.taskId}` });
  const res = await runKimiReasoning(redactedPrompt, { system, timeoutMs: packet.deadlineMs });
  if (!res.ok) throw new Error(`KIMI_ERROR: ${res.error || 'kimi-unusable'}`);
  return { brain: 'kimi', output: res.response, usage: { totalTokens: undefined } };
}

/** Run the packet through Poe (opt-in external AI, OpenAI-compatible HTTP). Throws an honest reason when
 *  Poe is off, keyless, blocked by network policy, or lacks external_llm consent — never a fake call. */
export async function runPoeBrain(packet: TaskPacket, tenantId?: string): Promise<BrainRunResult> {
  const gate = assessPoeUse(tenantId);
  if (!gate.allowed) throw new Error(`${gate.code}: ${gate.reason}`);
  const { system, prompt } = composeBrainPrompt(packet);
  const redactedPrompt = redactResearchQuery(prompt);
  assertResearchEgressClean(EXTERNAL_LLM_CHANNEL, { system, prompt: redactedPrompt }, { reason: `delegation ${packet.taskId}` });
  const res = await runPoeReasoning(redactedPrompt, { system, timeoutMs: packet.deadlineMs, tenantId });
  if (!res.ok) throw new Error(`POE_ERROR: ${res.error || 'poe-unusable'}`);
  return { brain: 'poe', output: res.response, usage: { totalTokens: undefined } };
}

export interface BrainRunnerDeps {
  runClaude: (packet: TaskPacket) => Promise<BrainRunResult>;
  runOpenai: (packet: TaskPacket) => Promise<BrainRunResult>;
  runKimi?: (packet: TaskPacket) => Promise<BrainRunResult>;
  runPoe?: (packet: TaskPacket) => Promise<BrainRunResult>;
}

/** Build a BrainRunner from per-brain callers — real by default, injectable for tests. Routes by the
 *  requested brain; an unknown brain is a hard error (never silently answered by the other brain). */
export function makeBrainRunner(deps: BrainRunnerDeps): BrainRunner {
  return async ({ packet, brain }) => {
    if (brain === 'claude') return deps.runClaude(packet);
    if (brain === 'openai') return deps.runOpenai(packet);
    if (brain === 'kimi' && deps.runKimi) return deps.runKimi(packet);
    if (brain === 'poe' && deps.runPoe) return deps.runPoe(packet);
    throw new Error(`UNKNOWN_BRAIN: ${String(brain)}`);
  };
}

/** The runner the delegation route passes to the spine — or null when NO brain is configured, so the
 *  spine reports RUNNER_NOT_WIRED honestly instead of failing on the first call. */
export async function loadBrainRunner(tenantId?: string): Promise<BrainRunner | null> {
  if (!brainAvailability(tenantId).anyConfigured) return null;
  const direct = makeBrainRunner({ runClaude: runClaudeBrain, runOpenai: runOpenaiBrain, runKimi: runKimiBrain, runPoe: (packet) => runPoeBrain(packet, tenantId) });
  return async request => {
    // KIMI‑K2 (Ollama Cloud, HTTP) — the non‑Claude overflow booster. Tried FIRST when requested +
    // keyed, so an auto-delegation routed to Kimi runs directly over HTTP without needing a membership
    // CLI or the signed-in browser. (Claude stays the last-resort, explicitly-named brain.)
    if (request.brain === 'kimi' && isKimiConfigured()) return runKimiBrain(request.packet);
    // POE — HTTP, opt-in. Routed ONLY to Poe (never silently to another brain); runPoeBrain refuses with
    // an honest reason when Poe is off / blocked / unconsented.
    if (request.brain === 'poe') return runPoeBrain(request.packet, tenantId);
    if (process.env.SOLOMON_HELPER_TRANSPORT !== 'browser') {
      const {system,prompt}=composeBrainPrompt(request.packet);
      const text=JSON.stringify({instructions:system,task:redactResearchQuery(prompt)});
      assertResearchEgressClean(EXTERNAL_LLM_CHANNEL,{prompt:text},{reason:`membership delegation ${request.packet.taskId}`});
      return runMembershipBrain(request.brain,request.packet,text);
    }
    if (tenantId && browserBrainEnabled(tenantId, request.brain)) {
      const { system, prompt } = composeBrainPrompt(request.packet);
      // Rich-text composers rewrite literal line breaks on insertion. JSON keeps
      // every task character represented in a single stable text line.
      const text = JSON.stringify({ instructions: system, task: redactResearchQuery(prompt) });
      assertResearchEgressClean(EXTERNAL_LLM_CHANNEL, { prompt: text }, { reason: `browser delegation ${request.packet.taskId}` });
      const result = await requestBrowserBrain(tenantId, request.brain, text, request.packet.deadlineMs);
      // Website replies do not expose a trustworthy tool-use trace.
      return { brain: request.brain, output: result.output };
    }
    throw new Error('BROWSER_HELPER_NOT_ENABLED: no API billing fallback');
  };
}

// ── A first-pass verification (Solomon's own check — the brain never certifies) ───────────────────
// Deterministic structural checks a delegated output must pass before it can be APPROVED. It reads the
// acceptance criteria and checks the shapes it can decide locally (non-empty, JSON when required, word
// caps, required substrings, "no ```" for a bare-code contract). A criterion it cannot decide
// deterministically stays UNMET with a note — fail-closed, so an unverifiable answer is never approved.
// A stronger pass (run the tests, adversarially refute) is the follow-up; this never rubber-stamps.
const WORD_CAP_RE = /(?:under|below|less than|at most|<=?|max(?:imum)?(?: of)?)\s*(\d{1,4})\s*(?:words|tokens)/i;
const MIN_WORDS_RE = /(?:at least|>=?|minimum(?: of)?|no fewer than)\s*(\d{1,4})\s*words/i;

export function basicOutputVerifier(packet: TaskPacket, output: string): AcceptanceCheck[] {
  const text = String(output ?? '');
  const words = text.trim() ? text.trim().split(/\s+/).length : 0;
  return packet.acceptanceCriteria.map((criterion): AcceptanceCheck => {
    const c = criterion.toLowerCase();

    // Non-empty is always required implicitly; an empty output meets nothing.
    if (!text.trim()) return { criterion, met: false, note: 'output is empty' };

    // "valid JSON" / "a JSON …"
    if (/\bjson\b/.test(c)) {
      try { JSON.parse(text.trim()); return { criterion, met: true, note: 'parsed as JSON' }; }
      catch { return { criterion, met: false, note: 'not valid JSON' }; }
    }
    // word / token caps and floors
    const cap = WORD_CAP_RE.exec(c);
    if (cap) { const n = Number(cap[1]); return { criterion, met: words <= n, note: `${words} words (cap ${n})` }; }
    const floor = MIN_WORDS_RE.exec(c);
    if (floor) { const n = Number(floor[1]); return { criterion, met: words >= n, note: `${words} words (min ${n})` }; }
    // "must mention X" / "includes X" / "contains X"
    const mention = /(?:mention|include|includes|contain|contains)s?\s+["“]?([^"”]{2,40})["”]?/.exec(c);
    if (mention) { const needle = (mention[1] ?? '').trim(); return { criterion, met: text.toLowerCase().includes(needle), note: `looked for "${needle}"` }; }
    // a bare-code / diff contract must not be wrapped in prose fences
    if (/\b(no prose|only the (code|diff)|bare (code|diff))\b/.test(c)) {
      return { criterion, met: !/^```|\n```/.test(text), note: 'checked for markdown code fences' };
    }

    // Nothing local can decide it → UNMET, honestly (never approve what wasn't verified).
    return { criterion, met: false, note: 'no local check for this criterion — needs a verification pass (run tests / adversarial review)' };
  });
}
