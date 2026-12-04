// EIGHT-GB BUDGET PROOF — the realistic 8GB M3 scenario mix, run against the unified admission planner
// and then through the LIVE admission door (heavy-job-admission.ts + the heavy slot) with injected
// readers. Asserts that the peak committed RAM never exceeds 8192MB with the documented floors, and that
// impossible combinations are honestly SERIALIZED or CONFIG_HOLD — never overcommitted.
//
// Documented floors (see docs/solomon-kingmaker-8gb-condensation.md, "Unified admission controller"):
//   macOS floor 2560MB · Electron + Node server 900MB · pinned resident set 1281MB
//   (qwen3:0.6b reflex tier 881 + whisper-base STT 300 + piper TTS 100) · warm chat model qwen2.5:3b
//   2356MB (evictable). Job estimates: HEAVY_JOB_RAM_ESTIMATES_MB.
import { createResultsHarness } from '../meta-governance/setup.js';
import {
  planHeavyJobBudget,
  admitHeavyJob,
  heavyJobAdmissionState,
  modelFootprintMb,
  EIGHT_GB_M3_PROFILE,
  __resetHeavyJobAdmission,
  __setHeavyJobAdmissionDepsForTests,
  type BudgetJob,
  type BudgetPlan,
  type HeavyJobKind,
} from '../../server/src/runtime/heavy-job-admission.js';
import { planCoderModelResidency } from '../../server/src/runtime/coder-model-residency.js';
import {
  acquireHeavySlot,
  heavySlotState,
  planPreviewNeuralFinishCapacity,
  HEAVY_JOB_RAM_ESTIMATES_MB as EST,
  __resetHeavySlotManager,
  __setHeavySlotRssReaderForTests,
} from '../../server/src/runtime/heavy-slot-manager.js';

const h = createResultsHarness('EIGHT-GB BUDGET PROOF (8192MB M3)');
h.start();

const P = EIGHT_GB_M3_PROFILE;
const PINNED_MB = modelFootprintMb('qwen3:0.6b') + 300 + 100; // reflex tier + whisper-base + piper
const CHAT_MB = modelFootprintMb('qwen2.5:3b');
const CODER_MB = modelFootprintMb('qwen2.5-coder:3b');
const VOICE_KV_MB = 150; // a turn on an already-resident model: KV cache + activations only
const BASELINE = P.osFloorMb + P.electronMb + PINNED_MB;

function plan(request: BudgetJob, admitted: BudgetJob[] = [], evictable = 0): BudgetPlan {
  return planHeavyJobBudget({ profile: P, pinnedModelMb: PINNED_MB, evictableModelMb: evictable, admitted, request });
}
const job = (kind: HeavyJobKind, estimatedMb: number, owner?: string): BudgetJob => ({ kind, estimatedMb, owner });
const fits = (p: BudgetPlan) => p.decision === 'ADMIT' || p.decision === 'ADMIT_AFTER_EVICTION';

async function main(): Promise<void> {
  h.check('FLOOR-01 documented floors: total 8192, macOS 2560, Electron 900, pinned set ' + PINNED_MB + 'MB',
    P.totalMb === 8192 && P.osFloorMb === 2560 && P.electronMb === 900 && BASELINE === 4741 && CHAT_MB === 2356 && CODER_MB === 2356,
    `baseline=${BASELINE}MB chat=${CHAT_MB}MB coder=${CODER_MB}MB`);

  // ── Scenario 1: idle ──────────────────────────────────────────────────────────────────────────────
  const idle = plan(job('browser', 0, 'nothing'), [], CHAT_MB);
  h.check('S1 idle: OS + Electron + pinned voice stack + warm chat model fits', idle.decision === 'ADMIT' && idle.projectedPeakMb === 7097 && idle.projectedPeakMb <= 8192, `peak=${idle.projectedPeakMb}MB`);

  // ── Scenario 2: voice turn during a Blender render ───────────────────────────────────────────────
  const render = plan(job('render', EST.blenderVideoOrGlb, 'blender-video'), [], CHAT_MB);
  h.check('S2a a Blender video render with the chat model warm fits ONLY after evicting it (the slot evicts)', render.decision === 'ADMIT_AFTER_EVICTION' && render.projectedPeakMb === 6941, `${render.decision} peak=${render.projectedPeakMb}MB`);
  const voiceFast = plan(job('ollama-model', VOICE_KV_MB, 'voice-turn:qwen3:0.6b'), [job('render', EST.blenderVideoOrGlb)]);
  h.check('S2b a voice turn on the pinned reflex tier during the render fits the budget (KV only)', voiceFast.decision === 'ADMIT' && voiceFast.projectedPeakMb <= 8192, `peak=${voiceFast.projectedPeakMb}MB`);
  const voiceChat = plan(job('ollama-model', CHAT_MB, 'voice-turn:qwen2.5:3b reload'), [job('render', EST.blenderVideoOrGlb)]);
  h.check('S2c reloading the chat model mid-render cannot co-reside → SERIALIZE (waits, live lane first), never overcommits', voiceChat.decision === 'SERIALIZE' && voiceChat.projectedPeakMb <= 8192, `${voiceChat.decision}: ${voiceChat.reasons[0]}`);

  // ── Scenario 3: codegen burst ─────────────────────────────────────────────────────────────────────
  const coderPlan = planCoderModelResidency({ coderModel: 'qwen2.5-coder:3b', loaded: [{ name: 'qwen3:0.6b' }, { name: 'qwen2.5:3b' }], pinnedFastModels: ['qwen3:0.6b'], profile: { ...P, osFloorMb: P.osFloorMb + 400 /* STT+TTS, not Ollama models */ } });
  h.check('S3a codegen burst: the chat model is evicted before the 3b coder loads; peak fits', coderPlan.state === 'READY' && coderPlan.evictBefore.join() === 'qwen2.5:3b' && coderPlan.budget.projectedPeakMb <= 8192, `peak=${coderPlan.budget.projectedPeakMb}MB evict=${coderPlan.evictBefore}`);
  const coderWithChat = plan(job('coder-model', CODER_MB), [], CHAT_MB);
  h.check('S3b coder + warm chat side by side would overcommit (4741+2356+2356=9453) → only ADMIT_AFTER_EVICTION', coderWithChat.decision === 'ADMIT_AFTER_EVICTION' && BASELINE + CHAT_MB + CODER_MB > 8192, `${coderWithChat.decision}`);
  const coderDuringRender = plan(job('coder-model', CODER_MB), [job('render', EST.blenderVideoOrGlb)]);
  h.check('S3c a codegen burst during a render → SERIALIZE', coderDuringRender.decision === 'SERIALIZE', coderDuringRender.reasons[0]);

  // ── Scenario 4: browser + render ─────────────────────────────────────────────────────────────────
  const r = job('render', EST.blenderVideoOrGlb);
  const b1 = plan(job('browser', EST.browser), [r]);
  const enc = plan(job('ffmpeg-encode', EST.ffmpegEncode), [r, job('browser', EST.browser)]);
  const b2 = plan(job('browser', EST.browser), [r, job('browser', EST.browser), job('ffmpeg-encode', EST.ffmpegEncode)]);
  const enc2 = plan(job('ffmpeg-encode', EST.ffmpegEncode), [r, job('browser', EST.browser), job('ffmpeg-encode', EST.ffmpegEncode), job('browser', EST.browser)]);
  h.check('S4a a Chromium co-runs beside a render (6941 + 250 = 7191MB)', b1.decision === 'ADMIT' && b1.projectedPeakMb === 7191, `peak=${b1.projectedPeakMb}`);
  h.check('S4b render + browser + ffmpeg encode still fits (7641MB)', enc.decision === 'ADMIT' && enc.projectedPeakMb === 7641, `peak=${enc.projectedPeakMb}`);
  h.check('S4c a second browser still fits (7891MB)', b2.decision === 'ADMIT' && b2.projectedPeakMb === 7891, `peak=${b2.projectedPeakMb}`);
  h.check('S4d a second encode on top (8341MB) is SERIALIZED, not overcommitted', enc2.decision === 'SERIALIZE' && enc2.projectedPeakMb <= 8192, `${enc2.decision}`);

  // ── Scenario 5: LTX preview ───────────────────────────────────────────────────────────────────────
  const ltx = plan(job('diffusion-preview', EST.ltxPreviewFinish), [], CHAT_MB);
  const ltxDuringRender = plan(job('diffusion-preview', EST.ltxPreviewFinish), [r]);
  const ltxFull = plan(job('diffusion-preview', 5000, 'ltx-full-tier'));
  const previewCheck = planPreviewNeuralFinishCapacity({ estimatedRamMb: EST.ltxPreviewFinish, freeMb: 8192 - BASELINE, thresholds: { reserveMb: 0 } });
  h.check('S5a LTX-2B preview finish fits after evicting the chat model (6541MB)', ltx.decision === 'ADMIT_AFTER_EVICTION' && ltx.projectedPeakMb === 6541, `peak=${ltx.projectedPeakMb}`);
  h.check('S5b LTX preview during a Blender render → SERIALIZE (8741MB side by side)', ltxDuringRender.decision === 'SERIALIZE', ltxDuringRender.reasons[0]);
  h.check('S5c a full-tier LTX (5000MB) is an honest CONFIG_HOLD — no silent downgrade', ltxFull.decision === 'CONFIG_HOLD', ltxFull.reasons[0]);
  h.check('S5d the planner agrees with the heavy slot\'s own preview CONFIG_HOLD check', previewCheck.ok === fits(plan(job('diffusion-preview', EST.ltxPreviewFinish))), `previewCheck.ok=${previewCheck.ok}`);

  // ── Scenario 6: impossible on 8GB ─────────────────────────────────────────────────────────────────
  const impossible: Array<[string, BudgetJob]> = [
    ['qwen2.5-coder:7b', job('coder-model', modelFootprintMb('qwen2.5-coder:7b'))],
    ['flux.1-schnell-q4 (8GB)', job('diffusion-preview', 8192)],
    ['cogvideox-2b (9GB)', job('diffusion-preview', 9216)],
  ];
  h.check('S6 impossible jobs (7b coder, Flux, CogVideoX) are CONFIG_HOLD even on an otherwise idle box',
    impossible.every(([, j]) => plan(j).decision === 'CONFIG_HOLD'), impossible.map(([n, j]) => `${n}:${plan(j).decision}`).join(', '));

  // ── Invariant sweep: the planner never admits an overcommit ────────────────────────────────────
  const kinds: Array<[HeavyJobKind, number]> = [['render', EST.blenderVideoOrGlb], ['render', EST.godotRender], ['render', EST.blenderStill], ['diffusion-preview', EST.ltxPreviewFinish], ['sd-raster', EST.sdRaster], ['coder-model', CODER_MB], ['ollama-model', CHAT_MB], ['ffmpeg-encode', EST.ffmpegEncode], ['browser', EST.browser]];
  let checked = 0; let violations = 0;
  for (const evictable of [0, CHAT_MB]) for (const [k1, m1] of kinds) for (const [k2, m2] of kinds) for (const [k3, m3] of kinds) {
    const p = plan(job(k3, m3), [job(k1, m1), job(k2, m2)], evictable);
    checked += 1;
    if (fits(p) && p.projectedPeakMb > 8192) violations += 1;
    if (p.decision === 'ADMIT' && BASELINE + evictable + m1 + m2 + m3 > 8192) violations += 1;
  }
  h.check('INV-01 exhaustive 3-job mix: ADMIT / ADMIT_AFTER_EVICTION never exceeds 8192MB', violations === 0, `${checked} combinations, ${violations} violations`);

  // ── Live door simulation: a seeded burst of the whole mix through admitHeavyJob + the heavy slot ──
  __resetHeavySlotManager();
  __resetHeavyJobAdmission();
  __setHeavySlotRssReaderForTests(() => 100);
  let evictable = CHAT_MB; // chat model warm at start
  let peak = 0; let slotOverlap = 0; let slotHolders = 0;
  const sample = () => { peak = Math.max(peak, BASELINE + evictable + heavyJobAdmissionState().admittedMb); };
  __setHeavyJobAdmissionDepsForTests({
    pressureDeferred: () => false,
    readAvailableMb: () => null,
    budget: () => P,
    residentModels: () => ({ pinnedMb: PINNED_MB, evictableMb: evictable }),
    acquireSlot: (kind, o) => acquireHeavySlot(kind, { ...o, rssCeilingMb: 0, evictIdleOllamaModel: async () => { evictable = 0; return { verified: true, found: ['qwen2.5:3b'], released: ['qwen2.5:3b'], failed: [] }; } }),
    evictIdleModel: async () => { evictable = 0; return true; },
  });
  // The chat model is warm-resident at the start (the heavy slot must know, so it evicts before a render).
  const warm = await acquireHeavySlot('ollama-model', { owner: 'warm-chat', rssCeilingMb: 0 });
  warm({ residencyConfirmed: true });

  let seed = 42;
  const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  type Req = { kind: HeavyJobKind; mb: number; owner: string; lane: 'live' | 'background'; possible: boolean };
  const menu: Array<() => Req> = [
    () => ({ kind: 'render', mb: EST.blenderVideoOrGlb, owner: 'blender-video', lane: 'background', possible: true }),
    () => ({ kind: 'render', mb: EST.godotRender, owner: 'godot-render', lane: 'background', possible: true }),
    () => ({ kind: 'diffusion-preview', mb: EST.ltxPreviewFinish, owner: 'ltx-preview', lane: 'background', possible: true }),
    () => ({ kind: 'sd-raster', mb: EST.sdRaster, owner: 'sd-raster', lane: 'background', possible: true }),
    () => ({ kind: 'coder-model', mb: CODER_MB, owner: 'codegen', lane: 'background', possible: true }),
    () => ({ kind: 'ollama-model', mb: evictable > 0 ? VOICE_KV_MB : CHAT_MB, owner: 'voice-turn', lane: 'live', possible: true }),
    () => ({ kind: 'ffmpeg-encode', mb: EST.ffmpegEncode, owner: 'encode', lane: 'background', possible: true }),
    () => ({ kind: 'browser', mb: EST.browser, owner: 'browser', lane: 'background', possible: true }),
    () => ({ kind: 'coder-model', mb: modelFootprintMb('qwen2.5-coder:7b'), owner: 'codegen-7b', lane: 'background', possible: false }),
    () => ({ kind: 'diffusion-preview', mb: 5000, owner: 'ltx-full', lane: 'background', possible: false }),
  ];
  const outcomes: Array<{ req: Req; state: string }> = [];
  const runs: Promise<void>[] = [];
  for (let i = 0; i < 60; i += 1) {
    const req = menu[Math.floor(rnd() * menu.length)]();
    const hold = 3 + Math.floor(rnd() * 20);
    await new Promise((r) => setTimeout(r, Math.floor(rnd() * 6)));
    runs.push((async () => {
      const a = await admitHeavyJob({ kind: req.kind, estimatedMb: req.mb, owner: `${req.owner}#${i}`, lane: req.lane, waitDeadlineMs: 20_000, takeBrowserLock: false });
      if (!a.admitted) { outcomes.push({ req, state: a.state }); return; }
      if (a.viaSlot) { slotHolders += 1; if (slotHolders > 1) slotOverlap += 1; }
      sample();
      await new Promise((r) => setTimeout(r, hold));
      if (a.viaSlot) slotHolders -= 1;
      // A model load leaves its model warm (the slot marks it idle-resident): the budget must see it.
      // The job's 2356MB ledger entry BECOMES the resident model at release (no sample in between).
      if (req.kind === 'ollama-model' && req.mb === CHAT_MB) evictable = CHAT_MB;
      a.release();
      sample();
      outcomes.push({ req, state: 'ADMITTED' });
    })());
  }
  await Promise.all(runs);
  const possible = outcomes.filter((o) => o.req.possible);
  const impossibleOut = outcomes.filter((o) => !o.req.possible);
  h.check('SIM-01 60-job seeded burst through the live door: peak committed RAM never exceeds 8192MB', peak <= 8192 && peak > BASELINE, `peak=${peak}MB over ${outcomes.length} jobs`);
  h.check('SIM-02 every job that can fit was eventually admitted (serialized, never dropped)', possible.length > 0 && possible.every((o) => o.state === 'ADMITTED'), `${possible.filter((o) => o.state === 'ADMITTED').length}/${possible.length} admitted; others: ${possible.filter((o) => o.state !== 'ADMITTED').map((o) => `${o.req.owner}:${o.state}`).join(',') || 'none'}`);
  h.check('SIM-03 every impossible job was CONFIG_HOLD — never queued, never run', impossibleOut.length > 0 && impossibleOut.every((o) => o.state === 'CONFIG_HOLD'), `${impossibleOut.length} impossible → ${[...new Set(impossibleOut.map((o) => o.state))].join(',')}`);
  h.check('SIM-04 slot-bound jobs never overlapped and everything drained', slotOverlap === 0 && heavySlotState().occupant === null && heavyJobAdmissionState().admitted.length === 0, `overlap=${slotOverlap} leftover=${heavyJobAdmissionState().admitted.length}`);

  __resetHeavyJobAdmission();
  __resetHeavySlotManager();
  __setHeavySlotRssReaderForTests(null);
  h.finish();
}

main().catch((e) => { console.error(e); process.exit(1); });
