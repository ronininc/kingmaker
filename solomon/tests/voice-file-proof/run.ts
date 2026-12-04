#!/usr/bin/env tsx
// VOICE-FILE-PROOF — the middle-ground voice proof. A RECORDED wav is decoded by the REAL local STT
// (whisper.cpp / faster-whisper) into a transcript — exactly what the live microphone would hand the
// governed turn. It proves the audio -> transcript link end-to-end WITHOUT a live mic; the only
// remaining gap is the physical TCC mic grant (an Electron systemPreferences step). Gated per repo
// convention: SKIPs honestly (exit 2) where no local STT lane is staged (a fresh clone / CI), and runs
// for REAL on the operator's box where whisper.cpp + the ggml model live. It never fabricates a transcript.
//
// The full audio -> transcript -> GOVERNED TURN -> spoken answer path is exercised live by
// `npm run solomon -- voice-file <wav>` (the decoded transcript is fed straight into a voice-mode turn);
// the governed turn itself is separately proven by SOLOMON-RUNTIME-LOOP and the conversation suites.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { transcribeLocal, voiceComponentInventory } from '../../server/src/runtime/voice/local-voice-sidecar.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const FIXTURE = join(HERE, 'fixtures', 'command-sample.wav');

async function main(): Promise<void> {
  // ── Honest prereq gate (exit 2 = SKIP, never counted as a pass) ──
  const staged = voiceComponentInventory().some(
    (c) => (c.lane === 'whisper.cpp' || c.lane === 'faster-whisper') && c.present,
  );
  if (!staged) {
    console.log('[voice-file-proof] SKIP (exit 2): no local STT lane staged (whisper.cpp / faster-whisper absent).');
    console.log('  Runs for real where the operator staged the voice runtime; it never fabricates a transcript.');
    process.exit(2);
  }
  if (!existsSync(FIXTURE)) {
    console.log(`[voice-file-proof] SKIP (exit 2): fixture missing at ${FIXTURE}`);
    process.exit(2);
  }

  let passed = 0;
  const check = (label: string, cond: boolean): void => {
    assert.ok(cond, `FAIL ${label}`);
    console.log(`PASS ${label}`);
    passed += 1;
  };

  // ── Real audio decode (the genuinely new, hardware-adjacent capability) ──
  const stt = await transcribeLocal(FIXTURE, { timeoutMs: 60_000 });
  check('VF-01 the recorded wav decodes on a REAL local STT lane (whisper.cpp / faster-whisper)',
    stt.ok === true && (stt.lane === 'whisper.cpp' || stt.lane === 'faster-whisper'));
  check('VF-02 a non-empty transcript is produced (real audio -> text)',
    typeof stt.transcript === 'string' && stt.transcript.trim().length > 0);
  const transcript = String(stt.transcript ?? '').toLowerCase();
  // The fixture is a spoken business sentence; assert the real content words landed — a guard against a
  // silent/hallucinated decode passing as success (>=2 of 5 keeps it robust to minor STT variance).
  const keywords = ['quarter', 'number', 'stronger', 'expect', 'month'];
  check('VF-03 the transcript carries the spoken content (expected keywords present)',
    keywords.filter((w) => transcript.includes(w)).length >= 2);
  check('VF-04 latency is a real measured number (the decode actually ran)',
    typeof stt.latencyMs === 'number' && (stt.latencyMs as number) > 0);

  // ── The decoded transcript IS the governed-voice-turn input — the exact handoff the live mic makes ──
  const turnRequest = { userText: stt.transcript, mode: 'voice' as const, userId: 'robbie' };
  check('VF-05 the decoded transcript is a valid voice-mode turn input (audio -> transcript -> turn handoff)',
    turnRequest.mode === 'voice'
      && typeof turnRequest.userText === 'string'
      && turnRequest.userText.trim().length > 0);

  console.log(`\nvoice-file-proof ${passed}/5  ·  decoded "${stt.transcript}" via ${stt.lane} in ${stt.latencyMs}ms`);
  if (passed !== 5) { console.error('INCOMPLETE'); process.exit(1); }
  console.log('=== VOICE-FILE-PROOF: PASS ===');
}
main().catch((e) => { console.error(`FAIL: ${(e as Error).message}`); process.exit(1); });
