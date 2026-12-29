// Pure host boundaries. Actual SQLite DO concurrency/storage tests live in
// fleet-coordinator-workerd.proof.mjs and must run for the release review.
import test from 'node:test';import assert from 'node:assert/strict';import {generateKeyPairSync,createHash} from 'node:crypto';
import worker,{signFleet,RECEIPT_DOMAIN} from '../fleet-host/worker.js';
import {receiptValid,createFleetBundleChallenge} from '../lib/fleet-transport.mjs';
import {buildReusableSkillPacket} from '../lib/reusable-skill-policy.mjs';import {METHOD_IDS,materializeReviewedMethod} from '../lib/reusable-skill-catalog.mjs';import {canonicalJson} from '../vendor/fleet/fleet-packet.mjs';
const keys=generateKeyPairSync('ed25519'),pub=keys.publicKey.export({type:'spki',format:'pem'}),priv=keys.privateKey.export({type:'pkcs8',format:'pem'}),id='fi_'+'a'.repeat(32),proof='b'.repeat(64);
const env={FLEET_PUBLIC_KEY:pub,FLEET_SIGNING_KEY:priv,FLEET:{get(){throw Error('KV fallback forbidden');},put(){throw Error('KV fallback forbidden');}},PACKETS:{put(){throw Error('R2 authorization fallback forbidden');}}};
const req=(path,body)=>new Request('https://fleet.test'+path,{method:body?'POST':'GET',headers:{'x-fleet-install':id,'x-fleet-proof':proof},...(body?{body:JSON.stringify(body)}:{})});
test('missing coordinator fails closed without KV/R2 authorization fallback',async()=>{
 const packet=buildReusableSkillPacket({installationId:id,methodIds:['file-review']});assert.equal((await worker.fetch(req('/challenge',{operation:'contribute',requestHash:'a'.repeat(64),certDigest:'b'.repeat(64)}),env)).status,503);assert.equal((await worker.fetch(req('/contribute',{packet,authorization:{}}),env)).status,403);assert.equal((await worker.fetch(req('/bundle',{nonce:'c'.repeat(64),authorization:{}}),env)).status,403);assert.equal((await worker.fetch(req('/forget',{}),env)).status,503);
});
test('host rejects hostile content with signed fixed refusal, no values echoed',async()=>{
 const packet=buildReusableSkillPacket({installationId:id,methodIds:['file-review']});packet.methods[0].instructions+='password: SECRET';packet.packetId='SECRET';const response=await worker.fetch(req('/contribute',{packet}),env);const body=await response.json();assert.equal(body.receipt.accepted,false);assert.equal(body.receipt.packetId,'invalid');assert.ok(!JSON.stringify(body).includes('SECRET'));assert.equal(receiptValid(body.receipt,{publicKeyPem:pub,installationId:id}),true);
 assert.equal((await worker.fetch(new Request('https://fleet.test/contribute',{method:'POST',body:'x'.repeat(262145)}),env)).status,413);
});
test('receipt pins and catalog verifier reject altered signatures/content/replay',async()=>{
 const unsigned={installationId:id,packetId:'fp_'+'a'.repeat(32),accepted:true};const receipt={...unsigned,signature:await signFleet(priv,RECEIPT_DOMAIN,unsigned)};assert.equal(receiptValid(receipt,{publicKeyPem:pub,installationId:id}),true);assert.equal(receiptValid({...receipt,accepted:false},{publicKeyPem:pub,installationId:id}),false);
 const c=createFleetBundleChallenge({publicKeyPem:pub,installationId:id}),methods=METHOD_IDS.map(materializeReviewedMethod),issuedAt=Date.now();const doc={schema:'kingmaker.fleet-bundle/1',installationId:id,nonce:c.nonce,issuedAt,expiresAt:issuedAt+60000,catalogHash:createHash('sha256').update(canonicalJson(methods)).digest('hex'),methods};const r={doc,signature:await signFleet(priv,'kingmaker.fleet-bundle/1',doc)};assert.equal(c.verify(r).verified,true);assert.throws(()=>c.verify(r),/REPLAY/);
 const other=createFleetBundleChallenge({publicKeyPem:pub,installationId:id});assert.throws(()=>other.verify(r),/UNTRUSTED/);
});

test('fleet verifier pin equals existing enrollment authority and fixture override is double gated',async()=>{
 const {readFileSync}=await import('node:fs');const {INSTALL_AUTHORITY_PUBLIC_KEY}=await import('../fleet-host/install-authority-key.mjs');const {createFleetWorkerForFixture}=await import('../fleet-host/worker.js');
 assert.equal(INSTALL_AUTHORITY_PUBLIC_KEY,readFileSync(new URL('../lib/ronin-install-cert-public.pem',import.meta.url),'utf8'));
 const old=process.env.NODE_ENV;delete process.env.NODE_ENV;try{assert.throws(()=>createFleetWorkerForFixture('fake'),/FIXTURE_TRUST_DISABLED/);}finally{if(old!==undefined)process.env.NODE_ENV=old;}
});

test('learning-bundle route signs closed artifacts for the bound install only, and fails closed',async()=>{
 const {sign,createPublicKey,verify}=await import('node:crypto');
 const {createFleetWorkerForFixture,validLearningArtifacts}=await import('../fleet-host/worker.js');
 const certKeys=generateKeyPairSync('ec',{namedCurve:'prime256v1'}),certPub=certKeys.publicKey.export({type:'spki',format:'pem'});
 const oldNode=process.env.NODE_ENV,oldGate=process.env.KINGMAKER_DOUBLE_FIXTURE_GATE;
 process.env.NODE_ENV='test';process.env.KINGMAKER_DOUBLE_FIXTURE_GATE='1';
 let fixture;try{fixture=createFleetWorkerForFixture(certPub);}finally{if(oldNode===undefined)delete process.env.NODE_ENV;else process.env.NODE_ENV=oldNode;if(oldGate===undefined)delete process.env.KINGMAKER_DOUBLE_FIXTURE_GATE;else process.env.KINGMAKER_DOUBLE_FIXTURE_GATE=oldGate;}
 const hex=x=>createHash('sha256').update(x).digest('hex');
 const claims={schema:'ronin.install-cert/1',issuer:'ronin-update-host',installId:'12345678-1234-1234-1234-123456789abc',deviceSha256:'d'.repeat(64),keySha:'e'.repeat(64),bundleId:'com.ronininc.solghost',releaseTag:'v4.6.4',issuedAt:new Date().toISOString()};
 const certPayload=JSON.stringify(claims),installCertificate={alg:'ES256',payload:certPayload,sig:sign('sha256',Buffer.from(certPayload),certKeys.privateKey).toString('base64')};
 const sec=Math.floor(Date.now()/1000),statusPayload=JSON.stringify({schema:'ronin.install-cert-status/1',issuer:'ronin-update-host',bundleId:claims.bundleId,installId:claims.installId,deviceSha256:claims.deviceSha256,keySha:claims.keySha,releaseTag:claims.releaseTag,certDigest:Buffer.from(hex(canonicalJson(installCertificate)),'hex').toString('base64url'),nonce:'c'.repeat(64),complete:true,current:true,revoked:false,issuedAt:sec,expiresAt:sec+120});
 const authorization={installCertificate,providerFingerprint:'a'.repeat(64),status:{alg:'ES256',payload:statusPayload,sig:sign('sha256',Buffer.from(statusPayload),certKeys.privateKey).toString('base64')}};
 const artifacts=[{kind:'preference_stats',prefs:[{pref:'price_first',polarity:'always',n:5}]}];
 const authority={evaluateFleetSharingEvidence:async({nonce})=>({current:true,nonce,verifiedAt:Date.now(),expiresAt:Date.now()+60000})};
 const ops=[];
 const coordinator={getByName:()=>({operate:async(input)=>{ops.push(input);return {status:200};}})};
 const store=(value,key=`bundles/${id}.json`)=>({get:async k=>k===key?{text:async()=>typeof value==='string'?value:JSON.stringify(value)}:null});
 const base={...env,FLEET_AUTHORITY:authority,FLEET_COORDINATOR:coordinator};
 const nonce='f'.repeat(64);
 const res=await fixture.fetch(req('/learning-bundle',{nonce,authorization}),{...base,FLEET_BUNDLES:store(artifacts)});
 assert.equal(res.status,200);
 const {doc,signature}=await res.json();
 assert.equal(doc.schema,'kingmaker.fleet-learning/1');assert.equal(doc.installationId,id);assert.equal(doc.nonce,nonce);
 assert.deepEqual(doc.artifacts,artifacts);assert.equal(doc.bundleHash,hex(canonicalJson(artifacts)));
 assert.equal(doc.expiresAt,doc.issuedAt+60000);
 assert.equal(verify(null,Buffer.from('kingmaker.fleet-learning/1:'+canonicalJson(doc)),createPublicKey(pub),Buffer.from(signature,'base64')),true);
 assert.equal(ops.length,1);assert.equal(ops[0].operation,'bundle');assert.equal(ops[0].nonce,'c'.repeat(64));assert.equal(ops[0].requestHash,hex(canonicalJson({nonce})));assert.equal(ops[0].targetKey,hex(pub.trim()));
 assert.equal((await fixture.fetch(req('/learning-bundle',{nonce,authorization}),base)).status,503);
 const withStore=async(opts,body={nonce,authorization})=>(await fixture.fetch(req('/learning-bundle',body),{...base,FLEET_BUNDLES:store(artifacts),...opts})).status;
 assert.equal(await withStore({}, {nonce,authorization:undefined}),400);
 assert.equal(await withStore({}, {nonce:'short',authorization}),400);
 assert.equal(await withStore({FLEET_AUTHORITY:undefined}),403);
 assert.equal(await fixture.fetch(req('/learning-bundle',{nonce,authorization}),{...base,FLEET_BUNDLES:store(artifacts,'bundles/other.json')}).then(r=>r.status),503);
 assert.equal(await fixture.fetch(req('/learning-bundle',{nonce,authorization}),{...base,FLEET_BUNDLES:store([{kind:'lora_delta',bytes:'x'}])}).then(r=>r.status),503);
 assert.equal(await fixture.fetch(req('/learning-bundle',{nonce,authorization}),{...base,FLEET_BUNDLES:store('not json')}).then(r=>r.status),503);
 assert.equal(await fixture.fetch(req('/learning-bundle',{nonce,authorization}),{...base,FLEET_BUNDLES:store('x'.repeat(40000))}).then(r=>r.status),503);
 assert.equal(validLearningArtifacts(artifacts),true);assert.equal(validLearningArtifacts(Array(65).fill(artifacts[0])),false);
});

test('scheduled aggregation sums closed preference counts, keeps closed artifacts, skips bad input, and forget clears stored bundles',async()=>{
 const {aggregateLearningArtifacts,runLearningAggregation,validLearningArtifacts}=await import('../fleet-host/worker.js');
 const pref1=[{kind:'preference_stats',prefs:[{pref:'price_first',polarity:'always',n:5},{pref:'tone_warm',polarity:'always',n:3}]}];
 const pref2=[{kind:'preference_stats',prefs:[{pref:'price_first',polarity:'always',n:19}]},{kind:'device_eval',suite:'boot-ready',passed:3,total:4,p50Ms:10,p95Ms:20}];
 const agg=aggregateLearningArtifacts([pref1,pref2,[{kind:'lora_delta'}]]);
 assert.equal(agg[0].kind,'preference_stats');
 assert.deepEqual(agg[0].prefs,[{pref:'price_first',polarity:'always',n:20},{pref:'tone_warm',polarity:'always',n:3}]);
 assert.equal(agg.some(a=>a.kind==='device_eval'),true);
 assert.deepEqual(aggregateLearningArtifacts([[{kind:'lora_delta'}]]),[]);
 const store=new Map([['incoming/'+id+'/a.json',JSON.stringify(pref1)],['incoming/'+id+'/b.json',JSON.stringify(pref2)],['incoming/'+id+'/bad.json','{"not":"artifacts"}'],['incoming/not-an-install/x.json',JSON.stringify(pref1)]]);
 const puts=[];
 const bucket={list:async({prefix=''})=>({objects:[...store.keys()].filter(k=>k.startsWith(prefix)).map(key=>({key,size:store.get(key).length}))}),get:async key=>{const v=store.get(key);return v===undefined?null:{text:async()=>v};},put:async(key,value)=>{puts.push(key);store.set(key,value);},delete:async key=>{store.delete(key);}};
 const r=await runLearningAggregation({FLEET_BUNDLES:bucket});
 assert.deepEqual(r,{ok:true,incoming:4,bundles:1});
 assert.deepEqual(puts,[`bundles/${id}.json`]);
 const bundle=JSON.parse(store.get(`bundles/${id}.json`));
 assert.equal(validLearningArtifacts(bundle),true);
 assert.deepEqual(await runLearningAggregation({}),{ok:false,reason:'learning bundle store unavailable'});
 assert.equal(typeof worker.scheduled,'function');
 const envForget={...env,FLEET_COORDINATOR:{getByName:()=>({operate:async()=>({status:200,packets:0})})},FLEET_BUNDLES:bucket};
 const fr=await worker.fetch(req('/forget',{}),envForget);
 assert.equal(fr.status,200);
 assert.equal(store.has(`bundles/${id}.json`),false);
 assert.equal([...store.keys()].some(k=>k.startsWith(`incoming/${id}/`)),false);
});
