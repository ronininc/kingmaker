import {verify} from 'node:crypto';
const fields=['tenant','call','handoff','stage','conversation','textSha256','generatedId','expires'];
export const leaseBytes = x => Buffer.from(JSON.stringify(fields.map(k=>x[k])));
export function signedCheckpoint({binding, signer, leaseFor, serial, openJev, kev, kevOn=false, now=Date.now}){
 const used=new Set();
 for(const k of ['tenant','call','handoff','conversation','textSha256'])if(typeof binding?.[k]!=='string'||!binding[k])throw Error('binding missing');
 const expected=Object.freeze({...binding});
 return async e=>{
  if(!['intake','return'].includes(e.stage)||used.has(e.stage)||e.conversation!==expected.conversation||
    e.textSha256!==expected.textSha256||typeof e.generatedId!=='string'||!e.generatedId)throw Error('bad checkpoint');
  // Reserve stage before any asynchronous step; no retries within this job.
  used.add(e.stage);
  const x=await leaseFor(Object.freeze({...expected,...e}));
  if(!x || !Number.isSafeInteger(x.expires) || x.expires<=now() || x.expires-now()>30000 ||
     ['tenant','call','handoff','conversation','textSha256'].some(k=>x[k]!==expected[k]) ||
     x.stage!==e.stage||x.generatedId!==e.generatedId||!verify(null,leaseBytes(x),signer,Buffer.from(x.signature,'base64')))
     throw Error('lease invalid');
  const scope=Object.freeze(Object.fromEntries(fields.map(k=>[k,x[k]])));
  // A supervisor must own admission and positive empty-slot attestation before
  // and after each callback; permit neither retention nor parallel residency.
  const jev=await serial.runExclusive('open-jev',scope,()=>openJev(scope));
  if(jev?.ok!==true)throw Error('Open JEV held');
  if(kevOn){
   const kv=await serial.runExclusive('kev',scope,()=>kev(scope));
   if(kv?.ok!==true)throw Error('Kev held');
  }
  return {rankable:false};
 };
}
