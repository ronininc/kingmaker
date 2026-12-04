// Tool provider 'runtime': Solomon's own memory mode, by voice or typed ("Solomon, go lean", "go full",
// "what mode are you in"). The same setting `npm run solomon:mode` edits: SOLOMON_RUNTIME_PROFILE in the runtime
// .env (desktop/runtime-profile.mjs).
//
//   GREEN  runtime.profile.set {profile: 'lean' | 'full'}
//          'lean' only frees memory, so the owner's word runs it (an owner GREEN grammar command is AUTO).
//          'full' holds more memory, so classifyCall raises it to YELLOW: it is read back and runs on the owner's yes.
//          Anyone who cannot authorize gets the broker's owner-only answer; a disarmed Solomon changes nothing.
//   READ   runtime.profile.status {}   (not private: it describes Solomon, not the owner)
//
// execute() runs only behind the ToolGate. A set writes the runtime .env through the shared helper (atomic, owner-only,
// every other line untouched), sets process.env so the backend's live knobs (chat and voice keep_alive, the coder
// restore, the pressure re-warm) change on the very next model call, audits before → after, and reads the file back
// so `verified` is observed. Speech-model idle release and boot preloads switch at the next launch.

import type { EffectHint, ToolCall, ToolDescriptor, ToolExecContext, ToolObservation, ToolProvider } from '../../contracts.js';
import { normalizeUtterance } from '../../contracts.js';
import { getEnvPath } from '../../../../utils/runtime-paths.js';
import { parseProfile, readProfile, RUNTIME_PROFILE_KEY, writeProfile, type RuntimeProfile } from '../../../../../../desktop/runtime-profile.mjs';
import { describeRuntimeProfile, runtimeProfile } from '../../../runtime-profile.js';

export const RUNTIME_PROVIDER_ID = 'runtime';
export const RUNTIME_TOOL_IDS: ReadonlySet<string> = new Set(['runtime.profile.set', 'runtime.profile.status']);

const SYSTEM = { touchesPrivateData: false, untrustedDescription: false, enabled: true, reversible: true, externalWrite: false, movesMoney: false } as const;

export const RUNTIME_TOOL_DESCRIPTORS: readonly ToolDescriptor[] = Object.freeze([
  {
    ...SYSTEM, toolId: 'runtime.profile.set', providerId: RUNTIME_PROVIDER_ID, source: 'system', title: 'Change memory mode',
    description: 'Run Solomon lean (load models when needed, release them a few minutes after use) or full (keep them loaded).',
    inputSchema: { type: 'object', additionalProperties: false, required: ['profile'], properties: { profile: { type: 'string', enum: ['lean', 'full'] } } },
    riskTier: 'GREEN', actionClass: 'runtime.profile.set', keywords: ['lean', 'full', 'mode', 'memory'], verbs: ['go', 'switch', 'run'], latencyClass: 'instant',
  },
  {
    ...SYSTEM, toolId: 'runtime.profile.status', providerId: RUNTIME_PROVIDER_ID, source: 'system', title: 'Check memory mode',
    description: 'Say whether Solomon is running lean or full, and why.',
    inputSchema: { type: 'object', additionalProperties: false, properties: {} },
    riskTier: 'READ', actionClass: 'runtime.profile.status', keywords: ['mode', 'lean', 'full', 'memory'], verbs: ['check'], latencyClass: 'instant',
  },
] satisfies ToolDescriptor[]);

// ── Grammar: anchored frames only ──────────────────────────────────────────────────────────────────────
// Every frame matches the WHOLE utterance (after "hey/ok solomon" and a trailing "please/now"), so "go full screen",
// "switch to Lean Canvas" or a sentence that merely mentions a mode never binds. "Solomon go lean" is never the
// "Solomon go quiet" wake-keyword control: that is a different phrase handled by the desktop's spotter.
const LEAD = /^(?:(?:hey|ok|okay)\s+)?(?:solomon\s+)?(?:please\s+)?/;
const TRAIL = /(?:\s+(?:please|now|solomon))+$/;
const SET_FRAMES: readonly RegExp[] = [
  /^(?:go|run|switch|switch to|switch into|change to|go into|go to|use|enter)\s+(lean|full)(?:\s+mode)?$/,
  /^(?:turn on|use)\s+(lean|full)\s+mode$/,
  /^(lean|full)\s+mode(?:\s+on)?$/,
];
const STATUS_FRAMES: readonly RegExp[] = [
  /^(?:what|which)\s+mode(?:\s+(?:are you in|are you running in|are you on|are you using|is solomon in|is this))?$/,
  /^(?:what's|whats|what is)\s+(?:your|the)\s+(?:current\s+)?(?:memory\s+)?mode$/,
  /^are you\s+(?:in|on|running|running in)\s+(?:lean|full)(?:\s+mode)?$/,
  /^(?:check|tell me)\s+(?:your|the)\s+(?:memory\s+)?mode$/,
  /^(?:memory\s+)?mode status$/,
];

/** Pure: the calls an utterance binds, or null. Only the closed frames above; the profile is one of the enum words. */
export function runtimeGrammarCalls(utterance: string): ToolCall[] | null {
  const t = normalizeUtterance(utterance).replace(LEAD, '').replace(TRAIL, '').trim();
  if (!t || t.split(' ').length > 8) return null;
  for (const rx of SET_FRAMES) {
    const m = rx.exec(t);
    if (m) return [{ toolId: 'runtime.profile.set', args: { profile: m[1] as RuntimeProfile } }];
  }
  if (STATUS_FRAMES.some((rx) => rx.test(t))) return [{ toolId: 'runtime.profile.status', args: {} }];
  return null;
}

/** True when the utterance is a mode command or question (the interceptor hands such a turn to the agent). */
export function isRuntimeProfileTurn(utterance: string): boolean {
  return runtimeGrammarCalls(utterance) !== null;
}

// ── Execution ───────────────────────────────────────────────────────────────────────────────────────────

function observation(status: ToolObservation['status'], text: string, extra: Partial<ToolObservation> = {}): ToolObservation {
  return { status, text: text.slice(0, 4000), untrusted: false, provenance: RUNTIME_PROVIDER_ID, verified: false, ...extra };
}

const WHAT: Record<RuntimeProfile, string> = {
  lean: 'models load when you need them and leave memory a few minutes after',
  full: 'models stay loaded so replies start faster, using more memory',
};

export function runtimeStatusLine(env: NodeJS.ProcessEnv = process.env): string {
  const d = describeRuntimeProfile(env);
  const why = d.source === 'set' ? '' : d.profile === 'lean' ? ', picked automatically for this 8 GB machine' : ', the default on this machine';
  const pinned = d.knobs.filter((k) => k.source === 'explicit').length;
  const pinnedNote = pinned ? ` ${pinned === 1 ? 'One setting you pinned yourself still applies' : `${pinned} settings you pinned yourself still apply`}.` : '';
  return `I'm in ${d.profile} mode${why}: ${WHAT[d.profile]}.${pinnedNote}`;
}

export interface RuntimeProviderOptions {
  /** The runtime .env (default getEnvPath(): SOLOMON_ENV_PATH, as the desktop launched the backend). */
  envPath?: () => string;
  /** The live environment the backend's knobs read (default process.env). */
  env?: NodeJS.ProcessEnv;
}

export function createRuntimeProvider(opts: RuntimeProviderOptions = {}): ToolProvider & { readonly preemptsCoreGrammar: true } {
  const env = opts.env ?? process.env;
  const envPath = opts.envPath ?? getEnvPath;
  return {
    providerId: RUNTIME_PROVIDER_ID,
    source: 'system',
    // Tried before the core frames, so "switch to lean mode" is a mode change and never an app named "lean mode".
    // Safe because every frame is anchored to the whole utterance.
    preemptsCoreGrammar: true,
    async listTools() { return [...RUNTIME_TOOL_DESCRIPTORS]; },
    async status() { return { available: true, state: 'LIVE', detail: `memory mode: ${runtimeProfile(env).profile}` }; },
    classifyCall(call: ToolCall, descriptor: ToolDescriptor): EffectHint {
      if (call.toolId === 'runtime.profile.set' && parseProfile(call.args?.profile) === 'full') {
        return { tier: 'YELLOW', reasons: ['runtime_full_holds_more_memory_read_back'] };
      }
      return { tier: descriptor.riskTier, reasons: [] };
    },
    async grammar(input) { return runtimeGrammarCalls(input.utterance); },
    async execute(call: ToolCall, ctx: ToolExecContext): Promise<ToolObservation> {
      if (call.toolId === 'runtime.profile.status') {
        const d = describeRuntimeProfile(env);
        return observation('OK', runtimeStatusLine(env), { verified: true, data: { profile: d.profile, source: d.source, knobs: d.knobs } });
      }
      if (call.toolId !== 'runtime.profile.set') return observation('REFUSED', `The runtime provider has no tool ${call.toolId}.`);
      if (!ctx.approvalId) return observation('REFUSED', 'Changing the memory mode needs an approved request.');
      const wanted = parseProfile(call.args?.profile);
      if (!wanted) return observation('FAILED', 'That is not a mode I have: say lean or full.');
      const before = runtimeProfile(env);
      const path = envPath();
      let persisted = true;
      let changed = true;
      try {
        changed = writeProfile(path, wanted).changed;
      } catch (err) {
        if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') {
          ctx.audit({ kind: 'runtime.profile_change_failed', toolId: call.toolId, detail: `${before.profile} → ${wanted}: ${(err as Error)?.message ?? err}` });
          return observation('FAILED', `I couldn't change the mode: the settings file could not be written. I'm still in ${before.profile} mode.`);
        }
        persisted = false; // a backend with no runtime .env (a bare dev server): live for this run only
      }
      env[RUNTIME_PROFILE_KEY] = wanted;
      const after = runtimeProfile(env);
      const stored = persisted ? parseProfile(readProfile(path)) : null;
      const verified = after.profile === wanted && (!persisted || stored === wanted);
      ctx.audit({ kind: 'runtime.profile_changed', toolId: call.toolId, detail: `${before.profile} → ${wanted}`, data: { before: before.profile, beforeSource: before.source, after: after.profile, persisted, envPath: persisted ? path : null } });
      if (!verified) return observation('FAILED', `I tried to switch to ${wanted} mode but couldn't confirm it took. Check it with "what mode are you in".`, { verified: false });
      const lead = before.profile === wanted && before.source === 'set' && !changed
        ? `I'm already in ${wanted} mode.`
        : `${wanted === 'lean' ? 'Lean' : 'Full'} mode is on: ${WHAT[wanted]}. Speech models switch over at the next launch.`;
      const keep = persisted ? '' : ' That lasts until Solomon restarts: there is no settings file to keep it in.';
      return observation('OK', `${lead}${keep}`, { verified: true, data: { profile: wanted, previous: before.profile, persisted, changed } });
    },
  };
}
