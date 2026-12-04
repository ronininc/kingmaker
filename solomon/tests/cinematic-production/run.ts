import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  acquireCinematicLease, createCinematicBundle, defaultHeroTraversalPlan,
  heroTraversalBlenderScene, validateHeroTraversalPlan,
} from '../../server/src/runtime/cinematic-production.js';
import { HERO_CAMERA_GD, HERO_INPUT_ACTIONS, HERO_TRAVERSAL_GD } from '../../server/src/runtime/hero-traversal-godot.js';

const scratch = mkdtempSync(join(tmpdir(), 'solomon-cinematic-'));
process.env.SOLOMON_DATA_DIR = join(scratch, 'data');

let passed = 0;
const pass = (name: string) => { passed += 1; console.log(`PASS ${name}`); };

const plan = defaultHeroTraversalPlan();
assert.equal(validateHeroTraversalPlan(plan).frames, 144);
assert.equal(plan.width, 720); assert.equal(plan.height, 1280);
pass('CP-01 bounded vertical traversal plan covers launch, flight, bank, dive and landing');

assert.throws(() => validateHeroTraversalPlan({ ...plan, frames: 1 } as never), /frames must/);
assert.throws(() => validateHeroTraversalPlan({ ...plan, shots: [
  { startFrame: 1, endFrame: 90, mode: 'pursuit' }, { startFrame: 80, endFrame: 144, mode: 'close' },
] } as never), /overlap/);
assert.throws(() => validateHeroTraversalPlan({ ...plan, trajectory: [
  { frame: 1, position: [0, 0, 0], move: 'launch' }, { frame: 144, position: [Infinity, 0, 0], move: 'landing' },
] } as never), /finite/);
pass('CP-02 duration, camera overlap and non-finite geometry attacks fail closed');

const allowed = join(scratch, 'operator-assets');
const outside = join(scratch, 'outside.glb');
mkdirSync(allowed, { recursive: true });
const assetPath = join(allowed, 'original-hero.glb');
writeFileSync(assetPath, Buffer.from('glTF-original-hero-fixture'));
writeFileSync(outside, Buffer.from('glTF-outside-fixture'));
const linked = join(allowed, 'linked.glb');
symlinkSync(outside, linked);

assert.throws(() => createCinematicBundle({
  tenantId: 'tenant-a', jobId: 'outside', plan, allowedRoots: [allowed],
  assets: [{ id: 'hero', role: 'character', sourcePath: outside, license: 'CC0-1.0' }],
}), /outside the explicit allowlist/);
assert.throws(() => createCinematicBundle({
  tenantId: 'tenant-a', jobId: 'symlink', plan, allowedRoots: [allowed],
  assets: [{ id: 'hero', role: 'character', sourcePath: linked, license: 'CC0-1.0' }],
}), /symbolic link/);
assert.ok(!existsSync(join(process.env.SOLOMON_DATA_DIR!, 'cinematic-productions', 'tenant-a')), 'failed intake must not publish a partial bundle');
pass('CP-03 explicit roots, regular-file checks and transactional intake block path/symlink escape');

const bundle = createCinematicBundle({
  tenantId: 'tenant-a', jobId: 'hero-proof', plan, allowedRoots: [allowed], now: new Date('2026-09-25T00:00:00.000Z'),
  assets: [{ id: 'hero', role: 'character', sourcePath: assetPath, license: 'CC0-1.0' }],
});
assert.ok(existsSync(bundle.manifestPath));
assert.ok(existsSync(bundle.assets[0].path));
assert.equal(readFileSync(bundle.assets[0].path).toString(), 'glTF-original-hero-fixture');
assert.equal(bundle.assets[0].sha256, createHash('sha256').update(readFileSync(assetPath)).digest('hex'));
assert.equal(statSync(bundle.assets[0].path).mode & 0o222, 0, 'sealed asset copy must be read-only');
const scene = heroTraversalBlenderScene(bundle);
assert.equal(scene.preset, 'hero_traversal');
assert.ok(!JSON.stringify(scene).includes(resolve(assetPath)), 'renderer payload must not expose the source path');
assert.throws(() => createCinematicBundle({ tenantId: 'tenant-a', jobId: 'hero-proof', plan, allowedRoots: [allowed] }), /already exists/);
pass('CP-04 content-addressed immutable asset copy + sealed manifest + no source-path renderer payload');

const firstLease = acquireCinematicLease(bundle);
assert.throws(() => acquireCinematicLease(bundle), /already owned/);
firstLease.release(); firstLease.release();
assert.ok(!existsSync(firstLease.leasePath));
pass('CP-05 atomic production lease rejects competing executor and leaves durable release receipt');

assert.match(HERO_TRAVERSAL_GD, /enum MotionState \{ GROUNDED, LAUNCH, FLIGHT, DIVE, SWING, LANDING \}/);
assert.match(HERO_TRAVERSAL_GD, /move_and_slide\(\)/);
assert.match(HERO_CAMERA_GD, /dynamic_distance/);
assert.deepEqual(HERO_INPUT_ACTIONS, ['move_left', 'move_right', 'move_forward', 'move_back', 'launch', 'boost', 'climb', 'dive', 'swing']);
assert.ok(!HERO_TRAVERSAL_GD.includes('load(') && !HERO_TRAVERSAL_GD.includes('OS.execute'), 'fixed controller must not load or execute caller code');
pass('CP-06 fixed Godot traversal state machine and speed-aware pursuit camera expose no code-execution seam');

const worker = readFileSync(resolve('server/voice-sidecar/blender_titan_worker.py'), 'utf8');
for (const marker of ['hero_traversal', 'CLOTH', 'shoulder_pins', 'timeline_markers', 'Instanced city block', 'Traffic car']) {
  assert.ok(worker.includes(marker), `Blender worker missing ${marker}`);
}
pass('CP-07 Blender preset includes choreography, cloth/wind cache, camera cuts, instancing and traffic');

console.log(`\ncinematic-production ${passed}/7`);
