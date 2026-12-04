// UNIFIED HEAVY-JOB ADMISSION — proof of the one door (server/src/runtime/heavy-job-admission.ts):
// pressure clearance → budget planner → heavy slot → (browser) lock, with honest refusals, a leak-proof
// lease, re-entrancy, and the browser mutex registering in the same ledger. Hermetic: free memory,
// pressure and residency are injected readers; no Ollama, Blender or real memory pressure is needed.
import { EventEmitter } from 'node:events';
import { mkdtempSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir, freemem, totalmem } from 'node:os';
import { join } from 'node:path';
import { encodeVideo } from '../../server/src/runtime/hardware-video-encode.js';
import { renderCityFlythrough } from '../../server/src/runtime/godot-city-flythrough.js';
import { verifyVideoQuality } from '../../server/src/runtime/video-quality-verifier.js';
import { createResultsHarness } from '../meta-governance/setup.js';
import {
  admitHeavyJob,
  runAdmittedHeavyJob,
  tryRunAdmittedHeavyJob,
  heavyJobAdmissionState,
  setHeavyJobAdmissionDiagnosticsHandler,
  HeavyJobAdmissionRefusedError,
  EIGHT_GB_M3_PROFILE,
  readHostAvailableMb,
  __resetHeavyJobAdmission,
  __setHeavyJobAdmissionDepsForTests,
  type AdmissionDeps,
  type HeavyAdmission,
} from '../../server/src/runtime/heavy-job-admission.js';
import { acquireHeavySlot, heavySlotState, markOllamaModelIdleResident, markOllamaModelEvicted, __resetHeavySlotManager, __setHeavySlotRssReaderForTests } from '../../server/src/runtime/heavy-slot-manager.js';
import { launchWithSlot, activeBrowserSlots, __resetBrowserSlotForTests } from '../../server/src/runtime/browser-instance-mutex.js';
import { __resetMemoryPressureGuardrail, __setVmStatSourceForTests, parseDarwinAvailableBytes, readDarwinAvailableBytes, DARWIN_AVAILABLE_TTL_MS } from '../../server/src/runtime/memory-pressure-guardrail.js';

/** `vm_stat` captured on the 8GB M3 on 2026-09-30 while os.freemem() read 126MB (the "~100MB free" symptom). */
const REAL_M3_VM_STAT = `Mach Virtual Memory Statistics: (page size of 16384 bytes)
Pages free:                                     4902.
Pages active:                                  77909.
Pages inactive:                                72786.
Pages speculative:                              3912.
Pages throttled:                                   0.
Pages wired down:                             142153.
Pages purgeable:                                6442.
"Translation faults":                    15984736424.
Pages copy-on-write:                       235142812.
Pages zero filled:                        9283342079.
Pages reactivated:                        6084107070.
Pages purged:                              341522735.
File-backed pages:                             48486.
Anonymous pages:                              106121.
Pages stored in compressor:                  1174701.
Pages occupied by compressor:                 183580.
Decompressions:                           6826786561.
Compressions:                             7301824090.
Pageins:                                  1000276487.
Pageouts:                                   14422344.
Swapins:                                   230706942.
Swapouts:                                  254636733.
`;
/** The same host with the file cache holding ~2.8GB (a quiet box): free 20000 + inactive 180000 pages. */
const QUIET_M3_VM_STAT = REAL_M3_VM_STAT.replace(/Pages free:\s+\d+\./, 'Pages free:  20000.').replace(/Pages inactive:\s+\d+\./, 'Pages inactive:  180000.');

const h = createResultsHarness('UNIFIED HEAVY-JOB ADMISSION');
h.start();

const tick = (ms = 5) => new Promise<void>((r) => setTimeout(r, ms));
let pressure = false;
let resident = { pinnedMb: 881, evictableMb: 0 };
let availableMb: number | null = 6000;

function reset(): void {
  __resetHeavySlotManager();
  __resetHeavyJobAdmission();
  __resetBrowserSlotForTests();
  __resetMemoryPressureGuardrail();
  __setHeavySlotRssReaderForTests(() => 100); // never RSS-shed in these proofs
  pressure = false;
  resident = { pinnedMb: 881, evictableMb: 0 };
  availableMb = 6000;
  __setHeavyJobAdmissionDepsForTests({
    pressureDeferred: () => pressure,
    readAvailableMb: () => availableMb,
    budget: () => EIGHT_GB_M3_PROFILE,
    residentModels: () => resident,
    // Deterministic eviction stub: the slot evicts the "idle model" instantly and verifiably.
    acquireSlot: (kind, opts) => acquireHeavySlot(kind, { ...opts, evictIdleOllamaModel: async () => ({ verified: true, found: [], released: [], failed: [] }), rssCeilingMb: 0 }),
  });
}

async function main(): Promise<void> {
  // ADM-01 pressure: a still-deferred box refuses honestly, nothing launched, nothing held.
  reset();
  pressure = true;
  let ran = 0;
  const deferred = await admitHeavyJob({ kind: 'render', owner: 'adm01', pressureWaitMs: 30 });
  h.check('ADM-01 sustained pressure → DEFERRED refusal (MEMORY_PRESSURE_DEFERRED), no lease, slot untouched',
    !deferred.admitted && deferred.state === 'DEFERRED' && deferred.code === 'MEMORY_PRESSURE_DEFERRED' && heavyJobAdmissionState().admitted.length === 0 && heavySlotState().occupant === null,
    !deferred.admitted ? deferred.reason : 'admitted?!');

  // ADM-02 pressure clears inside the bounded wait → admitted.
  reset();
  pressure = true;
  setTimeout(() => { pressure = false; }, 20);
  const cleared = await admitHeavyJob({ kind: 'render', owner: 'adm02', pressureWaitMs: 2000 });
  h.check('ADM-02 pressure that clears within the bounded wait → admitted', cleared.admitted, cleared.state);
  if (cleared.admitted) cleared.release();

  // ADM-03 CONFIG_HOLD: a job that could never fit even alone is refused before any lock/queue.
  reset();
  const impossible = await admitHeavyJob({ kind: 'coder-model', estimatedMb: 4813, owner: 'qwen2.5-coder:7b' });
  h.check('ADM-03 a 7b coder on the 8GB profile → CONFIG_HOLD (not retryable), never queued',
    !impossible.admitted && impossible.state === 'CONFIG_HOLD' && impossible.retryable === false && heavySlotState().queueLength === 0 && heavySlotState().occupant === null,
    !impossible.admitted ? impossible.reason : 'admitted?!');
  let jobCalled = false;
  try { await runAdmittedHeavyJob({ kind: 'coder-model', estimatedMb: 4813, owner: 'x' }, async () => { jobCalled = true; }); } catch (e) { void e; }
  const thrown = await runAdmittedHeavyJob({ kind: 'coder-model', estimatedMb: 4813, owner: 'x' }, async () => 1).catch((e) => e);
  h.check('ADM-04 runAdmittedHeavyJob never calls the job on refusal and throws HeavyJobAdmissionRefusedError', !jobCalled && thrown instanceof HeavyJobAdmissionRefusedError && thrown.code === 'HEAVY_JOB_CONFIG_HOLD', String(thrown?.message ?? thrown));

  // ADM-05 slot-bound kinds hold the slot; small kinds co-run when the budget fits.
  reset();
  const render = await admitHeavyJob({ kind: 'render', estimatedMb: 2200, owner: 'blender' });
  const enc = await admitHeavyJob({ kind: 'ffmpeg-encode', estimatedMb: 450, owner: 'encode' });
  h.check('ADM-05 a render holds the slot; an ffmpeg encode that fits co-runs beside it (no slot)',
    render.admitted && render.viaSlot && enc.admitted && !enc.viaSlot && heavySlotState().occupant === 'render',
    `ledger=${JSON.stringify(heavyJobAdmissionState().admitted.map((a) => `${a.kind}:${a.viaSlot ? 'slot' : 'co-run'}`))}`);
  const s5 = heavyJobAdmissionState();
  h.check('ADM-06 the ledger sums what is running (render 2200 + encode 450)', s5.admittedMb === 2650, `admittedMb=${s5.admittedMb}`);

  // ADM-07 release is idempotent and actually frees.
  if (enc.admitted) { enc.release(); enc.release(); }
  if (render.admitted) { render.release(); render.release(); }
  h.check('ADM-07 release() is idempotent and frees ledger + slot', heavyJobAdmissionState().admitted.length === 0 && heavySlotState().occupant === null, JSON.stringify(heavySlotState().occupant));

  // ADM-08 a co-run job that does NOT fit serializes behind the slot (honestly waits, never overcommits).
  reset();
  const big = await admitHeavyJob({ kind: 'render', estimatedMb: 2900, owner: 'blender-4k' }); // base 4341 + 2900 = 7241
  const order: string[] = [];
  const pendingEnc = admitHeavyJob({ kind: 'ffmpeg-encode', estimatedMb: 1000, owner: 'enc-big' }).then((a) => { order.push('enc'); return a; }); // 8241 > 8192
  await tick(20);
  h.check('ADM-08 an encode that would overcommit beside a render WAITS (serialized), not admitted', order.length === 0 && heavySlotState().queueLength === 1, `queue=${heavySlotState().queueLength}`);
  order.push('render-done');
  if (big.admitted) big.release();
  const encA = await pendingEnc;
  h.check('ADM-09 …and is admitted through the slot once the render releases', encA.admitted && encA.viaSlot && order.join(',') === 'render-done,enc', order.join(','));
  if (encA.admitted) encA.release();

  // ADM-10 low observed free RAM forces a co-run kind through the slot (serialize, never refuse).
  reset();
  availableMb = 900; // 900 - 1536 reserve < 450
  const lowFree = await admitHeavyJob({ kind: 'ffmpeg-encode', estimatedMb: 450, owner: 'enc-lowfree' });
  h.check('ADM-10 low live free RAM makes a small job serialize through the slot (never a refusal)', lowFree.admitted && lowFree.viaSlot, lowFree.admitted ? `viaSlot=${lowFree.viaSlot}` : lowFree.reason);
  if (lowFree.admitted) lowFree.release();

  // ADM-11 slot holder waits for co-run jobs to drain before its own budget fits; bounded → TIMEOUT.
  reset();
  const b1 = await admitHeavyJob({ kind: 'browser', estimatedMb: 1500, owner: 'b1', takeBrowserLock: false });
  const r1 = await admitHeavyJob({ kind: 'render', estimatedMb: 2900, owner: 'r1', waitDeadlineMs: 60 }); // 4341+1500+2900 > 8192
  h.check('ADM-11 a render that cannot fit beside running co-run work times out honestly (TIMEOUT) and gives the slot back',
    !r1.admitted && r1.state === 'TIMEOUT' && heavySlotState().occupant === null, !r1.admitted ? r1.reason.slice(0, 140) : 'admitted?!');
  const r2p = admitHeavyJob({ kind: 'render', estimatedMb: 2900, owner: 'r2', waitDeadlineMs: 5000 });
  await tick(20);
  if (b1.admitted) b1.release();
  const r2 = await r2p;
  h.check('ADM-12 …the same render is admitted as soon as the co-run work releases (ledger notify)', r2.admitted && r2.viaSlot, r2.state);
  if (r2.admitted) r2.release();

  // ADM-13 leak-proof: a lease never released is force-released by its TTL, with a diagnostic.
  reset();
  const ttlEvents: string[] = [];
  setHeavyJobAdmissionDiagnosticsHandler((e) => ttlEvents.push(`${e.kind}:${e.owner}`));
  const leaked = await admitHeavyJob({ kind: 'render', owner: 'leaky-caller', maxHoldMs: 30 });
  await tick(80);
  h.check('ADM-13 a leaked lease is force-released by its TTL (slot + ledger freed, diagnostic emitted)',
    leaked.admitted && heavySlotState().occupant === null && heavyJobAdmissionState().admitted.length === 0 && ttlEvents.join() === 'render:leaky-caller' && heavyJobAdmissionState().stats.ttlReleases === 1,
    `events=${ttlEvents.join()}`);
  setHeavyJobAdmissionDiagnosticsHandler(null);

  // ADM-14 re-entrancy: a nested admission on the same async path passes through (no self-deadlock).
  reset();
  let nested: HeavyAdmission | null = null;
  const outer = await Promise.race([
    runAdmittedHeavyJob({ kind: 'render', owner: 'conductor' }, async () => {
      nested = await admitHeavyJob({ kind: 'render', owner: 'leaf-godot' });
      const leaf = await runAdmittedHeavyJob({ kind: 'sd-raster', owner: 'leaf-sd' }, async () => 'leaf-ran');
      return leaf;
    }),
    tick(2000).then(() => 'DEADLOCK'),
  ]);
  const n = nested as HeavyAdmission | null;
  h.check('ADM-14 nested admissions inside a slot-holding job pass through re-entrantly (no deadlock)',
    outer === 'leaf-ran' && !!n && n.admitted && n.reentrant && heavyJobAdmissionState().stats.reentrant >= 2 && heavySlotState().occupant === null,
    `outer=${outer} reentrant=${heavyJobAdmissionState().stats.reentrant}`);

  // ADM-15 concurrent (different async paths) still serialize through the one slot.
  reset();
  const seq: string[] = [];
  await Promise.all([
    runAdmittedHeavyJob({ kind: 'render', owner: 'A' }, async () => { seq.push('A+'); await tick(20); seq.push('A-'); }),
    runAdmittedHeavyJob({ kind: 'sd-raster', owner: 'B' }, async () => { seq.push('B+'); await tick(5); seq.push('B-'); }),
  ]);
  h.check('ADM-15 two concurrent slot-bound jobs never overlap', seq.join(',') === 'A+,A-,B+,B-', seq.join(','));

  // ADM-16 tryRunAdmittedHeavyJob returns refusals as values; job errors still propagate.
  reset();
  pressure = true;
  const tr = await tryRunAdmittedHeavyJob({ kind: 'ffmpeg-encode', owner: 'try', pressureWaitMs: 10 }, async () => 'nope');
  pressure = false;
  const boom = await tryRunAdmittedHeavyJob({ kind: 'ffmpeg-encode', owner: 'boom' }, async () => { throw new Error('ffmpeg exploded'); }).catch((e) => e);
  h.check('ADM-16 tryRunAdmittedHeavyJob: refusal → value; a job error propagates unchanged and the lease is released',
    !tr.ok && tr.refusal.state === 'DEFERRED' && boom instanceof Error && boom.message === 'ffmpeg exploded' && heavyJobAdmissionState().admitted.length === 0,
    `tr=${tr.ok ? 'ok' : tr.refusal.state} boom=${boom?.message}`);

  // ADM-17 pressure arising while queued for the slot defers at GRANT time (never launched).
  reset();
  const holder = await admitHeavyJob({ kind: 'render', owner: 'holder' });
  const queued = admitHeavyJob({ kind: 'sd-raster', owner: 'queued' });
  await tick(20);
  pressure = true;
  if (holder.admitted) holder.release();
  const q = await queued;
  h.check('ADM-17 pressure that starts while a job is queued → DEFERRED at grant, slot not taken', !q.admitted && q.state === 'DEFERRED' && heavySlotState().occupant === null, !q.admitted ? q.reason : 'admitted?!');

  // ADM-18 browser-instance-mutex registers each launch as a 'browser' job in the SAME ledger.
  reset();
  const renderForBrowser = await admitHeavyJob({ kind: 'render', estimatedMb: 2200, owner: 'blender' });
  const browser = await launchWithSlot(async () => new EventEmitter());
  const withBrowser = heavyJobAdmissionState();
  h.check('ADM-18 a Chromium launch during a render is COUNTED in the shared budget (browser 250MB beside render 2200MB)',
    withBrowser.admitted.some((a) => a.kind === 'browser' && a.estimatedMb === 250 && !a.viaSlot) && withBrowser.admittedMb === 2450 && activeBrowserSlots() === 1,
    JSON.stringify(withBrowser.admitted.map((a) => `${a.kind}:${a.estimatedMb}`)));
  browser.emit('disconnected');
  h.check('ADM-19 closing the browser frees both the Chromium lock and its budget lease', activeBrowserSlots() === 0 && heavyJobAdmissionState().admitted.every((a) => a.kind !== 'browser'), `slots=${activeBrowserSlots()}`);
  if (renderForBrowser.admitted) renderForBrowser.release();

  // ADM-20 a browser that does NOT fit beside a render serializes its launch spike through the slot,
  // then gives the slot back (demote) while staying counted.
  reset();
  const fatRender = await admitHeavyJob({ kind: 'render', estimatedMb: 3700, owner: 'fat-render' }); // 4341+3700 = 8041; +250 > 8192
  let launched = false;
  const pendingBrowser = launchWithSlot(async () => { launched = true; return new EventEmitter(); });
  await tick(20);
  const waitedForRender = !launched;
  if (fatRender.admitted) fatRender.release();
  const b2 = await pendingBrowser;
  const after = heavyJobAdmissionState();
  h.check('ADM-20 a Chromium that would overcommit beside a render waits for it, then runs counted but without holding the heavy slot',
    waitedForRender && launched && heavySlotState().occupant === null && after.admitted.some((a) => a.kind === 'browser' && !a.viaSlot),
    `waited=${waitedForRender} slot=${heavySlotState().occupant}`);
  b2.emit('close');

  // ADM-21 direct browser-kind admission takes the Chromium lock (lock → budget order).
  reset();
  const direct = await admitHeavyJob({ kind: 'browser', owner: 'direct-browser' });
  h.check('ADM-21 a direct browser-kind admission also takes the single-Chromium lock', direct.admitted && activeBrowserSlots() === 1, `slots=${activeBrowserSlots()}`);
  if (direct.admitted) direct.release();
  h.check('ADM-22 …and its release frees that lock', activeBrowserSlots() === 0, `slots=${activeBrowserSlots()}`);

  // ADM-23..26 wired spawn sites, end to end with a fake ffmpeg (no real binary needed): identical
  // behavior when admitted, an honest failure shape (and NO spawn) when refused.
  reset();
  const dir = mkdtempSync(join(tmpdir(), 'adm-wired-'));
  const marker = join(dir, 'encode-spawned');
  const fakeFfmpeg = join(dir, 'ffmpeg');
  writeFileSync(fakeFfmpeg, `#!/bin/sh\ncase "$*" in *-encoders*) echo " V..... h264_videotoolbox"; exit 0;; esac\nfor last; do :; done\ntouch '${marker}'\nprintf 'fake-video-bytes' > "$last"\n`, { mode: 0o755 });
  const env = { ...process.env, SOLOMON_FFMPEG_BIN: fakeFfmpeg };
  const before = heavyJobAdmissionState().stats.admitted;
  const encoded = await encodeVideo({ input: join(dir, 'in.mp4'), output: join(dir, 'out.mp4'), codec: 'h264', env });
  h.check('ADM-23 hardware-video-encode: an admitted encode runs exactly as before (file produced, hardware path reported)',
    encoded.encoded && encoded.hardwareAccelerated && existsSync(marker) && heavyJobAdmissionState().stats.admitted === before + 1 && heavyJobAdmissionState().admitted.length === 0,
    encoded.note);
  pressure = true;
  rmSync(marker, { force: true });
  __setHeavyJobAdmissionDepsForTests({ pressureDeferred: () => pressure, readAvailableMb: () => availableMb, budget: () => EIGHT_GB_M3_PROFILE, residentModels: () => resident, sleep: async () => {}, now: (() => { let t = 0; return () => (t += 5000); })() });
  const refusedEncode = await encodeVideo({ input: join(dir, 'in.mp4'), output: join(dir, 'out2.mp4'), codec: 'h264', env });
  h.check('ADM-24 hardware-video-encode under sustained pressure: encoded:false with the admission reason, ffmpeg never spawned for the encode',
    !refusedEncode.encoded && /MEMORY_PRESSURE_DEFERRED/.test(refusedEncode.note) && !existsSync(marker) && !existsSync(join(dir, 'out2.mp4')),
    refusedEncode.note.slice(0, 120));
  const glb = join(dir, 'city.glb'); writeFileSync(glb, 'glb');
  const fakeGodot = join(dir, 'godot'); writeFileSync(fakeGodot, `#!/bin/sh\ntouch '${join(dir, 'godot-spawned')}'\n`, { mode: 0o755 });
  const work = join(dir, 'work');
  const fly = await renderCityFlythrough({ meshGlbPath: glb, outputPath: join(dir, 'fly.mp4'), workDir: work, env: { ...env, SOLOMON_GODOT_BIN: fakeGodot } } as any);
  h.check('ADM-25 godot-city-flythrough under pressure: ADMISSION_REFUSED before any project dir or Godot spawn',
    !fly.rendered && (fly as any).code === 'ADMISSION_REFUSED' && !existsSync(join(dir, 'godot-spawned')) && !existsSync(work),
    !fly.rendered ? `${(fly as any).code}: ${(fly as any).reason.slice(0, 80)}` : 'rendered?!');
  const verifyErr = await verifyVideoQuality({ outputPath: glb }).catch((e) => e);
  h.check('ADM-26 video-quality-verifier under pressure: throws the refusal before any decoder starts', verifyErr instanceof HeavyJobAdmissionRefusedError && verifyErr.code === 'MEMORY_PRESSURE_DEFERRED', String(verifyErr?.message).slice(0, 100));
  rmSync(dir, { recursive: true, force: true });

  // ADM-27..29 the warm chat model survives small co-run jobs. Residency follows the slot's own flag, as the
  // live defaultResidentModels() does; evictions are counted, not performed.
  reset();
  const warmChatMb = 1300;
  let evictions = 0;
  const countEviction = async () => { evictions += 1; return { verified: true, found: ['chat'], released: ['chat'], failed: [] }; };
  const warmDeps: Partial<AdmissionDeps> = {
    pressureDeferred: () => false,
    readAvailableMb: () => availableMb,
    budget: () => EIGHT_GB_M3_PROFILE,
    residentModels: () => ({ pinnedMb: 881, evictableMb: heavySlotState().idleOllamaResident ? warmChatMb : 0 }),
    acquireSlot: (kind, opts) => acquireHeavySlot(kind, { ...opts, evictIdleOllamaModel: countEviction, rssCeilingMb: 0 }),
    evictIdleModel: async () => { evictions += 1; markOllamaModelEvicted(); return true; },
  };
  __setHeavyJobAdmissionDepsForTests(warmDeps);
  availableMb = 900; // the live reading sits under the 1536MB reserve, so a small job serializes through the slot
  const thrashRender = await admitHeavyJob({ kind: 'render', estimatedMb: 2200, owner: 'blender' });
  const queuedEncode = admitHeavyJob({ kind: 'ffmpeg-encode', estimatedMb: 450, owner: 'encode-after-render' });
  await tick(20);
  const voiceTurn = acquireHeavySlot('ollama-model', { owner: 'voice-turn', lane: 'live', rssCeilingMb: 0 });
  await tick(5);
  if (thrashRender.admitted) thrashRender.release();
  (await voiceTurn)({ residencyConfirmed: true }); // the chat model is warm and idle when the encode is granted
  const keptWarm = await queuedEncode;
  h.check('ADM-27 render → live voice turn → queued ffmpeg: the encode takes the slot, but the budget fits beside the warm model, so it is NOT evicted',
    keptWarm.admitted && keptWarm.viaSlot && evictions === 0 && heavySlotState().idleOllamaResident,
    `viaSlot=${keptWarm.admitted && keptWarm.viaSlot} evictions=${evictions} idleResident=${heavySlotState().idleOllamaResident}`);
  if (keptWarm.admitted) keptWarm.release();

  const gbRender = await admitHeavyJob({ kind: 'render', estimatedMb: 2200, owner: 'blender-after-voice' }); // 4341+1300+2200 fits, still GB-class
  h.check('ADM-28 a GB-class render still evicts the warm model when it takes the slot',
    gbRender.admitted && gbRender.viaSlot && evictions === 1 && !heavySlotState().idleOllamaResident, `evictions=${evictions} idleResident=${heavySlotState().idleOllamaResident}`);
  if (gbRender.admitted) gbRender.release();

  markOllamaModelIdleResident();
  availableMb = 6000; // a roomy reading: only the budget arithmetic decides here
  const tab = await admitHeavyJob({ kind: 'browser', estimatedMb: 1500, owner: 'big-tab', takeBrowserLock: false }); // 4341+1300+1500 co-runs
  const needyEncode = await admitHeavyJob({ kind: 'ffmpeg-encode', estimatedMb: 1100, owner: 'encode-needs-ram' }); // 8241 > 8192; 6941 after eviction
  h.check('ADM-29 a co-run job that fits ONLY after eviction (ADMIT_AFTER_EVICTION) still evicts the warm model through the slot',
    tab.admitted && !tab.viaSlot && needyEncode.admitted && needyEncode.viaSlot && evictions === 2 && !heavySlotState().idleOllamaResident,
    `tab viaSlot=${tab.admitted && tab.viaSlot} encode viaSlot=${needyEncode.admitted && needyEncode.viaSlot} evictions=${evictions}`);
  if (needyEncode.admitted) needyEncode.release();
  if (tab.admitted) tab.release();

  // ADM-30..33 the macOS reader: free + inactive pages from vm_stat, not os.freemem()'s free list.
  const realBytes = parseDarwinAvailableBytes(REAL_M3_VM_STAT);
  h.check('ADM-30 the macOS reader parses real M3 vm_stat output: (free 4902 + inactive 72786) × 16384 B = 1214MB, where os.freemem() read 126MB',
    realBytes === (4902 + 72786) * 16384 && Math.round(realBytes / 2 ** 20) === 1214, `bytes=${realBytes}`);

  reset();
  let vmStatRuns = 0;
  __setVmStatSourceForTests(async () => { vmStatRuns += 1; return REAL_M3_VM_STAT; });
  const burst = await Promise.all([readHostAvailableMb('darwin'), readHostAvailableMb('darwin'), readHostAvailableMb('darwin')]);
  const reused = await readHostAvailableMb('darwin');
  const afterTtl = await readDarwinAvailableBytes(Date.now() + DARWIN_AVAILABLE_TTL_MS + 1);
  h.check('ADM-31 admission\'s live macOS reader returns that figure; a burst of reads runs vm_stat once, reuses it briefly, then re-reads',
    burst.every((mb) => mb === 1214) && reused === 1214 && afterTtl === realBytes && vmStatRuns === 2, `burst=${burst.join(',')} reused=${reused} runs=${vmStatRuns}`);

  __setVmStatSourceForTests(async () => '');
  const fallbackMb = await readHostAvailableMb('darwin');
  __setVmStatSourceForTests(async () => REAL_M3_VM_STAT.replace(/Pages inactive:\s+\d+\./, 'Pages inactive: 99999999.'));
  const capped = await readDarwinAvailableBytes();
  h.check('ADM-32 an unreadable vm_stat falls back to os.freemem() (a number, never a refusal); a reading is capped at physical RAM',
    typeof fallbackMb === 'number' && Math.abs(fallbackMb - Math.round(freemem() / 2 ** 20)) < 256 && capped === totalmem(), `fallback=${fallbackMb}MB capped=${capped}`);

  reset();
  evictions = 0;
  __setHeavyJobAdmissionDepsForTests({ ...warmDeps, readAvailableMb: () => readHostAvailableMb('darwin') });
  markOllamaModelIdleResident();
  __setVmStatSourceForTests(async () => QUIET_M3_VM_STAT);
  const quiet = await admitHeavyJob({ kind: 'ffmpeg-encode', estimatedMb: 450, owner: 'encode-quiet' });
  if (quiet.admitted) quiet.release();
  __setVmStatSourceForTests(async () => REAL_M3_VM_STAT);
  const loaded = await admitHeavyJob({ kind: 'ffmpeg-encode', estimatedMb: 450, owner: 'encode-loaded' });
  if (loaded.admitted) loaded.release();
  h.check('ADM-33 through the vm_stat reader, a 450MB encode co-runs on a quiet box (3125MB) and serializes on the loaded M3 (1214MB < 1536MB reserve); the warm model survives both',
    quiet.admitted && !quiet.viaSlot && loaded.admitted && loaded.viaSlot && evictions === 0 && heavySlotState().idleOllamaResident,
    `quiet viaSlot=${quiet.admitted && quiet.viaSlot} loaded viaSlot=${loaded.admitted && loaded.viaSlot} evictions=${evictions}`);
  __setVmStatSourceForTests(null);

  __resetHeavyJobAdmission();
  __resetHeavySlotManager();
  __setHeavySlotRssReaderForTests(null);
  h.finish();
}

main().catch((err) => { console.error(err); process.exit(1); });
