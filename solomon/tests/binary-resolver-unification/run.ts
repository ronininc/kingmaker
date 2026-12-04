#!/usr/bin/env tsx
// ONE BLENDER RESOLVER, ONE GODOT RESOLVER.
//
// titan-media-production.ts (Blender) and the sovereign worker (Blender + Godot) used to keep their own lists of
// fixed install locations, so a host with the engine only on PATH was "without Blender/Godot" for them while asset
// authoring and the Godot lanes ran it. They now call the shared resolvers: blender-resolver.ts resolveBlenderBin
// (re-exported by render-asset-authoring) and godot-render-lane.ts resolveGodot. Filesystem only: nothing is spawned.
//
// BR-07..BR-13: the last three private lookups — godot/godot-toolchain.ts (the Twin Renderer doctor the worker's
// GODOT jobs go through via godot-adapter), media-engine-catalog.ts (Blender) and engine-installation.ts
// (spatial.godot, titan.blender) — now delegate to the same resolvers (the Godot one lives in the leaf
// godot-resolver.ts, re-exported by godot-render-lane.ts). Every module is asked the same question under a
// controlled environment: fake executables in temp dirs, a controlled PATH, and the resolvers' install-location
// test seams pointed at a temp "install location" (or emptied), so override → install locations → PATH → absent is
// proven on any host, including one that really has Blender or Godot installed. The toolchain doctor's version
// probe runs for real against the fake Godot (it prints a version), so that probe is exercised on the shared path.
//
// BR-14..BR-21: the last Blender lookup that differed — cad-binary-resolver.ts, which fabrication-toolchain.ts uses
// for mesh qualification — now takes its Blender candidates from blender-resolver.ts, and the shared resolver
// gained the install locations only cad-binary-resolver knew: versioned `.app` bundles in /Applications and
// ~/Applications and Homebrew Caskroom copies (highest version first), plus MacPorts. Fake bundle trees in temp
// dirs are wired in through the resolver's bundle-search test seam; every scenario asks the shared resolver,
// cad-binary-resolver (presence mode and probe mode), the fabrication toolchain inventory (with its probe-runner
// seam reporting every binary runnable), the engine inventory, Titan and the media catalog.
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import type { CadProbeRunner } from '../../server/src/runtime/cad-binary-resolver.js';

const TOTAL = 21;
let passed = 0;
function check(label: string, cond: boolean, detail = ''): void {
  assert.ok(cond, `FAIL ${label}${detail ? ` :: ${detail}` : ''}`);
  console.log(`PASS ${label}${detail ? ` :: ${detail}` : ''}`);
  passed += 1;
}

const FIXED_BLENDER = ['/opt/homebrew/bin/blender', '/Applications/Blender.app/Contents/MacOS/Blender', '/Applications/Blender.app/Contents/MacOS/blender', '/usr/bin/blender', '/usr/local/bin/blender', '/snap/bin/blender', '/opt/local/bin/blender'];

// Independent host scan for BR-04: Blender binaries inside versioned `.app` bundles / Homebrew Caskroom copies on
// THIS host (they rank above PATH, so on a Mac with only `/Applications/Blender 4.2.app` the answer is that bundle).
function hostBundleBlenders(): string[] {
  const ls = (d: string): string[] => { try { return readdirSync(d); } catch { return []; } };
  const inner = (app: string) => [join(app, 'Contents/MacOS/Blender'), join(app, 'Contents/MacOS/blender')];
  const apps: string[] = [];
  for (const d of ['/Applications', join(process.env.HOME || homedir(), 'Applications')]) for (const n of ls(d)) if (n.startsWith('Blender') && n.endsWith('.app')) apps.push(join(d, n));
  for (const prefix of ['/opt/homebrew', '/usr/local']) { // BR-04 asks with env = { PATH } only: no HOMEBREW_PREFIX
    const root = join(prefix, 'Caskroom', 'blender');
    for (const v of ls(root)) for (const n of ls(join(root, v))) if (n.endsWith('.app')) apps.push(join(root, v, n));
  }
  return apps.flatMap(inner).filter((p) => { try { return readFileSync(p).length >= 0; } catch { return false; } });
}

async function main(): Promise<void> {
  console.log('\n=== BINARY RESOLVER UNIFICATION ===');
  const dir = mkdtempSync(join(tmpdir(), 'binary-resolvers-'));
  const fake = (name: string) => { const p = join(dir, name); writeFileSync(p, '#!/bin/sh\nexit 0\n'); chmodSync(p, 0o755); return p; };
  const fakeBlender = fake('blender');
  const fakeGodot4 = fake('godot4');
  const savedBlender = process.env.SOLOMON_BLENDER_BIN;
  const savedGodot = process.env.SOLOMON_GODOT_BIN;
  const savedPath = process.env.PATH;
  let restoreSeams = (): void => {};
  try {
    const shared = await import('../../server/src/runtime/blender-resolver.js');
    const authoring = await import('../../server/src/runtime/render-asset-authoring.js');
    const titan = await import('../../server/src/runtime/titan-media-production.js');
    const godotLane = await import('../../server/src/runtime/godot-render-lane.js');

    check('BR-01 render-asset-authoring re-exports THE shared Blender resolver (the same function, not a copy)',
      authoring.resolveBlenderBin === shared.resolveBlenderBin);

    process.env.SOLOMON_BLENDER_BIN = fakeBlender;
    const titanOverride = titan.titanOpenSourceCapabilityReport().blender.executable;
    check('BR-02 titan-media-production resolves Blender through the shared resolver: SOLOMON_BLENDER_BIN is honoured identically',
      shared.resolveBlenderBin(process.env) === fakeBlender && titanOverride === fakeBlender, `titan=${titanOverride}`);

    if (savedBlender === undefined) delete process.env.SOLOMON_BLENDER_BIN; else process.env.SOLOMON_BLENDER_BIN = savedBlender;
    const titanDefault = titan.titanOpenSourceCapabilityReport().blender.executable;
    check('BR-03 with the host\'s own environment, the Titan lane and the shared resolver agree on whether (and where) Blender is installed',
      titanDefault === shared.resolveBlenderBin(process.env), `blender=${titanDefault ?? 'none'}`);

    // PATH lookup. A fixed install location on this host wins over PATH by design, so the PATH-only case is
    // asserted exactly when no fixed location exists; otherwise the fixed location must be the answer.
    const pathEnv = { PATH: dir } as NodeJS.ProcessEnv;
    const fixedHere = FIXED_BLENDER.find((p) => { try { return readFileSync(p).length >= 0; } catch { return false; } });
    const viaPath = shared.resolveBlenderBin(pathEnv);
    const bundlesHere = hostBundleBlenders();
    check('BR-04 the shared Blender resolver finds `blender` on PATH (a host with Blender only on PATH is not "without Blender"); a fixed install location, when present, is preferred',
      fixedHere ? viaPath === fixedHere : bundlesHere.length ? (viaPath !== null && bundlesHere.includes(viaPath)) : viaPath === fakeBlender,
      `fixedHere=${fixedHere ?? 'none'} bundlesHere=${bundlesHere.length} resolved=${viaPath}`);

    const godotViaPath = godotLane.resolveGodot({ PATH: dir } as NodeJS.ProcessEnv);
    const godotFixed = ['/Applications/Godot.app/Contents/MacOS/Godot', '/opt/homebrew/bin/godot', '/usr/local/bin/godot'].find((p) => { try { return readFileSync(p).length >= 0; } catch { return false; } });
    check('BR-05 resolveGodot (the worker\'s Godot resolver now) honours SOLOMON_GODOT_BIN and finds `godot4` on PATH',
      godotLane.resolveGodot({ SOLOMON_GODOT_BIN: fakeGodot4 } as NodeJS.ProcessEnv) === fakeGodot4
        && (godotFixed ? godotViaPath === godotFixed : godotViaPath === fakeGodot4),
      `fixedHere=${godotFixed ?? 'none'} resolved=${godotViaPath}`);

    // The worker is a process entry point (it listens on import), so its wiring is checked in source: it must take
    // Blender and Godot from the shared resolvers and keep no install-path list of its own; likewise Titan.
    const worker = readFileSync(new URL('../../server/src/worker/sovereign-worker-service.ts', import.meta.url), 'utf8');
    const titanSrc = readFileSync(new URL('../../server/src/runtime/titan-media-production.ts', import.meta.url), 'utf8');
    const installPaths = /(Blender|Godot)\.app\/Contents\/MacOS|\/bin\/(blender|godot)\b/;
    check('BR-06 the sovereign worker takes Blender from resolveBlenderBin and Godot from resolveGodot, and neither it nor titan-media-production keeps its own install-path list',
      /import \{ resolveGodot \} from '..\/runtime\/godot-render-lane\.js'/.test(worker)
        && /import \{ resolveBlenderBin \} from '..\/runtime\/blender-resolver\.js'/.test(worker)
        && /const blender = resolveBlenderBin\(process\.env\)/.test(worker) && /const godot = resolveGodot\(process\.env\)/.test(worker)
        && !installPaths.test(worker)
        && /import \{ resolveBlenderBin \} from '\.\/blender-resolver\.js'/.test(titanSrc) && !installPaths.test(titanSrc) && !/BLENDER_CANDIDATES/.test(titanSrc));

    // ── BR-07..BR-13: every module agrees, under override / install location / PATH-only / absent ──────────────
    const godotLeaf = await import('../../server/src/runtime/godot-resolver.js');
    const toolchain = await import('../../server/src/runtime/godot/godot-toolchain.js');
    const mediaCatalog = await import('../../server/src/runtime/media-engine-catalog.js');
    const inventory = await import('../../server/src/runtime/engine-installation.js');
    restoreSeams = () => { shared.setBlenderInstallLocationsForTest(null); godotLeaf.setGodotInstallLocationsForTest(null); };

    check('BR-07 godot-render-lane re-exports THE Godot resolver from the leaf godot-resolver.ts (the same function, not a copy)',
      godotLane.resolveGodot === godotLeaf.resolveGodot);

    // Fake executables. The Godot fakes print a Godot-shaped version so the toolchain doctor's real version probe
    // runs on whatever path the shared resolver hands it; the Blender fakes are never executed (lookup is fs-only).
    const godotScript = (tag: string) => `#!/bin/sh\necho "4.7.stable.${tag}"\nexit 0\n`;
    const place = (sub: string, name: string, body: string) => {
      const d = join(dir, sub); mkdirSync(d, { recursive: true });
      const p = join(d, name); writeFileSync(p, body); chmodSync(p, 0o755); return p;
    };
    const ovBlender = place('override', 'blender-override', '#!/bin/sh\nexit 0\n');
    const ovGodot = place('override', 'godot-override', godotScript('override'));
    const instBlender = place('install', 'blender', '#!/bin/sh\nexit 0\n');
    const instGodot = place('install', 'godot', godotScript('install'));
    const pathDir = join(dir, 'pathbin');
    const pathBlender = place('pathbin', 'blender', '#!/bin/sh\nexit 0\n');
    const pathGodot = place('pathbin', 'godot4', godotScript('path'));
    const emptyDir = join(dir, 'empty'); mkdirSync(emptyDir, { recursive: true });

    interface Answers { blender: { shared: string | null; titan: string | null; catalogReady: boolean; inventory: boolean }; godot: { shared: string | null; lane: string | null; toolchain: string | null; doctor: string | null; doctorVersion: string | null; inventory: boolean } }
    const ask = (env: { blenderBin?: string; godotBin?: string; PATH: string; installs: boolean }): Answers => {
      if (env.blenderBin === undefined) delete process.env.SOLOMON_BLENDER_BIN; else process.env.SOLOMON_BLENDER_BIN = env.blenderBin;
      if (env.godotBin === undefined) delete process.env.SOLOMON_GODOT_BIN; else process.env.SOLOMON_GODOT_BIN = env.godotBin;
      process.env.PATH = env.PATH;
      shared.setBlenderInstallLocationsForTest(env.installs ? [instBlender] : []);
      godotLeaf.setGodotInstallLocationsForTest(env.installs ? [instGodot] : []);
      const ids = inventory.getLocalAvailableEngineIds();
      const report = toolchain.getGodotToolchainReport();
      const blenderEntry = mediaCatalog.mediaEngineCatalog().find((e: { id: string }) => e.id === 'blender-local') as { status: string };
      return {
        blender: { shared: shared.resolveBlenderBin(process.env), titan: titan.titanOpenSourceCapabilityReport().blender.executable ?? null, catalogReady: blenderEntry.status === 'READY', inventory: ids.includes('titan.blender') },
        godot: { shared: godotLeaf.resolveGodot(process.env), lane: godotLane.resolveGodot(process.env), toolchain: toolchain.resolveGodotBinary(), doctor: report.binary, doctorVersion: report.reportedVersion, inventory: ids.includes('spatial.godot') },
      };
    };
    const agree = (a: Answers, blender: string | null, godot: string | null, godotTag: string | null): boolean =>
      a.blender.shared === blender && a.blender.titan === blender && a.blender.catalogReady === (blender !== null) && a.blender.inventory === (blender !== null)
      && a.godot.shared === godot && a.godot.lane === godot && a.godot.toolchain === godot && a.godot.doctor === godot && a.godot.inventory === (godot !== null)
      && (godotTag === null ? a.godot.doctorVersion === null : a.godot.doctorVersion === `4.7.stable.${godotTag}`);
    const show = (a: Answers) => JSON.stringify(a);

    const underOverride = ask({ blenderBin: ovBlender, godotBin: ovGodot, PATH: pathDir, installs: true });
    check('BR-08 OVERRIDE: with SOLOMON_BLENDER_BIN / SOLOMON_GODOT_BIN set (and an install location and PATH also holding the engines), every module answers the override — shared resolvers, Titan, the media catalog (READY), the engine inventory, and the Godot toolchain doctor (whose version probe ran on the override)',
      agree(underOverride, ovBlender, ovGodot, 'override'), show(underOverride));

    const underInstall = ask({ PATH: pathDir, installs: true });
    check('BR-09 INSTALL LOCATION: with no override, the install location wins over PATH in every module',
      agree(underInstall, instBlender, instGodot, 'install'), show(underInstall));

    const underPath = ask({ PATH: pathDir, installs: false });
    check('BR-10 PATH-ONLY: with no override and no install location, every module finds `blender` / `godot4` on PATH (the toolchain doctor no longer shells out to `which` over its own list)',
      agree(underPath, pathBlender, pathGodot, 'path'), show(underPath));

    const underAbsent = ask({ PATH: emptyDir, installs: false });
    check('BR-11 ABSENT: no override, no install location, nothing on PATH — every module says so (null / CONFIG_HELD / not in the inventory / doctor UNAVAILABLE)',
      agree(underAbsent, null, null, null) && toolchain.getGodotToolchainReport().status === 'UNAVAILABLE', show(underAbsent));

    const underDeadOverride = ask({ blenderBin: join(dir, 'no-such-blender'), godotBin: join(dir, 'no-such-godot'), PATH: pathDir, installs: false });
    check('BR-12 a set-but-missing override is not an answer anywhere: every module falls through to the same next step (here PATH)',
      agree(underDeadOverride, pathBlender, pathGodot, 'path'), show(underDeadOverride));

    // Source check: none of the three keeps a private lookup any more.
    const src = (rel: string) => readFileSync(new URL(`../../server/src/runtime/${rel}`, import.meta.url), 'utf8');
    const tcSrc = src('godot/godot-toolchain.ts'); const mcSrc = src('media-engine-catalog.ts'); const eiSrc = src('engine-installation.ts');
    check('BR-13 godot-toolchain, media-engine-catalog and engine-installation import the shared resolvers and keep no Blender/Godot install-path list or `which` lookup of their own',
      /import \{ resolveGodot \} from '\.\.\/godot-resolver\.js'/.test(tcSrc) && !/whichBinary|'which'/.test(tcSrc)
        && /import \{ resolveBlenderBin \} from '\.\/blender-resolver\.js'/.test(mcSrc) && !/binaryOnPath\('blender'\)/.test(mcSrc) && !installPaths.test(mcSrc)
        && /import \{ resolveBlenderBin \} from '\.\/blender-resolver\.js'/.test(eiSrc) && /import \{ resolveGodot \} from '\.\/godot-resolver\.js'/.test(eiSrc)
        && !installPaths.test(eiSrc) && !/resolveCadBinary\('blender'\)/.test(eiSrc) && !/\['godot', 'godot4'\]/.test(eiSrc));

    // ── BR-14..BR-21: versioned `.app` bundles, Homebrew Caskroom, and the fabrication lane ─────────────────────
    const cad = await import('../../server/src/runtime/cad-binary-resolver.js');
    const fab = await import('../../server/src/runtime/fabrication-toolchain.js');
    // Probe seam: every binary "runs" (status 0, a matching version string), so the fabrication lane's answer is
    // the lookup's answer; BR-20 then makes the first candidate dead to show the one intended probe-mode step.
    let deadBinary: string | null = null;
    // One fake runner for both seams (fabrication's FabricationProbeRunner and cad's CadProbeRunner share a shape).
    const fakeRunner: CadProbeRunner = ({ id, executable }) => {
      const candidate = statSync(executable);
      const dead = deadBinary ? statSync(deadBinary) : null;
      return dead && candidate.dev === dead.dev && candidate.ino === dead.ino
        ? { status: 1, signal: null, timedOut: false, output: 'dead' }
        : { status: 0, signal: null, timedOut: false, output: `${id} 9.9 (fake)` };
    };
    const prevRestore = restoreSeams;
    restoreSeams = () => { prevRestore(); shared.setBlenderBundleSearchRootsForTest(null); fab.__setFabricationProbeRunner(null); };

    const appsA = join(dir, 'Applications'); const appsB = join(dir, 'home', 'Applications');
    const caskroom = join(dir, 'homebrew', 'Caskroom');
    const bundle = (root: string, appName: string, inner = 'Blender') => place(join(root, appName, 'Contents', 'MacOS').slice(dir.length + 1), inner, '#!/bin/sh\nexit 0\n');
    const clearBundles = () => { for (const d of [appsA, appsB, caskroom]) rmSync(d, { recursive: true, force: true }); };

    interface BlenderAnswers { shared: string | null; candidates0: string | null; cadPresence: string | null; cadPresenceState: string; cadProbe: string | null; fabrication: string | null; fabricationState: string; inventory: boolean; titan: string | null; catalogReady: boolean }
    const askBlender = (o: { blenderBin?: string; PATH: string; installs: boolean; bundles: boolean }): BlenderAnswers => {
      if (o.blenderBin === undefined) delete process.env.SOLOMON_BLENDER_BIN; else process.env.SOLOMON_BLENDER_BIN = o.blenderBin;
      process.env.PATH = o.PATH;
      shared.setBlenderInstallLocationsForTest(o.installs ? [instBlender] : []);
      shared.setBlenderBundleSearchRootsForTest(o.bundles ? { applicationDirs: [appsA, appsB], caskroomDirs: [caskroom] } : { applicationDirs: [], caskroomDirs: [] });
      fab.__setFabricationProbeRunner(fakeRunner); // also clears the fabrication probe cache
      const presence = cad.resolveCadBinary('blender');
      const probed = cad.resolveCadBinary('blender', { probe: true, runner: fakeRunner });
      const fabEntry = fab.fabricationToolchainInventory().find((e: { id: string }) => e.id === 'blender') as { executable: string | null; state: string };
      const catalog = mediaCatalog.mediaEngineCatalog().find((e: { id: string }) => e.id === 'blender-local') as { status: string };
      return {
        shared: shared.resolveBlenderBin(process.env), candidates0: shared.blenderCandidates(process.env)[0] ?? null,
        cadPresence: presence.path, cadPresenceState: presence.state, cadProbe: probed.path,
        fabrication: fabEntry.executable, fabricationState: fabEntry.state,
        inventory: inventory.getLocalAvailableEngineIds().includes('titan.blender'),
        titan: titan.titanOpenSourceCapabilityReport().blender.executable ?? null, catalogReady: catalog.status === 'READY',
      };
    };
    const allAgree = (a: BlenderAnswers, want: string | null): boolean =>
      a.shared === want && a.candidates0 === want && a.cadPresence === want && a.cadProbe === want && a.fabrication === want
      && a.titan === want && a.inventory === (want !== null) && a.catalogReady === (want !== null)
      && a.cadPresenceState === (want === null ? 'NOT_FOUND' : 'PRESENT_UNPROBED') && a.fabricationState === (want === null ? 'CONFIG_HOLD' : 'AVAILABLE');

    const legacy = [
      { name: 'override', o: { blenderBin: ovBlender, PATH: pathDir, installs: true, bundles: false }, want: ovBlender },
      { name: 'install', o: { PATH: pathDir, installs: true, bundles: false }, want: instBlender },
      { name: 'path', o: { PATH: pathDir, installs: false, bundles: false }, want: pathBlender },
      { name: 'absent', o: { PATH: emptyDir, installs: false, bundles: false }, want: null },
      { name: 'dead-override', o: { blenderBin: join(dir, 'no-such-blender'), PATH: pathDir, installs: false, bundles: false }, want: pathBlender },
    ];
    const legacyAnswers = legacy.map((sc) => { const a = askBlender(sc.o); return { sc: sc.name, ok: allAgree(a, sc.want), a }; });
    check('BR-14 the fabrication lane joins the agreement: under override, install location, PATH-only, absent and a set-but-missing override, cad-binary-resolver (presence and probe mode), the fabrication toolchain inventory, the engine inventory, Titan and the media catalog give the shared resolver\'s answer',
      legacyAnswers.every((x) => x.ok), JSON.stringify(legacyAnswers.filter((x) => !x.ok)));

    // A Mac with ONLY a versioned bundle: nothing fixed, nothing on PATH.
    clearBundles();
    const v42 = bundle(appsA, 'Blender 4.2.app');
    const onlyVersioned = askBlender({ PATH: emptyDir, installs: false, bundles: true });
    check('BR-15 VERSIONED .app: with only `/Applications/Blender 4.2.app`, every module (engine inventory titan.blender included — the regression) finds its inner binary',
      allAgree(onlyVersioned, v42), JSON.stringify(onlyVersioned));

    clearBundles();
    const cask = place(join('homebrew', 'Caskroom', 'blender', '4.1.1', 'Blender.app', 'Contents', 'MacOS'), 'Blender', '#!/bin/sh\nexit 0\n');
    const onlyCask = askBlender({ PATH: emptyDir, installs: false, bundles: true });
    check('BR-16 CASKROOM: with only a Homebrew Caskroom copy (`Caskroom/blender/4.1.1/Blender.app`), every module finds it',
      allAgree(onlyCask, cask), JSON.stringify(onlyCask));

    clearBundles();
    bundle(appsA, 'Blender 4.2.app'); bundle(appsA, 'Blender 4.9.app');
    const v410 = bundle(appsB, 'Blender 4.10.app');
    const emptyBundle = join(appsA, 'Blender 5.0.app'); mkdirSync(emptyBundle, { recursive: true }); // no inner binary
    place(join('homebrew', 'Caskroom', 'blender', '9.0', 'Blender.app', 'Contents', 'MacOS'), 'Blender', '#!/bin/sh\nexit 0\n');
    const highest = askBlender({ PATH: pathDir, installs: false, bundles: true });
    check('BR-17 HIGHEST VERSION WINS, deterministically: 4.10 (in ~/Applications) beats 4.9 and 4.2 (numeric, not string, order); an empty `Blender 5.0.app` is not an answer; app-directory bundles rank above a Caskroom copy and above PATH — every module agrees',
      allAgree(highest, v410), JSON.stringify(highest));

    const overBundles = askBlender({ blenderBin: ovBlender, PATH: pathDir, installs: true, bundles: true });
    const fixedOverBundles = askBlender({ PATH: pathDir, installs: true, bundles: true });
    check('BR-18 ORDER: the SOLOMON_BLENDER_BIN override still wins over fixed locations, versioned bundles, Caskroom and PATH; with no override a fixed install location still wins over the bundles — every module agrees',
      allAgree(overBundles, ovBlender) && allAgree(fixedOverBundles, instBlender), JSON.stringify({ overBundles, fixedOverBundles }));

    // A lowercase inner binary (Contents/MacOS/blender) is accepted, and the full shared order is override → fixed
    // → bundles (highest first) → Caskroom → PATH.
    clearBundles();
    const lower = bundle(appsA, 'Blender-4.3.app', 'blender');
    const caskLow = place(join('homebrew', 'Caskroom', 'blender', '3.6.0', 'Blender.app', 'Contents', 'MacOS'), 'Blender', '#!/bin/sh\nexit 0\n');
    process.env.SOLOMON_BLENDER_BIN = ovBlender; process.env.PATH = pathDir;
    shared.setBlenderInstallLocationsForTest([instBlender]);
    shared.setBlenderBundleSearchRootsForTest({ applicationDirs: [appsA, appsB], caskroomDirs: [caskroom] });
    const order = shared.blenderCandidates(process.env);
    const cadOrder = cad.resolveCadBinary('blender').candidatesTried;
    // A case-insensitive filesystem exposes both spellings of the same binary.
    // The shared candidate API deliberately preserves these aliases; the probe stub
    // must fail the file itself, rather than only one spelling of its path.
    const bundleUpper = lower.replace(/blender$/, 'Blender');
    const caskLower = caskLow.replace(/Blender$/, 'blender');
    const expectedOrder = [ovBlender, instBlender, bundleUpper, lower, caskLow, caskLower, pathBlender]
      .filter((path, index) => index !== 2 && index !== 5 || existsSync(path));
    const firstBundle = expectedOrder[2];
    check('BR-19 the shared candidate order is override, fixed location, versioned bundle (lowercase inner binary accepted), Caskroom, PATH — and cad-binary-resolver\'s candidatesTried is exactly that order',
      JSON.stringify(order) === JSON.stringify(expectedOrder) && JSON.stringify(cadOrder) === JSON.stringify(order),
      JSON.stringify({ order, cadOrder }));

    // Probe mode (the fabrication lane RUNS Blender): a present-but-dead first candidate is skipped for the NEXT
    // candidate in the shared order — never a private list. Presence-mode lanes still name the first candidate.
    deadBinary = lower;
    const deadFirst = askBlender({ PATH: pathDir, installs: false, bundles: true });
    const probedDead = cad.resolveCadBinary('blender', { probe: true, runner: fakeRunner });
    deadBinary = null;
    check('BR-20 probe mode steps along the shared order only: with the versioned bundle present but not runnable, cad-binary-resolver\'s probe picks the Caskroom copy (the next shared candidate) while presence mode, Titan and the inventory name the bundle',
      deadFirst.shared === firstBundle && deadFirst.cadPresence === firstBundle && deadFirst.titan === firstBundle && deadFirst.inventory
        && probedDead.path === caskLow && probedDead.state === 'AVAILABLE' && deadFirst.cadProbe === caskLow,
      JSON.stringify({ deadFirst, probed: { path: probedDead.path, state: probedDead.state } }));

    const cadSrc = src('cad-binary-resolver.ts'); const fabSrc = src('fabrication-toolchain.ts');
    check('BR-21 cad-binary-resolver keeps no Blender list of its own (it imports blenderCandidates from blender-resolver.ts; no Blender CONFIG entry, no Blender.app path) and fabrication-toolchain resolves Blender only through it',
      /import \{ blenderCandidates \} from '\.\/blender-resolver\.js'/.test(cadSrc) && /if \(tool === 'blender'\) return blenderCandidates\(process\.env\)/.test(cadSrc)
        && !/blender: \{/.test(cadSrc) && !/Blender\.app|appPrefixes: \['Blender'\]|caskNames: \['blender'\]/.test(cadSrc)
        && /import \{ resolveCadBinary \} from '\.\/cad-binary-resolver\.js'/.test(fabSrc) && !installPaths.test(fabSrc));
  } finally {
    restoreSeams();
    if (savedPath === undefined) delete process.env.PATH; else process.env.PATH = savedPath;
    if (savedGodot === undefined) delete process.env.SOLOMON_GODOT_BIN; else process.env.SOLOMON_GODOT_BIN = savedGodot;
    if (savedBlender === undefined) delete process.env.SOLOMON_BLENDER_BIN; else process.env.SOLOMON_BLENDER_BIN = savedBlender;
    rmSync(dir, { recursive: true, force: true });
  }
  assert.equal(passed, TOTAL, `expected ${TOTAL} checks, ran ${passed}`);
  console.log(`\nBINARY_RESOLVER_UNIFICATION PASS ${passed}/${TOTAL}`);
}

main().then(() => process.exit(0)).catch((error) => { console.error(error instanceof Error ? error.stack ?? error.message : error); process.exit(1); });
