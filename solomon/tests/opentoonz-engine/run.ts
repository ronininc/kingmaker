#!/usr/bin/env tsx
// OPENTOONZ GAME-ART ENGINE PROOF.
//
// Hermetic part (no OpenToonz needed): honest detection, the exact tcomposer command, the scene XML
// shapes OpenToonz 1.8's loaders require, the full produce pipeline over an injected renderer (frames →
// pixel art → sheet + JSON + manifest hashes), fail-closed on a lying/empty renderer, heavy-slot
// admission (the render waits while another heavy job holds the slot), intent routing to the create
// lane, the sell/list/publish step staying a PROPOSAL (confirmFirst, executed:false, no network, no
// money), and the CRM lane (the 'game-art' function + a note dispatched verbatim as the governed command).
//
// Live part: when OpenToonz is installed, a real headless tcomposer render must write real frames.
// When it is absent the live check prints an honest SKIP. (SOLOMON_OPENTOONZ_LIVE=0 also skips it,
// said so — a cold Rosetta translation cache can make a first render take many minutes.)

import { mkdtempSync, readFileSync, existsSync, readdirSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { join, dirname } from 'node:path';

process.env.SOLOMON_DATA_DIR = mkdtempSync(join(tmpdir(), 'opentoonz-engine-'));
process.env.SOLOMON_DEVICE_TIER = 'DESKTOP';

interface Result { test: string; pass: boolean; detail: string }
const results: Result[] = [];
function check(test: string, condition: boolean, detail: string): void {
  results.push({ test, pass: condition, detail });
  console.log(`  ${condition ? 'PASS' : 'FAIL'} ${test}: ${detail}`);
}

const CANONICAL = 'make me an animated pixel sprite of a knight walking, 12 frames';
const SALE = 'list the knight sprite on itch.io for $5';

async function main(): Promise<void> {
  console.log('\n============================================================');
  console.log('  SOLOMON OPENTOONZ GAME-ART ENGINE PROOF');
  console.log('============================================================\n');

  const resolver = await import('../../server/src/runtime/opentoonz/opentoonz-resolver.js');
  const scene = await import('../../server/src/runtime/opentoonz/opentoonz-scene.js');
  const rig = await import('../../server/src/runtime/opentoonz/sprite-rig.js');
  const engine = await import('../../server/src/runtime/opentoonz/opentoonz-engine.js');
  const png = await import('../../server/src/runtime/opentoonz/png-rgba.js');
  const intent = await import('../../server/src/runtime/opentoonz/sprite-intent.js');
  const slot = await import('../../server/src/runtime/heavy-slot-manager.js');
  const admission = await import('../../server/src/runtime/heavy-job-admission.js');
  const { resolveOpenToonz, sniffBinaryArch, stuffFromSystemVar } = resolver;

  // ── OT-01 detection (filesystem only, honest states) ────────────────────────────────────────────
  const X86 = Buffer.from([0xcf, 0xfa, 0xed, 0xfe, 0x07, 0x00, 0x00, 0x01]);
  const ARM = Buffer.from([0xcf, 0xfa, 0xed, 0xfe, 0x0c, 0x00, 0x00, 0x01]);
  const fakeHost = (files: Record<string, string | Buffer>, dirs: string[], opts: { arch?: string; platform?: NodeJS.Platform } = {}) => ({
    platform: opts.platform ?? 'darwin', arch: opts.arch ?? 'arm64', home: '/Users/op',
    exists: (p: string) => p in files || dirs.includes(p),
    isDir: (p: string) => dirs.includes(p),
    readText: (p: string) => (typeof files[p] === 'string' ? files[p] as string : null),
    readHead: (p: string) => (Buffer.isBuffer(files[p]) ? files[p] as Buffer : null),
  });
  const APP = '/Users/op/Library/Caches/Solomon/upstream-tools/opentoonz/OpenToonz.app';
  const STUFF = '/Volumes/Art/OpenToonz_stuff';
  const installedFiles = {
    [`${APP}/Contents/MacOS/tcomposer`]: X86,
    [`${APP}/Contents/Info.plist`]: '<key>CFBundleShortVersionString</key>\n\t<string>1.8.0</string>',
    [`${APP}/Contents/Resources/SystemVar.ini`]: `[General]\nTOONZROOT="${STUFF}"\n`,
    [resolver.ROSETTA_RUNTIME_PATH]: 'x',
  };
  const installedDirs = [STUFF, `${STUFF}/config`, `${STUFF}/profiles`];

  const none = resolveOpenToonz({ PATH: '' }, fakeHost({}, []));
  check('OT-01a absent → NOT_INSTALLED with remediation, never a download', none.state === 'NOT_INSTALLED' && !none.ok && /never downloads/i.test(none.remediation) && none.tcomposer === null, none.reason);
  const ok = resolveOpenToonz({ PATH: '' }, fakeHost(installedFiles, installedDirs));
  check('OT-01b installed x86_64 on Apple Silicon → AVAILABLE via Rosetta, stuff from SystemVar.ini, cost stated',
    ok.state === 'AVAILABLE' && ok.ok && ok.version === '1.8.0' && ok.binaryArch === 'x86_64' && ok.needsRosetta && ok.stuffDir === STUFF && /559 s/.test(ok.firstRunNote ?? ''),
    `${ok.state} ${ok.binaryArch} stuff=${ok.stuffDir}`);
  const noRosettaFiles = { ...installedFiles } as Record<string, string | Buffer>; delete noRosettaFiles[resolver.ROSETTA_RUNTIME_PATH];
  const rosettaMissing = resolveOpenToonz({ PATH: '' }, fakeHost(noRosettaFiles, installedDirs));
  check('OT-01c x86_64 build without Rosetta → ROSETTA_REQUIRED (operator installs it, Solomon does not)', rosettaMissing.state === 'ROSETTA_REQUIRED' && !rosettaMissing.ok, rosettaMissing.reason);
  const noStuff = resolveOpenToonz({ PATH: '' }, fakeHost(installedFiles, []));
  check('OT-01d tcomposer without its stuff folder → STUFF_MISSING', noStuff.state === 'STUFF_MISSING' && !noStuff.ok, noStuff.reason);
  const badOverride = resolveOpenToonz({ PATH: '', SOLOMON_OPENTOONZ_APP: '/nope/OpenToonz.app' }, fakeHost(installedFiles, installedDirs));
  check('OT-01e a broken SOLOMON_OPENTOONZ_APP is reported, never silently swapped for another install', badOverride.state === 'NOT_INSTALLED' && /SOLOMON_OPENTOONZ_APP/.test(badOverride.reason), badOverride.reason);
  const native = resolveOpenToonz({ PATH: '' }, fakeHost({ ...installedFiles, [`${APP}/Contents/MacOS/tcomposer`]: ARM }, installedDirs));
  check('OT-01f header sniff: arm64 build needs no Rosetta; SystemVar parse', native.ok && !native.needsRosetta && sniffBinaryArch(X86) === 'x86_64' && stuffFromSystemVar('TOONZROOT="/a/b"') === '/a/b', `arch=${native.binaryArch}`);

  // ── OT-02 exact tcomposer command ───────────────────────────────────────────────────────────────
  const cmd = engine.buildTcomposerCommand({ install: ok, scenePath: '/w/otproject/scenes/k.tnz', outputPath: '/w/render/k.png', frames: 12, cwd: '/w' });
  check('OT-02a command is argv (no shell): scene, -o png, 1-based range, 1 thread, explicit TOONZROOT',
    cmd.bin === `${APP}/Contents/MacOS/tcomposer`
      && JSON.stringify(cmd.args) === JSON.stringify(['/w/otproject/scenes/k.tnz', '-o', '/w/render/k.png', '-range', '1', '12', '-nthreads', '1', '-TOONZROOT', STUFF]),
    cmd.args.join(' '));
  let threw = 0;
  for (const bad of [() => engine.buildTcomposerCommand({ install: none, scenePath: 'a', outputPath: 'b.png', frames: 1, cwd: '/' }),
    () => engine.buildTcomposerCommand({ install: ok, scenePath: 'a', outputPath: 'b.tif', frames: 1, cwd: '/' }),
    () => engine.buildTcomposerCommand({ install: ok, scenePath: 'a', outputPath: 'b.png', frames: 0, cwd: '/' })]) { try { bad(); } catch { threw += 1; } }
  const warm = engine.buildTcomposerWarmCommand(ok, '/w');
  check('OT-02b refuses not-ready / non-PNG / empty range; the Rosetta warm-up is `-version` only', threw === 3 && JSON.stringify(warm.args) === '["-version"]', `refused=${threw}`);

  // ── OT-03 spec parsing + scene XML shapes OpenToonz requires ────────────────────────────────────
  const spec = rig.parseSpriteRequest(CANONICAL);
  const orc = rig.parseSpriteRequest('animate a sprite of an orc running, 8 frames at 10 fps');
  check('OT-03a parse: knight / walk / 12 frames; "an orc running, 8 frames at 10 fps" → goblin rig, run, 8, 10',
    spec.archetype === 'knight' && spec.subject === 'knight' && spec.action === 'walk' && spec.frames === 12 && !spec.archetypeFallback
      && orc.archetype === 'goblin' && orc.subject === 'orc' && orc.action === 'run' && orc.frames === 8 && orc.fps === 10,
    `${JSON.stringify({ a: spec.archetype, s: spec.subject, f: spec.frames })} ${JSON.stringify({ a: orc.archetype, s: orc.subject, act: orc.action, f: orc.frames, fps: orc.fps })}`);
  const parts = rig.buildSpriteRig(spec.archetype);
  const cols = engine.rigToSceneColumns(parts, spec);
  const tnz = scene.buildOpenToonzScene({ frameCount: 12, fps: 12, cameraRes: [256, 256], cameraDpi: 64, resQuality: scene.RESAMPLE_CLOSEST_PIXEL, columns: cols });
  const columnFxDefs = (tnz.match(/<Toonz_columnFx id='\d+'>/g) ?? []).length;
  const columnFxRefs = (tnz.match(/<Toonz_columnFx id='\d+'\/>/g) ?? []).length;
  check('OT-03b scene: tnz 71.1 root, a level+column per rig part, every column fx in <terminal>, output wired to xsheet',
    tnz.startsWith('<tnz framecount="12" version="71.1">') && parts.length === 9 && columnFxDefs === 9 && columnFxRefs === 9
      && /<Toonz_outputFx id='\d+'>\s*<ports>\s*<source>\s*<Toonz_xsheetFx id='\d+'\/>/.test(tnz),
    `parts=${parts.length} fxDefs=${columnFxDefs} fxRefs=${columnFxRefs}`);
  check('OT-03c <parent> is an open/close pair (a self-closing one eats </pegbar> in the 1.8 loader); rig hierarchy kept',
    !/<parent [^>]*\/>/.test(tnz) && /<pegbar id="Col7">\s*<parent id="Col6"/.test(tnz) && /<pegbar id="Col4">\s*<parent id="Table"/.test(tnz) && /<E>\s*<prev>/.test(tnz),
    'shinF(Col7)→thighF(Col6), torso(Col4)→Table, ease keys carry <prev>');
  check('OT-03d project file is <dir>/<dir>_otprj.xml and scenes.xml points one folder up',
    scene.OPENTOONZ_PROJECT_FILENAME === 'otproject_otprj.xml' && /<parentProject type="projectFolder">\s*"\.\."/.test(scene.buildScenesXml()),
    scene.OPENTOONZ_PROJECT_FILENAME);

  // ── OT-04 hermetic production over an injected renderer ─────────────────────────────────────────
  const outRoot = mkdtempSync(join(tmpdir(), 'opentoonz-out-'));
  const palette = rig.spritePalette('knight');
  const WARM_OK = { code: 0, stdout: 'OpenToonz  v1.8.0', stderr: '', timedOut: false, ms: 1 };
  const isWarm = (c: { args: string[] }) => c.args[0] === '-version';
  const fakeRenderer = (mode: 'good' | 'lie' | 'empty') => async (c: { args: string[] }) => {
    if (isWarm(c)) return WARM_OK;
    const out = c.args[c.args.indexOf('-o') + 1];
    const n = Number(c.args[c.args.indexOf('-range') + 2]);
    if (mode === 'good' || mode === 'empty') {
      mkdirSync(dirname(out), { recursive: true });
      for (let i = 1; i <= n; i += 1) {
        const img = png.createRgbaImage(256, 256);
        if (mode === 'good') for (let y = 96 + i * 4; y < 192; y += 1) for (let x = 112; x < 144; x += 1) img.data.set([...palette[1], 255], (y * 256 + x) * 4);
        writeFileSync(out.replace(/\.png$/, `.${String(i).padStart(4, '0')}.png`), png.encodePngRgba(img));
      }
    }
    return { code: 0, stdout: 'Compositing completed', stderr: '', timedOut: false, ms: 5 };
  };
  const hermetic = { resolve: () => ok, outRoot, magick: null, ffmpeg: null, admit: (async (_req: unknown, job: (ctx: { preemptSignal: null }) => Promise<unknown>) => ({ ok: true, value: await job({ preemptSignal: null }) })) as never };
  const produced = await engine.produceSpriteAnimation(spec, { ...hermetic, runTcomposer: fakeRenderer('good') as never });
  const sheet = produced.sheetPath ? png.decodePngRgba(readFileSync(produced.sheetPath)) : null;
  const json = produced.jsonPath ? JSON.parse(readFileSync(produced.jsonPath, 'utf8')) : null;
  check('OT-04a PRODUCED: 12 pixel frames (64px), 4×3 sheet 256×192, JSON frames + walk animation, no GIF encoder said honestly',
    produced.status === 'PRODUCED' && produced.executed && produced.framePaths.length === 12 && sheet?.width === 256 && sheet?.height === 192
      && Object.keys(json?.frames ?? {}).length === 12 && json?.animations?.walk?.length === 12 && produced.gifPath === null && /No GIF encoder/.test(produced.spoken),
    produced.spoken.slice(0, 160));
  const manifest = produced.manifestPath ? JSON.parse(readFileSync(produced.manifestPath, 'utf8')) : null;
  const sheetEntry = manifest?.artifacts?.find((a: { role: string }) => a.role === 'sheet');
  const reHash = produced.sheetPath ? createHash('sha256').update(readFileSync(produced.sheetPath)).digest('hex') : '';
  check('OT-04b manifest hashes are re-derivable from bytes on disk; sale flags all false; truth boundary says not generative',
    !!sheetEntry && sheetEntry.sha256 === reHash && manifest.sale.listed === false && manifest.sale.priced === false && /Not a generative model/.test(manifest.truthBoundary),
    `sheet sha=${reHash.slice(0, 12)}`);
  const lied = await engine.produceSpriteAnimation(spec, { ...hermetic, runTcomposer: fakeRenderer('lie') as never });
  check('OT-04c a renderer that exits 0 but writes nothing → FAILED, no artifacts, no placeholder', lied.status === 'FAILED' && !lied.executed && lied.artifacts.length === 0 && /0\/12 frames/.test(lied.reason ?? ''), lied.reason ?? '');
  const empty = await engine.produceSpriteAnimation(spec, { ...hermetic, runTcomposer: fakeRenderer('empty') as never });
  check('OT-04d fully transparent frames → FAILED "rendered empty"', empty.status === 'FAILED' && /rendered empty/.test(empty.reason ?? ''), empty.reason ?? '');
  const before = readdirSync(outRoot).length;
  const absent = await engine.produceSpriteAnimation(spec, { ...hermetic, resolve: () => none, runTcomposer: fakeRenderer('good') as never });
  check('OT-04e not installed → NOT_INSTALLED, nothing written', absent.status === 'NOT_INSTALLED' && !absent.executed && readdirSync(outRoot).length === before, absent.spoken.slice(0, 120));

  // ── OT-05 heavy-slot admission ──────────────────────────────────────────────────────────────────
  let admitReq: Record<string, unknown> | null = null;
  let renderCalls = 0;
  const refused = await engine.produceSpriteAnimation(spec, {
    ...hermetic, runTcomposer: (async (c: { args: string[] }) => { if (isWarm(c)) return WARM_OK; renderCalls += 1; return { code: 0, stdout: '', stderr: '', timedOut: false, ms: 0 }; }) as never,
    admit: (async (req: Record<string, unknown>) => { admitReq = req; return { ok: false, refusal: { admitted: false, state: 'DEFERRED', code: 'MEMORY_PRESSURE_DEFERRED', reason: 'memory pressure is active', plan: null, kind: 'render', estimatedMb: 600, retryable: true } }; }) as never,
  });
  check('OT-05a the render asks the unified door for a slot-bound "render" job (preemptible, 600 MB); a refusal → DEFERRED and tcomposer never runs',
    (admitReq as Record<string, unknown> | null)?.kind === 'render' && (admitReq as Record<string, unknown> | null)?.preemptible === true && (admitReq as Record<string, unknown> | null)?.estimatedMb === 600
      && admission.SLOT_BOUND_KINDS.has('render') && refused.status === 'DEFERRED' && renderCalls === 0,
    `${JSON.stringify(admitReq)} → ${refused.status}`);

  admission.__setHeavyJobAdmissionDepsForTests({
    pressureDeferred: () => false, readAvailableMb: () => 6000, budget: () => admission.EIGHT_GB_M3_PROFILE,
    residentModels: () => ({ pinnedMb: 0, evictableMb: 0 }),
  });
  const otherHeavy = await slot.acquireHeavySlot('diffusion-preview', { owner: 'another-heavy-job', rssCeilingMb: 0 });
  let renderStartedAt = 0;
  const realDoor = engine.produceSpriteAnimation(spec, {
    resolve: () => ok, outRoot, magick: null, ffmpeg: null,
    runTcomposer: (async (c: { args: string[] }) => { if (!isWarm(c)) renderStartedAt = Date.now(); return fakeRenderer('good')(c); }) as never,
  });
  await new Promise((r) => setTimeout(r, 400));
  const startedWhileHeld = renderStartedAt !== 0;
  const heldState = slot.heavySlotState();
  const releasedAt = Date.now();
  otherHeavy();
  const afterRelease = await realDoor;
  check('OT-05b through the REAL door: while another heavy job holds the slot the render waits; it runs only after release',
    !startedWhileHeld && heldState.occupant === 'diffusion-preview' && heldState.queueLength >= 1 && afterRelease.status === 'PRODUCED' && renderStartedAt >= releasedAt,
    `startedWhileHeld=${startedWhileHeld} queue=${heldState.queueLength} → ${afterRelease.status}`);
  admission.__setHeavyJobAdmissionDepsForTests(null);
  admission.__resetHeavyJobAdmission();
  slot.__resetHeavySlotManager();

  // ── OT-06 intent + routing ──────────────────────────────────────────────────────────────────────
  const { inferWorkflowRoute } = await import('../../server/src/runtime/governed-voice-workflow.js');
  check('OT-06a the canonical request is a sprite production and routes to the create lane',
    intent.isSpriteAnimationRequest(CANONICAL) && inferWorkflowRoute(CANONICAL, 'UNKNOWN') === 'create', inferWorkflowRoute(CANONICAL, 'UNKNOWN'));
  check('OT-06b a sale step routes to the same lane as a sale (not a production); software surfaces and generic asset uploads stand down',
    intent.isAssetSaleRequest(SALE) && !intent.isSpriteAnimationRequest(SALE) && inferWorkflowRoute(SALE, 'UNKNOWN') === 'create'
      && !intent.isGameArtLaneRequest('build a sprite editor app') && !intent.isGameArtLaneRequest('upload the site assets to R2') && !intent.isGameArtLaneRequest('list my contacts'),
    'sale→create(proposal); editor app / site assets / contacts → not game art');

  // ── OT-07 sell / list / publish / price stays a PROPOSAL ────────────────────────────────────────
  const proposal = engine.proposeAssetSale({ transcript: SALE, asset: engine.findLatestSpriteAsset(outRoot) });
  const settled = engine.settleAssetSaleProposal(proposal);
  check('OT-07a proposal: PROPOSED, executed:false, needs go-ahead, no network, no money; itch.io at $5 on the produced sheet',
    proposal.status === 'PROPOSED' && proposal.executed === false && proposal.requiresOperatorGoAhead && proposal.outboundNetwork === false && proposal.moneyMovement === false
      && proposal.channel === 'itch.io' && proposal.priceUsd === 5 && proposal.actions.includes('list') && !!proposal.asset?.sheetPath && settled.executed === false && /nothing was listed/i.test(settled.spoken),
    proposal.spoken.slice(0, 140));
  const { planRoute } = await import('../../server/src/runtime/route-dispatch.js');
  const ctx = (transcript: string) => ({ tenantId: 'ronin', userId: 'op', conversationId: 'ot-engine', transcript });
  const salePlan = await planRoute('create', ctx(SALE));
  const saleExec = salePlan.kind === 'READY' ? await salePlan.execute() : null;
  check('OT-07b through planRoute: the sale plan is confirmFirst (never runs on the proposing turn) and even its execute moves nothing',
    salePlan.kind === 'READY' && salePlan.confirmFirst === true && saleExec?.executed === false && (saleExec?.output as { outboundNetwork?: boolean } | null)?.outboundNetwork === false,
    saleExec?.spoken.slice(0, 120) ?? salePlan.kind);
  const savedApp = process.env.SOLOMON_OPENTOONZ_APP;
  process.env.SOLOMON_OPENTOONZ_APP = join(outRoot, 'missing', 'OpenToonz.app');
  const absentPlan = await planRoute('create', ctx(CANONICAL));
  if (savedApp === undefined) delete process.env.SOLOMON_OPENTOONZ_APP; else process.env.SOLOMON_OPENTOONZ_APP = savedApp;
  check('OT-07c not installed → an honest engine-report answer up front (nothing pretends to start)',
    absentPlan.kind === 'ANSWER' && /SOLOMON_OPENTOONZ_APP/.test(absentPlan.spoken), absentPlan.kind === 'ANSWER' ? absentPlan.spoken.slice(0, 120) : absentPlan.kind);

  // ── OT-08 CRM lane + registries ─────────────────────────────────────────────────────────────────
  const assist = await import('../../server/src/runtime/crm-engine-assist.js');
  const local = await import('../../server/src/runtime/crm-connector-local.js');
  const dispatch = await import('../../server/src/runtime/crm-lead-dispatch.js');
  const owner = local.roninOwnerBinding();
  const ownerAssist = assist.resolveAssist(owner, 'game-art');
  const client = { ...owner, crmId: 'client', ownedByOperator: false, billing: 'custom-one-off' as const, entitlement: { stacks: ['lead-finder' as const], brain: 'solomon' as const } };
  check('OT-08a CRM function "game-art" → OpenToonz for the operator\'s CRM; default-deny for a client without the stack',
    ownerAssist.enabled && JSON.stringify(ownerAssist.engines) === '["opentoonz"]' && !assist.resolveAssist(client, 'game-art').enabled, ownerAssist.reason);
  let seenTranscript = '';
  const turn = await dispatch.dispatchLeadWorkOrder(
    { lead: { id: 'lead-1', crmId: 'ronin-local', name: 'Pixel Forge Games' }, note: { id: 'n-1', leadId: 'lead-1', text: CANONICAL, createdAt: new Date(0).toISOString() }, tenantId: 'primary' },
    { runTurn: (async (input: { transcript: string }) => { seenTranscript = input.transcript; return { ok: true } as never; }) as never },
  );
  check('OT-08b a CRM agent\'s note-report reaches the governed turn VERBATIM (the same lane), and that command routes to create',
    seenTranscript === CANONICAL && turn.order.command === CANONICAL && inferWorkflowRoute(seenTranscript, 'UNKNOWN') === 'create', seenTranscript);
  const registry = await import('../../server/src/runtime/adapter-capability-registry.js');
  const cap = registry.getAdapterCapability(engine.OPENTOONZ_ADAPTER_ID);
  const sale = registry.getAdapterCapability('commerce.game_art_listing');
  const install = await import('../../server/src/runtime/engine-installation.js');
  check('OT-08c adapter registry: governed + audited render and a confirmation-gated listing; engine catalog lists animation.opentoonz',
    cap?.capabilityClass === 'GOVERNED_CONFIRMATION_REQUIRED' && cap.auditRequired && cap.solomonMustOwn.includes('heavy-slot admission')
      && sale?.userConfirmationRequired === true && sale.solomonMustOwn.includes('money boundary')
      && install.getSolomonEngineCatalog().engines.some((e: { id: string }) => e.id === 'animation.opentoonz'),
    `${cap?.id} / ${sale?.id}`);

  // ── OT-LIVE a real headless tcomposer render ────────────────────────────────────────────────────
  const live = resolveOpenToonz();
  if (!live.ok) {
    console.log(`  SKIP OT-LIVE real tcomposer render: OpenToonz is not usable on this host (${live.state}: ${live.reason})`);
  } else if (process.env.SOLOMON_OPENTOONZ_LIVE === '0') {
    console.log('  SKIP OT-LIVE real tcomposer render: disabled by SOLOMON_OPENTOONZ_LIVE=0');
  } else {
    const liveOut = mkdtempSync(join(tmpdir(), 'opentoonz-live-'));
    const liveSpec = { ...spec, frames: 4, slug: 'knight_walk_live' };
    const r = await engine.produceSpriteAnimation(liveSpec, { outRoot: liveOut });
    const framesOk = r.framePaths.length === 4 && r.framePaths.every((p: string) => existsSync(p) && png.decodePngRgba(readFileSync(p)).width === 64);
    const rawFrames = r.jobDir ? readdirSync(join(r.jobDir, 'render')).filter((f: string) => /\.\d{4}\.png$/.test(f)).length : 0;
    check('OT-LIVE real headless tcomposer render writes real frames → pixel frames + sheet + JSON',
      r.status === 'PRODUCED' && framesOk && rawFrames === 4 && !!r.sheetPath && existsSync(r.sheetPath) && !!r.jsonPath,
      `${r.status} warm=${r.timings.warmMs ?? '-'}ms render=${r.timings.renderMs}ms raw=${rawFrames} gif=${r.gifPath ? 'yes' : 'no'} mp4=${r.mp4Path ? 'yes' : 'no'}${r.reason ? ` reason=${r.reason}` : ''}`);
  }

  const failed = results.filter((r) => !r.pass).length;
  console.log('\n============================================================');
  console.log(`  OPENTOONZ ENGINE: ${results.length - failed}/${results.length} PASSED | ${failed} FAILED`);
  console.log('============================================================');
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
