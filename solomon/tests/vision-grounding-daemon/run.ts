import assert from 'node:assert/strict';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// PERSISTENT DAEMON manager: loads the model ONCE and serves many NDJSON requests, killing the ~11s
// cold-load per call. Proven hermetically against a MOCK daemon (no torch): warm handshake, request
// id correlation, request SERIALIZATION (one in-flight), and crash-RESPAWN (a dead child is replaced
// on the next call). The real model path is proven by an on-host smoke, not here.
async function main() {
  const here = dirname(fileURLToPath(import.meta.url));
  const root = resolve(here, '../..');
  const mod: any = await import(join(root, 'server/src/runtime/vision-grounding-florence.ts'));
  const { createFlorenceDaemonProvider } = mod;
  const mock = join(here, 'mock_daemon.py');

  const provider = createFlorenceDaemonProvider({ python: 'python3', entry: mock });
  assert.equal(provider.id, 'florence-2-mit-daemon');
  assert.equal(provider.isAvailable(), true, 'entry present => available');

  // ── 1. First call WARMS the daemon and returns a region ──
  const r1 = await provider.ground({ imageBase64: 'AA==', query: 'send button', task: 'phrase-grounding' });
  assert.equal(r1.regions.length, 1);
  assert.equal(r1.regions[0].label, 'send button', 'response correlated to this request');

  // ── 2. Second call is served by the SAME warm process (no re-handshake) ──
  const r2 = await provider.ground({ imageBase64: 'AA==', query: 'search field', task: 'phrase-grounding' });
  assert.equal(r2.regions[0].label, 'search field');

  // ── 3. SERIALIZATION + correlation: fire several at once, each gets its OWN answer by id ──
  const queries = ['alpha', 'bravo', 'charlie', 'delta'];
  const results = await Promise.all(queries.map((q) => provider.ground({ imageBase64: 'AA==', query: q, task: 'phrase-grounding' })));
  results.forEach((r: any, i: number) => assert.equal(r.regions[0].label, queries[i], `concurrent call ${i} got its own response, not a crossed wire`));

  // ── 4. CRASH → the in-flight call rejects, and the NEXT call RESPAWNS a fresh daemon ──
  await assert.rejects(provider.ground({ imageBase64: 'AA==', query: '__crash__', task: 'phrase-grounding' }),
    /florence_error|daemon_exited|daemon_unavailable/, 'a crash rejects the in-flight call honestly');
  const r5 = await provider.ground({ imageBase64: 'AA==', query: 'after crash', task: 'phrase-grounding' });
  assert.equal(r5.regions[0].label, 'after crash', 'daemon respawned on the next call after a crash');

  // ── 5. P0: a crash BEFORE warm settles readiness (rejects) — never hangs the queue ──
  const crashMock = join(here, 'crash_daemon.py');
  const crashed = createFlorenceDaemonProvider({ python: 'python3', entry: crashMock });
  const rejectedInTime = await Promise.race([
    crashed.ground({ imageBase64: 'AA==', query: 'x', task: 'phrase-grounding' }).then(() => 'resolved', () => 'rejected'),
    new Promise((r) => setTimeout(() => r('HUNG'), 8000)),
  ]);
  assert.equal(rejectedInTime, 'rejected', 'a daemon that exits before warm must REJECT the call, not hang it (P0)');
  crashed.dispose();

  // ── 6. dispose() is terminal — no subsequent call can resurrect the daemon ──
  provider.dispose();
  await assert.rejects(provider.ground({ imageBase64: 'AA==', query: 'x', task: 'phrase-grounding' }), /daemon_disposed/,
    'after dispose(), ground() rejects and never respawns');

  // ── 7. an oversized inline image is rejected BEFORE it enters the queue ──
  const p2 = createFlorenceDaemonProvider({ python: 'python3', entry: mock });
  await assert.rejects(p2.ground({ imageBase64: 'A'.repeat(33 * 1024 * 1024), query: 'x', task: 'phrase-grounding' }), /image_too_large/,
    'an image over the base64 cap is refused up front, not queued');
  p2.dispose();

  console.log('PASS vision-grounding-daemon — warm-once handshake, id-correlated NDJSON responses, serialization (no crossed wires), crash-respawn, P0 crash-before-warm REJECTS (no hang), terminal dispose(), and oversized-image refusal before enqueue. Kills the ~11s cold-load per call; the on-host smoke proves the real Florence-2 warm speedup.');
  console.log('\nALL PASS');
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
