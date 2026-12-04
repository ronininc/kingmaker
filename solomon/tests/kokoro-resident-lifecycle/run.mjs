import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { createKokoroRunner } from '../../desktop/packaged-speech-runners.mjs';
const tick = () => new Promise(r => setTimeout(r, 0));
function harness(options={}) {
  const children=[];
  const runner=createKokoroRunner({ttsExecutable:'injected-worker',ttsModel:'injected-model',ttsVoices:'injected-voices',loadTimeoutMs:100,synthTimeoutMs:1000,
    modelStream(){const stream=new PassThrough();queueMicrotask(()=>stream.end('fixture-model'));return stream;},...options,spawn() {
    const child=new EventEmitter(); child.stdout=new PassThrough(); child.stderr=new PassThrough();
    child.writes=[]; child.stdin={write(line){child.writes.push(JSON.parse(line));}};
    child.killed=false; child.kill=()=>{child.killed=true;queueMicrotask(()=>child.emit('exit',0));};
    child.event=e=>child.stdout.write(JSON.stringify(e)+'\n');
    children.push(child);return child;
  }});
  return {runner,children};
}
{
  const stream=new PassThrough();
  const h=harness({modelStream:()=>stream,loadTimeoutMs:1000});
  const warm=h.runner.warm();h.children[0].event({event:'tts.ready'});
  const pending=h.runner.synthesize({request:request('hash-wait'),generation:1});await tick();
  assert.equal(h.children[0].writes.length,0);
  const at=Date.now();h.runner.cancel(2);
  assert.equal((await pending).reason,'superseded');assert.ok(Date.now()-at<200);
  stream.end('fixture-model');await warm;
  h.runner.dispose();console.log('PASS cancellation stays responsive while model fingerprint streams, before synthesis starts');
}
{
  const h=harness({synthTimeoutMs:20});const warm=h.runner.warm();h.children[0].event({event:'tts.ready'});await warm;
  const pending=h.runner.synthesize({request:request('late'),generation:1});await tick();
  // Simulate the data callback running before an overdue timeout callback.
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,40);
  h.children[0].event({event:'tts.synthesized',samples:24000,rms:0.1,sampleRate:24000});
  assert.equal((await pending).reason,'synth_timeout');assert.equal(h.children[0].killed,true);
  h.runner.dispose();console.log('PASS a late success is rejected even when data dispatch beats an overdue timer');
}
function request(cueId) { return {cueId,responseId:'reply',text:'This is a bounded synthesis test.',sequence:1}; }
{
  const h=harness();
  const stale=h.runner.synthesize({request:request('old'),generation:1}); await tick();
  h.runner.cancel(2);
  assert.equal((await stale).reason,'superseded');
  h.children[0].event({event:'tts.ready'});
  assert.equal(h.children[0].writes.length,0);
  const fresh=h.runner.synthesize({request:request('new'),generation:2}); await tick();
  assert.equal(h.children[0].writes.length,1);
  assert.match(h.children[0].writes[0].out,/new/);
  h.children[0].event({event:'tts.error',reason:'test_complete'});await fresh;
  h.runner.dispose();
  console.log('PASS cancel during model loading promptly abandons old turn; next turn reuses worker');
}
{
  const h=harness(); const warm=h.runner.warm(); h.children[0].event({event:'tts.ready'});await warm;
  const pending=h.runner.synthesize({request:request('active'),generation:1});await tick();
  const queued=h.runner.synthesize({request:request('queued'),generation:1});
  const at=Date.now();h.runner.dispose();
  assert.equal((await pending).reason,'disposed');
  assert.equal((await queued).reason,'disposed');
  assert.ok(Date.now()-at<200);assert.equal(h.children.length,1);assert.equal(h.children[0].killed,true);
  assert.equal((await h.runner.warm()).reason,'disposed');assert.equal(h.children.length,1);
  console.log('PASS dispose settles active and queued calls immediately and cannot respawn');
}
{
  const h=harness({loadTimeoutMs:20});
  assert.equal((await h.runner.warm()).ok,false);assert.equal(h.children[0].killed,true);
  const warm=h.runner.warm();h.children[1].event({event:'tts.ready'});assert.equal((await warm).ok,true);
  h.runner.dispose();console.log('PASS model-load timeout reaps failed worker; later warm gets a fresh worker');
}
{
  const h=harness();const warm=h.runner.warm();h.children[0].event({event:'tts.ready'});await warm;
  const old=h.runner.synthesize({request:request('cancel-active'),generation:1});await tick();
  h.runner.cancel(2);assert.equal((await old).reason,'superseded');assert.equal(h.children[0].killed,true);
  const fresh=h.runner.synthesize({request:request('replacement'),generation:2});await tick();
  h.children[0].event({event:'tts.ready'});h.children[0].event({event:'tts.error',reason:'stale'});h.children[0].emit('exit',0);
  assert.equal(h.children[1].writes.length,0);
  h.children[1].event({event:'tts.ready'});await tick();assert.equal(h.children[1].writes.length,1);
  h.children[1].event({event:'tts.error',reason:'fresh-result'});assert.equal((await fresh).reason,'fresh-result');
  h.runner.dispose();console.log('PASS late output and exit from cancelled worker cannot settle replacement turn');
}
