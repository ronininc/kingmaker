import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createConnectedPluginCatalog} from '../lib/connected-plugin-catalog.mjs';
const item={kind:'local-tool-plugin',state:'admitted',library:'ronin-skill-library',id:'vite-local',version:'8.4.2',
 name:'Vite Builder',description:'Build static projects locally',repository:'https://github.com/vitejs/vite',
 sourceCommit:'a'.repeat(40),packageSha256:'b'.repeat(64),action:'build-static-app'};
const seed=()=>{
 const calls=[];let row=item,installed=true,receiptSha=item.packageSha256;return {calls,setRow:x=>{row=x;},setInstalled:x=>{installed=x;},setSha:x=>{receiptSha=x;},
 api:createConnectedPluginCatalog({readVerifiedCatalog:async()=>[item,{...item,library:'kingmaker-brain-library'},
  {...item,id:'unsafe',state:'draft'},{...item,id:'paid-help',kind:'paid-service'}],
  resolveVerifiedCatalogEntry:async()=>row,isConnectedRepo:async()=>true,requestLauncherInstall:async({entry})=>(calls.push('install'),{...entry,state:installed?'installed':'failed'}),
  verifyInstalled:async({record})=>(calls.push('confirm'),{...record,packageSha256:receiptSha,installationId:randomUUID(),signatureVerified:true}),
  drive:async({request})=>(calls.push('drive'),{verified:true,output:request})})};
};
test('both source libraries project approved tools without listing paid enrollment',async()=>{
 const s=seed();const list=await s.api.list();
 assert.deepEqual(list.map(x=>x.sourceLabel),['Ronin Skill Library','Kingmaker Brain Library']);
 assert.ok(list.every(x=>x.installRequiresSelection));
});
test('owner selection installs, verifies receipt and only then drives the exact package',async()=>{
 const s=seed(),[entry]=await s.api.list();
 const input={conversation:randomUUID(),entry,request:'Build a static app.'};
 assert.equal((await s.api.select({...input,actionSource:'chat-attachment'})).state,'selection-required');
 assert.deepEqual(await s.api.select({...input,actionSource:'owner-shared-skills-selection'}),{state:'driven',output:'Build a static app.'});
 assert.deepEqual(s.calls,['install','confirm','drive']);
});
test('failed or wrong install stops before driving',async()=>{
 const s=seed(),[entry]=await s.api.list(),input={conversation:randomUUID(),entry,request:'Build a static app.',actionSource:'owner-shared-skills-selection'};
 s.setInstalled(false);
 assert.equal((await s.api.select(input)).state,'install-not-confirmed');
 s.setInstalled(true);s.setSha('c'.repeat(64));
 assert.equal((await s.api.select(input)).state,'install-not-verified');assert.ok(!s.calls.includes('drive'));
 s.setRow({...item,state:'revoked'});assert.equal((await s.api.select(input)).state,'catalog-changed');
});
test('selection rejects a non-string identity without invoking the installer',async()=>{
 const s=seed(),[entry]=await s.api.list();
 const input={conversation:[randomUUID()],entry,request:'Build a static app.',actionSource:'owner-shared-skills-selection'};
 assert.equal((await s.api.select(input)).state,'selection-required');
 assert.deepEqual(s.calls,[]);
});
