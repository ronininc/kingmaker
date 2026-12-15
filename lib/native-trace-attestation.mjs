import { createHash, verify } from 'node:crypto';
const actors = ['kingmaker','hermes','hands-of-horus','openbot','solomon'];
const digest = s => createHash('sha256').update(s).digest('hex');
const isSha = s => typeof s === 'string' && /^[0-9a-f]{64}$/.test(s);
const isId = s => typeof s === 'string' && /^[a-z0-9:_-]{8,96}$/i.test(s);
export function attestationBytes(a) {
  return Buffer.from(JSON.stringify(['studio-native-routing-attestation/1',a.actor,a.tenant,a.orderId,
    a.runId,a.eventSha,a.runtimeSha,a.observationSha,a.observedAt]));
}
export function createNativeTraceAuthenticator({tenant,orderId,runId,expected,now=Date.now,maxAgeMs=180000}) {
  if (![tenant,orderId,runId].every(isId) || !expected || !Number.isInteger(maxAgeMs) || maxAgeMs<1 || maxAgeMs>180000)
    throw new Error('BAD_ATTESTATION_SCOPE');
  const publicKeys=new Set(), runtime=Object.create(null);
  for(const [role,r] of Object.entries(expected)) {
    if(!actors.includes(role)||!isSha(r?.runtimeSha)||r?.publicKey?.type!=='public'||r.publicKey.asymmetricKeyType!=='ed25519') throw new Error('UNVERIFIED_ROLE_CONFIGURATION');
    const pin=digest(r.publicKey.export({type:'spki',format:'der'}));
    if(publicKeys.has(pin)) throw new Error('SHARED_ROLE_KEY');
    publicKeys.add(pin); runtime[role]={publicKey:r.publicKey,runtimeSha:r.runtimeSha};
  }
  if (!runtime.kingmaker) throw new Error('NO_PINNED_KINGMAKER');
  return (e,eventSha,mode)=>{
    const a=e?.attestation, pin=runtime[e?.actor];
    const at=now();
    if(mode!=='native-observed'||!a||!pin||a.actor!==e.actor||a.tenant!==tenant||e.tenant!==tenant||
       a.orderId!==orderId||e.orderId!==orderId||a.runId!==runId||!isSha(eventSha)||a.eventSha!==eventSha||
       a.runtimeSha!==pin.runtimeSha||!isSha(a.observationSha)||!Number.isSafeInteger(a.observedAt)||
       a.observedAt>at||at-a.observedAt>maxAgeMs||typeof a.signature!=='string') return false;
    try{return verify(null,attestationBytes(a),pin.publicKey,Buffer.from(a.signature,'base64url'));}
    catch{return false;}
  };
}
