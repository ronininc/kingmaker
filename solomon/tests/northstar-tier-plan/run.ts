// NORTHSTAR-TIER-PLAN (M10) — `npm run solomon:bootstrap-northstar-tools` is RAM-tier aware.
//
// The bootstrap used to pull qwen3:0.6b, qwen3:1.7b and qwen3.5:2b on every machine, over the 8 GB tier
// budget setup keeps to. It now asks the SAME shared RAM tiers setup and provision use
// (scripts/lib/solomon-ram-tiers.mjs) and skips an over-tier model with a message naming the model, the
// tier and the override. qwen3:1.7b (the Goose default + decision summaries) is a floor-tier model: it is
// pulled on 8 GB too, and the server guards each LOAD of it there (floor-model-load-guard.ts; proven in
// QWEN17-FLOOR-GUARD). qwen3.5:2b stays on the small tier. Proven here: the pure plan, the shared-threshold
// wiring, and the real script's `--plan` on a faked 8 GB and 32 GB Apple-silicon Mac (installs nothing).
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { northstarModelPlan, NORTHSTAR_MODELS, NORTHSTAR_FORCE_ENV } from '../../scripts/lib/solomon-northstar-plan.mjs';
import { modelsForRam, bundlesForRam, ramTierAtLeast } from '../../scripts/lib/solomon-ram-tiers.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (rel: string): string => readFileSync(join(ROOT, rel), 'utf8');

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, detail = ''): void {
  if (ok) passed += 1; else failed += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? `: ${detail}` : ''}`);
}

type Plan = { ramGb: number; tier: string; forced: boolean; pull: string[]; skipped: Array<{ model: string; minTier: string; message: string }>; notes?: string[] };
const ALL = ['qwen3:0.6b', 'qwen3:1.7b', 'qwen3.5:2b'];

// ── 1) the pure plan ─────────────────────────────────────────────────────────
{
  const p8: Plan = northstarModelPlan(8, {});
  check('NS-01 8 GB pulls the floor models qwen3:0.6b and qwen3:1.7b', JSON.stringify(p8.pull) === JSON.stringify(['qwen3:0.6b', 'qwen3:1.7b']), p8.pull.join(', '));
  check('NS-02 8 GB still skips qwen3.5:2b, and only it', JSON.stringify(p8.skipped.map((s) => s.model)) === JSON.stringify(['qwen3.5:2b']));
  check('NS-02b qwen3:1.7b is a floor-tier model and qwen3.5:2b a small-tier one',
    NORTHSTAR_MODELS.find((m: { model: string }) => m.model === 'qwen3:1.7b')?.minTier === 'floor'
      && NORTHSTAR_MODELS.find((m: { model: string }) => m.model === 'qwen3.5:2b')?.minTier === 'small');
  const note8 = (p8.notes ?? []).join(' ');
  check('NS-02c the 8 GB plan says qwen3:1.7b is loaded only when memory allows, with the fallback and the runtime switch',
    /qwen3:1\.7b/.test(note8) && /8 GB floor/.test(note8) && /memory pressure/.test(note8) && /qwen3:0\.6b/.test(note8)
      && note8.includes('SOLOMON_QWEN17_ALWAYS=1') && note8.includes('SOLOMON_QWEN17_ALWAYS=0') && !note8.includes(NORTHSTAR_FORCE_ENV), note8);
  const p16: Plan = northstarModelPlan(16, {});
  check('NS-02d 16 GB carries no floor-guard note', (p16.notes ?? []).length === 0);
  for (const skip of p8.skipped) {
    check(`NS-03 the ${skip.model} skip message names the model, the tier it needs, this tier and the override`,
      skip.message.includes(skip.model) && skip.message.includes('small (12 GB+)') && skip.message.includes('8 GB floor')
        && skip.message.includes(`${NORTHSTAR_FORCE_ENV}=1 npm run solomon:bootstrap-northstar-tools`),
      skip.message);
  }
  check('NS-04 the override is SOLOMON_NORTHSTAR_FORCE_MODELS', NORTHSTAR_FORCE_ENV === 'SOLOMON_NORTHSTAR_FORCE_MODELS');

  const p32: Plan = northstarModelPlan(32, {});
  check('NS-05 32 GB pulls all three models, as before (large-RAM behaviour unchanged)', JSON.stringify(p32.pull) === JSON.stringify(ALL) && p32.skipped.length === 0, p32.pull.join(', '));
  for (const gb of [12, 16, 24, 48, 64, 128]) {
    const p: Plan = northstarModelPlan(gb, {});
    check(`NS-06 ${gb} GB pulls all three models`, JSON.stringify(p.pull) === JSON.stringify(ALL) && p.skipped.length === 0);
  }
  const forced: Plan = northstarModelPlan(8, { SOLOMON_NORTHSTAR_FORCE_MODELS: '1' });
  check('NS-07 SOLOMON_NORTHSTAR_FORCE_MODELS=1 pulls all three on 8 GB', JSON.stringify(forced.pull) === JSON.stringify(ALL) && forced.skipped.length === 0 && forced.forced);
  const notForced: Plan = northstarModelPlan(8, { SOLOMON_NORTHSTAR_FORCE_MODELS: 'yes' });
  check('NS-08 only the exact value 1 forces', notForced.skipped.length === 1 && !notForced.forced);
  check('NS-09 the model list is exactly the three the bootstrap always pulled', JSON.stringify(NORTHSTAR_MODELS.map((m: { model: string }) => m.model)) === JSON.stringify(ALL));
}

// ── 2) one set of thresholds ────────────────────────────────────────────────
{
  for (const gb of [4, 8, 11, 12, 23, 24, 47, 48, 96]) {
    const p: Plan = northstarModelPlan(gb, {});
    check(`NS-10 ${gb} GB: the plan's tier is setup's modelsForRam tier`, p.tier === modelsForRam(gb).tier, p.tier);
  }
  check('NS-11 a tier boundary moves with the shared module (11 GB is floor, 12 GB is small)', !ramTierAtLeast(11, 'small') && ramTierAtLeast(12, 'small'));
  check('NS-12 provision bundles come from the same module', JSON.stringify(bundlesForRam(8)) === JSON.stringify(['voice']) && JSON.stringify(bundlesForRam(32)) === JSON.stringify(['voice', 'agent', 'media']));
  const bootstrap = read('scripts/solomon-bootstrap-northstar-tools.mjs');
  const planLib = read('scripts/lib/solomon-northstar-plan.mjs');
  check('NS-13 the bootstrap takes its model list from the plan (no hard-coded pull list)',
    bootstrap.includes("from './lib/solomon-northstar-plan.mjs'") && bootstrap.includes('for (const model of modelPlan.pull)') && !/\['qwen3:0\.6b',\s*'qwen3:1\.7b',\s*'qwen3\.5:2b'\]/.test(bootstrap));
  check('NS-14 neither the bootstrap nor its plan re-types a RAM threshold',
    !/ramGb\s*[<>]=?\s*\d/.test(bootstrap + planLib) && !/totalmem\(\)/.test(bootstrap + planLib) && planLib.includes("from './solomon-ram-tiers.mjs'"));
  check('NS-15b setup pulls qwen3:1.7b on the 8 GB floor too (and every larger tier), but never qwen3.5:2b',
    [8, 16, 32, 64].every((gb) => modelsForRam(gb).models.includes('qwen3:1.7b') && !modelsForRam(gb).models.includes('qwen3.5:2b')), JSON.stringify(modelsForRam(8).models));
  check('NS-15c setup\'s disk preflight sizes qwen3:1.7b at its real ~1.4 GB (not the 5 GB unknown-model default)',
    /'qwen3:1\.7b': 1\.4\b/.test(read('scripts/fresh-clone-setup.mjs')));
  check('NS-15 setup and provision import the shared tiers',
    read('scripts/fresh-clone-setup.mjs').includes("from './lib/solomon-ram-tiers.mjs'") && read('scripts/solomon-provision-all.mjs').includes("from './lib/solomon-ram-tiers.mjs'"));
}

// ── 3) the real script's --plan on a faked Mac (nothing installed, nothing pulled) ──
{
  const scratch = mkdtempSync(join(tmpdir(), 'northstar-plan-'));
  try {
    // A throwaway checkout: only the bootstrap + its libs, so any side effect would show up here.
    const co = join(scratch, 'My Checkout', 'TSS');
    for (const rel of ['scripts/solomon-bootstrap-northstar-tools.mjs', 'scripts/lib/solomon-ram-tiers.mjs', 'scripts/lib/solomon-northstar-plan.mjs']) {
      mkdirSync(dirname(join(co, rel)), { recursive: true });
      cpSync(join(ROOT, rel), join(co, rel));
    }
    const fakeMac = (gb: number): string => {
      const file = join(scratch, `as-mac-${gb}.mjs`);
      writeFileSync(file, [
        "import os from 'node:os';",
        "import { syncBuiltinESMExports } from 'node:module';",
        `os.totalmem = () => ${gb} * 1024 ** 3;`,
        "Object.defineProperty(process, 'platform', { value: 'darwin' });",
        "Object.defineProperty(process, 'arch', { value: 'arm64' });",
        'syncBuiltinESMExports();',
      ].join('\n'));
      return pathToFileURL(file).href;
    };
    // PATH holds only a trap `ollama`/`docker`/`git`/`curl`: if --plan ever ran one, the marker appears.
    const trapBin = join(scratch, 'trap-bin');
    mkdirSync(trapBin);
    const marker = join(scratch, 'TRAP-RAN');
    for (const bin of ['ollama', 'docker', 'git', 'curl', 'uv', 'swift']) writeFileSync(join(trapBin, bin), `#!/bin/sh\necho "$0 $*" >> "${marker}"\nexit 1\n`, { mode: 0o755 });
    const runPlan = (gb: number, extra: Record<string, string> = {}) => spawnSync(process.execPath, ['--import', fakeMac(gb), join(co, 'scripts', 'solomon-bootstrap-northstar-tools.mjs'), '--plan'], {
      encoding: 'utf8', cwd: co, env: { ...process.env, PATH: trapBin, SOLOMON_NORTHSTAR_FORCE_MODELS: '', ...extra }, timeout: 30_000,
    });
    const parse = (out: string): (Plan & { platformSupported: boolean }) | null => {
      const line = out.split('\n').find((l) => l.startsWith('NORTHSTAR_PLAN_JSON '));
      try { return line ? JSON.parse(line.slice('NORTHSTAR_PLAN_JSON '.length)) : null; } catch { return null; }
    };

    const r8 = runPlan(8);
    const j8 = parse(r8.stdout);
    check('NS-16 --plan on an 8 GB M-series Mac exits 0', r8.status === 0, `status=${r8.status} ${r8.stderr.slice(-300)}`);
    check('NS-17 8 GB plan pulls qwen3:0.6b and qwen3:1.7b', JSON.stringify(j8?.pull) === JSON.stringify(['qwen3:0.6b', 'qwen3:1.7b']) && j8?.tier === '8 GB floor' && j8?.platformSupported === true, JSON.stringify(j8?.pull));
    check('NS-18 8 GB plan prints a skip line for qwen3.5:2b with the override, none for qwen3:1.7b, and the load-guard note',
      /skipping qwen3\.5:2b .*8 GB floor.*SOLOMON_NORTHSTAR_FORCE_MODELS=1/.test(r8.stdout) && !/skipping qwen3:1\.7b/.test(r8.stdout)
        && /note: qwen3:1\.7b is pulled on the 8 GB floor tier, but Solomon loads it only when there is room/.test(r8.stdout), r8.stdout.slice(-800));

    const r32 = runPlan(32);
    const j32 = parse(r32.stdout);
    check('NS-19 32 GB plan pulls all three and skips nothing', r32.status === 0 && JSON.stringify(j32?.pull) === JSON.stringify(ALL) && j32?.skipped.length === 0 && !/skipping/.test(r32.stdout), JSON.stringify(j32?.pull));

    const rForced = runPlan(8, { SOLOMON_NORTHSTAR_FORCE_MODELS: '1' });
    const jForced = parse(rForced.stdout);
    check('NS-20 8 GB + SOLOMON_NORTHSTAR_FORCE_MODELS=1 plans all three', JSON.stringify(jForced?.pull) === JSON.stringify(ALL) && jForced?.forced === true);

    check('NS-21 --plan ran no installer command and wrote nothing into the checkout',
      !existsSync(marker) && !existsSync(join(co, '.solomon-upstreams')) && !existsSync(join(co, 'desktop')),
      existsSync(marker) ? readFileSync(marker, 'utf8') : 'no trap binary ran; no .solomon-upstreams / desktop/build created');
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

console.log(`northstar tier plan: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
