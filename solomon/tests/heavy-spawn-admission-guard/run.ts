// HEAVY SPAWN ADMISSION GUARD — static proof that no file can spawn Blender / ffmpeg / Godot / sd.cpp /
// OpenSCAD / Chromium without walking through the unified admission door (server/src/runtime/heavy-job-admission.ts),
// unless it sits on the explicit, justified allowlist below.
//
// A file is a HEAVY SPAWNER when, after stripping comments, it
//   (a) value-imports node:child_process AND names a heavy binary (blender|ffmpeg|ffprobe|godot|sdcpp|
//       sd-cli|stable-diffusion|openscad|chromium), or
//   (b) launches a Playwright Chromium (chromium.launch / launchPersistentContext).
// A (a)-spawner is COMPLIANT when it imports heavy-job-admission.js AND calls admitHeavyJob /
// runAdmittedHeavyJob / tryRunAdmittedHeavyJob. A (b)-launcher is compliant when it goes through
// browser-instance-mutex.ts (launchWithSlot registers every launch as a 'browser' job in the same
// ledger) or admits directly. Everything else must be allowlisted with a reason — and a stale entry
// (the file no longer spawns, or is now wired) FAILS, so the allowlist can only shrink honestly.
//
// Compliance is judged per FILE, so an admitted file could hide a second, unadmitted spawn next to its
// admitted one. GUARD-08 closes the known shape of that: a compliant file may not also launch a
// fire-and-forget child (`detached: true` + `.unref()`), which by construction outlives any lease. Such a
// spawn belongs in its own file, visible on the allowlist (e.g. the build loop's OPERATOR_WINDOW).
//
// Hermetic: reads source files only.
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createResultsHarness } from '../meta-governance/setup.js';

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '..', '..');
const SRC = join(ROOT, 'server', 'src');

type AllowCategory = 'PROBE_ONLY' | 'ALREADY_SLOT_GOVERNED' | 'OFF_LIMITS_THIS_CHANGE' | 'NOT_A_JOB' | 'TEXT_MENTION_ONLY' | 'UNFINISHED' | 'OPERATOR_WINDOW';

/** Every heavy spawner that does NOT call the admission door directly, and why. */
const ALLOWLIST: Record<string, { category: AllowCategory; why: string }> = {
  'server/src/runtime/godot/godot-toolchain.ts': { category: 'PROBE_ONLY', why: 'Spawns only `godot --version` (15s timeout) on the path the shared resolver (godot-resolver.ts) returns, to report capability; the real render spawn lives in godot-adapter.ts, which is admitted.' },
  'server/src/runtime/gpu-render-tier.ts': { category: 'PROBE_ONLY', why: 'spawnSync with an 8s timeout for GPU/renderer capability probes (system_profiler / nvidia-smi / --version); never renders.' },
  'server/src/runtime/render-mesh-local.ts': { category: 'PROBE_ONLY', why: 'Its only direct spawn is `pgrep -x WindowServer`; the Blender bake runs through titan-media-production (heavy slot) and the Godot import/export through godot-adapter.ts (admitted).' },
  'server/src/runtime/cad-binary-resolver.ts': { category: 'PROBE_ONLY', why: 'Resolves CAD/Blender binaries: brew --prefix, `<bin> --version`, xattr and spctl quarantine checks — bounded probes, no render.' },
  'server/src/runtime/native-control/macos-control-foundation.ts': { category: 'TEXT_MENTION_ONLY', why: 'Spawns osascript/say/pbpaste/which; "ffmpeg" appears only as an audio-capture tool name it resolves with `which`, never launched here.' },
  'server/src/runtime/coding/local-coding-runtime.ts': { category: 'NOT_A_JOB', why: 'execFileSync runs only git (status/diff/--version) for the coding workspace; "godot" appears only as the `.godot` cache dir in SKIP_DIRS.' },
  'server/src/runtime/voice-adapter-runtime.ts': { category: 'TEXT_MENTION_ONLY', why: 'Spawns the configured local voice adapter process; "Chromium" appears only in a capability description string.' },
  'server/src/runtime/engine-process-lifecycle.ts': { category: 'NOT_A_JOB', why: 'Supervises LONG-LIVED managed engine processes (start/park/resume) with their own per-engine memory budget (resolveEngineBudgetMb) and live RSS reads; a resident service, not a bounded heavy job with a lease.' },
  'server/src/runtime/godot-render-lane.ts': { category: 'ALREADY_SLOT_GOVERNED', why: 'The Godot Movie Maker spawn already runs inside runRenderJobUnderHeavySlot after requireHeavyJobClearance (pressure + slot); the admission ledger charges it as the synthetic slot occupant. Wiring it through admitHeavyJob is a follow-up.' },
  'server/src/runtime/codegen-core.ts': { category: 'OFF_LIMITS_THIS_CHANGE', why: 'Off limits for this change (another agent is editing it). Its Chromium goes through launchWithSlot (admitted as a browser job); its child_process use needs a follow-up audit once that work lands.' },
  'server/src/runtime/titan-media-production.ts': { category: 'OFF_LIMITS_THIS_CHANGE', why: 'Off limits for this change. Its Blender spawns run under runRenderJobUnderHeavySlot and its browser captures through runBrowserCapture (admitted); direct admitHeavyJob wiring is a follow-up.' },
  'server/src/runtime/build-loop/godot-window.ts': { category: 'OPERATOR_WINDOW', why: 'The build loop\'s "play it" window: an interactive Godot window the operator opens and closes (detached + unref), not a bounded job. A lease would leak for the window\'s lifetime or be released while it still runs. Kept in its own file so it stays visible here; the headless content check in build-loop.ts is admitted.' },
};

/** The spawn sites this change wired — each MUST be compliant (regression guard on the wiring itself). */
const MUST_BE_WIRED = [
  'server/src/runtime/godot-export-lane.ts',
  'server/src/runtime/godot/godot-adapter.ts',
  'server/src/runtime/godot-city-flythrough.ts',
  'server/src/runtime/hardware-video-encode.ts',
  'server/src/runtime/native-video-effects.ts',
  'server/src/runtime/video-delivery-upscaler.ts',
  'server/src/runtime/video-quality-verifier.ts',
  'server/src/runtime/open-gen/sdcpp-raster-lane.ts',
  'server/src/runtime/open-gen/flux-sdcpp-lane.ts',
  'server/src/runtime/render-asset-authoring.ts',
  'server/src/runtime/evidence-screenshot-capture.ts',
  'server/src/ingestion/media-evidence-extractor.ts',
  'server/src/ingestion/quarantine-ingestion.ts',
  'server/src/worker/sovereign-worker-service.ts',
  // build/ops-leftovers: the build loop's headless Godot content check is now async and admitted.
  'server/src/runtime/build-loop/build-loop.ts',
  // Wired by the fabrication-depth change: the Blender mesh-qualification worker and the OpenSCAD
  // mesh + PNG export run inside tryRunAdmittedHeavyJob (only bounded --version probes stay unadmitted).
  'server/src/runtime/fabrication-toolchain.ts',
];

/** Spawn sites that launch a heavy kernel the binary-name scan above cannot see (a python that loads the
 *  OpenCASCADE CAD kernel names no heavy binary), so they are held to the door by name. Each must value-import
 *  node:child_process, import heavy-job-admission.js AND call the door — and must not keep a bare
 *  acquireHeavySlot() of its own (that path skips the RAM budget). */
const MUST_BE_WIRED_KERNEL = [
  // The CAD-kernel executor: every build123d execution (and its OCP preview) runs inside tryRunAdmittedHeavyJob.
  'server/src/runtime/fabrication/cad-fabrication.ts',
];

const HEAVY_BINARY = /\b(blender|ffmpeg|ffprobe|godot|sdcpp|sd-cli|stable-diffusion|openscad|chromium)\b/i;
const CHILD_PROCESS_VALUE_IMPORT = /^\s*import\s+(?!type\b)[^;]*?from\s+['"](?:node:)?child_process['"]/m;
const CHILD_PROCESS_REQUIRE = /require\(\s*['"](?:node:)?child_process['"]\s*\)/;
const PLAYWRIGHT_LAUNCH = /\bchromium\s*\.\s*launch\w*\s*\(|\blaunchPersistentContext\s*\(/;
const ADMISSION_IMPORT = /from\s+['"][./]*[\w/.-]*heavy-job-admission\.js['"]/;
const ADMISSION_CALL = /\b(?:admitHeavyJob|runAdmittedHeavyJob|tryRunAdmittedHeavyJob)\s*[(<]/;
const MUTEX_IMPORT = /from\s+['"][./]*[\w/.-]*browser-instance-mutex\.js['"]/;
const DETACHED_TRUE = /\bdetached\s*:\s*true\b/;
const UNREF_CALL = /\.unref\(\s*\)/;

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (p.endsWith('.ts') && !p.endsWith('.d.ts')) out.push(p);
  }
  return out;
}

/** Remove block comments and full-line // comments (URLs inside strings stay intact). */
function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n');
}

const h = createResultsHarness('HEAVY SPAWN ADMISSION GUARD (static)');
h.start();

const files = walk(SRC);
const spawners: Array<{ rel: string; kind: 'child_process' | 'playwright'; compliant: boolean; binary: string; fireAndForget: boolean }> = [];
for (const abs of files) {
  const rel = relative(ROOT, abs).split('\\').join('/');
  const code = stripComments(readFileSync(abs, 'utf8'));
  const admits = ADMISSION_IMPORT.test(code) && ADMISSION_CALL.test(code);
  if ((CHILD_PROCESS_VALUE_IMPORT.test(code) || CHILD_PROCESS_REQUIRE.test(code)) && HEAVY_BINARY.test(code)) {
    spawners.push({ rel, kind: 'child_process', compliant: admits, binary: (code.match(HEAVY_BINARY) ?? [''])[0], fireAndForget: DETACHED_TRUE.test(code) && UNREF_CALL.test(code) });
  } else if (PLAYWRIGHT_LAUNCH.test(code) && !rel.endsWith('browser-instance-mutex.ts')) {
    spawners.push({ rel, kind: 'playwright', compliant: admits || MUTEX_IMPORT.test(code), binary: 'chromium', fireAndForget: false });
  }
}

h.check('GUARD-01 the scan finds real heavy spawners (not a vacuous pass)', spawners.length >= 20, `${spawners.length} heavy spawner file(s) found`);

const violations = spawners.filter((s) => !s.compliant && !ALLOWLIST[s.rel]);
h.check('GUARD-02 every heavy spawner is admitted or explicitly allowlisted', violations.length === 0,
  violations.length === 0 ? `${spawners.filter((s) => s.compliant).length} admitted, ${spawners.filter((s) => !s.compliant).length} allowlisted` : `UNGOVERNED: ${violations.map((v) => `${v.rel} (${v.binary})`).join(', ')}`);

const flagged = new Map(spawners.map((s) => [s.rel, s]));
const stale = Object.keys(ALLOWLIST).filter((rel) => !existsSync(join(ROOT, rel)) || !flagged.has(rel) || flagged.get(rel)!.compliant);
h.check('GUARD-03 no stale allowlist entries (an entry for a file that no longer spawns, or is now wired, fails)', stale.length === 0, stale.length === 0 ? `${Object.keys(ALLOWLIST).length} entries, all live` : `stale: ${stale.join(', ')}`);

const weakJustifications = Object.entries(ALLOWLIST).filter(([, v]) => v.why.trim().length < 40);
h.check('GUARD-04 every allowlist entry carries a real justification', weakJustifications.length === 0, weakJustifications.length === 0 ? 'all ≥40 chars with a category' : weakJustifications.map(([k]) => k).join(', '));

const notWired = MUST_BE_WIRED.filter((rel) => {
  const s = flagged.get(rel);
  return !s || !s.compliant;
});
h.check('GUARD-05 every spawn site wired by this change stays wired', notWired.length === 0, notWired.length === 0 ? `${MUST_BE_WIRED.length} wired sites import AND call the admission door` : `not wired: ${notWired.join(', ')}`);

const kernelNotWired = MUST_BE_WIRED_KERNEL.filter((rel) => {
  const abs = join(ROOT, rel);
  if (!existsSync(abs)) return true;
  const code = stripComments(readFileSync(abs, 'utf8'));
  const spawns = CHILD_PROCESS_VALUE_IMPORT.test(code) || CHILD_PROCESS_REQUIRE.test(code);
  return !spawns || !(ADMISSION_IMPORT.test(code) && ADMISSION_CALL.test(code)) || /\bacquireHeavySlot\s*\(/.test(code);
});
h.check('GUARD-10 every heavy-kernel spawn site the binary scan cannot see (the CAD kernel) still spawns, imports AND calls the admission door, and keeps no bare acquireHeavySlot',
  kernelNotWired.length === 0, kernelNotWired.length === 0 ? `${MUST_BE_WIRED_KERNEL.length} kernel site(s) admitted: ${MUST_BE_WIRED_KERNEL.map((r) => r.split('/').pop()).join(', ')}` : `not wired: ${kernelNotWired.join(', ')}`);

const playwright = spawners.filter((s) => s.kind === 'playwright');
h.check('GUARD-06 every Playwright Chromium launch goes through browser-instance-mutex (admitted as a browser job) or admits directly',
  playwright.every((s) => s.compliant), `${playwright.length} launcher file(s): ${playwright.map((s) => s.rel.split('/').pop()).join(', ')}`);

const mutex = readFileSync(join(SRC, 'runtime', 'browser-instance-mutex.ts'), 'utf8');
h.check('GUARD-07 browser-instance-mutex registers every launch in the shared admission ledger', /admitHeavyJob\(\s*\{[\s\S]*?kind:\s*'browser'/.test(mutex), 'launchWithSlot → admitHeavyJob({ kind: \'browser\', … })');

// A file counted as ADMITTED must not also hold a fire-and-forget heavy child: that spawn outlives any lease,
// so the file-level "admitted" verdict would hide it (the build loop's Godot window did exactly this).
const hiddenUnadmitted = spawners.filter((s) => s.compliant && s.fireAndForget);
h.check('GUARD-08 no admitted file also launches a fire-and-forget (detached + unref) heavy child the file-level verdict would hide',
  hiddenUnadmitted.length === 0,
  hiddenUnadmitted.length === 0 ? `${spawners.filter((s) => s.fireAndForget).length} fire-and-forget spawner file(s), all on the allowlist in their own file` : `hidden: ${hiddenUnadmitted.map((s) => s.rel).join(', ')}`);

// Shared test-support helpers run inside many suites (CODEGEN, CODEGEN-FLAGSHIP-FUNCTIONAL, …). A helper
// that launches its own Chromium to "probe" starts an extra browser outside launchWithSlot and the
// admission ledger before the runtime's own admitted launch — the probe must read, not launch.
const SUPPORT = join(ROOT, 'tests', '_support');
const supportLaunchers = existsSync(SUPPORT)
  ? walk(SUPPORT).filter((abs) => {
    const code = stripComments(readFileSync(abs, 'utf8'));
    const admits = (ADMISSION_IMPORT.test(code) && ADMISSION_CALL.test(code)) || MUTEX_IMPORT.test(code);
    return PLAYWRIGHT_LAUNCH.test(code) && !admits;
  }).map((abs) => relative(ROOT, abs).split('\\').join('/'))
  : [];
h.check('GUARD-09 no shared test-support helper launches a Playwright Chromium outside launchWithSlot / the admission door',
  supportLaunchers.length === 0, supportLaunchers.length === 0 ? `${existsSync(SUPPORT) ? walk(SUPPORT).length : 0} helper file(s) scanned, none launch a browser ungoverned` : `ungoverned launch in: ${supportLaunchers.join(', ')}`);

for (const s of spawners.filter((x) => !x.compliant)) console.log(`    allowlisted [${ALLOWLIST[s.rel]?.category ?? '??'}] ${s.rel}`);
h.finish();
