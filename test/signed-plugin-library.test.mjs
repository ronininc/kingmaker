import {test} from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync, sign, randomUUID} from 'node:crypto';
import {createSignedPluginLibraries,toLauncherAssetRows} from '../lib/signed-plugin-library.mjs';
import {createConnectedPluginCatalog} from '../lib/connected-plugin-catalog.mjs';

const libraries=['ronin-skill-library','kingmaker-brain-library'];
const repo='https://github.com/vitejs/vite';
const now=1796800000000;
function fixture() {
 const sources={}, replace={}, doc={};
 for(const library of libraries) {
  const {privateKey,publicKey}=generateKeyPairSync('ed25519');
  doc[library]={schema:'ronin.plugin-catalog/1',library,sequence:2,issuedAtMs:now-1000,expiresAtMs:now+10000,entries:[
   {library,id:'vite-builder',version:'8.4.2',kind:'local-tool-plugin',state:'admitted',name:'Vite Builder',
    description:'Build a static app locally',repository:repo,sourceCommit:'a'.repeat(40),packageSha256:'b'.repeat(64),
    action:'build-static-app'},
  ]};
  const envelope=(data) => {
   const payload=Buffer.from(JSON.stringify(data));
   return {payload,signature:sign(null,Buffer.concat([Buffer.from('ronin.plugin-catalog/1\0'),payload]),privateKey)};
  };
  let wire=envelope(doc[library]);
  replace[library]=(data, mutate=x=>x)=>{wire=mutate(envelope(data));};
  sources[library]={repositories:[repo],publicKeyPem:publicKey.export({type:'spki',format:'pem'}),read:async()=>wire};
 }
 const installed=[];
 const api=createConnectedPluginCatalog({
  ...createSignedPluginLibraries({sources,now:()=>now}),
  requestLauncherInstall:async({entry})=>{installed.push(entry);return {...entry,state:'installed'};},
  verifyInstalled:async({record})=>({...record,signatureVerified:true,installationId:randomUUID()}),
  drive:async({entry})=>({verified:true,output:entry.id}),
 });
 return {api,replace,doc,installed};
}
test('both clients see the same source, version and description; Launcher JS gets no repo details',async()=>{
 const f=fixture();
 const kingmakerRows=await f.api.list();
 const launcherRows=toLauncherAssetRows(await f.api.list());
 assert.deepEqual(launcherRows.map(r=>[r.sourceLibrary,r.id,r.version,r.description]),
  kingmakerRows.map(r=>[r.sourceLibrary,r.id,r.version,r.description]));
 assert.deepEqual(launcherRows.map(r=>r.sourceLibrary),libraries);
 assert.ok(launcherRows.every(r=>r.verified&&!r.repository&&!r.packageSha256));
});
test('tampering, expired feed, foreign library and duplicate identity fail closed',async()=>{
 const library=libraries[0];
 for(const [change,mutate,error] of [
  [d=>d,w=>({...w,payload:Buffer.concat([w.payload,Buffer.from(' ')])}),/signature/],
  [d=>({...d,expiresAtMs:now}),w=>w,/metadata/],
  [d=>({...d,library:libraries[1]}),w=>w,/metadata/],
  [d=>({...d,entries:[...d.entries,...d.entries]}),w=>w,/duplicate/],
 ]) {
  const f=fixture();
  f.replace[library](change(f.doc[library]),mutate);
  await assert.rejects(f.api.list(),error);
 }
});
test('selection rechecks signed catalog and denies changed, revoked, or rolled-back entries',async()=>{
 const library=libraries[0];
 for(const [sequence, patch, expected] of [
  [3,{packageSha256:'f'.repeat(64)},null],
  [3,{state:'revoked'},null],
  [1,{},/rollback/],
  [2,{description:'Reissued without increment'},/equivocation/],
 ]) {
  const f=fixture(),[entry]=await f.api.list(),d=f.doc[library];
  const selection={entry,request:'Build a calculator',conversation:randomUUID(),actionSource:'owner-shared-skills-selection'};
  f.replace[library]({...d,sequence,entries:[{...d.entries[0],...patch}]});
  if(expected) await assert.rejects(f.api.select(selection),expected);
  else assert.equal((await f.api.select(selection)).state,'catalog-changed');
  assert.deepEqual(f.installed,[]);
 }
});
