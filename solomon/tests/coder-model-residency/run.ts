// CODER-MODEL RESIDENCY CONTRACT — the chat model is evicted BEFORE a coder-model load and restored
// AFTER, via a pure planner that reuses planResidencyEviction; withCoderModelResidency(fn) is the helper
// CodeGen adopts. Hermetic: a fake Ollama (resident set in memory) stands in for /api/ps + keep_alive.
import { createResultsHarness } from '../meta-governance/setup.js';
import { planCoderModelResidency, withCoderModelResidency, DEFAULT_CODER_MODEL } from '../../server/src/runtime/coder-model-residency.js';
import { EIGHT_GB_M3_PROFILE, admitHeavyJob, heavyJobAdmissionState, __resetHeavyJobAdmission, __setHeavyJobAdmissionDepsForTests } from '../../server/src/runtime/heavy-job-admission.js';
import { acquireHeavySlot, heavySlotState, __resetHeavySlotManager, __setHeavySlotRssReaderForTests } from '../../server/src/runtime/heavy-slot-manager.js';
import type { ResidentModel } from '../../server/src/runtime/ollama-residency-cap.js';

const h = createResultsHarness('CODER-MODEL RESIDENCY CONTRACT');
h.start();

const FAST = 'qwen3:0.6b';
const CHAT = 'qwen3:1.7b';

function fakeOllama(initial: string[], opts: { stickyUnload?: string[] } = {}) {
  const resident = new Set(initial);
  const log: string[] = [];
  return {
    resident,
    log,
    deps: {
      listResident: async (): Promise<ResidentModel[]> => [...resident].map((name, i) => ({ name, recency: i })),
      unload: async (m: string) => { log.push(`unload:${m}`); if (!opts.stickyUnload?.includes(m)) resident.delete(m); return true; },
      warm: async (m: string) => { log.push(`warm:${m}`); resident.add(m); return true; },
      pinnedFastModels: () => [FAST],
      profile: () => EIGHT_GB_M3_PROFILE,
    },
  };
}

function reset(): void {
  __resetHeavySlotManager();
  __resetHeavyJobAdmission();
  __setHeavySlotRssReaderForTests(() => 100);
  __setHeavyJobAdmissionDepsForTests({
    pressureDeferred: () => false,
    readAvailableMb: () => 6000,
    budget: () => EIGHT_GB_M3_PROFILE,
    residentModels: () => ({ pinnedMb: 881, evictableMb: 0 }),
    acquireSlot: (kind, o) => acquireHeavySlot(kind, { ...o, rssCeilingMb: 0, evictIdleOllamaModel: async () => ({ verified: true, found: [], released: [], failed: [] }) }),
  });
}

async function main(): Promise<void> {
  // ── Pure planner ────────────────────────────────────────────────────────────────────────────────
  const p1 = planCoderModelResidency({ coderModel: DEFAULT_CODER_MODEL, loaded: [{ name: FAST, recency: 1 }, { name: CHAT, recency: 2 }], pinnedFastModels: [FAST], profile: EIGHT_GB_M3_PROFILE });
  h.check('CODER-01 planner evicts the warm chat model before the coder load and keeps the pinned fast tier',
    p1.state === 'READY' && p1.evictBefore.join() === CHAT && p1.keepResident.join() === FAST && p1.restoreAfter.join() === CHAT && p1.evictAfter.join() === DEFAULT_CODER_MODEL,
    `evictBefore=${p1.evictBefore} keep=${p1.keepResident} restore=${p1.restoreAfter} evictAfter=${p1.evictAfter}`);
  h.check('CODER-02 the plan fits the 8GB profile (OS + Electron + fast tier + 3b coder ≤ 8192MB)', p1.budget.decision === 'ADMIT' && p1.budget.projectedPeakMb <= 8192, `peak=${p1.budget.projectedPeakMb}MB`);

  const p2 = planCoderModelResidency({ coderModel: 'qwen2.5-coder:7b', loaded: [{ name: FAST }, { name: CHAT }], pinnedFastModels: [FAST], profile: EIGHT_GB_M3_PROFILE });
  h.check('CODER-03 a 7b coder is an honest CONFIG_HOLD on 8GB — nothing is evicted for a load that can never fit',
    p2.state === 'CONFIG_HOLD' && p2.evictBefore.length === 0 && p2.restoreAfter.length === 0, p2.reasons[0]);

  const p3 = planCoderModelResidency({ coderModel: DEFAULT_CODER_MODEL, loaded: [{ name: FAST }, { name: CHAT }, { name: 'llava:7b' }, { name: DEFAULT_CODER_MODEL }], pinnedFastModels: [FAST], profile: EIGHT_GB_M3_PROFILE });
  h.check('CODER-04 every non-pinned model is evicted; an already-resident coder is kept and NOT unloaded after',
    p3.evictBefore.sort().join() === [CHAT, 'llava:7b'].sort().join() && p3.evictAfter.length === 0, `evict=${p3.evictBefore} evictAfter=${p3.evictAfter}`);

  const p4 = planCoderModelResidency({ coderModel: DEFAULT_CODER_MODEL, loaded: [{ name: FAST }], pinnedFastModels: [FAST], profile: EIGHT_GB_M3_PROFILE });
  h.check('CODER-05 nothing to evict when only the pinned tier is resident', p4.state === 'READY' && p4.evictBefore.length === 0 && p4.restoreAfter.length === 0, 'no-op eviction');

  // ── withCoderModelResidency ───────────────────────────────────────────────────────────────────────
  reset();
  const ol = fakeOllama([FAST, CHAT]);
  let residentDuringFn: string[] = [];
  let slotDuring: string | null = null;
  let nestedReentrant = false;
  const out = await withCoderModelResidency(async ({ coderModel }) => {
    ol.resident.add(coderModel); // the coder loads on first generate
    residentDuringFn = [...ol.resident].sort();
    slotDuring = heavySlotState().occupant;
    // CodeGen's own Ollama calls re-admit on the same path — they must pass through, not deadlock.
    const nested = await admitHeavyJob({ kind: 'ollama-model', owner: 'codegen-generate' });
    nestedReentrant = nested.admitted && nested.reentrant;
    return 'code';
  }, { deps: ol.deps, restore: 'await' });
  h.check('CODER-06 during the job only the pinned fast tier + coder are resident (chat model evicted first)',
    out.state === 'READY' && residentDuringFn.join() === [FAST, DEFAULT_CODER_MODEL].sort().join(), `during=${residentDuringFn}`);
  h.check('CODER-07 the job holds the heavy slot as a coder-model occupant, and codegen\'s nested model calls pass through',
    slotDuring === 'coder-model' && nestedReentrant, `slot=${slotDuring} nestedReentrant=${nestedReentrant}`);
  h.check('CODER-08 after the job the coder is unloaded and the chat model restored; slot + ledger free',
    [...ol.resident].sort().join() === [FAST, CHAT].sort().join() && ol.log.join() === `unload:${CHAT},unload:${DEFAULT_CODER_MODEL},warm:${CHAT}` && heavySlotState().occupant === null && heavyJobAdmissionState().admitted.length === 0,
    `resident=${[...ol.resident]} log=${ol.log}`);
  h.check('CODER-09 the job result is returned and the restore promise reports the chat model', out.state === 'READY' && out.result === 'code' && (await out.restored).join() === CHAT, out.state);

  // A failing job still restores and releases.
  reset();
  const ol2 = fakeOllama([FAST, CHAT]);
  const err = await withCoderModelResidency(async () => { throw new Error('codegen failed'); }, { deps: ol2.deps, restore: 'await' }).catch((e) => e);
  h.check('CODER-10 a failing job propagates its error AND still restores the chat model and frees the slot',
    err instanceof Error && err.message === 'codegen failed' && ol2.resident.has(CHAT) && heavySlotState().occupant === null && heavyJobAdmissionState().admitted.length === 0,
    `err=${err?.message} resident=${[...ol2.resident]}`);

  // Unverifiable eviction: the coder must not load on top of a chat model that did not leave.
  reset();
  const ol3 = fakeOllama([FAST, CHAT], { stickyUnload: [CHAT] });
  let called = false;
  const held = await withCoderModelResidency(async () => { called = true; return 1; }, { deps: ol3.deps, restore: 'await' });
  h.check('CODER-11 if the chat model cannot be verified gone, the coder is NOT loaded (CAPACITY_HOLD) and the lease is released',
    held.state === 'CAPACITY_HOLD' && !called && heavySlotState().occupant === null && heavyJobAdmissionState().admitted.length === 0, held.state === 'CAPACITY_HOLD' ? held.reason : held.state);

  // CONFIG_HOLD path never touches Ollama.
  reset();
  const ol4 = fakeOllama([FAST, CHAT]);
  const cfg = await withCoderModelResidency(async () => 1, { coderModel: 'qwen2.5-coder:7b', deps: ol4.deps });
  h.check('CODER-12 a coder that cannot fit returns CONFIG_HOLD without unloading anything', cfg.state === 'CONFIG_HOLD' && ol4.log.length === 0 && ol4.resident.has(CHAT), cfg.state);

  // Admission refusal (pressure) → REFUSED, nothing evicted.
  reset();
  __setHeavyJobAdmissionDepsForTests({ pressureDeferred: () => true, readAvailableMb: () => 6000, budget: () => EIGHT_GB_M3_PROFILE, residentModels: () => ({ pinnedMb: 881, evictableMb: 0 }) });
  const ol5 = fakeOllama([FAST, CHAT]);
  const refused = await withCoderModelResidency(async () => 1, { deps: { ...ol5.deps, admit: (req) => admitHeavyJob({ ...req, pressureWaitMs: 10 }) } });
  h.check('CODER-13 a memory-pressure refusal returns REFUSED and never evicts the chat model', refused.state === 'REFUSED' && ol5.log.length === 0, refused.state === 'REFUSED' ? refused.reason : refused.state);

  __resetHeavyJobAdmission();
  __resetHeavySlotManager();
  __setHeavySlotRssReaderForTests(null);
  h.finish();
}

main().catch((e) => { console.error(e); process.exit(1); });
