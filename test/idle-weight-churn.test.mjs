import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createIdleWeightChurn, createMacIdleObserver, parseHidIdle, WEIGHT_IDLE_MS as TWO } from '../lib/idle-weight-churn.mjs';
const healthy = idleMs => ({ idleMs, acPower: true, pressureNormal: true, diskFreeBytes: 1e9, memoryFreeBytes: 1e9 });
function setup(run = async () => ({})) {
 let time = 0, sample = healthy(0), busy = false, calls = 0;
 const c = createIdleWeightChurn({ observe: async () => sample, now: () => time, pollMs: 60_000, busy: () => busy,
   run: x => { calls++; return run(x); } });
 return { c, calls: () => calls, set: x => { sample = x; }, busy: x => {busy=x;},
   tick: async (t, s = healthy(t)) => { time=t; sample=s; return c.tick(); },
   age: async () => { for (let t=0;t<=TWO;t+=60_000) await (time=t,sample=healthy(t),c.tick()); await Promise.resolve(); } };
}
test('two hours actual OS idle, local only, one attempt per episode', async () => {
 let args; const f=setup(async x=>{args=x;}); await f.age(); await f.c.settled(); assert.equal(f.calls(),1);
 assert.equal(args.localOnly,true); assert.equal(args.allowDownloads,false);
 await f.tick(TWO+60_000); assert.equal(f.calls(),1);
});
test('user activity aborts running work and resets idle episode', async () => {
 let signal; const f=setup(x=>new Promise(resolve=>{signal=x.signal;signal.addEventListener('abort',resolve,{once:true});}));
 await f.age(); assert.equal(f.calls(),1); await f.tick(TWO+60_000,healthy(0)); assert.equal(signal.aborted,true); await f.c.settled();
 await f.tick(TWO+120_000,healthy(60_000)); assert.equal(f.calls(),1);
});
for (const [name, patch] of [['battery',{acPower:false}],['unknown-power',{acPower:null}],['disk',{diskFreeBytes:0}],['memory',{memoryFreeBytes:0}],['pressure',{pressureNormal:false}],['unknown-activity',{idleMs:null}]]) {
 test(`${name} blocks and cancels`, async()=>{
  let signal; const f=setup(x=>new Promise(resolve=>{signal=x.signal;signal.addEventListener('abort',resolve,{once:true});}));
  await f.age(); await f.tick(TWO+60_000,{...healthy(TWO+60_000),...patch}); assert.equal(signal.aborted,true); await f.c.settled();
 });
}
test('sleep/clock jumps fail closed rather than treating missed time as observed idle', async()=>{
 const f=setup(); await f.tick(0); await f.tick(TWO); assert.equal(f.calls(),0); await f.tick(-1,healthy(TWO));assert.equal(f.calls(),0);
});
test('unknown observer cannot trigger; restart never trusts prior idle history', async()=>{
 const f=setup(); await f.tick(0,null); await f.tick(TWO,null); assert.equal(f.calls(),0);
 const g=setup(); await g.tick(0,healthy(TWO*10));assert.equal(g.calls(),0);
});
test('busy foreground blocks even if OS idle',async()=>{const f=setup();f.busy(true);await f.age();assert.equal(f.calls(),0);});
test('stop cancels and prevents future work',async()=>{
 let signal;const f=setup(x=>new Promise(resolve=>{signal=x.signal;signal.addEventListener('abort',resolve,{once:true});}));await f.age();f.c.stop();await f.c.settled();assert.equal(signal.aborted,true);await f.tick(TWO+60_000);assert.equal(f.calls(),1);
});
test('worker failure is not retried repeatedly',async()=>{const f=setup(async()=>{throw Error('failed');});await f.age();await f.c.settled();await f.tick(TWO+60_000);assert.equal(f.calls(),1);});
test('HID parsing and unavailable platform/probe fail closed',async()=>{
 assert.equal(parseHidIdle('"HIDIdleTime" = 123000000'),123);assert.equal(parseHidIdle(''),null);
 assert.equal(await createMacIdleObserver({directory:'.',hostPlatform:()=> 'linux'})(),null);
 assert.equal(await createMacIdleObserver({directory:'.',hostPlatform:()=> 'darwin',read:async()=>{throw Error('denied');}})(),null);
});
test('run deadline cancels a bounded idle attempt',async()=>{
 let signal;const f=setup(x=>new Promise(resolve=>{signal=x.signal;signal.addEventListener('abort',resolve,{once:true});}));await f.age();
 for(let t=TWO+60_000;t<=TWO+15*60_000;t+=60_000)await f.tick(t);
 assert.equal(signal.aborted,true);await f.c.settled();assert.equal(f.c.status().blocked,'run-deadline');
});
test('observer errors do not start jobs',async()=>{
 const c=createIdleWeightChurn({observe:async()=>{throw Error('no sensor');},run:()=>assert.fail('must not run')});
 await c.tick();assert.equal(c.status().blocked,'activity-unknown');
});
