// lib/image-lane-measure.mjs — the measured run behind scripts/measure-image-lane.mjs: one Z-Image drawing on this
// Mac with the Ollama models freed first. The flow (measureImageLane) has every macOS/Ollama call injected, so the
// tests run it on any OS; the script makes the real calls.

/** The pass limits: swap growth over 256 MB fails (same as a bench model in lib/model-bench.mjs); free memory
 *  (kern.memorystatus_level, %) at or below 10 is memory pressure. */
export const IMAGE_MEASURE_LIMITS = Object.freeze({ maxSwapGrowthMb: 256, minFreePctAbove: 10 });
export const DEFAULT_IMAGE_PROMPT = 'a poster for taco night';

/** Pure: the number of readings and the lowest free memory (%) across the draw; null readings are skipped. */
export function summarizeSamples(samples = []) {
  let minFreePct = null;
  for (const s of samples) if (Number.isFinite(s)) minFreePct = minFreePct == null ? s : Math.min(minFreePct, s);
  return { n: samples.length, minFreePct };
}

/** Pure: the verdict for one drawing run.
 *  result: what makeImage returned: { ok, ms, file } or { ok: false, reason }.
 *  memory: { minFreePct, swapBeforeMb, swapAfterMb } (swap growth = after - before; null when unknown).
 *  pass = the picture came out, swap grew by at most 256 MB, and free memory never fell to 10% or less. */
export function verdictImageRun({ result, memory } = {}) {
  const { maxSwapGrowthMb, minFreePctAbove } = IMAGE_MEASURE_LIMITS;
  const grew = Number.isFinite(memory?.swapBeforeMb) && Number.isFinite(memory?.swapAfterMb) ? Math.round((memory.swapAfterMb - memory.swapBeforeMb) * 10) / 10 : null;
  const minFreePct = Number.isFinite(memory?.minFreePct) ? memory.minFreePct : null;
  const why = [];
  if (!result?.ok) why.push(result?.reason ? `no picture: ${String(result.reason).slice(0, 200)}` : 'no picture came out');
  if (grew != null && grew > maxSwapGrowthMb) why.push(`swap grew ${grew} MB > ${maxSwapGrowthMb} MB`);
  if (minFreePct != null && minFreePct <= minFreePctAbove) why.push(`memory pressure (${minFreePct}% free <= ${minFreePctAbove}%)`);
  if (grew == null) why.push('swap growth unknown (no sysctl vm.swapusage reading)');
  if (minFreePct == null) why.push('free memory unknown (no kern.memorystatus_level reading)');
  return { pass: why.length === 0, why: why.length ? why.join('; ') : 'fits', swapGrowthMb: grew, minFreePct };
}

/**
 * Measure one drawing. Injected side effects: mac, setup (imageLaneSetup), base (Ollama address), prompt, out,
 * platform, osRelease, memLevel() → % | null, swapUsedMb() → MB | null, fetchImpl, makeImage(prompt, { setup, base }),
 * writeReport(path, text), sampleMs, sleep, now, log(line).
 * Returns { code, report?, out?, lines, message? }: 2 = cannot measure here (not macOS, or setup missing),
 * 1 = measured and failed, 0 = measured and passed.
 */
export async function measureImageLane({
  mac = {}, setup, base, prompt = DEFAULT_IMAGE_PROMPT, out,
  platform = 'unknown', osRelease = '',
  memLevel = () => null, swapUsedMb = () => null, fetchImpl = globalThis.fetch, makeImage, writeReport,
  sampleMs = 1000, sleep = (ms) => new Promise((r) => { setTimeout(r, ms); }), now = Date.now, log = () => {},
} = {}) {
  const lines = [];
  const say = (line) => { lines.push(line); log(line); };
  if (platform !== 'darwin') return { code: 2, lines, message: 'This measurement reads macOS memory facts (sysctl kern.memorystatus_level, vm.swapusage). Run it on the Mac.' };
  if (!setup?.ready) return { code: 2, lines, message: `The image lane isn't set up on this Mac. Missing: ${(setup?.missing || ['setup']).join(', ')}` };

  const json = async (url, opts) => { try { const r = await fetchImpl(url, { ...opts, signal: AbortSignal.timeout(opts?.timeoutMs ?? 3000) }); return r.ok ? r.json() : null; } catch { return null; } };
  const ollamaPs = async () => { const j = await json(`${base}/api/ps`); return j ? (j.models ?? []).map((m) => m.name) : null; };

  const ollamaVersion = (await json(`${base}/api/version`))?.version ?? null;
  say(`This Mac: ${mac.brand || 'unknown chip'}, ${mac.ramGb ?? '?'} GB (${mac.model || '?'}), macOS ${osRelease || '?'}, Ollama ${ollamaVersion ?? 'not answering'}`);
  if (mac.ramGb != null && mac.ramGb !== 16) say(`! This Mac has ${mac.ramGb} GB RAM, not 16 GB. The report records the RAM it ran on.`);

  // 1. Free the Ollama models first, then wait until /api/ps is empty (at most 30 s).
  const before = await ollamaPs();
  let ollama = { reachable: false, before: [], after: [], freed: false };
  if (before) {
    for (const name of before) await json(`${base}/api/generate`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: name, keep_alive: 0 }), timeoutMs: 10_000 });
    let after = before;
    const until = now() + 30_000;
    while (now() < until) { after = (await ollamaPs()) ?? []; if (after.length === 0) break; await sleep(500); }
    ollama = { reachable: true, before, after, freed: after.length === 0 };
    say(`Ollama before: ${before.length ? before.join(', ') : 'no model loaded'} → after free: ${ollama.freed ? 'none loaded' : `still loaded: ${after.join(', ')}`}`);
  } else say(`! Ollama is not answering at ${base}: nothing to free, memory starts with no local model.`);

  // 2. Record the clean starting point, draw once, sample free memory every second until the draw returns.
  const freePctBefore = memLevel();
  const swapBeforeMb = swapUsedMb();
  const samples = [];
  const take = () => samples.push(memLevel());
  take();
  say(`Before the draw: free memory ${freePctBefore ?? '?'}%, swap used ${swapBeforeMb ?? '?'} MB. Drawing "${prompt}"…`);
  const timer = setInterval(take, sampleMs);
  let result;
  try { result = await makeImage(prompt, { setup, base }); }
  catch (e) { result = { ok: false, reason: String(e?.message ?? e).slice(0, 240) }; }
  clearInterval(timer); take();

  // 3. Close the numbers, judge, write the report.
  const freePctAfter = memLevel();
  const swapAfterMb = swapUsedMb();
  const during = summarizeSamples(samples);
  const allFree = [freePctBefore, during.minFreePct, freePctAfter].filter(Number.isFinite);
  const memory = {
    freePctBefore, minFreePct: allFree.length ? Math.min(...allFree) : null, freePctAfter,
    swapBeforeMb, swapAfterMb, swapDeltaMb: Number.isFinite(swapBeforeMb) && Number.isFinite(swapAfterMb) ? Math.round((swapAfterMb - swapBeforeMb) * 10) / 10 : null,
    samples: during.n,
  };
  const verdict = verdictImageRun({ result, memory });
  const report = {
    tool: 'measure-image-lane', schema: 1, at: new Date(now()).toISOString(), host: { chip: mac.chip ?? null, brand: mac.brand ?? null, ramGb: mac.ramGb ?? null, model: mac.model ?? null, bandwidthGBs: mac.bandwidth ?? null, macos: osRelease || null, ollama: ollamaVersion },
    prompt, setup: { bin: setup.bin, diffusion: setup.diffusion, vae: setup.vae, llm: setup.llm, out: setup.out },
    ollama, memory, image: result?.ok ? { ok: true, ms: result.ms, file: result.file } : { ok: false, reason: result?.reason ?? 'no result' },
    limits: IMAGE_MEASURE_LIMITS, verdict,
  };
  if (out && writeReport) writeReport(out, `${JSON.stringify(report, null, 2)}\n`);
  say(`Image: ${report.image.ok ? `ok in ${(report.image.ms / 1000).toFixed(1)} s → ${report.image.file}` : `FAILED: ${report.image.reason}`}`);
  say(`Memory: free ${memory.freePctBefore ?? '?'}% → lowest ${memory.minFreePct ?? '?'}% → ${memory.freePctAfter ?? '?'}%; swap ${memory.swapBeforeMb ?? '?'} → ${memory.swapAfterMb ?? '?'} MB (${memory.swapDeltaMb == null ? '?' : `${memory.swapDeltaMb >= 0 ? '+' : ''}${memory.swapDeltaMb}`} MB)`);
  say(`${verdict.pass ? 'PASS' : 'FAIL'}: ${verdict.why}`);
  if (out) say(`Report: ${out}`);
  return { code: verdict.pass ? 0 : 1, report, out, lines };
}
