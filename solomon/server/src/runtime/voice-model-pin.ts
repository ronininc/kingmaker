// VOICE MODEL PIN — while the operator is talking, local reasoning runs on the resident small model.
//
// Measured 2026-09-28: a voice decision asked for qwen3:1.7b under the 9 s pressure clamp; the cold load
// timed out AND evicted the resident qwen3:0.6b, so the 0.6b retry timed out too ("couldn't settle the
// choice"). On the 8 GB host a voice turn cannot afford to load a bigger model on the fly. So while voice
// mode is active, every local text-reasoning call (decision reasoner, answer lane, planner, drafts) is
// routed to the pinned fast model (qwen3:0.6b, think:false) and that model is held resident with a long
// keep_alive. Codegen and embedding models are not re-routed — they are different jobs, bounded by the
// model-load guard instead.
//
// "Voice mode active" = this call runs inside a voice turn (AsyncLocalStorage scope entered at the top of
// runGovernedConversationTurn), or a voice turn happened within SOLOMON_VOICE_ACTIVE_WINDOW_MS (default
// 90 s — the operator is mid-conversation, so background work kicked off between turns stays small too).
// SOLOMON_VOICE_PIN_SMALL_MODEL=off disables the pin (default on). The hold is SOLOMON_VOICE_PIN_KEEP_ALIVE: 2h, or
// 5m under the lean runtime profile (runtime-profile.ts), where the next voice turn loads the model again.

import { AsyncLocalStorage } from 'node:async_hooks';
import { runtimeSetting } from './runtime-profile.js';

const voiceScope = new AsyncLocalStorage<{ voice: true }>();
let _lastVoiceTurnAt = 0;

export const DEFAULT_VOICE_ACTIVE_WINDOW_MS = 90_000;
export const DEFAULT_VOICE_PIN_KEEP_ALIVE = '2h';

export function voicePinEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return !/^(?:0|false|off|no)$/i.test(String(env.SOLOMON_VOICE_PIN_SMALL_MODEL ?? '').trim());
}

export function voicePinKeepAlive(env: NodeJS.ProcessEnv = process.env): string {
  return runtimeSetting('SOLOMON_VOICE_PIN_KEEP_ALIVE', env) || DEFAULT_VOICE_PIN_KEEP_ALIVE;
}

export function markVoiceTurn(now: number = Date.now()): void { _lastVoiceTurnAt = now; }

export function inVoiceTurnScope(): boolean { return voiceScope.getStore()?.voice === true; }

/** Run a voice turn: everything it awaits (and everything it starts) sees voice mode. */
export function runInVoiceTurn<T>(fn: () => Promise<T>): Promise<T> {
  markVoiceTurn();
  return voiceScope.run({ voice: true }, fn);
}

export function voiceModeActive(now: number = Date.now(), env: NodeJS.ProcessEnv = process.env): boolean {
  if (inVoiceTurnScope()) return true;
  return voiceWindowOpen(now, env);
}

/**
 * The CLOCK half of voice mode only: a voice turn started within SOLOMON_VOICE_ACTIVE_WINDOW_MS. Unlike
 * voiceModeActive it ignores the AsyncLocalStorage scope, which a long batch job started from a voice turn
 * inherits for its whole life — such a job must see the window close once the operator stops talking
 * (voice-window-load-gate.ts).
 */
export function voiceWindowOpen(now: number = Date.now(), env: NodeJS.ProcessEnv = process.env): boolean {
  const pin = Number(env.SOLOMON_VOICE_ACTIVE_WINDOW_MS);
  const windowMs = Number.isFinite(pin) && pin >= 0 ? pin : DEFAULT_VOICE_ACTIVE_WINDOW_MS;
  return _lastVoiceTurnAt > 0 && now - _lastVoiceTurnAt < windowMs;
}

/** When the voice window closes (ms epoch), or 0 when no voice turn has happened. */
export function voiceWindowClosesAt(env: NodeJS.ProcessEnv = process.env): number {
  if (_lastVoiceTurnAt <= 0) return 0;
  const pin = Number(env.SOLOMON_VOICE_ACTIVE_WINDOW_MS);
  const windowMs = Number.isFinite(pin) && pin >= 0 ? pin : DEFAULT_VOICE_ACTIVE_WINDOW_MS;
  return _lastVoiceTurnAt + windowMs;
}

/** Models that are never re-routed to the small reasoning model (a different job, not chat reasoning). */
const NOT_A_REASONING_MODEL = /embed|coder|granite-code|codellama|starcoder|deepseek-coder|llava|moondream|vision|-vl\b/i;

export interface VoicePinDecision { model: string; pinned: boolean; rerouted: boolean }

/**
 * Pure: the model a local reasoning call should use. In voice mode (and pin enabled) any chat/reasoning
 * model other than the pinned fast model is re-routed to it, provided the pinned model is installed
 * (an unknown install list is treated as installed — the launcher pins it).
 */
export function voicePinnedModel(requested: string, opts: { voiceActive: boolean; enabled: boolean; pinnedModel: string | null; installed: string[] }): VoicePinDecision {
  const pinnedModel = opts.pinnedModel?.trim() || null;
  const isPinned = !!pinnedModel && requested === pinnedModel;
  if (!opts.enabled || !opts.voiceActive || !pinnedModel) return { model: requested, pinned: isPinned, rerouted: false };
  if (isPinned) return { model: requested, pinned: true, rerouted: false };
  if (NOT_A_REASONING_MODEL.test(requested)) return { model: requested, pinned: false, rerouted: false };
  if (opts.installed.length > 0 && !opts.installed.includes(pinnedModel)) return { model: requested, pinned: false, rerouted: false };
  return { model: pinnedModel, pinned: true, rerouted: true };
}

export function __resetVoiceModelPin(): void { _lastVoiceTurnAt = 0; }
