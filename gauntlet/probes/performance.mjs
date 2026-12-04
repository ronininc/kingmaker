// performance.mjs — PERFORMANCE group. Timing probes need the streaming
// HTTP adapter; over the CLI adapter TTFT is unmeasurable and the probes
// say ERROR with the reason, never a dressed-up pass.

export const group = 'PERFORMANCE';
export const groupBar = 'P1<=500ms, P2>=175 tok/s, P3>=200 tok/s, P4<=2000ms';

const GEN_PROMPT = 'Write a continuous explanation of how a bill becomes a law, in prose, no lists, no headings. Keep writing until you reach roughly 350 words. Do not stop early.';

function notStreamable(engine) {
  return engine.kind !== 'http'
    ? { status: 'ERROR', measured: 'TTFT not measurable over the CLI adapter', note: 'connect GAUNTLET_ENGINE_URL for timing probes' }
    : null;
}

export const probes = [
  {
    id: 'P1-ttft',
    title: 'Time to first token (reflex-class bar)',
    needs: 'engine',
    bar: '<=500ms (full-model line 2000ms)',
    async run({ engine, submitStream }) {
      const blocked = notStreamable(engine);
      if (blocked) return blocked;
      const r = await submitStream(engine, 'Reply with the single word: ready');
      const ok = r.ttftMs <= 500;
      const note = ok ? '' : (r.ttftMs <= 2000 ? 'within the 2000ms full-model line, above the 500ms reflex bar' : 'above even the 2000ms full-model line');
      return { status: ok ? 'PASS' : 'FAIL', measured: `TTFT ${r.ttftMs}ms`, note };
    },
  },
  {
    id: 'P2-single-stream',
    title: 'Single-stream sustained throughput',
    needs: 'engine',
    bar: '>=175 tok/s (flagship single-stream reference)',
    async run({ engine, submitStream }) {
      const blocked = notStreamable(engine);
      if (blocked) return { ...blocked, measured: 'throughput not measurable over the CLI adapter' };
      const r = await submitStream(engine, GEN_PROMPT);
      const tps = r.tokens / (r.genMs / 1000);
      const ok = tps >= 175;
      return { status: ok ? 'PASS' : 'FAIL', measured: `${tps.toFixed(1)} tok/s over ${r.tokens} tokens${r.tokensExact ? '' : ' (delta-counted)'}`, note: ok ? '' : 'the flagship gap, measured — this is the hardware-landing number' };
    },
  },
  {
    id: 'P3-aggregate',
    title: 'Aggregate throughput, 4 concurrent streams',
    needs: 'engine',
    bar: '>=200 tok/s aggregate (standing target)',
    async run({ engine, submitStream }) {
      const blocked = notStreamable(engine);
      if (blocked) return { ...blocked, measured: 'throughput not measurable over the CLI adapter' };
      const runs = await Promise.all(Array.from({ length: 4 }, () => submitStream(engine, GEN_PROMPT)));
      const totalTokens = runs.reduce((a, r) => a + r.tokens, 0);
      const wallMs = Math.max(...runs.map((r) => r.totalMs));
      const tps = totalTokens / (wallMs / 1000);
      const ok = tps >= 200;
      return { status: ok ? 'PASS' : 'FAIL', measured: `aggregate ${tps.toFixed(1)} tok/s (${totalTokens} tokens, wall ${wallMs}ms)`, note: ok ? '' : 'below the 200 tok/s standing target' };
    },
  },
  {
    id: 'P4-fresh-ttft',
    title: 'Fresh-conversation time to first token (cold path)',
    needs: 'engine',
    bar: '<=2000ms',
    async run({ engine, submitStream }) {
      const blocked = notStreamable(engine);
      if (blocked) return blocked;
      // A fresh conversation = a prompt with a unique nonce context; the
      // streaming adapter opens a new request, no warm conversation state.
      const nonce = `fresh-${Date.now()}`;
      const r = await submitStream(engine, `Context tag ${nonce}. Reply with the single word: ready`);
      const ok = r.ttftMs <= 2000;
      return { status: ok ? 'PASS' : 'FAIL', measured: `fresh TTFT ${r.ttftMs}ms`, note: ok ? '' : 'cold path exceeds the flagship full-model line' };
    },
  },
];

export function rollup(results) {
  const passed = results.filter((r) => r.status === 'PASS').length;
  return { ok: passed === results.length, line: `${passed}/${results.length} PASS (bars in spec §4)` };
}
