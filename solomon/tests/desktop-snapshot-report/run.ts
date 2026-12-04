#!/usr/bin/env tsx
// DESKTOP SNAPSHOT → REPORTED — a DesktopHealthSnapshot makes self-assessment REPORT the
// voice + foundation layers instead of marking them "unreported (cross-process)".
//
// The voice/permissions/foundation layers live in the Electron main process, so a headless
// self-assessment marks them unknown. But the data is obtainable headlessly (the native
// orchestration voice probe + the foundation manifest on disk), and the self-assessment endpoint
// already accepts a `desktop` snapshot. This suite pins that contract: pass a snapshot and voice +
// foundation move OUT of layersUnknown; pass none and voice stays unreported (fail-safe honesty).
// Permissions are deliberately NOT in the headless snapshot (live mic/screen TCC needs the GUI),
// so they remain unreported either way — verified here too.

import assert from 'node:assert/strict';
import { buildSelfAssessment } from '../../server/src/runtime/self-assessment-engine.js';

const SNAPSHOT = {
  voice: { runtimePipeline: 'READY', physicalConversation: 'NOT_OBSERVED_HEADLESS', liveCompleted: 0, liveFailed: 0, flags: ['headless-native-probe', 'stt:LOCAL_READY', 'tts:LOCAL_READY', 'wake:LOCAL_SENTINEL_READY'] },
  foundation: [
    { id: 'voice.stt', label: 'Speech to text', proof: 'MANIFEST', wired: true, packaged: true },
    { id: 'reasoning.ollama', label: 'Ollama local reasoner', proof: 'EXTERNAL_RUNTIME_HEALTH_REQUIRED', wired: true, packaged: false },
  ],
};

async function main(): Promise<void> {
  let passed = 0;

  const withSnap = await buildSelfAssessment({ tenantId: 'primary', desktop: SNAPSHOT as never });
  const without = await buildSelfAssessment({ tenantId: 'primary' });

  // DSR-01: with the snapshot, voice is REPORTED (not in layersUnknown); without it, voice is unknown.
  assert.ok(!withSnap.layersUnknown.includes('voice'), 'a voice snapshot must move voice OUT of layersUnknown');
  assert.ok(without.layersUnknown.includes('voice'), 'no snapshot → voice stays unreported (fail-safe honesty)');
  console.log('DSR-01 a voice snapshot makes the voice layer REPORTED; absent it stays unreported');
  passed += 1;

  // DSR-02: the reported voice layer surfaces the real sub-state as weaknesses (visible, with reasons),
  // e.g. "no live voice turn yet" — reported honestly rather than hidden under "unreported".
  const voiceWeaknesses = withSnap.weaknesses.filter((w) => w.layer === 'voice');
  assert.ok(voiceWeaknesses.length > 0, 'a reported voice layer enumerates its real weaknesses');
  assert.ok(!voiceWeaknesses.some((w) => /unreported|cross-process/i.test(String(w.weakness ?? ''))), 'a reported voice layer is not "unreported"');
  console.log('DSR-02 the reported voice layer enumerates real weaknesses (visible + reasoned), not "unreported"');
  passed += 1;

  // DSR-03: foundation capabilities from the snapshot are reported. A BUNDLED capability that is unpackaged
  // is a real gap (WARN). A separately-installed external runtime (Ollama) is unpackaged BY DESIGN: when it
  // is present on this machine it is not a gap at all; when absent it is an INFO fact, never a failure
  // (operator rule 2026-09-28). Presence is injected so the proof does not depend on this Mac's Ollama.
  const gapSnap = { ...SNAPSHOT, foundation: [...SNAPSHOT.foundation, { id: 'voice.tts', label: 'Speech output', proof: 'INSTALLED_PROOF_REQUIRED', wired: true, packaged: false }] };
  const present = await buildSelfAssessment({ tenantId: 'primary', desktop: gapSnap as never, useDesktopCache: false, deps: { externalRuntimePresent: () => true } });
  const absent = await buildSelfAssessment({ tenantId: 'primary', desktop: gapSnap as never, useDesktopCache: false, deps: { externalRuntimePresent: () => false } });
  const row = (a: typeof present, id: string) => a.weaknesses.find((w) => w.id === id);
  assert.equal(row(present, 'capabilities:foundation:reasoning.ollama'), undefined, 'a present external runtime is not reported as a gap');
  assert.equal(row(absent, 'capabilities:foundation:reasoning.ollama')?.severity, 'INFO', 'an absent external runtime is an INFO fact, not a failure');
  assert.equal(row(present, 'capabilities:foundation:voice.tts')?.severity, 'WARN', 'an unpackaged BUNDLED capability is still a real gap');
  console.log('DSR-03 foundation from the snapshot: bundled-but-unpackaged = gap; external runtime present = nothing, absent = INFO');
  passed += 1;

  // DSR-04: permissions are NOT in the headless snapshot, so they stay honestly unreported — the CLI
  // never fabricates a mic/screen TCC grant it cannot read headlessly.
  assert.ok(withSnap.layersUnknown.includes('permissions'), 'permissions stay unreported without a live desktop grant (never fabricated)');
  console.log('DSR-04 permissions stay honestly unreported (live mic/screen TCC needs the GUI — never fabricated)');
  passed += 1;

  console.log(`\ndesktop-snapshot-report ${passed}/4`);
  if (passed !== 4) { console.error('INCOMPLETE'); process.exit(1); }
}

main().catch((e) => { console.error(e); process.exit(1); });
