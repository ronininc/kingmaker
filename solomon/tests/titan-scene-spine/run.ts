#!/usr/bin/env tsx
/**
 * TITAN SCENE SPINE PROOF
 *
 * Proves the USD-like scene document:
 *   - layered composition is STRONGEST-WINS per attribute (xform components compete independently), with
 *     per-attribute provenance; `active:false` removes a subtree; implicit ancestors are identity;
 *   - world matrices compose parent × local (TRS);
 *   - toGlb emits ONE multi-mesh GLB whose node hierarchy + TRS reproduce the composed stage, parseable by
 *     the existing QA reader; meshRef is a GLB sha256 and an unresolved ref is refused (never invented);
 *   - toBabylonObjects is a plain-data descriptor matching the composed stage;
 *   - the physics preview is deterministic, settles boxes on the ground and on each other, respects static
 *     colliders, states its simplifications, and writes back a strongest layer that composes cleanly;
 *   - VARIANT SETS: the strongest selection (else the set default) picks a variant; variant opinions are weaker
 *     than local layers but stronger than references; unknown selections are refused, unused ones reported;
 *   - REFERENCES: another SceneDoc is grafted by sha256 (defaultPrim / named prim), local and variant opinions
 *     override it, the referencing doc can pick the referenced asset's variant, and unresolved / cyclic /
 *     tampered / ambiguous references are refused (never invented);
 *   - TIME SAMPLES: keyframed xforms interpolate linearly (translation/scale) and by slerp (rotation), hold
 *     outside the range, survive a reference, and reach the GLB pose and the Babylon descriptor;
 *   - ORIENTED-BOX PHYSICS: SAT separates boxes their AABBs would falsely collide, a rotated static collider
 *     supports a body at its true top, an off-centre drop tips over (angular response) and every tilted drop
 *     settles flat on a face — deterministically.
 *   - WAKE: a body that went to sleep is re-solved with its real mass when something strikes it (and the wake
 *     spreads through the sleeping stack under it), so a staggered drop that overloads a sleeping plank past its
 *     support edge topples exactly like a simultaneous one — and a settled pile never re-wakes itself;
 *   - STABLE REST: an overhanging-but-stable body (centre of mass inside its support, overhanging on one or two
 *     sides) and a heavy load off-centre on a light plank come to rest level and sleep, without creeping.
 *   - WAKE ON TOUCH / ISLAND SLEEP (TSS-12): a contact SLOWER than any impact threshold still meets the sleeper's
 *     real mass — a load set down AT REST past a sleeping plank's support edge topples it, a box pushed at 0.04 or
 *     0.02 m/s moves a sleeping box — while a stable load set down on a sleeper re-settles and the island sleeps
 *     once, level, and stays asleep; a sleeper an awake body touches is awake by the end of the next step.
 *   - EXTREME MASS RATIOS (TSS-13): a box 100…10000× heavier resting on a light one (and a 1/100/10000 kg
 *     three-stack) rests within a millimetre of where it was placed, never through the ground, and settles;
 *     100 kg and 1000 kg loads past a 1 kg plank's support edge still topple it, inside it the plank stays level;
 *     a 1000 kg box sliding into a 1 kg box keeps its momentum (the cap is for bearing contacts only).
 */
import assert from 'node:assert/strict';
import {
  TITAN_SCENE_SCHEMA, flattenScene, composeScene, sceneToGlb, toBabylonObjects, registerMesh, registerGlb, registerScene, simulatePhysics, withStrongestLayer,
  hashSceneDoc, validateSceneDoc, trsMatrix, mulMat4, sceneTimeRange, obbOverlap, buildPhysicsWorld, stepPhysics,
  type SceneDoc, type MeshLibrary, type SceneRegistry,
} from '../../server/src/runtime/titan-scene-spine.js';
import { boxMesh, sphereMesh, cylinderMesh, writeGlb, decodeGlb } from '../../server/src/runtime/glb-writer.js';
import { parseGlbBuffer } from '../../server/src/runtime/glb-mesh-stats.js';
import { canonicalJson } from '../../server/src/utils/canonical-json.js';

let passed = 0;
const ok = (id: string, msg: string) => { console.log(`PASS ${id} ${msg}`); passed += 1; };
const near = (a: number, b: number, eps = 1e-6) => Math.abs(a - b) <= eps;
const sub3 = (a: number[], b: number[]) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const len3 = (a: number[]) => Math.hypot(a[0], a[1], a[2]);

const lib: MeshLibrary = new Map();
const boxRef = registerMesh(lib, boxMesh([1, 1, 1]));
const ballRef = registerMesh(lib, sphereMesh(0.5, 16, 10));
const canGlb = writeGlb({ meshes: [cylinderMesh(0.3, 1, 16)] });
const canRef = registerGlb(lib, canGlb);

const q90y: [number, number, number, number] = [0, Math.SQRT1_2, 0, Math.SQRT1_2];

const doc: SceneDoc = {
  schemaVersion: TITAN_SCENE_SCHEMA,
  name: 'harbour-set',
  layers: [
    // strongest: the shot's art-direction override
    { id: 'shot-override', opinions: [
      { path: '/World/Crate', xform: { translation: [3, 0.5, 0] }, material: { name: 'red', baseColor: [1, 0, 0, 1] } },
      { path: '/World/Debris', active: false },
    ] },
    // weaker: the base set
    { id: 'base-set', opinions: [
      { path: '/World', xform: { translation: [0, 0, -2] } },
      { path: '/World/Crate', xform: { translation: [1, 0.5, 0], scale: [2, 1, 1] }, meshRef: boxRef, material: { name: 'wood', baseColor: [0.5, 0.3, 0.1, 1] } },
      { path: '/World/Crate/Lid', xform: { translation: [0, 0.6, 0], rotation: q90y }, meshRef: boxRef },
      { path: '/World/Buoy', xform: { translation: [-1, 1, 0] }, meshRef: ballRef },
      { path: '/World/Debris', meshRef: canRef },
      { path: '/World/Debris/Bit', meshRef: canRef },
      { path: '/Props/Can', meshRef: canRef },
    ] },
  ],
};

async function main() {
  // TSS-01 composition
  assert.deepEqual(validateSceneDoc(doc), []);
  const flat = flattenScene(doc);
  const byPath = new Map(flat.map((p) => [p.path, p]));
  assert.deepEqual(flat.map((p) => p.path), ['/Props', '/Props/Can', '/World', '/World/Buoy', '/World/Crate', '/World/Crate/Lid']);
  const crate = byPath.get('/World/Crate')!;
  assert.deepEqual(crate.xform.translation, [3, 0.5, 0], 'strong layer wins translation');
  assert.deepEqual(crate.xform.scale, [2, 1, 1], 'weak layer scale survives (per-component composition)');
  assert.equal(crate.material?.name, 'red');
  assert.equal(crate.meshRef, boxRef);
  assert.deepEqual(crate.provenance, { 'xform.translation': 'shot-override', 'xform.scale': 'base-set', meshRef: 'base-set', material: 'shot-override' });
  assert.ok(!byPath.has('/World/Debris') && !byPath.has('/World/Debris/Bit'), 'active:false removes the subtree');
  assert.equal(byPath.get('/Props')!.meshRef, null, 'implicit ancestor is an identity transform');
  // world = parent × local
  const lid = byPath.get('/World/Crate/Lid')!;
  const expected = mulMat4(mulMat4(trsMatrix({ translation: [0, 0, -2], rotation: [0, 0, 0, 1], scale: [1, 1, 1] }), trsMatrix(crate.xform)), trsMatrix(lid.xform));
  lid.world.forEach((v, i) => assert.ok(near(v, expected[i]), `world[${i}]`));
  assert.ok(near(lid.world[3], 3) && near(lid.world[7], 1.1) && near(lid.world[11], -2), 'lid sits on the crate in world space');
  // swapping layer order flips the winner
  const swapped = flattenScene({ ...doc, layers: [...doc.layers].reverse() });
  assert.deepEqual(swapped.find((p) => p.path === '/World/Crate')!.xform.translation, [1, 0.5, 0]);
  ok('TSS-01', 'strongest-wins per attribute with provenance; active:false prunes subtree; world = parent × local');

  // TSS-02 toGlb
  const out = sceneToGlb(doc, lib);
  const stats = parseGlbBuffer(out.glb);
  assert.ok(stats.ok);
  const dec = decodeGlb(out.glb);
  assert.equal(out.nodeCount, 6);
  assert.equal(dec.gltf.nodes.length, 6);
  const rootNames = dec.gltf.scenes[0].nodes.map((i: number) => dec.gltf.nodes[i].name);
  assert.deepEqual(rootNames, ['/Props', '/World']);
  const nCrate = dec.gltf.nodes.find((n: any) => n.name === '/World/Crate');
  assert.deepEqual(nCrate.translation, [3, 0.5, 0]);
  assert.deepEqual(nCrate.scale, [2, 1, 1]);
  assert.equal(dec.gltf.nodes[nCrate.children[0]].name, '/World/Crate/Lid');
  // crate(red box) and lid(default-material box) are distinct mesh entries; buoy + can → 4 meshes
  assert.equal(out.meshCount, 4);
  if (stats.ok) assert.equal(stats.asset.materials, 2, 'red + one shared default (lid, buoy, can deduped)');
  assert.equal(sceneToGlb(doc, lib).sha256, out.sha256, 'deterministic bytes');
  assert.throws(() => sceneToGlb({ ...doc, layers: [{ id: 'x', opinions: [{ path: '/Ghost', meshRef: 'f'.repeat(64) }] }, ...doc.layers] }, lib), /SCENE_MESH_REF_UNRESOLVED:\/Ghost/);
  assert.equal(canRef.length, 64);
  ok('TSS-02', `toGlb: one multi-mesh GLB (${out.meshCount} meshes / ${out.nodeCount} nodes), hierarchy+TRS preserved, unresolved meshRef refused`);

  // TSS-03 Babylon descriptor
  const bab = toBabylonObjects(doc);
  assert.equal(bab.handedness, 'right');
  const bCrate = bab.objects.find((o) => o.path === '/World/Crate')!;
  assert.deepEqual(bCrate.position, { x: 3, y: 0.5, z: 0 });
  assert.deepEqual(bCrate.material?.diffuseColor, { r: 1, g: 0, b: 0 });
  assert.equal(bCrate.parent, '/World');
  assert.equal(bab.objects.find((o) => o.path === '/World')!.kind, 'transform');
  assert.equal(JSON.parse(JSON.stringify(bab)).objects.length, bab.objects.length, 'plain JSON-serialisable data');
  ok('TSS-03', 'toBabylonObjects: plain-data descriptors (parent links, TRS, materials, right-handed note)');

  // TSS-04 physics preview
  const physDoc: SceneDoc = {
    schemaVersion: TITAN_SCENE_SCHEMA, name: 'drop-test',
    layers: [{ id: 'set', opinions: [
      { path: '/Table', xform: { translation: [0, 0.5, 0] }, meshRef: boxRef, physics: { mass: 0 } }, // static 1m cube
      { path: '/BoxA', xform: { translation: [0, 3, 0] }, meshRef: boxRef, physics: { mass: 1 } }, // lands on the table
      { path: '/BoxB', xform: { translation: [0, 5, 0] }, meshRef: boxRef, physics: { mass: 1 } }, // stacks on A
      { path: '/Ball', xform: { translation: [3, 2, 0] }, meshRef: ballRef, physics: { mass: 1, restitution: 0.5 } }, // ground
      { path: '/Tilted', xform: { translation: [-3, 1, 0], rotation: q90y }, meshRef: boxRef, physics: { mass: 1 } },
    ] }],
  };
  const sim = simulatePhysics(physDoc, lib, { steps: 600 });
  const sim2 = simulatePhysics(physDoc, lib, { steps: 600 });
  assert.equal(canonicalJson(sim.frames), canonicalJson(sim2.frames), 'deterministic');
  assert.ok(sim.settled, 'all bodies come to rest');
  const last = sim.frames[sim.frames.length - 1].positions;
  assert.ok(near(last['/BoxA'][1], 1.5, 1e-3), `BoxA rests on the table top (y=${last['/BoxA'][1]})`);
  assert.ok(near(last['/BoxB'][1], 2.5, 1e-3), `BoxB stacks on BoxA (y=${last['/BoxB'][1]})`);
  assert.ok(near(last['/Ball'][1], 0.5, 1e-3), `ball rests on the ground (y=${last['/Ball'][1]})`);
  assert.ok(near(last['/Tilted'][1], 0.5, 1e-3));
  assert.ok(!('/Table' in last), 'static colliders do not move and are not reported');
  // Colliders are ORIENTED boxes now: rotation is no longer ignored, so no AABB caveat is (or may be) stated;
  // the remaining simplifications are stated in the note instead.
  assert.ok(!sim.world.unsupported.some((u) => /rotation ignored/.test(u)), 'rotation is honoured, not ignored');
  assert.match(sim.note, /oriented boxes with separating-axis contacts/);
  // the ball bounced (restitution) before settling: y rose again at some frame
  const ballYs = sim.frames.map((f) => f.positions['/Ball'][1]);
  assert.ok(ballYs.some((y, i) => i > 0 && y > ballYs[i - 1] + 1e-6), 'restitution produced a bounce');
  // write-back layer composes on top
  const settledDoc = withStrongestLayer(physDoc, sim.layer);
  const settled = new Map(flattenScene(settledDoc).map((p) => [p.path, p]));
  assert.ok(near(settled.get('/BoxB')!.xform.translation[1], 2.5, 1e-3));
  assert.equal(settled.get('/BoxB')!.provenance['xform.translation'], 'physics-preview');
  assert.notEqual(hashSceneDoc(settledDoc), hashSceneDoc(physDoc));
  assert.match(sim.note, /Not an engineering simulation/);
  ok('TSS-04', 'physics preview is deterministic; boxes settle on table + stack, ball bounces then rests; write-back layer composes');

  // TSS-05 validation
  const invalid: SceneDoc = { schemaVersion: TITAN_SCENE_SCHEMA, name: 'bad', layers: [
    { id: 'a', opinions: [{ path: 'no-slash', meshRef: 'short' }, { path: '/X', physics: { mass: -1 } }, { path: '/X' }] },
    { id: 'a', opinions: [] },
  ] };
  const errs = validateSceneDoc(invalid);
  for (const e of ['PRIM_PATH_INVALID:no-slash', 'MESH_REF_NOT_SHA256:no-slash', 'PHYSICS_MASS_INVALID:/X', 'PRIM_DUPLICATE_IN_LAYER:a:/X', 'LAYER_ID_INVALID_OR_DUPLICATE:a']) assert.ok(errs.includes(e), e);
  assert.throws(() => flattenScene(invalid), /SCENE_INVALID/);
  ok('TSS-05', 'invalid paths, non-sha meshRefs, negative mass, duplicate prims/layers are refused');

  // TSS-06 variant sets
  {
    const vdoc: SceneDoc = {
      schemaVersion: TITAN_SCENE_SCHEMA, name: 'crate-variants',
      layers: [
        { id: 'shot', opinions: [{ path: '/Crate', variantSelection: { finish: 'painted' } }] },
        { id: 'asset', opinions: [
          // geometry comes ONLY from the lod variant: a local meshRef here would (correctly) beat any variant
          { path: '/Crate', xform: { translation: [0, 0.5, 0] }, variantSets: {
            finish: { default: 'raw', variants: {
              raw: [{ path: '', material: { name: 'raw', baseColor: [0.6, 0.5, 0.3, 1] } }],
              painted: [{ path: '', material: { name: 'paint', baseColor: [0, 0.3, 0.9, 1] }, xform: { translation: [9, 9, 9] } }, { path: 'Stencil', meshRef: canRef, xform: { translation: [0, 0.6, 0] } }],
            } },
            lod: { default: 'high', variants: { high: [{ path: '', meshRef: boxRef }], low: [{ path: '', meshRef: ballRef }] } },
          } },
        ] },
      ],
    };
    assert.deepEqual(validateSceneDoc(vdoc), []);
    const vflat = new Map(flattenScene(vdoc).map((p) => [p.path, p]));
    const crate = vflat.get('/Crate')!;
    assert.equal(crate.material?.name, 'paint', 'the strongest selection (shot layer) picks the painted variant');
    assert.deepEqual(crate.xform.translation, [0, 0.5, 0], 'a LOCAL opinion beats the variant opinion (L > V)');
    assert.equal(crate.provenance.material, 'variant:/Crate{finish=painted}');
    assert.equal(crate.provenance['xform.translation'], 'asset');
    assert.deepEqual(crate.variantSelections, { finish: 'painted', lod: 'high' }, 'an unselected set falls back to its default');
    assert.equal(crate.meshRef, boxRef, 'the default lod variant supplies the geometry');
    assert.equal(crate.provenance.meshRef, 'variant:/Crate{lod=high}');
    assert.equal(vflat.get('/Crate/Stencil')!.meshRef, canRef, 'a variant can add a descendant prim (relative path)');
    // a LOCAL meshRef beats every variant (L > V)
    const localMesh: SceneDoc = { ...vdoc, layers: [{ id: 'hard', opinions: [{ path: '/Crate', meshRef: canRef, variantSelection: { lod: 'low' } }] }, ...vdoc.layers] };
    assert.equal(flattenScene(localMesh).find((p) => p.path === '/Crate')!.meshRef, canRef);
    // without the shot layer, the default variant applies and its descendant does not exist
    const base = new Map(flattenScene({ ...vdoc, layers: [vdoc.layers[1]] }).map((p) => [p.path, p]));
    assert.equal(base.get('/Crate')!.material?.name, 'raw');
    assert.ok(!base.has('/Crate/Stencil'));
    // switching LOD swaps geometry; the GLB changes accordingly
    const low: SceneDoc = { ...vdoc, layers: [{ id: 'perf', opinions: [{ path: '/Crate', variantSelection: { lod: 'low' } }] }, ...vdoc.layers] };
    assert.equal(flattenScene(low).find((p) => p.path === '/Crate')!.meshRef, ballRef);
    assert.notEqual(sceneToGlb(low, lib).sha256, sceneToGlb(vdoc, lib).sha256);
    assert.equal(toBabylonObjects(low).objects.find((o) => o.path === '/Crate')!.variants?.lod, 'low');
    // an unknown selection is refused; a selection for a set nobody defines is reported, not silently eaten
    assert.throws(() => flattenScene({ ...vdoc, layers: [{ id: 'x', opinions: [{ path: '/Crate', variantSelection: { finish: 'gold' } }] }, ...vdoc.layers] }), /SCENE_VARIANT_UNKNOWN:\/Crate:finish=gold/);
    const unused = composeScene({ ...vdoc, layers: [{ id: 'x', opinions: [{ path: '/Crate', variantSelection: { colour: 'red' } }] }, ...vdoc.layers] });
    assert.ok(unused.diagnostics.includes('VARIANT_SELECTION_UNUSED:/Crate:colour'));
    const badSets = validateSceneDoc({ ...vdoc, layers: [{ id: 'y', opinions: [{ path: '/Z', variantSets: { s: { default: 'nope', variants: { a: [{ path: '../up' }, { path: '', variantSets: {} } as never] } } } }] }] });
    for (const e of ['VARIANT_DEFAULT_UNKNOWN:/Z:s=nope', 'VARIANT_PATH_INVALID:/Z{s=a}/../up', 'VARIANT_NESTED_ARC_UNSUPPORTED:/Z{s=a}']) assert.ok(badSets.includes(e), e);
    ok('TSS-06', 'variant sets: strongest selection / default, L > V, descendant prims, LOD swap changes the GLB, unknown selection refused');
  }

  // TSS-07 references
  const scenes: SceneRegistry = new Map();
  const assetDoc: SceneDoc = {
    schemaVersion: TITAN_SCENE_SCHEMA, name: 'lamp-asset', defaultPrim: '/Lamp',
    layers: [{ id: 'asset', opinions: [
      { path: '/Lamp', xform: { scale: [2, 2, 2] }, meshRef: canRef, variantSets: { bulb: { default: 'warm', variants: {
        warm: [{ path: 'Bulb', material: { name: 'warm', baseColor: [1, 0.8, 0.5, 1] } }],
        cold: [{ path: 'Bulb', material: { name: 'cold', baseColor: [0.6, 0.8, 1, 1] } }],
      } } } },
      { path: '/Lamp/Bulb', xform: { translation: [0, 0.7, 0] }, meshRef: ballRef },
      { path: '/Unused', meshRef: boxRef },
    ] }],
  };
  const lampSha = registerScene(scenes, assetDoc);
  assert.equal(lampSha, hashSceneDoc(assetDoc));
  {
    const street: SceneDoc = {
      schemaVersion: TITAN_SCENE_SCHEMA, name: 'street',
      layers: [
        { id: 'dressing', opinions: [
          { path: '/Street/LampA', xform: { translation: [-3, 0, 0] }, references: [{ sceneSha: lampSha }] },
          { path: '/Street/LampB', xform: { translation: [3, 0, 0], scale: [1, 1, 1] }, references: [{ sceneSha: lampSha, primPath: '/Lamp' }], variantSelection: { bulb: 'cold' } },
          { path: '/Street/LampB/Bulb', xform: { translation: [0, 0.9, 0] } },
        ] },
      ],
    };
    const sflat = new Map(flattenScene(street, { scenes }).map((p) => [p.path, p]));
    assert.ok(sflat.has('/Street/LampA/Bulb') && sflat.has('/Street/LampB/Bulb'), 'the referenced subtree is grafted under each referencing prim');
    assert.ok(![...sflat.keys()].some((p) => p.includes('Unused')), 'only the defaultPrim subtree is grafted');
    assert.equal(sflat.get('/Street/LampA')!.meshRef, canRef);
    assert.deepEqual(sflat.get('/Street/LampA')!.xform.scale, [2, 2, 2], 'referenced opinions arrive (R)');
    assert.deepEqual(sflat.get('/Street/LampB')!.xform.scale, [1, 1, 1], 'a local opinion overrides the referenced one (L > R)');
    assert.equal(sflat.get('/Street/LampA')!.provenance.meshRef, `ref:${lampSha.slice(0, 12)}/Lamp`);
    assert.equal(sflat.get('/Street/LampA/Bulb')!.material?.name, 'warm', "the asset's own default variant applies");
    assert.equal(sflat.get('/Street/LampB/Bulb')!.material?.name, 'cold', "the referencing doc picks the referenced asset's variant");
    assert.deepEqual(sflat.get('/Street/LampB')!.variantSelections, { bulb: 'cold' });
    assert.deepEqual(sflat.get('/Street/LampB/Bulb')!.xform.translation, [0, 0.9, 0]);
    // world: LampA at x=-3 scaled 2 ⇒ bulb at y = 0.7*2
    const bulbA = sflat.get('/Street/LampA/Bulb')!.world;
    assert.ok(near(bulbA[3], -3) && near(bulbA[7], 1.4));
    assert.equal(sceneToGlb(street, lib, { scenes }).meshCount >= 2, true, 'a referencing scene exports to one GLB');
    // refusals: unresolved, tampered registry entry, ambiguous root, cycle, missing prim
    assert.throws(() => flattenScene(street), /SCENE_REFERENCE_UNRESOLVED:\/Street\/LampA/);
    const tampered: SceneRegistry = new Map([[lampSha, { ...assetDoc, name: 'swapped' }]]);
    assert.throws(() => flattenScene(street, { scenes: tampered }), /SCENE_REFERENCE_HASH_MISMATCH/);
    const twoRoots: SceneDoc = { ...assetDoc, defaultPrim: undefined, name: 'two-roots' };
    const twoSha = registerScene(scenes, twoRoots);
    assert.throws(() => flattenScene({ ...street, layers: [{ id: 'r', opinions: [{ path: '/X', references: [{ sceneSha: twoSha }] }] }] }, { scenes }), /SCENE_REFERENCE_AMBIGUOUS_ROOT/);
    assert.throws(() => flattenScene({ ...street, layers: [{ id: 'r', opinions: [{ path: '/X', references: [{ sceneSha: lampSha, primPath: '/Nope' }] }] }] }, { scenes }), /SCENE_REFERENCE_PRIM_MISSING/);
    // A → B → A. Content addressing makes a genuine cycle unconstructible (a doc cannot contain its own sha),
    // so the only way to wire one is a registry entry whose content does not match its key — which is refused
    // as tampering before the (defensive) cycle guard is ever needed.
    const cyc: SceneRegistry = new Map();
    const leaf: SceneDoc = { schemaVersion: TITAN_SCENE_SCHEMA, name: 'leaf', defaultPrim: '/R', layers: [{ id: 'l', opinions: [{ path: '/R', meshRef: boxRef }] }] };
    const leafSha = registerScene(cyc, leaf);
    const mid: SceneDoc = { schemaVersion: TITAN_SCENE_SCHEMA, name: 'mid', defaultPrim: '/R', layers: [{ id: 'm', opinions: [{ path: '/R', references: [{ sceneSha: leafSha }] }] }] };
    const midSha = registerScene(cyc, mid);
    cyc.set(leafSha, { ...leaf, layers: [{ id: 'l', opinions: [{ path: '/R', references: [{ sceneSha: midSha }] }] }] });
    assert.throws(() => flattenScene({ ...mid, name: 'top' }, { scenes: cyc }), /SCENE_REFERENCE_HASH_MISMATCH:\/R:/);
    ok('TSS-07', 'references: graft by sha (defaultPrim / named prim), L > R, pick the asset variant from the referencing doc; unresolved/tampered/ambiguous/missing/cyclic refused');
  }

  // TSS-08 time samples
  {
    const q0: [number, number, number, number] = [0, 0, 0, 1];
    const q180y: [number, number, number, number] = [0, 1, 0, 0];
    const anim: SceneDoc = {
      schemaVersion: TITAN_SCENE_SCHEMA, name: 'turntable',
      layers: [
        { id: 'blocking', opinions: [
          { path: '/Rig', xformSamples: { translation: [{ time: 0, value: [0, 0, 0] }, { time: 2, value: [4, 0, 0] }, { time: 4, value: [4, 2, 0] }], rotation: [{ time: 0, value: q0 }, { time: 4, value: q180y }] }, xform: { translation: [7, 7, 7] } },
          { path: '/Rig/Prop', xform: { translation: [0, 1, 0] }, meshRef: boxRef, xformSamples: { scale: [{ time: 1, value: [1, 1, 1] }, { time: 3, value: [3, 3, 3] }] } },
        ] },
      ],
    };
    assert.deepEqual(validateSceneDoc(anim), []);
    const at = (t?: number) => new Map(flattenScene(anim, t === undefined ? {} : { time: t }).map((p) => [p.path, p]));
    assert.deepEqual(at(1).get('/Rig')!.xform.translation, [2, 0, 0], 'linear interpolation between keys');
    assert.deepEqual(at(3).get('/Rig')!.xform.translation, [4, 1, 0]);
    assert.deepEqual(at(-5).get('/Rig')!.xform.translation, [0, 0, 0], 'held before the first key');
    assert.deepEqual(at(99).get('/Rig')!.xform.translation, [4, 2, 0], 'held after the last key');
    assert.deepEqual(at().get('/Rig')!.xform.translation, [7, 7, 7], 'untimed query answers the default when one is stated');
    const r2 = at(2).get('/Rig')!.xform.rotation;
    assert.ok(near(Math.abs(r2[1]), Math.SQRT1_2, 1e-9) && near(Math.abs(r2[3]), Math.SQRT1_2, 1e-9), 'slerp: halfway between 0° and 180° about Y is 90°');
    assert.deepEqual(at(2).get('/Rig/Prop')!.xform.scale, [2, 2, 2]);
    assert.deepEqual(at().get('/Rig/Prop')!.xform.scale, [1, 1, 1], 'untimed samples-only component answers the earliest sample');
    // world composes through the animated parent: at t=4 the rig is rotated 180° about Y and raised
    const w4 = at(4).get('/Rig/Prop')!.world;
    assert.ok(near(w4[3], 4) && near(w4[7], 3), `prop world at t=4 (${w4[3]}, ${w4[7]})`);
    assert.deepEqual(sceneTimeRange(anim), { start: 0, end: 4, times: [0, 1, 2, 3, 4] });
    // a stronger static opinion overrides a weaker animated one (strongest opinion wins the component)
    const pinned = withStrongestLayer(anim, { id: 'pin', opinions: [{ path: '/Rig', xform: { translation: [1, 1, 1] } }] });
    assert.deepEqual(new Map(flattenScene(pinned, { time: 1 }).map((p) => [p.path, p])).get('/Rig')!.xform.translation, [1, 1, 1]);
    // samples survive a reference and reach both consumers
    const tscenes: SceneRegistry = new Map();
    const animSha = registerScene(tscenes, { ...anim, defaultPrim: '/Rig' });
    const shot: SceneDoc = { schemaVersion: TITAN_SCENE_SCHEMA, name: 'shot', layers: [{ id: 's', opinions: [{ path: '/Set/Turntable', references: [{ sceneSha: animSha }] }] }] };
    assert.deepEqual(flattenScene(shot, { scenes: tscenes, time: 1 }).find((p) => p.path === '/Set/Turntable')!.xform.translation, [2, 0, 0]);
    const g1 = decodeGlb(sceneToGlb(shot, lib, { scenes: tscenes, time: 1 }).glb).gltf;
    assert.deepEqual(g1.nodes.find((n: any) => n.name === '/Set/Turntable').translation, [2, 0, 0], 'the GLB is posed at the requested time');
    const bab = toBabylonObjects(shot, { scenes: tscenes });
    assert.deepEqual(bab.timeRange, { start: 0, end: 4 });
    assert.equal(bab.objects.find((o) => o.path === '/Set/Turntable')!.animation?.translation?.length, 3, 'keyframes ride the Babylon descriptor');
    // refusals: non-increasing times, wrong arity
    const bad = validateSceneDoc({ ...anim, layers: [{ id: 'b', opinions: [{ path: '/B', xformSamples: { translation: [{ time: 1, value: [0, 0, 0] }, { time: 1, value: [1, 0, 0] }], rotation: [{ time: 0, value: [0, 0, 1] as never }] } }] }] });
    assert.ok(bad.includes('TIME_SAMPLES_NOT_INCREASING:/B:translation') && bad.includes('TIME_SAMPLES_VALUE_INVALID:/B:rotation'));
    assert.throws(() => flattenScene(anim, { time: Number.NaN }), /SCENE_TIME_INVALID/);
    ok('TSS-08', 'time samples: linear/slerp interpolation, held ends, default vs samples, animated parent composes, survives references, reaches GLB + Babylon');
  }

  // TSS-09 oriented-box physics
  {
    const s = Math.sin(Math.PI / 8); const c = Math.cos(Math.PI / 8);
    const q45y: [number, number, number, number] = [0, s, 0, c];
    const tilt = (deg: number, axis: [number, number, number]): [number, number, number, number] => { const a = (deg * Math.PI) / 360; return [axis[0] * Math.sin(a), axis[1] * Math.sin(a), axis[2] * Math.sin(a), Math.cos(a)]; };
    const obbDoc: SceneDoc = {
      schemaVersion: TITAN_SCENE_SCHEMA, name: 'obb',
      layers: [{ id: 'set', opinions: [
        { path: '/Diamond', xform: { translation: [5, 0.5, 0], rotation: q45y }, meshRef: boxRef, physics: { mass: 0 } },
        { path: '/Pebble', xform: { translation: [5.6, 3, 0.6] }, physics: { mass: 0.2, halfExtents: [0.1, 0.1, 0.1] } },
        { path: '/Onto', xform: { translation: [5, 3, 0] }, physics: { mass: 0.5, halfExtents: [0.2, 0.2, 0.2] } },
        { path: '/Tipper', xform: { translation: [0, 1.5, 0], rotation: tilt(25, [0, 0, 1]) }, meshRef: boxRef, physics: { mass: 1 } },
        { path: '/Table', xform: { translation: [-6, 0.5, 0] }, meshRef: boxRef, physics: { mass: 0 } },
        { path: '/Overhang', xform: { translation: [-5.15, 2, 0] }, meshRef: boxRef, physics: { mass: 1 } },
      ] }],
    };
    // SAT itself: the pebble's AABB overlaps the diamond's AABB, but no oriented overlap exists
    const w0 = buildPhysicsWorld(obbDoc, lib);
    const body = (p: string) => w0.bodies.find((b) => b.path === p)!;
    const pebbleLow = { ...body('/Pebble'), center: [5.6, 0.5, 0.6] as [number, number, number] };
    assert.equal(obbOverlap(body('/Diamond'), pebbleLow), null, 'no overlap between the rotated diamond and a box inside its AABB corner');
    const pebbleIn = { ...body('/Pebble'), center: [5.2, 0.5, 0.2] as [number, number, number] };
    assert.ok(obbOverlap(body('/Diamond'), pebbleIn), 'a box truly inside the diamond overlaps');
    const sim = simulatePhysics(obbDoc, lib, { steps: 900, sampleEvery: 30 });
    assert.equal(canonicalJson(sim.frames), canonicalJson(simulatePhysics(obbDoc, lib, { steps: 900, sampleEvery: 30 }).frames), 'deterministic');
    assert.ok(sim.settled, 'every body comes to rest');
    const end = sim.frames[sim.frames.length - 1];
    assert.ok(near(end.positions['/Pebble'][1], 0.1, 2e-3), `the pebble falls PAST the diamond to the ground (y=${end.positions['/Pebble'][1]}); an AABB would have caught it at 1.1`);
    assert.ok(near(end.positions['/Onto'][1], 1.2, 2e-3), `a box lands on the rotated collider's true top (y=${end.positions['/Onto'][1]})`);
    // angular response: a tilted drop tips onto a face; an overhanging drop topples off the table edge
    const upAlign = (q: number[]) => { const [x, y, z, w] = q; return Math.max(Math.abs(2 * (x * y + z * w)), Math.abs(1 - 2 * (x * x + z * z)), Math.abs(2 * (y * z - x * w))); };
    assert.ok(near(end.positions['/Tipper'][1], 0.5, 2e-3) && upAlign(end.rotations['/Tipper']) > 0.9999, `the 25° tilted box settles flat on a face (y=${end.positions['/Tipper'][1]})`);
    const spun = sim.frames.some((f) => Math.abs(f.rotations['/Overhang'][2]) > 0.3);
    assert.ok(spun, 'the overhanging box rotates as it tips off the edge (angular response to an off-centre contact)');
    assert.ok(near(end.positions['/Overhang'][1], 0.5, 2e-3) && end.positions['/Overhang'][0] > -5.5, `it ends on the ground beside the table (x=${end.positions['/Overhang'][0]}, y=${end.positions['/Overhang'][1]})`);
    assert.ok(upAlign(end.rotations['/Overhang']) > 0.9999);
    // write-back carries the new rotation, and the composed result matches the simulation
    const tip = sim.layer.opinions.find((o) => o.path === '/Tipper')!;
    assert.ok(tip.xform?.rotation, 'a body that rotated writes its rotation back');
    const settledTip = flattenScene(withStrongestLayer(obbDoc, sim.layer)).find((p) => p.path === '/Tipper')!;
    assert.equal(settledTip.provenance['xform.rotation'], 'physics-preview');
    ok('TSS-09', 'oriented boxes: SAT rejects AABB-only overlaps, rotated collider supports at its true top, tilted/overhanging drops tip (angular response) and settle flat, deterministic');
  }

  // TSS-10 wake on impact (island)
  {
    const box = (half: [number, number, number]) => ({ halfExtents: half });
    const plankScene = (dropY: number, support: 'static' | 'dynamic'): SceneDoc => ({
      schemaVersion: TITAN_SCENE_SCHEMA, name: `wake-${dropY}-${support}`,
      layers: [{ id: 'set', opinions: [
        { path: '/Support', xform: { translation: [0, 0.5, 0] }, physics: { mass: support === 'static' ? 0 : 50, ...box([0.5, 0.5, 0.5]) } },
        { path: '/Plank', xform: { translation: [0, 1.25, 0] }, physics: { mass: 1, ...box([1, 0.25, 0.5]) } },
        // 10kg at x=0.8: the plank+block centre of mass is at x≈0.727, outside the support's edge at 0.5
        { path: '/Block', xform: { translation: [0.8, dropY, 0] }, physics: { mass: 10, ...box([0.2, 0.2, 0.2]) } },
      ] }],
    });
    const angle = (q: number[]) => 2 * Math.acos(Math.min(1, Math.abs(q[3])));
    const trace = (doc: SceneDoc, steps: number) => {
      const w = buildPhysicsWorld(doc, lib);
      const events: Array<{ step: number; path: string; sleeping: boolean }> = [];
      const was = new Map(w.bodies.map((b) => [b.path, b.sleeping] as const));
      for (let i = 1; i <= steps; i += 1) {
        stepPhysics(w);
        for (const b of w.bodies) if (b.sleeping !== was.get(b.path)) { events.push({ step: i, path: b.path, sleeping: b.sleeping }); was.set(b.path, b.sleeping); }
      }
      return { w, events, body: (p: string) => w.bodies.find((b) => b.path === p)! };
    };
    // staggered: the plank is ASLEEP when the block (dropped from y=3) strikes it
    const late = trace(plankScene(3, 'static'), 900);
    const plankSlept = late.events.find((e) => e.path === '/Plank' && e.sleeping);
    const plankWoke = late.events.find((e) => e.path === '/Plank' && !e.sleeping);
    assert.ok(plankSlept && plankWoke && plankWoke.step > plankSlept.step, `the plank slept (step ${plankSlept?.step}) and the impact woke it (step ${plankWoke?.step})`);
    const plank = late.body('/Plank');
    assert.ok(angle(plank.orientation) > 0.35 && len3(sub3(plank.center, [0, 1.25, 0])) > 0.2, `the overloaded plank TOPPLES (rotated ${(angle(plank.orientation) * 57.3).toFixed(0)}°, centre ${plank.center.map((v) => v.toFixed(2))}) — not held level by an immovable sleeper`);
    // simultaneous: the block lands before the plank could sleep — same verdict
    const early = trace(plankScene(1.72, 'static'), 900);
    assert.ok(angle(early.body('/Plank').orientation) > 0.35, 'a simultaneous drop topples too: sleeping no longer changes the outcome');
    const simLate = simulatePhysics(plankScene(3, 'static'), lib, { steps: 900, sampleEvery: 30 });
    assert.ok(simLate.settled, 'the toppled scene settles');
    assert.equal(canonicalJson(simLate.frames), canonicalJson(simulatePhysics(plankScene(3, 'static'), lib, { steps: 900, sampleEvery: 30 }).frames), 'deterministic');
    // ISLAND wake: the support is a sleeping DYNAMIC block — it wakes in the same step as the plank it carries
    const island = trace(plankScene(4, 'dynamic'), 900);
    const supportSlept = island.events.find((e) => e.path === '/Support' && e.sleeping);
    const wokeAt = (p: string) => island.events.find((e) => e.path === p && !e.sleeping)?.step;
    assert.ok(supportSlept && wokeAt('/Support') !== undefined && wokeAt('/Support') === wokeAt('/Plank'), `the wake spreads through the sleeping stack (plank + support woke at step ${wokeAt('/Plank')})`);
    assert.ok(angle(island.body('/Plank').orientation) > 0.35, 'and the plank topples off the dynamic support');
    // a settled pile stays asleep: resting contact never re-wakes it (no ping-pong)
    const quiet = trace(plankScene(3, 'static'), 900);
    const settledAt = quiet.events.at(-1)!.step;
    for (let i = 0; i < 300; i += 1) stepPhysics(quiet.w);
    assert.ok(quiet.w.bodies.every((b) => !b.dynamic || b.sleeping) && settledAt < 900, `once settled (step ${settledAt}) the pile stays asleep`);
    ok('TSS-10', `wake on impact: a block landing on a SLEEPING plank (slept step ${plankSlept!.step}, woke ${plankWoke!.step}) topples it like a simultaneous drop; the wake spreads to a sleeping dynamic support; settled piles stay asleep; deterministic`);
  }

  // TSS-11 stable rest: overhangs and off-centre loads inside the support come to rest level and sleep
  {
    const restScene = (ops: SceneDoc['layers'][number]['opinions']): SceneDoc => ({ schemaVersion: TITAN_SCENE_SCHEMA, name: 'rest', layers: [{ id: 'set', opinions: [
      { path: '/Block', xform: { translation: [0, 0.5, 0] }, physics: { mass: 0, halfExtents: [0.5, 0.5, 0.5] } }, ...ops] }] });
    const level = (q: number[]) => Math.abs(q[0]) < 1e-3 && Math.abs(q[1]) < 1e-3 && Math.abs(q[2]) < 1e-3;
    const cases: Array<[string, SceneDoc, Record<string, [number, number, number]>]> = [
      ['one-side overhang (plank centre x=0.4 over a 0.5 edge)', restScene([{ path: '/Plank', xform: { translation: [0.4, 1.25, 0] }, physics: { mass: 1, halfExtents: [1, 0.25, 0.5] } }]), { '/Plank': [0.4, 1.25, 0] }],
      ['two-side overhang (no plank corner over the block)', restScene([{ path: '/Plank', xform: { translation: [0.3, 1.25, -0.35] }, physics: { mass: 1, halfExtents: [1, 0.25, 0.8] } }]), { '/Plank': [0.3, 1.25, -0.35] }],
      ['10kg load off-centre on a 1kg plank (combined centre of mass x≈0.27, inside)', restScene([
        { path: '/Plank', xform: { translation: [0, 1.25, 0] }, physics: { mass: 1, halfExtents: [1, 0.25, 0.5] } },
        { path: '/Load', xform: { translation: [0.3, 1.7, 0] }, physics: { mass: 10, halfExtents: [0.2, 0.2, 0.2] } }]), { '/Plank': [0, 1.25, 0], '/Load': [0.3, 1.7, 0] }],
    ];
    for (const [label, sceneDoc, expected] of cases) {
      const sim = simulatePhysics(sceneDoc, lib, { steps: 600, sampleEvery: 60 });
      assert.ok(sim.settled, `${label}: every body sleeps`);
      const end = sim.frames[sim.frames.length - 1];
      for (const [path, at] of Object.entries(expected)) {
        assert.ok(len3(sub3(end.positions[path], at)) < 2e-3, `${label}: ${path} rests where it was placed (${end.positions[path]} vs ${at}) — no creep`);
        assert.ok(level(end.rotations[path]), `${label}: ${path} stays level (${end.rotations[path]})`);
      }
    }
    ok('TSS-11', 'stable rest: one- and two-side overhangs and a 10:1 load off-centre inside the support rest level without creeping and sleep (centre-of-pressure row, clipped face manifold, warm-started impulses)');
  }

  // TSS-12 wake on touch (no speed threshold) + island sleep (no ping-pong)
  {
    const scene = (ops: SceneDoc['layers'][number]['opinions']): SceneDoc => ({ schemaVersion: TITAN_SCENE_SCHEMA, name: 'touch', layers: [{ id: 'set', opinions: ops }] });
    const angle = (q: number[]) => 2 * Math.acos(Math.min(1, Math.abs(q[3])));
    const bodyOf = (w: ReturnType<typeof buildPhysicsWorld>, path: string) => w.bodies.find((b) => b.path === path)!;
    // Invariant checked after EVERY step below: a sleeper that an awake body touches at the end of a step is
    // awake by the end of the next one (integration / correction can create a touch; the next step's first act
    // wakes it) — no awake body is ever left resting on an immovable sleeper.
    const touchedSleepers = new Map<string, Set<string>>();
    const noAwakeTouchesSleeper = (w: ReturnType<typeof buildPhysicsWorld>, label: string) => {
      for (const path of touchedSleepers.get(label) ?? []) assert.equal(bodyOf(w, path).sleeping, false, `${label}: step ${w.steps}: ${path} was touched by an awake body last step and did not wake`);
      const now = new Set<string>();
      for (const s of w.bodies) if (s.dynamic && s.sleeping) for (const x of w.bodies) if (x.dynamic && !x.sleeping && obbOverlap(s, x)) now.add(s.path);
      touchedSleepers.set(label, now);
    };
    /** A world whose plank has gone to sleep on a static support, then a block set down on it AT REST. */
    const loadSleepingPlank = (blockX: number) => {
      const w = buildPhysicsWorld(scene([
        { path: '/Support', xform: { translation: [0, 0.5, 0] }, physics: { mass: 0, halfExtents: [0.5, 0.5, 0.5] } },
        { path: '/Plank', xform: { translation: [0, 1.25, 0] }, physics: { mass: 1, halfExtents: [1, 0.25, 0.5] } },
      ]), lib);
      while (!bodyOf(w, '/Plank').sleeping && w.steps < 600) stepPhysics(w);
      assert.ok(bodyOf(w, '/Plank').sleeping, 'the plank went to sleep before the load arrives');
      const top = bodyOf(w, '/Plank').center[1] + 0.25;
      const block = buildPhysicsWorld(scene([{ path: '/Block', xform: { translation: [blockX, top + 0.2, 0] }, physics: { mass: 10, halfExtents: [0.2, 0.2, 0.2] } }]), lib).bodies[0];
      assert.deepEqual(block.velocity, [0, 0, 0], 'set down at rest — no impact speed at all');
      w.bodies.push(block); w.bodies.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
      return w;
    };
    // (1) the reviewer's probe: 10kg at x=0.8, combined centre of mass (x≈0.73) outside the support edge at 0.5
    const over = loadSleepingPlank(0.8);
    stepPhysics(over);
    assert.equal(bodyOf(over, '/Plank').sleeping, false, 'the first touch wakes the sleeping plank (no speed threshold)');
    for (let i = 0; i < 900; i += 1) { stepPhysics(over); noAwakeTouchesSleeper(over, 'overload'); }
    const plank = bodyOf(over, '/Plank');
    assert.ok(angle(plank.orientation) > 0.35 && len3(sub3(plank.center, [0, 1.25, 0])) > 0.2, `the load set down at rest TOPPLES the plank (rotated ${(angle(plank.orientation) * 57.3).toFixed(0)}°) — it used to stay level forever`);
    assert.ok(over.bodies.every((b) => !b.dynamic || b.sleeping), 'and the toppled pile settles asleep');
    // (2) a stable load (x=0.2, combined centre of mass inside) set down on the sleeping plank: the island re-settles
    // LEVEL, sleeps exactly once more, and stays asleep (no ping-pong between an awake load and a sleeping plank)
    const stable = loadSleepingPlank(0.2);
    const transitions: string[] = [];
    let was = bodyOf(stable, '/Plank').sleeping;
    for (let i = 0; i < 900; i += 1) {
      stepPhysics(stable); noAwakeTouchesSleeper(stable, 'stable load');
      const now = bodyOf(stable, '/Plank').sleeping;
      if (now !== was) { transitions.push(`${now ? 'sleep' : 'wake'}@${stable.steps}`); was = now; }
    }
    assert.equal(transitions.length, 2, `the plank woke once and slept once (${transitions.join(', ')})`);
    assert.ok(stable.bodies.every((b) => !b.dynamic || b.sleeping), 'the stable pile is asleep');
    assert.ok(angle(bodyOf(stable, '/Plank').orientation) < 1e-3 && Math.abs(bodyOf(stable, '/Block').center[0] - 0.2) < 2e-3, 'level, with the load where it was set down');
    // (3) slow pushes, below the old 0.05 m/s wake threshold, move a sleeping box (frictionless so the push is pure)
    const pushes: string[] = [];
    for (const speed of [0.04, 0.02]) {
      const w = buildPhysicsWorld(scene([
        { path: '/A', xform: { translation: [0, 0.5, 0] }, physics: { mass: 1, friction: 0, halfExtents: [0.5, 0.5, 0.5] } },
        { path: '/B', xform: { translation: [1.05, 0.5, 0] }, physics: { mass: 1, friction: 0, halfExtents: [0.5, 0.5, 0.5] } },
      ]), lib);
      for (let i = 0; i < 120; i += 1) stepPhysics(w);
      const A = bodyOf(w, '/A'); const B = bodyOf(w, '/B');
      assert.ok(A.sleeping && B.sleeping, 'both boxes asleep before the push');
      const b0 = B.center[0];
      for (let i = 0; i < 600; i += 1) { A.sleeping = false; A.restSteps = 0; A.velocity = [speed, A.velocity[1], 0]; stepPhysics(w); noAwakeTouchesSleeper(w, `push ${speed}`); }
      const moved = B.center[0] - b0; const expected = speed * 10 - 0.05; // pusher travel minus the initial gap
      assert.ok(Math.abs(moved - expected) < 0.02, `a ${speed} m/s push moves the sleeping box ${moved.toFixed(3)} m (expected ≈${expected.toFixed(2)}) — it used to hold it still`);
      pushes.push(`${speed} m/s → ${moved.toFixed(3)} m`);
    }
    ok('TSS-12', `wake on touch + island sleep: a 10kg load set down AT REST past a sleeping plank's edge topples it (${(angle(plank.orientation) * 57.3).toFixed(0)}°); a stable one re-settles level (plank ${transitions.join(', ')}); slow pushes move a sleeping box (${pushes.join(', ')}); every touched sleeper woke within one step`);
  }

  // TSS-13 extreme mass ratios: heavy-on-light stacks rest (bearing-contact mass-ratio cap), physics elsewhere intact
  {
    const scene = (ops: SceneDoc['layers'][number]['opinions']): SceneDoc => ({ schemaVersion: TITAN_SCENE_SCHEMA, name: 'ratio', layers: [{ id: 'set', opinions: ops }] });
    const cube = (path: string, y: number, mass: number, extra: Record<string, number> = {}) => ({ path, xform: { translation: [0, y, 0] as [number, number, number] }, physics: { mass, halfExtents: [0.25, 0.25, 0.25] as [number, number, number], ...extra } });
    const sinks: string[] = [];
    for (const ratio of [100, 300, 1000, 10000]) {
      const sim = simulatePhysics(scene([cube('/Light', 0.25, 1), cube('/Heavy', 0.75, ratio)]), lib, { steps: 600, sampleEvery: 60 });
      const lowest = Math.min(...sim.frames.map((f) => f.positions['/Light'][1]));
      const end = sim.frames[sim.frames.length - 1];
      assert.ok(lowest > 0.25 - 2e-3, `${ratio}:1 — the light box is never crushed toward the ground (lowest centre ${lowest.toFixed(4)}; it used to sink to ~0 at 10000:1)`);
      assert.ok(Math.abs(end.positions['/Light'][1] - 0.25) < 1e-3 && Math.abs(end.positions['/Heavy'][1] - 0.75) < 1e-3, `${ratio}:1 rests where placed (${end.positions['/Light'][1]}, ${end.positions['/Heavy'][1]})`);
      assert.ok(sim.settled, `${ratio}:1 settles`);
      sinks.push(`${ratio}:1 ${((0.75 - end.positions['/Heavy'][1]) * 1000).toFixed(2)} mm`);
    }
    const tower = simulatePhysics(scene([cube('/A', 0.25, 1), cube('/B', 0.75, 100), cube('/C', 1.25, 10000)]), lib, { steps: 600, sampleEvery: 600 });
    const top = tower.frames[tower.frames.length - 1].positions;
    assert.ok(tower.settled && [['/A', 0.25], ['/B', 0.75], ['/C', 1.25]].every(([p, y]) => Math.abs(top[p as string][1] - (y as number)) < 1e-3), `a 1/100/10000 kg tower rests and settles (${['/A', '/B', '/C'].map((p) => top[p][1]).join(', ')})`);
    const angle = (q: number[]) => 2 * Math.acos(Math.min(1, Math.abs(q[3])));
    for (const mass of [100, 1000]) {
      const plankOn = (x: number) => simulatePhysics(scene([
        { path: '/Support', xform: { translation: [0, 0.5, 0] }, physics: { mass: 0, halfExtents: [0.5, 0.5, 0.5] } },
        { path: '/Plank', xform: { translation: [0, 1.25, 0] }, physics: { mass: 1, halfExtents: [1, 0.25, 0.5] } },
        { path: '/Block', xform: { translation: [x, 1.7, 0] }, physics: { mass, halfExtents: [0.2, 0.2, 0.2] } },
      ]), lib, { steps: 900, sampleEvery: 900 });
      const tipped = plankOn(0.8); const held = plankOn(0.2);
      assert.ok(angle(tipped.frames[1].rotations['/Plank']) > 0.35, `${mass} kg past the edge still TOPPLES the 1 kg plank (the cap never props up an overhang)`);
      assert.ok(angle(held.frames[1].rotations['/Plank']) < 1e-3 && held.settled, `${mass} kg inside the support: the plank stays level and settles`);
    }
    const slide = buildPhysicsWorld(scene([cube('/H', 0.25, 1000, { friction: 0, restitution: 0 }), { ...cube('/L', 0.25, 1, { friction: 0, restitution: 0 }), xform: { translation: [0.7, 0.25, 0] as [number, number, number] } }]), lib);
    for (let i = 0; i < 5; i += 1) stepPhysics(slide);
    const H = slide.bodies.find((b) => b.path === '/H')!; const L = slide.bodies.find((b) => b.path === '/L')!;
    H.velocity = [1, 0, 0];
    for (let i = 0; i < 60; i += 1) stepPhysics(slide);
    const momentum = 1000 * H.velocity[0] + L.velocity[0];
    assert.ok(L.velocity[0] > 0.9 && Math.abs(momentum - 1000) < 5, `a 1000 kg box sliding into a 1 kg box keeps its momentum (${momentum.toFixed(2)} of 1000; light box ${L.velocity[0].toFixed(3)} m/s) — sideways contacts are not capped`);
    ok('TSS-13', `extreme mass ratios: heavy-on-light rests within 1 mm and settles (${sinks.join(', ')}); a 1/100/10000 kg tower settles; 100/1000 kg loads still topple an overhung plank and rest level inside it; sideways momentum exact`);
  }

  console.log(`TITAN_SCENE_SPINE_PASS ${passed}/13`);
  if (passed !== 13) process.exit(1);
}

main().catch((error) => { console.error(error); process.exit(1); });
