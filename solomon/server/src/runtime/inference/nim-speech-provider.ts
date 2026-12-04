import { getNimApiKey, isNimConfigured } from './nim-provider.js';
import { assessEgressSafety } from './egress-guard.js';
import { scanForCustomerData } from '../egress-firewall.js';
import type { SynthRequest, SynthResult } from '../voice-synthesis.js';
import { normalizeSpokenText } from '../voice-text-normalize.js';

const HOSTED_BASE = 'https://877104f7-e885-42b9-8de8-f6e4c6303969.invocation.api.nvcf.nvidia.com';
const MAX_AUDIO_BYTES = 12 * 1024 * 1024;

export function nimSpeechConfiguration() {
  const requested = process.env.SOLOMON_NIM_TTS_ENABLED === '1';
  return { requested, available: requested && isNimConfigured(), engine: 'nim' as const,
    voice: process.env.SOLOMON_NIM_TTS_VOICE || 'Magpie-Multilingual.EN-US.Aria',
    reason: !requested ? 'nim_speech_not_enabled' : !isNimConfigured() ? 'nim_speech_unconfigured' : 'nim_speech_configured' };
}

function speechBase(): string | null {
  try {
    const url = new URL(process.env.SOLOMON_NIM_TTS_BASE_URL || HOSTED_BASE);
    // Provider credentials never follow redirects or an arbitrary endpoint.
    if (url.protocol !== 'https:' || !/^[a-f0-9-]+\.invocation\.api\.nvcf\.nvidia\.com$/.test(url.hostname)
      || url.username || url.password || url.port || url.search || url.hash || url.pathname !== '/') return null;
    return url.origin;
  } catch { return null; }
}

export function inspectSpeechWav(bytes: Buffer): { sampleRate: number; durationMs: number; samples: number; rms: number } | null {
  if (bytes.length < 44 || bytes.length > MAX_AUDIO_BYTES || bytes.toString('ascii', 0, 4) !== 'RIFF'
    || bytes.toString('ascii', 8, 12) !== 'WAVE' || bytes.readUInt32LE(4) + 8 !== bytes.length) return null;
  let sampleRate = 0; let dataBytes = 0; let energy = 0;
  for (let at = 12; at + 8 <= bytes.length;) {
    const size = bytes.readUInt32LE(at + 4);
    const end = at + 8 + size;
    if (end > bytes.length) return null;
    const kind = bytes.toString('ascii', at, at + 4);
    if (kind === 'fmt ') {
      if (size < 16 || bytes.readUInt16LE(at + 8) !== 1 || bytes.readUInt16LE(at + 10) !== 1 || bytes.readUInt16LE(at + 22) !== 16) return null;
      sampleRate = bytes.readUInt32LE(at + 12);
    }
    if (kind === 'data') {
      if (size % 2) return null;
      dataBytes += size;
      for (let pos = at + 8; pos < end; pos += 2) energy += (bytes.readInt16LE(pos) / 32768) ** 2;
    }
    at = end + (size % 2);
  }
  if (sampleRate < 8000 || sampleRate > 48000 || !dataBytes || dataBytes % 2) return null;
  const samples = dataBytes / 2;
  return { sampleRate, samples, durationMs: Math.round(samples / sampleRate * 1000), rms: Math.sqrt(energy / samples) };
}

export async function synthesizeNimSpeech(request: SynthRequest,
  options: { signal?: AbortSignal; fetchImpl?: typeof fetch } = {}): Promise<SynthResult> {
  const started = Date.now();
  const failure = (reason: string): SynthResult => ({ ok: false, engine: 'nim', reason });
  const config = nimSpeechConfiguration();
  if (!config.available) return failure(config.reason);
  const rawText = String(request.text || '');
  // Pronunciation formatting changes case and symbols; scan before that transform
  // so credential and protected-data markers cannot disappear during shaping.
  if (request.containsSensitiveData || !assessEgressSafety(rawText).safe || scanForCustomerData(rawText).length) return failure('nim_speech_egress_blocked');
  const text = normalizeSpokenText(rawText);
  if (!text || text.length > 6000) return failure('nim_speech_invalid_text');
  if (!assessEgressSafety(text).safe || scanForCustomerData(text).length) return failure('nim_speech_egress_blocked');
  const base = speechBase();
  if (!base) return failure('nim_speech_invalid_endpoint');
  const spanish = /^es(?:-|$)/i.test(request.language || '');
  const voice = request.voice?.startsWith('Magpie-') ? request.voice : spanish ? 'Magpie-Multilingual.ES-US.Isabela' : config.voice;
  const locale = spanish ? 'es-US' : request.language || voice.split('.')[1] || 'en-US';
  const language = locale.slice(0, 2).toLowerCase() + '-' + (locale.split('-')[1] || 'US').toUpperCase();
  const form = new FormData();
  form.set('text', text); form.set('language', language);
  form.set('voice', voice); form.set('encoding', 'LINEAR_PCM'); form.set('sample_rate_hz', '44100');
  const signal = options.signal ? AbortSignal.any([options.signal, AbortSignal.timeout(30_000)]) : AbortSignal.timeout(30_000);
  if (signal.aborted) return failure('nim_speech_cancelled');
  try {
    const response = await (options.fetchImpl || fetch)(`${base}/v1/audio/synthesize`, {
      method: 'POST', headers: { Authorization: `Bearer ${getNimApiKey()}` }, body: form, signal, redirect: 'error',
    });
    if (!response.ok) { await response.body?.cancel(); return failure(`nim_speech_http_${response.status}`); }
    const reader = response.body?.getReader();
    if (!reader) return failure('nim_speech_no_audio');
    const chunks: Uint8Array[] = []; let length = 0;
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      length += next.value.length;
      if (length > MAX_AUDIO_BYTES) { await reader.cancel(); return failure('nim_speech_audio_too_large'); }
      chunks.push(next.value);
    }
    const audio = Buffer.concat(chunks);
    const metadata = inspectSpeechWav(audio);
    if (!metadata) return failure('nim_speech_invalid_audio');
    if (signal.aborted) return failure('nim_speech_cancelled');
    return { ok: true, engine: 'nim', audioBase64: audio.toString('base64'), format: 'wav', bytes: audio.length,
      ...metadata, voice, latencyMs: Date.now() - started };
  } catch {
    // Never include provider response bodies, keys, prompts, or request URLs in diagnostics.
    return failure(signal.aborted ? 'nim_speech_cancelled' : 'nim_speech_transport_failed');
  }
}
