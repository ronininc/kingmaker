import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { attachSpeakerSidecar } from '../../desktop/speaker-sidecar-bridge.mjs';

// Live log: `speaker.timeout utteranceId=spk-1 timeoutMs=1200` → identity degraded
// open on the operator's FIRST command. CAMPPlus's first inference in a fresh
// process is cold (817ms vs 42ms warm, measured on the packaged sidecar). This fake
// sidecar replays that: the first embed is slow, every later one is fast.
const dir = mkdtempSync(join(tmpdir(), 'speaker-warmup-'));
const sidecar = join(dir, 'sidecar');
writeFileSync(sidecar, `#!${process.execPath}
let first = true; let buf = '';
const out = (e) => process.stdout.write(JSON.stringify(e) + '\\n');
setTimeout(() => out({ event: 'speaker.model_loaded', dim: 4, modelId: 'fake' }), 50);
process.stdin.on('data', (d) => {
  buf += d; let nl;
  while ((nl = buf.indexOf('\\n')) >= 0) {
    const req = JSON.parse(buf.slice(0, nl)); buf = buf.slice(nl + 1);
    const cost = first ? 800 : 20; first = false;
    const t = Date.now(); while (Date.now() - t < cost) { /* serial CPU inference */ }
    out({ event: 'speaker.embedding', utteranceId: req.utteranceId, embedding: [1, 0, 0, 0], dim: 4 });
  }
});
`, { mode: 0o755 });
const frames = [new Float32Array(16000).fill(0.1)];
const run = async (warmupMs) => {
  const logs = [];
  const proc = spawn(sidecar, [], { stdio: ['pipe', 'pipe', 'inherit'] });
  const bridge = attachSpeakerSidecar(proc, { timeoutMs: 300, warmupMs, log: (m, x) => logs.push({ m, ...x }) });
  await bridge.whenReady();
  if (warmupMs > 0) for (let i = 0; i < 60 && !logs.some((l) => l.m === 'speaker.warmed'); i++) await new Promise((r) => setTimeout(r, 50));
  const first = await bridge.identify({ captured: frames });
  await new Promise((r) => setTimeout(r, 900));
  bridge.dispose(); proc.kill();
  return { first, logs };
};
try {
  const cold = await run(0);
  assert.equal(cold.first, null, 'without warm-up the first command misses the window');
  const late = cold.logs.find((l) => l.m === 'speaker.late');
  assert.ok(late && late.latencyMs >= 700, 'a late embedding is logged with its real latency');

  const warm = await run(1000);
  assert.ok(warm.logs.find((l) => l.m === 'speaker.warmed'), 'warm-up completes and is logged');
  assert.deepEqual(warm.first?.embedding, [1, 0, 0, 0], 'first command identified inside the window');
  assert.ok(!warm.logs.some((l) => l.m === 'speaker.timeout'), 'no timeout after warm-up');
  assert.ok(!warm.logs.some((l) => l.utteranceId === 'spk-warmup' && l.m !== 'speaker.warmed'), 'warm-up never resolves an identify');
  console.log('PASS 5/5 speaker warm-up: cold miss reproduced, late latency logged, warm-up logged, first command identified, no timeout');
} finally { rmSync(dir, { recursive: true, force: true }); }
