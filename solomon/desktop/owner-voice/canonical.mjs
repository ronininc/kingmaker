// Canonical JSON + transcript hashing for the owner-voice attestation (contract cs-v2, B5).
//
// These three functions MUST stay byte-identical in behaviour to the server contract in
// server/src/runtime/control-surface/contracts.ts (canonicalJson, normalizeTranscriptForHash,
// transcriptSha256). The desktop mints, the server verifies; one differing byte anywhere turns
// every owner command into `transcript_mismatch` or `bad_mac`. tests/owner-voice-gate pins both
// sides against the frozen golden vector (ATTESTATION_GOLDEN).
//
// No Electron imports; nothing here reads the speaker ROUTING registry (it is routing-only).

import { createHash } from 'node:crypto';

/** Sorted keys at every depth, no whitespace, arrays in order, undefined members dropped. */
export function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((v) => canonicalJson(v)).join(',')}]`;
  const obj = value;
  return `{${Object.keys(obj).filter((k) => obj[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`).join(',')}}`;
}

export function sha256Hex(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

/** NFC, every whitespace run collapsed to one space, trimmed. Nothing else — case and punctuation are bound. */
export function normalizeTranscriptForHash(text) {
  return String(text ?? '').normalize('NFC').replace(/\s+/g, ' ').trim();
}

export function transcriptSha256(text) {
  return sha256Hex(normalizeTranscriptForHash(text));
}
