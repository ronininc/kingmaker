// Local Parakeet dispatch. A package declaring v3 must not silently run Whisper.
// The helper keeps microphone bytes on a pipe, uses bundled models only, and writes no audio files.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
const MODEL_ID='parakeet-tdt-0.6b-v3';
const MODEL_SHA='7e3a4c2f62e76c3d71e7069ded3bf8259c7ffde2bfd1c3ac0b0e535910f1679d';
const ENGINE='21da845be254c736aa7f02e68e0b5e129f8deb6f';
const MAX_INPUT_BYTES=16_000*2*120;
export function resolveVoiceTranscription(voice,{exists=existsSync,read=readFileSync}={}) {
  const legacy=()=>voice?.whisper&&voice?.sttModel&&exists(voice.whisper)&&exists(voice.sttModel)?{engine:'whisper-legacy'}:{engine:'unavailable'};
  if(!voice?.root) return legacy();
  const path=join(voice.root,'manifest.json');
  if(!exists(path))return legacy();
  let m;try{m=JSON.parse(read(path,'utf8'));}catch{return {engine:'unavailable'};}
  if(!m||typeof m!=='object'||Array.isArray(m))return {engine:'unavailable'};
  if(!Object.hasOwn(m,'parakeetV3'))return legacy();
  const p=m.parakeetV3;
  if(p?.modelId!==MODEL_ID||p.modelDigest!==MODEL_SHA||p.engineRevision!==ENGINE||p.localOnly!==true||p.inputProtocol!=='pcm-s16le-v1')return {engine:'unavailable'};
  const models=join(voice.root,'models','fluid-audio',MODEL_ID);
  const executable=join(voice.root,'stt','kingmaker-parakeet');
  for(const f of [executable,join(models,'Encoder.mlmodelc','weights','weight.bin'),join(models,'Decoder.mlmodelc','weights','weight.bin'),join(models,'parakeet-source-receipt.json')])if(!exists(f))return {engine:'unavailable'};
  return {engine:'parakeet-v3',models,executable};
}
export async function runParakeetPcm(executable,args,pcm,{spawnImpl=spawn,timeoutMs=30_000}={}){
  return await new Promise(resolve=>{
    let child;try{child=spawnImpl(executable,args,{stdio:['pipe','pipe','ignore']});}catch{resolve('');return;}
    let done=false,bytes=0;const out=[];
    const finish=(text='')=>{if(done)return;done=true;clearTimeout(timer);resolve(text);};
    const timer=setTimeout(()=>{try{child.kill('SIGKILL');}catch{} finish();},timeoutMs);
    child.on('error',()=>finish());
    child.stdout.on('data',chunk=>{
      bytes+=chunk.length;
      if(bytes>65536){try{child.kill('SIGKILL');}catch{} finish();return;}
      out.push(chunk);
    });
    child.on('close',code=>{
      if(code!==0)return finish();
      try{const text=JSON.parse(Buffer.concat(out).toString('utf8'))?.text;
        finish(typeof text==='string'?text.replace(/\s+/g,' ').trim().slice(0,12000):'');
      }catch{finish();}
    });
    child.stdin.on('error',()=>finish());
    child.stdin.end(pcm);
  });
}
export async function transcribeParakeetSamples(samples,choice,language,dispatch=runParakeetPcm){
  if(!(samples instanceof Int16Array)||samples.byteLength<320||samples.byteLength>MAX_INPUT_BYTES||choice?.engine!=='parakeet-v3')return '';
  const input=Buffer.alloc(samples.byteLength);
  for(let i=0;i<samples.length;i++)input.writeInt16LE(samples[i],i*2);
  try{return await dispatch(choice.executable,['--pcm-stdin',choice.models,['en','es'].includes(language)?language:'auto'],input);}
  catch{return '';}
  finally{input.fill(0);}
}
