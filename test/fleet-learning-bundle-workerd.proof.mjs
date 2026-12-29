// Actual workerd proof for the learning-bundle route and the scheduled aggregation job.
// Runs the real Worker bundle (SQLite Durable Object, service RPC, R2 bucket) with fixture consent,
// plus the actual update-host handler for signed install status, and the real Mac client transport.
//   KINGMAKER_WORKER_TEST_DEPS=/path/to/package.json node test/fleet-learning-bundle-workerd.proof.mjs
import {createRequire} from 'node:module';import {fileURLToPath} from 'node:url';import {mkdtempSync,rmSync,mkdirSync,writeFileSync,readFileSync} from 'node:fs';import {tmpdir} from 'node:os';import {join,dirname} from 'node:path';import {generateKeyPairSync,randomBytes,randomUUID,sign,createHash} from 'node:crypto';import assert from 'node:assert/strict';
import {canonicalJson} from '../vendor/fleet/fleet-packet.mjs';
import {fleetTransport,installSecret,LEARNING_BUNDLE_DOMAIN} from '../lib/fleet-transport.mjs';
import {buildReusableSkillPacket} from '../lib/reusable-skill-policy.mjs';
const deps=process.env.KINGMAKER_WORKER_TEST_DEPS;if(!deps)throw Error('Existing Miniflare/esbuild dependency package required');const require=createRequire(deps),{Miniflare,convertV4MiniflareOptions}=require('miniflare'),{build}=require('esbuild');
const root=dirname(dirname(fileURLToPath(import.meta.url))),hash=x=>createHash('sha256').update(x).digest('hex');
const fleetKeys=generateKeyPairSync('ed25519'),certKeys=generateKeyPairSync('ec',{namedCurve:'prime256v1'}),pub=fleetKeys.publicKey.export({type:'spki',format:'pem'}),certPub=certKeys.publicKey.export({type:'spki',format:'pem'});
const entry=`import {createFleetWorkerForFixture} from './fleet-host/worker.js';export {FleetCoordinator} from './fleet-host/coordinator.mjs';export default createFleetWorkerForFixture(${JSON.stringify(certPub)});`;
const built=await build({stdin:{contents:entry,resolveDir:root},bundle:true,write:false,define:{'process.env.NODE_ENV':'"test"','process.env.KINGMAKER_DOUBLE_FIXTURE_GATE':'"1"'},format:'esm',platform:'browser',external:['node:*','cloudflare:workers']});
const decisions=new Map(),records=new Map(),calls=[],dirs=[];let revoked=false;
const authorityScript=`import{WorkerEntrypoint}from'cloudflare:workers';export class FleetAuthority extends WorkerEntrypoint{async evaluateFleetSharingEvidence(q){return (await this.env.TEST.fetch(new Request('https://fixture/',{method:'POST',body:JSON.stringify(q)}))).json();}}export default{fetch(){return new Response('',{status:404});}};`;
const mfOptions=convertV4MiniflareOptions({workers:[{name:'fleet',modules:true,script:built.outputFiles[0].text,compatibilityDate:'2026-09-01',compatibilityFlags:['nodejs_compat'],durableObjects:{FLEET_COORDINATOR:{className:'FleetCoordinator',useSQLite:true}},r2Buckets:{FLEET_BUNDLES:'fleet-bundles'},bindings:{FLEET_SIGNING_KEY:fleetKeys.privateKey.export({type:'pkcs8',format:'pem'}),FLEET_PUBLIC_KEY:pub},serviceBindings:{FLEET_AUTHORITY:{name:'authority',entrypoint:'FleetAuthority'}}},{name:'authority',modules:true,script:authorityScript,compatibilityDate:'2026-09-01',serviceBindings:{TEST:async request=>{const q=await request.json(),record=decisions.get(q.fleetInstallId);calls.push(q);const current=record&&!record.withdrawn&&['installId','deviceSha256','providerFingerprint','proofSha256'].every(k=>q[k]===record[k]);return Response.json(current?{current:true,nonce:q.nonce,verifiedAt:Date.now(),expiresAt:Date.now()+60000}:{current:false,nonce:q.nonce});}}}]});
mfOptions.workers[0].config.triggers=[{type:'scheduled',schedule:'17 * * * *'}];
mfOptions.unsafeTriggerHandlers=true;
const mf=new Miniflare(mfOptions);
const update=(await import('data:text/javascript;base64,'+readFileSync(join(root,'update-host/worker.js')).toString('base64'))).default;
const updateEnv={CERT_SIGNING_KEY:certKeys.privateKey.export({type:'pkcs8',format:'pem'}),DEVICES:{async get(k){if(k.startsWith('key:')){const d=records.get(k.slice(4));return d?{device:d,revoked}:null;}return null;}},RELEASES:{async get(){return{async json(){return {tag:'v4.5.3'};}};}}};
const network=[];const route=async(url,options)=>{network.push({url:String(url),headers:options.headers,body:options.body});const isStatus=String(url).startsWith('https://kingmaker-updates.robbiebrown2026.workers.dev/');return isStatus?update.fetch(new Request(url,options),updateEnv):mf.dispatchFetch(url,options);};
function client(){const state=mkdtempSync(join(tmpdir(),'fleet-learning-'));dirs.push(state);mkdirSync(join(state,'fleet'));writeFileSync(join(state,'fleet','fleet.json'),JSON.stringify({url:'https://fleet.test',publicKeyPem:pub}));const id='fi_'+randomBytes(16).toString('hex'),bearer=randomBytes(32).toString('hex'),keySha=hash(bearer),deviceSha256=hash(id),installId=randomUUID(),providerFingerprint='a'.repeat(64);records.set(keySha,deviceSha256);const claims={schema:'ronin.install-cert/1',issuer:'ronin-update-host',installId,deviceSha256,keySha,bundleId:'com.ronininc.solghost',releaseTag:'v4.5.3',issuedAt:new Date(Date.now()-1000).toISOString()},payload=JSON.stringify(claims),installCertificate={alg:'ES256',payload,sig:sign('sha256',Buffer.from(payload),certKeys.privateKey).toString('base64')};decisions.set(id,{installId,deviceSha256,providerFingerprint,proofSha256:hash(installSecret(state))});const enrollment={installCertificate,providerFingerprint,bearer};return {state,id,bearer,enrollment,t:fleetTransport({state,env:{},fetchImpl:route,readEnrollment:()=>enrollment,mayShare:()=>true})};}
const pref1=[{kind:'preference_stats',prefs:[{pref:'price_first',polarity:'always',n:5},{pref:'tone_warm',polarity:'always',n:3}]}];
const pref2=[{kind:'preference_stats',prefs:[{pref:'price_first',polarity:'always',n:19}]},{kind:'device_eval',suite:'boot-ready',passed:3,total:4,p50Ms:10,p95Ms:20}];
try{
 const r2=await mf.getR2Bucket('FLEET_BUNDLES');
 const a=client();
 assert.equal((await a.t.send(buildReusableSkillPacket({installationId:a.id,methodIds:['file-review']}))).ok,true);
 await r2.put(`incoming/${a.id}/a.json`,JSON.stringify(pref1));
 await r2.put(`incoming/${a.id}/b.json`,JSON.stringify(pref2));
 await r2.put(`incoming/${a.id}/bad.json`,'{"not":"artifacts"}');
 const agg=await mf.dispatchFetch('https://fleet.test/cdn-cgi/local/scheduled',{method:'POST'});
 assert.equal(agg.status,200);
 const stored=await r2.get(`bundles/${a.id}.json`);assert.ok(stored,'scheduled job wrote the bundle');
 const artifacts=JSON.parse(await stored.text());
 assert.deepEqual(artifacts[0].prefs,[{pref:'price_first',polarity:'always',n:20},{pref:'tone_warm',polarity:'always',n:3}]);
 assert.equal(artifacts.some(x=>x.kind==='device_eval'),true);
 const localPrefs=[{statement:'Always give me the price first? No, price first please.',polarity:'always'}];
 const got=await a.t.pullLearning(a.id,{localPreferences:localPrefs});
 assert.equal(got.verified,true);
 assert.deepEqual(got.adopted.map(x=>[x.pref,x.polarity,x.trial]),[['price_first','always','agrees-with-local']]);
 assert.equal(got.heldBack.some(x=>x.kind==='preference_stats'&&x.reason==='no-local-evidence'),true);
 assert.equal(got.heldBack.some(x=>x.kind==='device_eval'&&x.reason==='review-only'),true);
 const bundleCall=network.find(n=>n.url==='https://fleet.test/learning-bundle');
 assert.ok(bundleCall);assert.ok(!String(bundleCall.body).includes(a.bearer));
 const challengeCall=network.find(n=>n.url==='https://fleet.test/challenge'&&JSON.parse(n.body).operation==='bundle');
 assert.ok(challengeCall);
 const replay=await route('https://fleet.test/learning-bundle',{method:'POST',headers:bundleCall.headers,body:bundleCall.body});
 assert.equal(replay.status,403);
 const b=client();
 await assert.rejects(b.t.pullLearning(b.id,{localPreferences:localPrefs}),/FLEET_LEARNING_BUNDLE_UNAVAILABLE/);
 decisions.get(a.id).withdrawn=true;
 await assert.rejects(a.t.pullLearning(a.id,{localPreferences:localPrefs}),/FLEET_LEARNING_BUNDLE_UNAVAILABLE/);
 assert.equal((await a.t.forgetRemote(a.id)).ok,true);
 assert.equal(await r2.get(`bundles/${a.id}.json`),null);
 assert.equal(await r2.get(`incoming/${a.id}/a.json`),null);
 assert.ok(calls.every(q=>!('proof'in q)&&!('bearer'in q)));
 console.log(JSON.stringify({passed:true,runtime:'actual workerd Worker + SQLite Durable Object + R2 + service RPC + actual update-host handler',route:'POST /learning-bundle signed and verified by the real client; replay refused; missing or withdrawn bundle fails closed',aggregation:'scheduled job summed closed preference counts (5+19 capped 20), kept device_eval once, skipped invalid input, and forget cleared bundle and incoming objects',schema:LEARNING_BUNDLE_DOMAIN,noDeployment:true},null,2));
}finally{await mf.dispose();for(const d of dirs)rmSync(d,{recursive:true,force:true});}
