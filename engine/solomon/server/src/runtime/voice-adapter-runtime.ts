import { existsSync } from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import { resolveWhisperBridge } from './native-control/whisper-bridge-runtime.js';

export type VoiceProviderId = 'local_asr' | 'browser_speech' | 'unavailable';
export type PreferredVoiceProvider = 'auto' | 'local_asr' | 'browser';

export interface VoiceAdapterStatus {
  provider: VoiceProviderId;
  available: boolean;
  reason: string;
  wakePhrase: string;
  micPermissionState: 'renderer_required' | 'not_checked';
  lastError: string | null;
  manualFallbackAvailable: true;
  rawAudioRetention: 'none';
  localAsr: {
    configured: boolean;
    command: string | null;
    commandFound: boolean;
    model: string | null;
    captureBridgeAvailable: boolean;
    /** Where the bridge command came from: explicit env, auto-detected whisper, or none. */
    bridgeSource: 'env' | 'auto-whisper' | 'none';
    reason: string;
  };
  browserSpeech: {
    configured: boolean;
    availabilityCheckedInRenderer: true;
    reason: string;
  };
}

export interface LocalAsrTranscriptResult {
  provider: 'local_asr';
  transcript: string;
  wakePhraseDetected: boolean;
  rawAudioRetention: 'none';
  capturedAt: string;
}

const DEFAULT_WAKE_PHRASE = 'Hey Solomon';
const DEFAULT_TIMEOUT_MS = 30_000;

function parsePreferredProvider(value: string | undefined): PreferredVoiceProvider {
  const normalized = String(value ?? 'auto').trim().toLowerCase();
  if (normalized === 'local_asr') return 'local_asr';
  if (normalized === 'browser') return 'browser';
  return 'auto';
}

function parseCommandLine(commandLine: string): { command: string; args: string[] } | null {
  const trimmed = commandLine.trim();
  if (!trimmed) return null;
  const tokens = trimmed.match(/"[^"]+"|'[^']+'|\S+/g) ?? [];
  if (tokens.length === 0) return null;
  const commandToken = tokens[0];
  if (!commandToken) return null;
  const args = tokens.slice(1);
  return {
    command: commandToken.replace(/^['"]|['"]$/g, ''),
    args: args.map((arg) => arg.replace(/^['"]|['"]$/g, '')),
  };
}

function commandFound(commandLine: string): boolean {
  const parsed = parseCommandLine(commandLine);
  if (!parsed) return false;
  const command = parsed.command;
  const commandResolves = existsSync(command)
    ? true
    : /[\\/]/.test(command)
      ? false
      : spawnSync(process.platform === 'win32' ? 'where.exe' : 'which', [command], { stdio: 'ignore', windowsHide: true }).status === 0;
  if (!commandResolves) return false;
  // If the command runs a script (interpreter + a path/script argument), that
  // script must exist — otherwise `node /missing/bridge.mjs` would falsely
  // report the bridge available (fake readiness) because `which node` succeeds.
  const pathLikeArgs = parsed.args.filter((arg) => arg.includes('/') || arg.includes('\\') || /\.(mjs|cjs|js|py|sh)$/i.test(arg));
  if (pathLikeArgs.some((arg) => !existsSync(arg))) return false;
  return true;
}

function timeoutMs(): number {
  const parsed = Number(process.env.SOLOMON_LOCAL_ASR_TIMEOUT_MS ?? DEFAULT_TIMEOUT_MS);
  if (!Number.isFinite(parsed)) return DEFAULT_TIMEOUT_MS;
  return Math.max(1_000, Math.min(parsed, 120_000));
}

export function resolveVoiceAdapterStatus(lastError: string | null = null): VoiceAdapterStatus {
  const preferred = parsePreferredProvider(process.env.SOLOMON_VOICE_PROVIDER);
  const wakePhrase = String(process.env.SOLOMON_WAKE_PHRASE ?? DEFAULT_WAKE_PHRASE).trim() || DEFAULT_WAKE_PHRASE;
  const envCommand = String(process.env.SOLOMON_LOCAL_ASR_COMMAND ?? '').trim();
  // When no explicit command is set, auto-detect the Solomon whisper.cpp bridge
  // (bridge script + whisper CLI + ggml model). Only then does local STT flip on.
  const autoBridge = envCommand ? null : resolveWhisperBridge();
  const localCommand = envCommand || (autoBridge?.command ?? '');
  const bridgeSource: 'env' | 'auto-whisper' | 'none' = envCommand
    ? 'env'
    : autoBridge?.available
      ? 'auto-whisper'
      : 'none';
  const localConfigured = localCommand.length > 0;
  const localCommandFound = localConfigured ? commandFound(localCommand) : false;
  const localModel = String(process.env.SOLOMON_LOCAL_ASR_MODEL ?? '').trim() || autoBridge?.model || null;
  const captureBridgeAvailable = localConfigured && localCommandFound;

  const localReason = !localConfigured
    ? (autoBridge?.reason ?? 'SOLOMON_LOCAL_ASR_COMMAND is not configured and no local whisper bridge was detected.')
    : bridgeSource === 'auto-whisper'
      ? `Local whisper.cpp bridge auto-detected. ${autoBridge?.reason ?? ''}`.trim()
      : localCommandFound
        ? 'Local ASR command bridge is configured. I will send JSON stdin and expects a JSON transcript response; no raw audio is retained by Solomon.'
        : 'SOLOMON_LOCAL_ASR_COMMAND is configured but the executable was not found on this device.';

  const selectedProvider: VoiceProviderId = preferred === 'local_asr'
    ? (captureBridgeAvailable ? 'local_asr' : 'unavailable')
    : preferred === 'browser'
      ? 'browser_speech'
      : captureBridgeAvailable
        ? 'local_asr'
        : 'browser_speech';

  const available = selectedProvider === 'local_asr'
    ? captureBridgeAvailable
    : false;

  const reason = selectedProvider === 'local_asr'
    ? localReason
    : selectedProvider === 'browser_speech'
      ? 'Browser speech support must be checked in the renderer. Packaged Chromium may not support speech recognition; typed fallback remains governed.'
      : localReason;

  return {
    provider: selectedProvider,
    available,
    reason,
    wakePhrase,
    micPermissionState: 'renderer_required',
    lastError,
    manualFallbackAvailable: true,
    rawAudioRetention: 'none',
    localAsr: {
      configured: localConfigured,
      command: localConfigured ? localCommand : null,
      commandFound: localCommandFound,
      model: localModel,
      captureBridgeAvailable,
      bridgeSource,
      reason: localReason,
    },
    browserSpeech: {
      configured: preferred === 'browser' || preferred === 'auto',
      availabilityCheckedInRenderer: true,
      reason: 'Browser SpeechRecognition is a fallback adapter only and may be unavailable in packaged Chromium.',
    },
  };
}

export async function captureLocalAsrTranscript(input: {
  wakePhrase?: string;
  activation?: 'manual' | 'wake';
  tenantId?: string;
  userId?: string;
  /** Optional pre-recorded audio file to transcribe instead of live capture. */
  audioPath?: string;
} = {}): Promise<LocalAsrTranscriptResult> {
  const status = resolveVoiceAdapterStatus();
  if (!status.localAsr.captureBridgeAvailable || !status.localAsr.command) {
    throw new Error(`LOCAL_ASR_UNAVAILABLE: ${status.localAsr.reason}`);
  }
  const parsed = parseCommandLine(status.localAsr.command);
  if (!parsed) throw new Error('LOCAL_ASR_UNAVAILABLE: Local ASR command is empty.');

  const payload = {
    action: 'transcribe',
    wakePhrase: input.wakePhrase ?? status.wakePhrase,
    activation: input.activation ?? 'manual',
    tenantId: input.tenantId,
    userId: input.userId,
    rawAudioRetention: 'none',
    ...(input.audioPath ? { audioPath: input.audioPath } : {}),
  };

  const stdoutChunks: Buffer[] = [];
  const stderrChunks: Buffer[] = [];
  const timeout = timeoutMs();

  const child = spawn(parsed.command, parsed.args, {
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
    env: {
      ...process.env,
      SOLOMON_WAKE_PHRASE: payload.wakePhrase,
      SOLOMON_LOCAL_ASR_MODEL: status.localAsr.model ?? '',
    },
  });

  const result = await new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`LOCAL_ASR_TIMEOUT: Local voice bridge did not return a transcript within ${timeout} ms.`));
    }, timeout);
    child.stdout.on('data', (chunk) => stdoutChunks.push(Buffer.from(chunk)));
    child.stderr.on('data', (chunk) => stderrChunks.push(Buffer.from(chunk)));
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal });
    });
    child.stdin.end(`${JSON.stringify(payload)}\n`);
  });

  if (result.code !== 0) {
    const stderr = Buffer.concat(stderrChunks).toString('utf8').trim();
    throw new Error(`LOCAL_ASR_FAILED: ${stderr || `command exited with ${result.code ?? result.signal ?? 'unknown'}`}`);
  }

  const stdout = Buffer.concat(stdoutChunks).toString('utf8').trim();
  let parsedOutput: Record<string, unknown>;
  try {
    parsedOutput = JSON.parse(stdout);
  } catch {
    parsedOutput = { transcript: stdout };
  }
  const transcript = typeof parsedOutput.transcript === 'string' ? parsedOutput.transcript.trim() : '';
  if (!transcript) throw new Error('LOCAL_ASR_EMPTY_TRANSCRIPT: Local voice bridge returned no transcript.');

  return {
    provider: 'local_asr',
    transcript,
    wakePhraseDetected: parsedOutput.wakePhraseDetected === true,
    rawAudioRetention: 'none',
    capturedAt: new Date().toISOString(),
  };
}
