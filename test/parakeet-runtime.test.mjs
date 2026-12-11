import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveVoiceTranscription, transcribeParakeetSamples } from '../lib/parakeet-runtime.mjs';
import { transcribeVoiceSamples } from '../lib/voice.mjs';
const voice={root:'/bundled/voice',whisper:'/not-run/whisper',sttModel:'/not-run/model'};
const valid={
  modelId:'parakeet-tdt-0.6b-v3',
  modelDigest:'7e3a4c2f62e76c3d71e7069ded3bf8259c7ffde2bfd1c3ac0b0e535910f1679d',
  engineRevision:'21da845be254c736aa7f02e68e0b5e129f8deb6f',
  localOnly:true,inputProtocol:'pcm-s16le-v1',
};
const choose=(p,exists=()=>true)=>resolveVoiceTranscription(voice,{exists,read:()=>JSON.stringify(p)});
test('exact, local, declared Parakeet wins; missing or mismatched v3 fails closed instead of Whisper',()=>{
  assert.equal(choose({parakeetV3:valid}).engine,'parakeet-v3');
  assert.equal(choose({}).engine,'whisper-legacy');
  assert.equal(choose({parakeetV3:valid},p=>!p.endsWith('kingmaker-parakeet')).engine,'unavailable');
  for(const [key,wrong] of [['inputProtocol','audio-file'],['modelDigest','x'],['engineRevision','x'],['localOnly',false]])assert.equal(choose({parakeetV3:{...valid,[key]:wrong}}).engine,'unavailable');
  assert.equal(choose({parakeetV3:null}).engine,'unavailable');
});
test('mocked selector stays memory-only and clears copied bytes without launching a helper',async()=>{
  let seen;
  const dummy=new Int16Array(160);dummy[0]=33;
  const result=await transcribeVoiceSamples(dummy,voice,{language:'es',lookup:()=>choose({parakeetV3:valid}),parakeetDispatch:async (exe,args,bytes)=>{
    assert.equal(exe,'/bundled/voice/stt/kingmaker-parakeet');
    assert.deepEqual(args,['--pcm-stdin','/bundled/voice/models/fluid-audio/parakeet-tdt-0.6b-v3','es']);
    assert.equal(bytes.readInt16LE(0),33);seen=bytes;return 'mock result';
  }});
  assert.equal(result,'mock result');assert.equal(seen.every(x=>x===0),true);assert.equal(dummy[0],33);
  assert.equal(await transcribeParakeetSamples(new Int16Array(160),{engine:'unavailable'},'en',()=>assert.fail()),'');
});
