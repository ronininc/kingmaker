/**
 * Solomon Sovereign Voice Foundation
 * ----------------------------------
 * Proprietary Solomon runtime that unifies the on-device voice surface — wake
 * sensing, local capture/ASR bridge, and spoken output — into a single honest
 * status, and enforces the Solomon voice governance boundary at the wake edge.
 *
 * Clean-room, Solomon-native architecture. The wake sentinel re-implements the
 * "wake word heard anywhere in natural speech" behaviour of open voice
 * assistants as original code, but bound to Solomon's rule:
 *
 *     Wake changes the interface. It never auto-executes.
 *
 * A detected wake phrase only *arms* a governed turn. The residual utterance is
 * classified and handed to Solomon's governance pipeline, exactly like typed
 * input — typed and voice converge at governance. No provider token is required,
 * and no raw audio is retained.
 */

import { resolveVoiceAdapterStatus, type VoiceAdapterStatus } from '../voice-adapter-runtime.js';
import { probeNativeControlCapabilities, type NativeCapabilityReport } from './macos-control-foundation.js';
import { resolveAssistantIdentity, addressed } from '../assistant-identity.js';

export type FoundationSttState = 'LOCAL_READY' | 'CONFIG_HOLD' | 'BROWSER_FALLBACK_ONLY' | 'UNAVAILABLE';
export type FoundationTtsState = 'LOCAL_READY' | 'CONFIG_HOLD' | 'UNAVAILABLE';
export type FoundationWakeState = 'LOCAL_SENTINEL_READY' | 'MANUAL_TRIGGER_ONLY' | 'UNSUPPORTED';

const DEFAULT_FUZZY_RATIO = 0.78;

export interface WakeSentinelConfig {
  wakePhrase: string;
  aliases: string[];
  fuzzyRatio: number;
}

export function resolveWakeSentinelConfig(): WakeSentinelConfig {
  // The wake word IS the name — one setting, so the two can never disagree.
  const identity = resolveAssistantIdentity();
  const wakePhrase = identity.wakePhrase;
  const aliasEnv = String(process.env.SOLOMON_WAKE_ALIASES ?? '')
    .split(',')
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean);
  // Aliases are DERIVED from the chosen name. The built-in list used to be
  // appended unconditionally, which meant renaming to "Mia" left it still
  // answering to "Solomon" — an extra name, not a rename.
  const aliases = Array.from(new Set([wakePhrase.toLowerCase(), ...identity.aliases, ...aliasEnv]));
  const ratioRaw = Number(process.env.SOLOMON_WAKE_FUZZY_RATIO ?? DEFAULT_FUZZY_RATIO);
  const fuzzyRatio = Number.isFinite(ratioRaw) ? Math.min(0.98, Math.max(0.5, ratioRaw)) : DEFAULT_FUZZY_RATIO;
  return { wakePhrase, aliases, fuzzyRatio };
}

/**
 * Original bigram Dice-coefficient similarity. Used only for tolerant wake
 * matching against short tokens; deterministic and dependency-free.
 */
function tokenSimilarity(a: string, b: string): number {
  if (a === b) return 1;
  if (a.length < 2 || b.length < 2) return 0;
  const bigrams = (value: string): Map<string, number> => {
    const map = new Map<string, number>();
    for (let i = 0; i < value.length - 1; i += 1) {
      const gram = value.slice(i, i + 2);
      map.set(gram, (map.get(gram) ?? 0) + 1);
    }
    return map;
  };
  const left = bigrams(a);
  const right = bigrams(b);
  let intersection = 0;
  for (const [gram, count] of left) {
    const other = right.get(gram);
    if (other) intersection += Math.min(count, other);
  }
  return (2 * intersection) / (a.length - 1 + (b.length - 1));
}

export interface WakeSentinelResult {
  wakeDetected: boolean;
  matchedPhrase: string | null;
  matchStrategy: 'exact' | 'fuzzy' | 'none';
  residualCommand: string;
  /** Wake never auto-executes. This is a hard constant of the foundation. */
  autoExecute: false;
}

/**
 * Detect a wake phrase anywhere in a transcript and extract the residual command.
 * Returns autoExecute:false unconditionally — wake only arms a governed turn.
 */
export function detectWakeSentinel(transcript: string, config: WakeSentinelConfig = resolveWakeSentinelConfig()): WakeSentinelResult {
  const text = String(transcript ?? '').trim();
  const lower = text.toLowerCase();
  const none: WakeSentinelResult = { wakeDetected: false, matchedPhrase: null, matchStrategy: 'none', residualCommand: text, autoExecute: false };
  if (!lower) return none;

  const phrases = Array.from(new Set([config.wakePhrase.toLowerCase(), ...config.aliases])).sort((a, b) => b.length - a.length);

  // Exact / substring match first — strip the matched phrase to get the command.
  for (const phrase of phrases) {
    const index = lower.indexOf(phrase);
    if (index >= 0) {
      const residual = (text.slice(0, index) + ' ' + text.slice(index + phrase.length))
        .replace(/\s+/g, ' ')
        .replace(/^[\s,.:;!?-]+/, '')
        .trim();
      return { wakeDetected: true, matchedPhrase: phrase, matchStrategy: 'exact', residualCommand: residual, autoExecute: false };
    }
  }

  // Fuzzy per-token match for close variants ("solomon" ~ "salomon").
  const tokens = lower.split(/\s+/).map((token) => token.replace(/[.,!?;:()[\]{}"'`\-_/]/g, '')).filter(Boolean);
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i]!;
    for (const phrase of phrases) {
      if (phrase.includes(' ')) continue; // fuzzy only on single-word aliases
      if (tokenSimilarity(phrase, token) >= config.fuzzyRatio) {
        const residual = tokens.slice(i + 1).join(' ').trim();
        return { wakeDetected: true, matchedPhrase: phrase, matchStrategy: 'fuzzy', residualCommand: residual, autoExecute: false };
      }
    }
  }

  return none;
}

export type WakeGovernanceDisposition = 'ARMED_AWAIT_COMMAND' | 'ARMED_GOVERNED_TURN' | 'NO_WAKE';

export interface WakeGovernanceDecision {
  disposition: WakeGovernanceDisposition;
  matchedPhrase: string | null;
  residualCommand: string;
  /** Governance truth flags — asserted by marker-scan proofs. */
  autoExecute: false;
  wakeDoesNotAutoExecute: true;
  typedAndVoiceConvergeAtGovernance: true;
  governedRoute: 'ChatConsole.handleSend';
  providerTokenRequired: false;
  rawAudioStored: false;
  directLlmBrowsingAllowed: false;
  hiddenInternetCallAllowed: false;
  operatorMessage: string;
}

/**
 * Apply the Solomon wake governance boundary. A wake never runs anything; it
 * arms a governed turn whose residual command must still traverse governance.
 */
export function evaluateWakeGovernance(transcript: string, config: WakeSentinelConfig = resolveWakeSentinelConfig()): WakeGovernanceDecision {
  const sentinel = detectWakeSentinel(transcript, config);
  const disposition: WakeGovernanceDisposition = !sentinel.wakeDetected
    ? 'NO_WAKE'
    : sentinel.residualCommand
      ? 'ARMED_GOVERNED_TURN'
      : 'ARMED_AWAIT_COMMAND';
  const operatorMessage = disposition === 'NO_WAKE'
    ? 'No wake phrase detected. Nothing was armed or executed.'
    : disposition === 'ARMED_AWAIT_COMMAND'
      // {name} rather than a literal: a hardcoded name silently survives a
      // rename, which is exactly the bug this template style makes impossible.
      ? addressed('Wake detected. {name} is armed and awaiting a command. Nothing executes until the governed turn is reviewed.')
      : 'Wake detected. The command is armed for a governed turn and converges with typed input at governance. Nothing auto-executes.';
  return {
    disposition,
    matchedPhrase: sentinel.matchedPhrase,
    residualCommand: sentinel.residualCommand,
    autoExecute: false,
    wakeDoesNotAutoExecute: true,
    typedAndVoiceConvergeAtGovernance: true,
    governedRoute: 'ChatConsole.handleSend',
    providerTokenRequired: false,
    rawAudioStored: false,
    directLlmBrowsingAllowed: false,
    hiddenInternetCallAllowed: false,
    operatorMessage,
  };
}

export interface SovereignVoiceFoundationStatus {
  platform: NodeJS.Platform;
  sttState: FoundationSttState;
  ttsState: FoundationTtsState;
  wakeState: FoundationWakeState;
  wakePhrase: string;
  voiceAdapter: VoiceAdapterStatus;
  nativeCapabilities: NativeCapabilityReport[];
  governance: {
    wakeDoesNotAutoExecute: true;
    typedAndVoiceConvergeAtGovernance: true;
    providerTokenRequired: false;
    rawAudioStored: false;
    directLlmBrowsingAllowed: false;
    hiddenInternetCallAllowed: false;
  };
  requiredCopy: string[];
  probedAt: string;
}

function capabilityState(capabilities: NativeCapabilityReport[], id: NativeCapabilityReport['id']): NativeCapabilityReport | undefined {
  return capabilities.find((cap) => cap.id === id);
}

/**
 * Report the honest on-device voice foundation state by folding the local ASR
 * bridge status and the native capability probe into contract-aligned states.
 */
export function getSovereignVoiceFoundationStatus(): SovereignVoiceFoundationStatus {
  const config = resolveWakeSentinelConfig();
  const voiceAdapter = resolveVoiceAdapterStatus();
  const capabilities = probeNativeControlCapabilities();

  const sttState: FoundationSttState = voiceAdapter.localAsr.captureBridgeAvailable
    ? 'LOCAL_READY'
    : voiceAdapter.localAsr.configured
      ? 'CONFIG_HOLD'
      : capabilityState(capabilities, 'audio_capture')?.state === 'LIVE'
        ? 'CONFIG_HOLD'
        : 'BROWSER_FALLBACK_ONLY';

  const spokenOutput = capabilityState(capabilities, 'spoken_output');
  const ttsState: FoundationTtsState = spokenOutput?.state === 'LIVE'
    ? 'LOCAL_READY'
    : spokenOutput?.state === 'CONFIG_HOLD'
      ? 'CONFIG_HOLD'
      : 'UNAVAILABLE';

  const wakeState: FoundationWakeState = process.platform === 'darwin' || process.platform === 'linux' || process.platform === 'win32'
    ? 'LOCAL_SENTINEL_READY'
    : 'UNSUPPORTED';

  return {
    platform: process.platform,
    sttState,
    ttsState,
    wakeState,
    wakePhrase: config.wakePhrase,
    voiceAdapter,
    nativeCapabilities: capabilities,
    governance: {
      wakeDoesNotAutoExecute: true,
      typedAndVoiceConvergeAtGovernance: true,
      providerTokenRequired: false,
      rawAudioStored: false,
      directLlmBrowsingAllowed: false,
      hiddenInternetCallAllowed: false,
    },
    requiredCopy: [
      'The wake sentinel arms a governed turn. It does not auto-execute. Voice and typed input converge at governance.',
      'Spoken output and the local capture bridge run on-device. No external provider token is required and no raw audio is retained.',
      'Local ASR reports LOCAL_READY only when a resolvable on-device bridge is configured. Otherwise Solomon reports CONFIG_HOLD or browser fallback honestly.',
    ],
    probedAt: new Date().toISOString(),
  };
}
