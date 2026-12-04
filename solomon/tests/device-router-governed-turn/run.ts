#!/usr/bin/env tsx
/**
 * DEVICE ROUTER IN THE GOVERNED TURN — route-dispatch.planRoute consults the device-tier capability router at
 * the capability-routing step, so a capability this device cannot run is refused (BLOCKED) or run as its lighter
 * variant (DEGRADE), and either is SAID before anything executes. Solomon only uses the compute of the device it
 * is installed on (doctrine 2026-09-25); before this, the router was reachable only from /api/distribution.
 *
 *   DR-01  this device's tier: the install's declared SOLOMON_DEVICE_TIER, else the SAME classifyDeviceTier the
 *          first-launch plan uses over the host's NOMINAL memory; a garbage declaration is ignored
 *   DR-02  the declared requirements keep the 8 GB target (DESKTOP) running every heavy lane LOCAL (no change)
 *   DR-03  PHONE + a mesh render → planRoute ANSWERs with an honest refusal; no READY plan, nothing to execute;
 *          the refusal is audited on the tenant's chain
 *   DR-04  PHONE + text-to-video and PHONE + a world fly-through → refused the same way, naming the capability
 *   DR-05  PHONE + a photoreal image → DEGRADE: the plan is the vector-poster lane, the substitution is spoken
 *          BEFORE execution, and executing it produces the poster (never the diffusion image) with the device
 *          decision recorded on the output
 *   DR-06  DESKTOP + the same photoreal request → the diffusion lane, with no device note (LOCAL)
 *   DR-07  a lane with no device-tier requirement (a poster) is untouched even on PHONE
 *   DR-08  a caller cannot pre-set ctx.deviceRoute to steer a lane: planRoute overwrites it
 *   DR-09  OS-reported memory undercounts: on Linux/Windows/macOS a nominal 8 GB box (7.6–7.9 GiB reported), one
 *          whose integrated GPU reserves up to 2 GB (5.5–6.0 GiB reported) and a 7 GB CI runner are DESKTOP with
 *          every lane LOCAL; a 4 GB-class host (< 5.5 GiB) is PHONE; on Android a 6 GB phone (5.5–6.0) is PHONE
 *   DR-10  PHONE DEGRADE never tells the operator how to turn on the diffusion engine the router would refuse,
 *          and neither does a plain poster executed on a PHONE
 *
 * Hermetic: temp data dir; outbound fetch is stubbed to fail, so the poster's CC0 grounding fails open offline.
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { planWithOperatorDirection } from '../_support/operator-creative-direction.js';

const root = mkdtempSync(join(tmpdir(), 'device-router-turn-'));
mkdirSync(join(root, 'data', 'sqlite'), { recursive: true });
process.env.SOLOMON_RUNTIME_ROOT = root;
process.env.SOLOMON_DATA_DIR = join(root, 'data');
process.env.SOLOMON_ENV_PATH = join(root, '.env');
process.env.SOLOMON_SECURE_ROOT = join(root, 'secure');
process.env.NODE_ENV = 'test';
delete process.env.SOLOMON_DEVICE_TIER;

const TOTAL = 10;
let passed = 0;
function check(label: string, cond: boolean, detail = ''): void {
  assert.ok(cond, `FAIL ${label}${detail ? ` :: ${detail}` : ''}`);
  console.log(`PASS ${label}`);
  passed += 1;
}

const GIB = 1024 ** 3;
const TENANT = 'tenant-device';

async function main(): Promise<void> {
  console.log('\n=== DEVICE ROUTER IN THE GOVERNED TURN ===');
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async () => { throw new Error('offline (device-router-governed-turn is hermetic)'); }) as typeof fetch;
  const { initDb, exportReplayProof } = await import('../../server/src/storage/db.js');
  const { createTenant } = await import('../../server/src/storage/tenants.js');
  await initDb();
  createTenant(TENANT, TENANT, 'standard');
  const router = await import('../../server/src/runtime/device-tier-capability-router.js');
  const { classifyDeviceTier } = await import('../../server/src/runtime/first-launch-installer.js');
  const { planRoute } = await import('../../server/src/runtime/route-dispatch.js');
  const { totalmem } = await import('node:os');
  let convo = 0;
  const ctx = (transcript: string, extra: Record<string, unknown> = {}) => ({ tenantId: TENANT, userId: 'operator-amy', conversationId: `dr-${++convo}`, transcript, ...extra });
  const withTier = async <T>(tier: string | undefined, fn: () => Promise<T>): Promise<T> => {
    if (tier === undefined) delete process.env.SOLOMON_DEVICE_TIER; else process.env.SOLOMON_DEVICE_TIER = tier;
    try { return await fn(); } finally { delete process.env.SOLOMON_DEVICE_TIER; }
  };

  try {
    // DR-01
    const host = router.resolveCurrentDeviceTier({});
    check('DR-01 tier = declared SOLOMON_DEVICE_TIER, else the first-launch classifier over the host\'s nominal memory (8 GiB → DESKTOP, 4 → PHONE, 64 → SERVER); a garbage declaration is ignored',
      router.resolveCurrentDeviceTier({ SOLOMON_DEVICE_TIER: 'phone' }).tier === 'PHONE' && router.resolveCurrentDeviceTier({ SOLOMON_DEVICE_TIER: 'phone' }).source === 'ENV'
        && host.source === 'HOST_MEMORY' && host.tier === classifyDeviceTier(router.nominalHostMemoryBytes(totalmem()))
        && router.resolveCurrentDeviceTier({ SOLOMON_DEVICE_TIER: 'mainframe' }, 4 * GIB).tier === 'PHONE'
        && router.resolveCurrentDeviceTier({}, 8 * GIB).tier === 'DESKTOP' && router.resolveCurrentDeviceTier({}, 64 * GIB).tier === 'SERVER',
      JSON.stringify(host));

    // DR-02
    const keys = Object.keys(router.GOVERNED_CAPABILITY_REQUIREMENTS) as Array<keyof typeof router.GOVERNED_CAPABILITY_REQUIREMENTS>;
    const onDesktop = keys.map((k) => router.decideGovernedDeviceRoute(k, { tier: 'DESKTOP', source: 'ENV' }));
    const onPhone = keys.map((k) => router.decideGovernedDeviceRoute(k, { tier: 'PHONE', source: 'ENV' }));
    check('DR-02 on the 8 GB DESKTOP target every declared heavy lane is LOCAL (nothing that runs today is refused); on a PHONE each is BLOCKED or DEGRADEd',
      onDesktop.every((d) => d.decision.locus === 'LOCAL' && d.spoken === '') && onPhone.every((d) => d.decision.locus !== 'LOCAL'),
      JSON.stringify(onPhone.map((d) => [d.key, d.decision.locus])));

    // DR-03 — PHONE + mesh render
    const auditBefore = exportReplayProof(TENANT).events.length;
    const blocked = await withTier('PHONE', () => planRoute('render', ctx('render the scene photorealistically')));
    const auditAfter = exportReplayProof(TENANT).events;
    const blockAudit = auditAfter.slice(auditBefore).find((e: { mutationType: string }) => e.mutationType === 'device_route.blocked');
    check('DR-03 PHONE + a mesh render → planRoute ANSWERs with an honest refusal (no READY plan, nothing to execute), audited device_route.blocked',
      blocked.kind === 'ANSWER' && !('execute' in blocked) && /will not run it here/.test(blocked.spoken) && /Blender→Godot mesh render/.test(blocked.spoken)
        && /nothing was started/.test(blocked.spoken) && !/peer|offload/i.test(blocked.spoken) && Boolean(blockAudit),
      JSON.stringify(blocked).slice(0, 300));

    // DR-04 — PHONE + text-to-video / world fly-through
    const video = await withTier('PHONE', () => planRoute('render', ctx('make a movie of a dragon flying over the sea')));
    const fly = await withTier('PHONE', () => planRoute('world', ctx('fly me through downtown Phoenix')));
    const videoServer = await withTier('SERVER', () => planRoute('render', ctx('make a movie of a dragon flying over the sea')));
    check('DR-04 PHONE refuses text-to-video and a world fly-through the same way (each named); on SERVER the video lane is planned as before',
      video.kind === 'ANSWER' && /text-to-video/.test(video.spoken) && fly.kind === 'ANSWER' && /fly-through/.test(fly.spoken)
        && videoServer.kind === 'READY' && /generate a video/i.test(videoServer.spoken),
      JSON.stringify([video.kind, fly.kind, videoServer.kind]));

    // DR-05 — PHONE + photoreal image → DEGRADE to the vector poster
    const imgText = 'generate an image of a red fox in the snow';
    const { plan: degraded } = await withTier('PHONE', () => planWithOperatorDirection(planRoute as never, 'create', ctx(imgText, { conversationId: 'dr-degrade' })));
    assert.equal(degraded.kind, 'READY', JSON.stringify(degraded).slice(0, 300));
    const ready = degraded as unknown as { spoken: string; execute: () => Promise<{ executed: boolean; spoken: string; output?: Record<string, any> }> };
    const exec = await withTier('PHONE', () => ready.execute());
    check('DR-05 PHONE + a photoreal image → DEGRADE: the vector-poster lane is planned, the substitution is spoken BEFORE execution, and executing makes the poster (not diffusion) with the device decision on the output',
      /vector poster design/.test(ready.spoken) && /I will design a/i.test(ready.spoken) && !/generate an image/i.test(ready.spoken)
        && exec.executed === true && exec.output?.kind === 'poster_svg' && exec.output?.deviceRoute?.locus === 'DEGRADE'
        && exec.output?.deviceRoute?.capabilityId === 'media.image-generation' && /vector poster design/.test(exec.spoken)
        && readFileSync(String(exec.output?.svgPath), 'utf8').includes('<svg'),
      `${ready.spoken.slice(0, 200)} / ${exec.spoken.slice(0, 200)} / ${exec.output?.kind}`);

    // DR-06 — DESKTOP + the same request → diffusion lane, no device note
    const { plan: local } = await withTier('DESKTOP', () => planWithOperatorDirection(planRoute as never, 'create', ctx(imgText, { conversationId: 'dr-local' })));
    const localSpoken = (local as unknown as { spoken?: string }).spoken ?? '';
    check('DR-06 DESKTOP + the same photoreal request → the diffusion image lane as before, with no device note (LOCAL)',
      local.kind === 'READY' && /generate an image/i.test(localSpoken) && !/This device is/.test(localSpoken), localSpoken);

    // DR-07 — ungated lane untouched on PHONE
    const { plan: poster } = await withTier('PHONE', () => planWithOperatorDirection(planRoute as never, 'create', ctx('design a poster for the grand opening of Vito\'s Pizza', { conversationId: 'dr-poster' })));
    const posterSpoken = (poster as unknown as { spoken?: string }).spoken ?? '';
    check('DR-07 a lane with no device-tier requirement (a vector poster) is untouched on PHONE: planned normally, no device note',
      poster.kind === 'READY' && /design a/i.test(posterSpoken) && !/This device is/.test(posterSpoken), posterSpoken);

    // DR-08 — a caller cannot steer the lane with a forged deviceRoute
    const forged = router.resolveCapabilityRoute({ capabilityId: 'media.image-generation', weight: 6, degradedWeight: 1 }, 'PHONE');
    const { plan: steered } = await withTier('DESKTOP', () => planWithOperatorDirection(planRoute as never, 'create', ctx(imgText, { conversationId: 'dr-local', deviceRoute: forged })));
    check('DR-08 a caller-supplied ctx.deviceRoute is overwritten by planRoute: on DESKTOP a forged DEGRADE does not divert the lane',
      forged.locus === 'DEGRADE' && steered.kind === 'READY' && /generate an image/i.test((steered as unknown as { spoken: string }).spoken));

    // DR-09 — OS-reported memory undercounts the installed RAM on every non-Mac machine, and an integrated-GPU
    // carve-out (up to 2 GB on an 8 GB laptop) takes a further share. Classified per platform, explicitly.
    const reported = (gib: number, platform: string) => router.resolveCurrentDeviceTier({}, Math.round(gib * GIB), platform);
    // 8 GB class: plain undercount (7.6–7.9), a 7 GB CI runner, and 8 GB with a 0.5–2 GB iGPU carve-out (5.5–7.0).
    const desktopReports = [7.9, 7.75, 7.67, 7.6, 7.0, 6.2, 6.05, 6.0, 5.95, 5.8, 5.5, 15.717, 12];
    const desktopPhoneReports = [5.4, 4.3, 3.7, 1.9];
    const androidPhoneReports = [6.0, 5.8, 5.5, 3.7];
    const lanesAt = (gib: number, platform: string) => keys.map((k) => router.decideGovernedDeviceRoute(k, reported(gib, platform)).decision.locus);
    const tiers = (list: number[], platform: string) => list.map((g) => `${platform}:${g}=${reported(g, platform).tier}`);
    check('DR-09 on Linux/Windows/macOS a nominal 8 GB box — 7.6–7.9 GiB reported, or 5.5–6.0 GiB with a 2 GB iGPU carve-out — a 7 GB CI runner and a 16 GB VM (15.7) are DESKTOP with every heavy lane LOCAL; a 4 GB-class host (< 5.5 GiB) is PHONE; on Android a 6 GB phone (5.5–6.0 GiB) stays PHONE; 31.2 GiB (a 32 GB box) is SERVER',
      ['linux', 'win32', 'darwin'].every((platform) => desktopReports.every((g) => reported(g, platform).tier === 'DESKTOP' && reported(g, platform).source === 'HOST_MEMORY' && lanesAt(g, platform).every((l) => l === 'LOCAL'))
        && desktopPhoneReports.every((g) => reported(g, platform).tier === 'PHONE') && reported(31.2, platform).tier === 'SERVER')
        && androidPhoneReports.every((g) => reported(g, 'android').tier === 'PHONE') && reported(7.6, 'android').tier === 'DESKTOP'
        && router.nominalHostMemoryBytes(7.6 * GIB, 'linux') === 8 * GIB && router.nominalHostMemoryBytes(5.9 * GIB, 'win32') === 8 * GIB
        && router.nominalHostMemoryBytes(5.9 * GIB, 'android') === 6 * GIB && router.nominalHostMemoryBytes(4.3 * GIB, 'linux') === 4.3 * GIB,
      JSON.stringify([...tiers([...desktopReports, ...desktopPhoneReports, 31.2], 'win32'), ...tiers(androidPhoneReports, 'android')]));

    // DR-10 — no "turn the diffusion engine on" hint where the router would refuse diffusion anyway.
    const ENABLE_DIFFUSION_HINT = /diffusion engine is off|photoreal image engine has weights staged|photoreal image instead of this vector design/i;
    const { plan: plainPoster } = await withTier('PHONE', () => planWithOperatorDirection(planRoute as never, 'create', ctx('design a poster for the grand opening of Vito\'s Pizza', { conversationId: 'dr-poster-exec' })));
    assert.equal(plainPoster.kind, 'READY', JSON.stringify(plainPoster).slice(0, 300));
    const plainExec = await withTier('PHONE', () => (plainPoster as unknown as { execute: () => Promise<{ executed: boolean; spoken: string; output?: Record<string, any> }> }).execute());
    const { plan: desktopPoster } = await withTier('DESKTOP', () => planWithOperatorDirection(planRoute as never, 'create', ctx('design a poster for the grand opening of Vito\'s Pizza', { conversationId: 'dr-poster-desktop' })));
    const desktopExec = await withTier('DESKTOP', () => (desktopPoster as unknown as { execute: () => Promise<{ executed: boolean; spoken: string }> }).execute());
    check('DR-10 on a PHONE neither the DEGRADEd photoreal request nor a plain poster tells the operator how to turn on the diffusion engine the router would refuse (it says the device cannot); on DESKTOP the enable hint is kept',
      !ENABLE_DIFFUSION_HINT.test(exec.spoken) && plainExec.executed === true && !ENABLE_DIFFUSION_HINT.test(plainExec.spoken)
        && /beyond this device/i.test(plainExec.spoken) && desktopExec.executed === true && ENABLE_DIFFUSION_HINT.test(desktopExec.spoken),
      JSON.stringify({ degraded: exec.spoken.slice(-260), plain: plainExec.spoken.slice(-260), desktop: desktopExec.spoken.slice(-200) }));
  } finally {
    globalThis.fetch = realFetch;
  }

  console.log(`\ndevice-router-governed-turn ${passed}/${TOTAL}`);
  rmSync(root, { recursive: true, force: true });
  if (passed !== TOTAL) process.exit(1);
}

main().catch((error) => { console.error(error); process.exit(1); });
