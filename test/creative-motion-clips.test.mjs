import test from 'node:test';
import assert from 'node:assert/strict';
import {compileCreativeMotion,verifyCreativeMotion,CREATIVE_MOTION_CATALOG} from '../lib/creative-motion-clips.mjs';
const bindings={KeyW:'neutral-step-v1',KeyD:'neutral-turn-v1',Space:'neutral-idle-v1'};
const sequence=['KeyW','KeyD','Space','KeyD','KeyW'];
const near=(a,b)=>assert.ok(Math.abs(a-b)<1e-6,[a,b]);
test('three clips are separately named and each publishes local root, entry/exit and blend timing',()=>{
 const p=compileCreativeMotion({bindings,sequence:['KeyD']});
 assert.equal(CREATIVE_MOTION_CATALOG.length,3);
 assert.equal(p.events[0].clipId,'neutral-turn-v1');
 for(const clip of p.clips){
  assert.equal(clip.entryPose,clip.exitPose);
  assert.equal(clip.blend.kind,'stand-hold-no-overlap');
  assert.equal(p.clipSamples[clip.id].length,clip.frames);
  assert.equal(verifyCreativeMotion(p.clipSamples[clip.id]).authoredPoseContinuity,true);
 }
});
test('arbitrary permutations keep authored joins and physically planted anchors',()=>{
 for(const seq of [sequence,[...sequence].reverse(),['KeyD','KeyD','KeyW'],Array(24).fill('KeyW'),Array(21).fill('KeyD')]){
  const p=compileCreativeMotion({bindings,sequence:seq});
  assert.equal(p.events.length,seq.length);assert.deepEqual(p.continuity.warnings,[]);
  assert.ok(p.continuity.maxPlantedSlide<1e-6);
 }
});
test('root follows reordered yaw; rebound virtual controls preserve equivalent output',()=>{
 const a=compileCreativeMotion({bindings,sequence:['KeyD','KeyW']});
 const b=compileCreativeMotion({bindings,sequence:['KeyW','KeyD']});
 const c=compileCreativeMotion({bindings:{Action1:bindings.KeyD,Action3:bindings.KeyW},sequence:['Action1','Action3']});
 assert.notDeepEqual(a.samples.at(-1).root,b.samples.at(-1).root);assert.deepEqual(a.samples,c.samples);
 near(a.samples.at(-1).root[1],Math.cos(Math.PI/4)*.52);near(b.samples.at(-1).root[1],.52);
});
test('detect tangible foot slide and pose jumps; reject broad controls, commands or media',()=>{
 const p=compileCreativeMotion({bindings,sequence:['Space','KeyW']});
 const x=structuredClone(p.samples);x[1].feet.left.position[0]+=.20;
 const result=verifyCreativeMotion(x);
 assert.ok(result.warnings.some(w=>w.check==='planted-foot-slide'));
 assert.ok(result.warnings.some(w=>w.check==='pose-jump'));
 assert.throws(()=>compileCreativeMotion({bindings:{...bindings,CommandExec:'neutral-turn-v1'},sequence}),/CONTROL_BINDINGS/);
 assert.throws(()=>compileCreativeMotion({bindings,sequence,reference:'/private/image.png'}),/CONTROL_BINDINGS/);
});
