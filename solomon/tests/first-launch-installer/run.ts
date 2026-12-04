#!/usr/bin/env tsx
// FIRST-LAUNCH INSTALLER proof. Deterministic and offline — real host facts, GPU probe,
// field lists and the per-KB installer are all injected, so the hardware-elastic
// behaviour is proven against three faked device tiers (low / standard / high) with no
// real hardware and no network. Proves: (1) tier detection reuses the capacity planner,
// (2) below-standard hardware auto-adjusts DOWN to the safe floor with a warning and
// never hard-fails, (3) the KB installs run as a consent-gated sequential list with
// per-item progress, (4) a required-KB failure fails CLOSED (no launch), an optional one
// degrades gracefully, (5) the flow reaches LAUNCH, and (6) startup offers only the two
// working paths (install→launch + Safe Local Mode).

import assert from 'node:assert/strict';
import type { GpuProbe } from '../../server/src/runtime/gpu-probe.js';
import type { LocalModelCandidate } from '../../server/src/runtime/apple-silicon-capacity.js';
import {
  buildFirstLaunchPlan,
  runFirstLaunch,
  classifyDeviceTier,
  FIRST_LAUNCH_INSTALLER_VERSION,
  FIRST_LAUNCH_STARTUP_PATHS,
  SAFE_FLOOR_MODEL,
  SAFE_FLOOR_THINK,
  STANDARD_MEMORY_BYTES,
  type FirstLaunchInstallItem,
  type FirstLaunchProgress,
  type FirstLaunchInstallResult,
} from '../../server/src/runtime/first-launch-installer.js';

const GIB = 1024 ** 3;
const results: Array<{ id: string; pass: boolean; detail: string }> = [];
const check = (id: string, pass: boolean, detail = ''): void => {
  results.push({ id, pass, detail });
  console.log(`  ${pass ? 'PASS' : 'FAIL'} ${id}${detail ? ': ' + detail : ''}`);
};

const noGpu: GpuProbe = { gpuKind: 'NONE', gpuMemoryGb: 0, source: 'none', detail: 'no gpu' };
const cudaGpu: GpuProbe = { gpuKind: 'CUDA', gpuMemoryGb: 24, source: 'nvidia-smi', detail: 'rtx' };

// A realistic installed-model set with real on-disk sizes; the capacity planner picks the
// largest that fits the host's residency ceiling (exactly as the runtime-capacity-plan proof does).
const MODELS: LocalModelCandidate[] = [
  { name: 'qwen3:0.6b', sizeBytes: 0.5 * GIB },
  { name: 'qwen2.5:14b', sizeBytes: 9 * GIB },
  { name: 'llama3.1:70b', sizeBytes: 40 * GIB },
];

const KB_FIELDS = ['language', 'primary-documents', 'classics', 'engine-codegen'];
const REQUIRED = ['language', 'primary-documents'];

const planFor = (memGb: number, cores: number, gpu: GpuProbe, platform?: string) =>
  buildFirstLaunchPlan({
    host: { totalMemoryBytes: memGb * GIB, performanceCores: cores, installedModels: MODELS, gpu, diskFreeBytes: 200 * GIB, ...(platform ? { platform } : {}) },
    knowledgeFields: KB_FIELDS,
    requiredFields: REQUIRED,
    env: {}, // hermetic: a SOLOMON_DEVICE_TIER exported by the shell must not decide the memory-tier checks
  });

async function main(): Promise<void> {
  // ── Schema + tier classification reuses the router tiers ──────────────────────────
  // A genuinely phone-class host. (6 GiB reported on a desktop OS is the nominal 8 GB class — an 8 GB
  // laptop with an iGPU carve-out — under the runtime router's shared rule; FLI-40.. cover that band.)
  const low = planFor(4, 2, noGpu);       // below standard
  const standard = planFor(16, 8, noGpu); // exactly the standard
  const high = planFor(64, 16, cudaGpu);  // well above

  check('FLI-01 schema version', low.schemaVersion === FIRST_LAUNCH_INSTALLER_VERSION);
  check('FLI-02 low host classified PHONE', low.detected.tier === 'PHONE', low.detected.tier);
  check('FLI-03 standard host classified DESKTOP', standard.detected.tier === 'DESKTOP', standard.detected.tier);
  check('FLI-04 high host classified SERVER', high.detected.tier === 'SERVER', high.detected.tier);
  check('FLI-05 tier boundaries', classifyDeviceTier(7.9 * GIB) === 'PHONE' && classifyDeviceTier(8 * GIB) === 'DESKTOP' && classifyDeviceTier(32 * GIB) === 'SERVER');
  check('FLI-06 standard threshold is 16 GiB', STANDARD_MEMORY_BYTES === 16 * GIB);

  // ── Nominal memory (D49): the OS reports less than is installed; tier + standard follow the NOMINAL size ──
  {
    const { resolveCurrentDeviceTier } = await import('../../server/src/runtime/device-tier-capability-router.js');
    const pc16 = planFor(15.7, 8, noGpu, 'linux');
    check('FLI-40 a 16 GB Linux/Windows PC (reports 15.7 GiB) meets the 16 GB standard → FULL, not the safe floor',
      pc16.meetsStandard === true && pc16.autoConfig.capacityProfile === 'FULL' && pc16.warnings.length === 0 && pc16.detected.totalMemoryGb === 15.7,
      `${pc16.meetsStandard}/${pc16.autoConfig.capacityProfile}/${pc16.detected.totalMemoryGb}`);
    const pc8 = planFor(7.7, 4, noGpu, 'win32');
    check('FLI-41 an 8 GB PC (reports 7.7 GiB) is DESKTOP, never PHONE (and still below the 16 GB standard)',
      pc8.detected.tier === 'DESKTOP' && pc8.meetsStandard === false, `${pc8.detected.tier}/${pc8.meetsStandard}`);
    const mac8 = planFor(8, 4, noGpu, 'darwin');
    check('FLI-42 an 8 GB Mac (reports exactly 8 GiB) is DESKTOP, ADJUSTED to the safe floor', mac8.detected.tier === 'DESKTOP' && mac8.autoConfig.capacityProfile === 'ADJUSTED');
    const phone = planFor(5.8, 4, noGpu, 'android');
    check('FLI-43 a 6 GB phone OS stays PHONE', phone.detected.tier === 'PHONE', phone.detected.tier);
    const agree = [3.8, 5.9, 7.2, 7.7, 11.6, 15.2, 15.7, 23.4, 31.3, 63.5].every((gb) =>
      ['linux', 'win32', 'darwin'].every((os) => planFor(gb, 4, noGpu, os).detected.tier === resolveCurrentDeviceTier({}, gb * GIB, os).tier));
    check('FLI-44 the first-launch plan and the runtime device router agree on the tier for every sampled report', agree);
    const under = planFor(11.6, 4, noGpu, 'linux');
    check('FLI-45 a 12 GB PC is still below the 16 GB standard', under.meetsStandard === false);

    // ONE tier function: the plan's displayed tier IS the router's gating tier (resolveCurrentDeviceTier), for
    // memory reports on every OS AND for a declared SOLOMON_DEVICE_TIER. Before, the plan classified memory only,
    // so on a box declared PHONE its plan said DESKTOP while the router refused the Blender/Godot/video lanes.
    const planWith = (gb: number, os: string, env: NodeJS.ProcessEnv) => buildFirstLaunchPlan({
      host: { totalMemoryBytes: gb * GIB, performanceCores: 4, installedModels: MODELS, gpu: noGpu, diskFreeBytes: 200 * GIB, platform: os },
      knowledgeFields: KB_FIELDS, requiredFields: REQUIRED, env,
    });
    const envs: NodeJS.ProcessEnv[] = [{}, { SOLOMON_DEVICE_TIER: 'PHONE' }, { SOLOMON_DEVICE_TIER: 'desktop' }, { SOLOMON_DEVICE_TIER: 'SERVER' }, { SOLOMON_DEVICE_TIER: 'TOASTER' }];
    const reports = [4, 5, 5.9, 6, 7.2, 7.7, 8, 11.6, 15.7, 31.3, 63.5];
    const oses = ['linux', 'win32', 'darwin', 'android'];
    const disagreements: string[] = [];
    for (const env of envs) for (const gb of reports) for (const os of oses) {
      const plan = planWith(gb, os, env);
      const router = resolveCurrentDeviceTier(env, gb * GIB, os);
      if (plan.detected.tier !== router.tier || plan.detected.tierSource !== router.source) disagreements.push(`${JSON.stringify(env)}/${gb}GiB/${os}: plan ${plan.detected.tier}(${plan.detected.tierSource}) router ${router.tier}(${router.source})`);
    }
    check('FLI-46 plan tier === router tier (and source) for every memory report × OS × declared/undeclared tier', disagreements.length === 0,
      disagreements.length ? disagreements.slice(0, 3).join('; ') : `${envs.length * reports.length * oses.length} cases`);
    const named = {
      linux8: planWith(7.7, 'linux', {}).detected.tier, win8: planWith(7.6, 'win32', {}).detected.tier, mac8: planWith(8, 'darwin', {}).detected.tier,
      desktop5: planWith(5, 'linux', {}).detected.tier, android6: planWith(5.8, 'android', {}).detected.tier,
      declaredPhoneOn16: planWith(15.7, 'linux', { SOLOMON_DEVICE_TIER: 'PHONE' }).detected.tier,
      declaredDesktopOn4: planWith(4, 'android', { SOLOMON_DEVICE_TIER: 'DESKTOP' }).detected.tier,
    };
    check('FLI-47 named cases: 8 GB Linux/Windows/macOS DESKTOP, 5 GiB desktop PHONE, 6 GB Android PHONE, a declared tier wins over memory',
      named.linux8 === 'DESKTOP' && named.win8 === 'DESKTOP' && named.mac8 === 'DESKTOP' && named.desktop5 === 'PHONE' && named.android6 === 'PHONE'
        && named.declaredPhoneOn16 === 'PHONE' && named.declaredDesktopOn4 === 'DESKTOP', JSON.stringify(named));
    const declared = planWith(15.7, 'linux', { SOLOMON_DEVICE_TIER: 'PHONE' });
    check('FLI-48 a declared tier changes only the tier: the 16 GB standard is still judged on memory', declared.detected.tierSource === 'ENV' && declared.meetsStandard === true && declared.autoConfig.capacityProfile === 'FULL');
    const priorEnv = process.env.SOLOMON_DEVICE_TIER;
    process.env.SOLOMON_DEVICE_TIER = 'PHONE';
    try {
      const live = buildFirstLaunchPlan({ // no env passed → process.env, as the live first launch builds it
        host: { totalMemoryBytes: 15.7 * GIB, performanceCores: 8, installedModels: MODELS, gpu: noGpu, diskFreeBytes: 200 * GIB, platform: 'linux' },
        knowledgeFields: KB_FIELDS, requiredFields: REQUIRED,
      });
      check('FLI-49 without an explicit env the plan reads process.env, as the router does', live.detected.tier === 'PHONE' && live.detected.tier === resolveCurrentDeviceTier(process.env, 15.7 * GIB, 'linux').tier, live.detected.tier);
    } finally {
      if (priorEnv === undefined) delete process.env.SOLOMON_DEVICE_TIER; else process.env.SOLOMON_DEVICE_TIER = priorEnv;
    }
  }

  // ── Auto-config: FULL at/above standard, ADJUSTED below, sizing delegated to planner ─
  check('FLI-07 low is below standard', !low.meetsStandard);
  check('FLI-08 standard meets standard', standard.meetsStandard);
  check('FLI-09 high meets standard', high.meetsStandard);

  check('FLI-10 low auto-adjusts DOWN to safe floor', low.autoConfig.capacityProfile === 'ADJUSTED' && low.autoConfig.selectedModel === SAFE_FLOOR_MODEL && low.autoConfig.think === SAFE_FLOOR_THINK, `${low.autoConfig.capacityProfile}/${low.autoConfig.selectedModel}/think=${low.autoConfig.think}`);
  check('FLI-11 low serializes heavy engines', low.autoConfig.executionMode === 'SERIALIZED_HEAVY_ENGINES', low.autoConfig.executionMode);
  check('FLI-12 low emits a clear WARNING (never hard-fail)', low.warnings.length > 0 && /safe floor/i.test(low.warnings[0]), low.warnings[0] ?? '(none)');

  check('FLI-13 standard uses FULL capacity, no warning', standard.autoConfig.capacityProfile === 'FULL' && standard.warnings.length === 0, `${standard.autoConfig.capacityProfile}/warnings=${standard.warnings.length}`);
  // 16 GB is below the 24 GB concurrency flip → still FULL, but serialized (the planner decides).
  check('FLI-14 standard is FULL yet still serialized under 24 GB', standard.autoConfig.executionMode === 'SERIALIZED_HEAVY_ENGINES', standard.autoConfig.executionMode);
  check('FLI-15 standard sizes UP to a fitting model (planner-driven, not the floor)', standard.autoConfig.selectedModel === 'qwen2.5:14b' && standard.autoConfig.think === true, standard.autoConfig.selectedModel ?? 'none');

  check('FLI-16 high uses FULL capacity + bounded concurrency', high.autoConfig.capacityProfile === 'FULL' && high.autoConfig.executionMode === 'BOUNDED_CONCURRENT', high.autoConfig.executionMode);
  check('FLI-17 high sizes UP to the largest fitting model', high.autoConfig.selectedModel === 'llama3.1:70b', high.autoConfig.selectedModel ?? 'none');
  check('FLI-18 llama threads follow cores at FULL', high.autoConfig.llamaThreads === 16, String(high.autoConfig.llamaThreads));
  check('FLI-19 GPU/VRAM detected and carried', high.detected.gpuKind === 'CUDA' && high.detected.gpuMemoryGb === 24, `${high.detected.gpuKind}/${high.detected.gpuMemoryGb}`);

  // ── Determinism ───────────────────────────────────────────────────────────────────
  check('FLI-20 plan is deterministic', JSON.stringify(planFor(64, 16, cudaGpu)) === JSON.stringify(high));

  // ── Startup surface: only the two working paths (item 4) ──────────────────────────
  check('FLI-21 exactly two startup paths, Safe Local Mode kept', high.startupPaths.length === 2 && high.startupPaths[0] === 'INSTALL_THEN_LAUNCH' && high.startupPaths[1] === 'SAFE_LOCAL_MODE', high.startupPaths.join(','));
  check('FLI-22 startup paths are the module constant', FIRST_LAUNCH_STARTUP_PATHS.length === 2);

  // ── Install sequence: ordered, consent-gated, per-item progress ───────────────────
  check('FLI-23 install sequence is ordered 1..n over the KB fields', standard.installSequence.map((i) => i.order).join(',') === '1,2,3,4' && standard.installSequence.map((i) => i.field).join(',') === KB_FIELDS.join(','));
  check('FLI-24 required KBs flagged in the sequence', standard.installSequence.filter((i) => i.required).map((i) => i.field).join(',') === REQUIRED.join(','));

  // Consent gate: no install without explicit approval.
  const calls: string[] = [];
  const allOk = async (item: FirstLaunchInstallItem): Promise<FirstLaunchInstallResult> => { calls.push(item.field); return { ok: true }; };
  const noConsent = await runFirstLaunch({ plan: standard, path: 'INSTALL_THEN_LAUNCH', consentGranted: false, installField: allOk });
  check('FLI-25 no consent → awaiting approval, nothing installed, not launched', !noConsent.launched && noConsent.awaitingConsent === true && calls.length === 0, noConsent.reason);

  // Full happy path: consent granted, every KB installs → sequential order + LAUNCH.
  calls.length = 0;
  const progress: FirstLaunchProgress[] = [];
  const launched = await runFirstLaunch({ plan: standard, path: 'INSTALL_THEN_LAUNCH', consentGranted: true, installField: allOk, onProgress: (p) => progress.push(p) });
  check('FLI-26 installs run in sequence order', calls.join(',') === KB_FIELDS.join(','), calls.join(','));
  check('FLI-27 per-item progress emitted for each KB', progress.filter((p) => p.phase === 'installing').length === KB_FIELDS.length);
  check('FLI-28 reaches LAUNCH with every required KB present', launched.launched === true && launched.installedFields.length === KB_FIELDS.length, launched.reason);
  check('FLI-29 launch carries the auto-config', launched.autoConfig.selectedModel === standard.autoConfig.selectedModel);

  // Fail-closed: a REQUIRED KB fails → no launch, blocked, later KBs not attempted.
  calls.length = 0;
  const failRequired = async (item: FirstLaunchInstallItem): Promise<FirstLaunchInstallResult> => {
    calls.push(item.field);
    return item.field === 'primary-documents' ? { ok: false, reason: 'download blocked' } : { ok: true };
  };
  const blocked = await runFirstLaunch({ plan: standard, path: 'INSTALL_THEN_LAUNCH', consentGranted: true, installField: failRequired });
  check('FLI-30 required-KB failure fails CLOSED (no launch)', blocked.launched === false && blocked.blocked === true, blocked.reason);
  check('FLI-31 fail-closed names the failed required field', blocked.failedField === 'primary-documents', blocked.failedField ?? '(none)');
  check('FLI-32 fail-closed stops the sequence (does not attempt later KBs)', !calls.includes('classics') && !calls.includes('engine-codegen'), calls.join(','));

  // Optional KB failure → graceful degrade, still launches.
  const failOptional = async (item: FirstLaunchInstallItem): Promise<FirstLaunchInstallResult> =>
    item.field === 'classics' ? { ok: false, reason: 'source offline' } : { ok: true };
  const degraded = await runFirstLaunch({ plan: standard, path: 'INSTALL_THEN_LAUNCH', consentGranted: true, installField: failOptional });
  check('FLI-33 optional-KB failure degrades gracefully and still launches', degraded.launched === true && degraded.skippedOptionalFields.join(',') === 'classics', degraded.reason);

  // Safe Local Mode: launches immediately at the floor, zero installs.
  calls.length = 0;
  const safe = await runFirstLaunch({ plan: high, path: 'SAFE_LOCAL_MODE', consentGranted: false, installField: allOk });
  check('FLI-34 Safe Local Mode launches with zero installs at the safe floor', safe.launched === true && safe.installedFields.length === 0 && safe.autoConfig.selectedModel === SAFE_FLOOR_MODEL && calls.length === 0, safe.reason);

  // ── Below-standard host STILL reaches launch (never hard-fail) ────────────────────
  const lowLaunched = await runFirstLaunch({ plan: low, path: 'INSTALL_THEN_LAUNCH', consentGranted: true, installField: allOk });
  check('FLI-35 below-standard host still reaches launch at the adjusted floor', lowLaunched.launched === true && lowLaunched.autoConfig.capacityProfile === 'ADJUSTED', lowLaunched.reason);

  const failed = results.filter((r) => !r.pass);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed.`);
  if (failed.length) {
    console.error(`FIRST_LAUNCH_INSTALLER_FAIL: ${failed.map((f) => f.id).join(', ')}`);
    process.exit(1);
  }
  assert.equal(failed.length, 0);
  console.log('FIRST_LAUNCH_INSTALLER_PASS');
}

main().catch((error) => {
  console.error('FIRST_LAUNCH_INSTALLER_FAIL', error);
  process.exit(1);
});
