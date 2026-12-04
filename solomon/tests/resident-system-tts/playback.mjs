import assert from 'node:assert/strict';
import { buildLiveSpeechRunners } from '../../desktop/packaged-speech-live-runners.mjs';
if (process.platform !== 'darwin') { console.log('SKIP macOS renderer playback'); process.exit(0); }
const sent=[];
const runners=buildLiveSpeechRunners({paths:{},sendToRenderer:(channel,value)=>sent.push({channel,value}),getVoicePreferences:()=>({})});
try {
 for(const outcome of ['ended','failed','cancelled']) {
  let resolved=false;
  const result=runners.playback.play({cueId:'cue',result:{responseId:'response',nativeText:'Evidence ready.',durationMs:1}}).then(r=>{resolved=true;return r;});
  assert.equal(runners.playback.reportRendererPlayback({cueId:'foreign',responseId:'response',status:'started'}),false);
  assert.equal(runners.playback.reportRendererPlayback({cueId:'cue',responseId:'response',status:'ended'}),false);
  // The old duration-based success fired after ~1 sec regardless of audibility.
  await new Promise(resolve=>setTimeout(resolve,1100));
  assert.equal(resolved,false,'Do not claim successful speech from a duration timer');
  if(outcome==='cancelled')runners.playback.stop({reason:'test_interrupt'});
  else {
   assert.equal(runners.playback.reportRendererPlayback({cueId:'cue',responseId:'response',status:'started'}),true);
   assert.equal(runners.playback.reportRendererPlayback({cueId:'cue',responseId:'response',status:outcome}),true);
  }
  const done=await result;
  assert.equal(done.ok,outcome==='ended');
  assert.equal(done.audible===true,outcome==='ended');
 }
 console.log('PASS native playback: actual start/end, wrong/stale receipts, failure, interruption, no timer success');
} finally { runners.playback.stop();runners.kokoro.dispose?.();runners.stt.dispose?.(); }
