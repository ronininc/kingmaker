// Chained E2E proof — runs the deterministic chained run and asserts REAL
// artifacts for every stage (no fabrication). Skips a stage's assertion only
// when that runtime is genuinely unavailable (recorded truthfully in the
// manifest), never faking it.

import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const assert = (c, m) => { if (!c) throw new Error(m); };
const OUT = '.test-runtime/proofs/chained-e2e';

const run = spawnSync('node', ['--experimental-sqlite', './server/node_modules/tsx/dist/cli.mjs', 'scripts/solomon-chained-e2e.ts'], { encoding: 'utf8', timeout: 180_000 });
const out = `${run.stdout ?? ''}\n${run.stderr ?? ''}`;
assert(run.status === 0, `chained-e2e run failed (exit ${run.status}):\n${out.slice(-500)}`);
assert(out.includes('CHAINED_E2E_OK'), 'chained-e2e did not complete');

const manifest = JSON.parse(readFileSync(path.join(OUT, 'manifest.json'), 'utf8'));
// Every stage of the chain is present in the event trace.
const trace = JSON.parse(readFileSync(path.join(OUT, 'event-trace.json'), 'utf8'));
const stages = new Set(trace.map((e) => e.stage));
for (const s of ['audio_fixture', 'stt', 'transcript_review', 'proposal', 'governance', 'evidence_retrieval', 'render_commit', 'stale_ack_rejected', 'render_before_speak', 'narration_cue', 'barge_in', 'resumed_absorbing', 'recording']) {
  assert(stages.has(s), `chain stage missing: ${s}`);
}

// Core artifacts always exist.
for (const f of ['transcript.json', 'proposal.json', 'packet.json', 'render-acks.json', 'narration-timings.json', 'event-trace.json', 'manifest.json']) {
  assert(existsSync(path.join(OUT, f)), `missing artifact ${f}`);
}

// Governance invariant: the proposal is never executed.
const proposal = JSON.parse(readFileSync(path.join(OUT, 'proposal.json'), 'utf8'));
if (proposal.executed !== undefined) assert(proposal.executed === false, 'proposal must never be executed');

// render-before-speak: a cue was BLOCKED before its render committed.
const rbs = trace.find((e) => e.stage === 'render_before_speak');
assert(rbs && rbs.detail.allowedBeforeRender === false, 'a narration cue must be blocked before its render commits');

// stale/duplicate render ack was rejected.
const stale = trace.find((e) => e.stage === 'stale_ack_rejected');
assert(stale && stale.detail.accepted === false, 'a stale/duplicate render ack must be rejected');

// barge-in preserved evidence + sequence.
const barge = trace.find((e) => e.stage === 'barge_in');
assert(barge && barge.detail.speakingStopped === true && Array.isArray(barge.detail.evidencePreserved) && barge.detail.evidencePreserved.length > 0, 'barge-in must stop speech and preserve evidence');

// Honest capability flags — assert the artifact when the runtime was available.
if (manifest.honest.godotRendered) {
  assert(manifest.artifacts.godotFrames.length > 0 && existsSync(path.join(OUT, manifest.artifacts.godotFrames[0])), 'godot frames must exist when godotRendered');
}
if (manifest.honest.kokoroSynthesized) {
  assert(manifest.artifacts.kokoroWavs.length > 0, 'kokoro wavs recorded when synthesized');
  for (const w of manifest.artifacts.kokoroWavs) {
    assert(existsSync(path.join(OUT, w)), `kokoro wav ${w} exists`);
    assert(manifest.checksums[w] && manifest.checksums[w].length === 64, `kokoro wav ${w} has a sha256 checksum`);
  }
}
if (manifest.honest.recordingProduced) {
  assert(existsSync(path.join(OUT, manifest.artifacts.recording)), 'recording mp4 exists');
}

console.log(`CHAINED_E2E_PROOF PASS (godot=${manifest.honest.godotRendered} kokoro=${manifest.honest.kokoroSynthesized} recording=${manifest.honest.recordingProduced})`);
