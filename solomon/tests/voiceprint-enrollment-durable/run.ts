#!/usr/bin/env tsx
/**
 * DURABLE LOCAL VOICEPRINT ENROLLMENT — cross-relaunch recognition proof.
 *
 * The Siri-style promise: enroll ONCE, and Solomon recognizes the speaker on the
 * NEXT launch. This proves it two ways:
 *   1. Over an INJECTED in-memory store: enroll → construct a FRESH engine from the
 *      same store (a simulated relaunch) → the enrolled voice is recognized, an
 *      unenrolled voice is honestly "unknown".
 *   2. Over the REAL per-node SQLite store on disk: enroll, drop every in-memory DB
 *      handle (closeNodeDbs — a genuine process-restart simulation), reopen from
 *      disk, and still recognize. This is the actual "per-node data architecture"
 *      the enrollment persists to.
 * Plus the doctrine: personalize-only (recognition attaches a name, never a gate),
 * fail-closed (a corrupt persisted centroid is skipped, never trusted as an identity).
 *
 * Voiceprints are passed as unit vectors directly (identify() matches by cosine on
 * the given embedding), so no sherpa model files are needed — the enroll→persist→
 * rehydrate→identify LOGIC is what is under test.
 *
 * Run: SOLOMON_DATA_DIR=<tmp> node --experimental-sqlite ./server/node_modules/tsx/dist/cli.mjs tests/voiceprint-enrollment-durable/run.ts
 */
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Isolate all durable storage to a throwaway dir BEFORE importing the storage layer.
process.env.SOLOMON_DATA_DIR = mkdtempSync(join(tmpdir(), 'voiceprint-durable-'));

let passed = 0;
function ok(name: string): void { passed += 1; console.log(`  ok  ${name}`); }

function unit(vec: number[]): number[] {
  const n = Math.sqrt(vec.reduce((s, x) => s + x * x, 0)) || 1;
  return vec.map((x) => x / n);
}
// Well-separated "voices". ALICE_2 is a perturbed second capture of Alice — still
// clearly closest to Alice, proving recognition is by voice, not by exact bytes.
const ALICE = unit([1, 0, 0, 0]);
const ALICE_2 = unit([0.95, 0.06, 0.05, 0.0]);
const STRANGER = unit([0.2, 0.4, 0.4, 0.7]);

async function main(): Promise<void> {
  const {
    createDefaultVoiceSpeakerDiarization,
  } = await import('../../server/src/runtime/voice-speaker-diarization.ts');
  const {
    PersistentVoiceEnrollment,
    createNodeRecordVoiceprintStore,
  } = await import('../../server/src/runtime/voiceprint-enrollment.ts');
  const { closeNodeDbs } = await import('../../server/src/storage/db.ts');

  const repoRoot = process.cwd();

  // ── 1) Injected in-memory store: enroll → simulated relaunch → recognize ──────
  const memRows: unknown[] = [];
  const memStore = {
    load: () => memRows.map((r) => JSON.parse(JSON.stringify(r))) as never,
    save: (prints: readonly unknown[]) => { memRows.length = 0; memRows.push(...prints.map((p) => JSON.parse(JSON.stringify(p)))); },
  };

  const beforeRelaunch = new PersistentVoiceEnrollment(createDefaultVoiceSpeakerDiarization(repoRoot), memStore as never);
  assert.equal(beforeRelaunch.restoredCount, 0, 'a fresh store rehydrates nothing');
  const enroll = beforeRelaunch.enroll('Alice', [ALICE]);
  assert.equal(enroll.ok, true, `enrollment must succeed (got ${enroll.reason})`);
  assert.equal(memRows.length, 1, 'the enrolled voiceprint must be persisted to the store');
  ok('VPE-01 a one-time enrollment persists the voiceprint durably to the store');

  // THE RELAUNCH: a brand-new engine + a brand-new enrollment over the SAME store.
  // Nothing is carried in memory across this line except the persisted bytes.
  const afterRelaunch = new PersistentVoiceEnrollment(createDefaultVoiceSpeakerDiarization(repoRoot), memStore as never);
  assert.equal(afterRelaunch.restoredCount, 1, 'the relaunch must rehydrate the one enrolled voiceprint');
  const recognized = afterRelaunch.identify(ALICE_2);
  assert.equal(recognized.kind, 'known', `Alice must be recognized after a relaunch (got ${recognized.kind}: ${recognized.reason})`);
  assert.equal(recognized.label, 'Alice');
  assert.ok((recognized.similarity ?? 0) >= recognized.threshold, 'the match must clear the threshold');
  ok('VPE-02 after a simulated relaunch the enrolled speaker is recognized across the store');

  // Personalize-only + fail-closed: an unenrolled voice is honestly "unknown", not
  // guessed as Alice. Recognition attaches a name; it never gates anything.
  const stranger = afterRelaunch.identify(STRANGER);
  assert.equal(stranger.kind, 'unknown', 'an unenrolled voice must be unknown, never fabricated as an enrolled name');
  assert.equal(stranger.label, null);
  ok('VPE-03 an unenrolled voice is honestly unknown (personalize-only, never fabricated)');

  // ── 2) REAL per-node SQLite store on disk, across a true handle drop ──────────
  const nodeId = 'operator-voice-node';
  const tenantId = 'primary';
  // The engine's embedder/diarizer are irrelevant to identify(embedding); the
  // default honest-unavailable backends are exactly right for the logic under test.
  const diskStore = createNodeRecordVoiceprintStore({ nodeId, tenantId });
  const diskEnrollClean = new PersistentVoiceEnrollment(createDefaultVoiceSpeakerDiarization(repoRoot), diskStore);
  assert.equal(diskEnrollClean.enroll('Alice', [ALICE]).ok, true);
  assert.equal(diskEnrollClean.list().length, 1);

  // GENUINE RELAUNCH: drop every cached DB handle so the next read comes from disk.
  closeNodeDbs();

  const diskReopen = createNodeRecordVoiceprintStore({ nodeId, tenantId });
  const afterProcessRestart = new PersistentVoiceEnrollment(createDefaultVoiceSpeakerDiarization(repoRoot), diskReopen);
  assert.equal(afterProcessRestart.restoredCount, 1, 'the voiceprint must survive a real per-node DB handle drop (process restart)');
  const diskRecognized = afterProcessRestart.identify(ALICE_2);
  assert.equal(diskRecognized.kind, 'known', 'Alice must be recognized after a real disk-backed relaunch');
  assert.equal(diskRecognized.label, 'Alice');
  ok('VPE-04 the voiceprint persists in the real per-node SQLite store and recognizes across a process restart');

  // Cross-tenant isolation: a different tenant on the SAME node sees no voiceprint.
  const otherTenant = new PersistentVoiceEnrollment(
    createDefaultVoiceSpeakerDiarization(repoRoot),
    createNodeRecordVoiceprintStore({ nodeId, tenantId: 'other-tenant' }),
  );
  assert.equal(otherTenant.restoredCount, 0, 'another tenant on the same node must not read the operator biometrics');
  ok('VPE-05 voiceprints are tenant-scoped in the per-node store — no cross-tenant biometric read');

  // ── 3) Fail-closed on a corrupt persisted centroid ───────────────────────────
  const corruptStore = {
    load: () => ([
      { id: 'spk-good', label: 'Good', centroid: ALICE, samples: 1, dim: 4, enrolledAt: '', updatedAt: '' },
      { id: 'spk-bad', label: 'Bad', centroid: ['not', 'a', 'number'], samples: 1, dim: 3, enrolledAt: '', updatedAt: '' },
      { id: 'spk-empty', label: 'Empty', centroid: [], samples: 1, dim: 0, enrolledAt: '', updatedAt: '' },
    ] as never),
    save: () => { /* not exercised here */ },
  };
  const guarded = new PersistentVoiceEnrollment(createDefaultVoiceSpeakerDiarization(repoRoot), corruptStore as never);
  assert.equal(guarded.restoredCount, 1, 'only the valid voiceprint is restored; corrupt centroids are skipped, never trusted');
  assert.equal(guarded.list().length, 1);
  assert.equal(guarded.identify(ALICE_2).label, 'Good');
  ok('VPE-06 a corrupt persisted centroid is skipped (fail-closed), never loaded as an identity');

  console.log(`\nvoiceprint-enrollment-durable PASS (${passed}/6)`);
  closeNodeDbs();
}

main().catch((error) => { console.error(error instanceof Error ? error.stack : error); process.exit(1); });
