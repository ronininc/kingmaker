#!/usr/bin/env tsx
/**
 * KOKORO TTS LANE — spoken-output wiring proof.
 *
 * Proves that Kokoro-82M is a FIRST-CLASS engine on the spoken-output path
 * (voice-synthesis.ts → voice-tts.ts /synthesize): it is listed, it LEADS the
 * default best→worst order when present, a real synthesis runs end-to-end through
 * the spawn path, and — the doctrine that matters — it FAILS CLOSED with a reason
 * when the runtime is absent rather than returning silence dressed as success.
 *
 * The Kokoro weights are heavy and gitignored, so this injects a FAKE "python"
 * interpreter (the fake-seam pattern used across the voice proofs): it writes a
 * real wav and prints the same JSON line kokoro_tts.py prints. That exercises the
 * genuine spawn → wav → base64 path with zero model files. The entry stays the
 * REAL server/voice-sidecar/kokoro_tts.py so the presence check is honest.
 *
 * Run: node --experimental-sqlite ./server/node_modules/tsx/dist/cli.mjs tests/kokoro-tts-lane/run.ts
 */
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, chmodSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

let passed = 0;
function ok(name: string): void { passed += 1; console.log(`  ok  ${name}`); }

async function main(): Promise<void> {
  // Resolve repo files from THIS test's location, not the spawn cwd — run-all spawns suites from
  // server/, where a bare 'server/voice-sidecar/...' path (process.cwd()) does not exist.
  const repoRoot = resolve(join(dirname(fileURLToPath(import.meta.url)), '..', '..'));
  const realEntry = join(repoRoot, 'server', 'voice-sidecar', 'kokoro_tts.py');
  assert.equal(existsSync(realEntry), true, 'the real kokoro sidecar entry must exist in the repo');

  // A fake interpreter standing in for the kokoro venv python. Invoked as
  // `<python> <entry> <text> <out-wav>` — arg 3 is the wav path. It writes a
  // minimal-but-real RIFF/WAVE file and prints the one JSON line the TS bridge
  // parses. This proves the spawn→wav→base64 wiring without the 82M weights.
  const dir = mkdtempSync(join(tmpdir(), 'kokoro-lane-'));
  const fakePy = join(dir, 'fake-kokoro-python.sh');
  writeFileSync(
    fakePy,
    [
      '#!/usr/bin/env bash',
      'set -euo pipefail',
      'OUT="$3"',
      // 44-byte WAV header + a few PCM sample bytes → a non-empty, valid-shaped wav.
      'printf "RIFF\\x2c\\x00\\x00\\x00WAVEfmt \\x10\\x00\\x00\\x00\\x01\\x00\\x01\\x00\\x80\\xbb\\x00\\x00\\x00\\x77\\x01\\x00\\x02\\x00\\x10\\x00data\\x08\\x00\\x00\\x00\\x01\\x00\\x02\\x00\\x03\\x00\\x04\\x00" > "$OUT"',
      'printf \'{"ok": true, "lane": "kokoro", "sampleRate": 24000}\\n\'',
    ].join('\n'),
    'utf8',
  );
  chmodSync(fakePy, 0o755);

  // Env MUST be set before importing voice-synthesis: the runner paths are
  // resolved into module-level consts at import time.
  process.env.SOLOMON_KOKORO_PYTHON = fakePy;
  process.env.SOLOMON_KOKORO_ENTRY = realEntry;

  const synth = await import('../../server/src/runtime/voice-synthesis.ts');
  synth.resetSynthEngineProbes();

  // 1) Kokoro is a listed engine, available, with a truthful presence reason.
  const engines = synth.availableSynthEngines();
  const ko = engines.find((e) => e.id === 'kokoro');
  assert.ok(ko, 'kokoro must be a listed synthesis engine');
  assert.equal(ko!.available, true, 'kokoro must report available when python + entry are present');
  assert.match(ko!.reason, /Kokoro-82M natural voice present/);
  ok('KOK-01 kokoro is a first-class listed engine, available with a truthful presence reason');

  // 2) The DEFAULT (auto) pick LEADS with kokoro when present — the natural voice
  //    is what the operator hears, and a real synthesis runs end-to-end.
  const auto = synth.synthesizeLocal({ text: 'Hello, this is Solomon speaking naturally.' });
  assert.equal(auto.ok, true, `auto synthesis must succeed through kokoro (got: ${auto.reason})`);
  assert.equal(auto.engine, 'kokoro', 'the default order must lead with the natural kokoro voice when present');
  assert.equal(auto.format, 'wav');
  assert.equal(auto.sampleRate, 24000);
  assert.ok((auto.audioBase64?.length ?? 0) > 0, 'real audio bytes must be returned, not empty');
  assert.ok((auto.bytes ?? 0) > 0, 'the wav must be non-empty');
  ok('KOK-02 the default order leads with kokoro and returns real wav audio through the spawn path');

  // 3) An explicit engine:'kokoro' request is honored.
  const explicit = synth.synthesizeLocal({ text: 'Explicit kokoro request.', engine: 'kokoro' });
  assert.equal(explicit.ok, true);
  assert.equal(explicit.engine, 'kokoro');
  ok('KOK-03 an explicit engine:"kokoro" request synthesizes on the kokoro lane');

  // 4) FAIL CLOSED. Point kokoro at a python that does not exist: it must report
  //    unavailable and refuse with a reason — never fabricate audio. On this
  //    (linux) host the system engine is also absent, so the whole request fails
  //    closed, which is exactly the honest contract.
  process.env.SOLOMON_KOKORO_PYTHON = join(dir, 'does-not-exist-python');
  synth.resetSynthEngineProbes();
  const koGone = synth.kokoroEngineAvailable();
  assert.equal(koGone.ok, false, 'a missing kokoro python must be reported unavailable');
  assert.match(koGone.reason, /venv python not found/);
  const refused = synth.synthesizeLocal({ text: 'Should not fabricate audio.', engine: 'kokoro' });
  // synthesizeLocal deliberately falls back to the next engine so a requested-but-unavailable
  // engine never silences the node. On a host with NO other engine (Linux CI) that means the
  // request fails closed; on macOS /usr/bin/say is a real system engine, so the fallback may
  // succeed. The invariant on EVERY host: kokoro audio is never fabricated — any audio returned
  // is honestly labelled with the engine that actually produced it.
  if (refused.ok) {
    assert.notEqual(refused.engine, 'kokoro', 'a missing kokoro runtime must never be reported as kokoro audio');
    assert.equal(refused.engine, 'system', 'the only engine left on this host is the system engine');
    assert.equal(synth.systemEngineAvailable(), true, 'a fallback success requires a real system engine on this host');
  } else {
    assert.equal(refused.audioBase64, undefined, 'no audio bytes may be returned on a failed synthesis');
    assert.ok((refused.reason?.length ?? 0) > 0, 'a failed synthesis must carry a stated reason');
  }
  ok(`KOK-04 a missing kokoro runtime never fabricates kokoro audio (${refused.ok ? `honest fallback to ${refused.engine}` : 'failed closed with a reason'})`);

  console.log(`\nkokoro-tts-lane PASS (${passed}/4)`);
}

main().catch((error) => { console.error(error instanceof Error ? error.stack : error); process.exit(1); });
