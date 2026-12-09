import {test} from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,sign} from 'node:crypto';
import {mkdir,mkdtemp,rm,writeFile,symlink} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createDesktopSharedAssets} from '../lib/desktop-shared-assets.mjs';
const sources=['ronin-skill-library','kingmaker-brain-library'];
const repo='https://github.com/vitejs/vite',stamp=1796800000000;
async function fixture(t) {
 const state=await mkdtemp(join(tmpdir(),'km-desktop-shared-assets-'));
 t.after(()=>rm(state,{recursive:true,force:true}));
 const policyFile=join(state,'policy.json'),root=join(state,'verified-plugin-libraries');
 await mkdir(root);
 const policy=[], update=[], paths=[];
 for (const library of sources) {
  const {publicKey,privateKey}=generateKeyPairSync('ed25519');
  policy.push({library,key_base64:publicKey.export({type:'spki',format:'der'}).subarray(-32).toString('base64'),repositories:[repo]});
  const path=join(root,library+'.json');paths.push(path);
  const entry={library,id:'vite-builder',name:'Vite Builder',description:'Build static apps locally',kind:'local-tool-plugin',state:'admitted',
   version:'8.4.2',repository:repo,sourceCommit:'a'.repeat(40),packageSha256:'b'.repeat(64),action:'build-static-app'};
  const write=async (sequence,patch={})=>{
   const data={schema:'ronin.plugin-catalog/1',library,sequence,issuedAtMs:stamp-1000,expiresAtMs:stamp+1000,
    entries:[{...entry,...patch},{...entry,id:'paid',kind:'paid-service'}]};
   const payload=Buffer.from(JSON.stringify(data));
   const signature=sign(null,Buffer.concat([Buffer.from('ronin.plugin-catalog/1\0'),payload]),privateKey);
   await writeFile(path,JSON.stringify({payload:payload.toString('base64'),signature:signature.toString('base64')}));
  };
  update.push(write);await write(2);
 }
 await writeFile(policyFile,JSON.stringify(policy));
 return {paths,update,create:(opts={})=>createDesktopSharedAssets({state,policyFile,now:()=>stamp,...opts})};
}
test('desktop sidebar transport projects both signed sources, not paid offers or executable recipes',async t=>{
 const f=await fixture(t), app=f.create();
 const view=await app.view();
 assert.equal(view.status,'ready');
 assert.deepEqual(view.assets.map(({sourceLibrary})=>sourceLibrary),sources);
 assert.ok(view.assets.every(row=>row.id==='vite-builder'&&row.verified&&row.approved&&!row.repository&&!row.packageSha256));
 await f.update[0](3,{state:'revoked'});
 assert.deepEqual((await app.view()).assets.map(row=>row.sourceLibrary),[sources[1]]);
});
test('persisted rollback and changed payload rejected after a fresh desktop reader starts',async t=>{
 const f=await fixture(t);
 assert.equal((await f.create().view()).status,'ready');
 await f.update[0](1);
 assert.deepEqual(await f.create().view(),{status:'unavailable',assets:[]});
 await f.update[0](2,{description:'changed'});
 assert.deepEqual(await f.create().view(),{status:'unavailable',assets:[]});
 await f.update[0](3,{description:'approved update'});
 assert.equal((await f.create().view()).assets[0].description,'approved update');
});
test('missing policy or symlink feed fails closed',async t=>{
 const f=await fixture(t);
 assert.equal((await f.create({policyFile:f.paths[0]+'.missing'}).view()).status,'unavailable');
 await rm(f.paths[0]);await symlink(f.paths[1],f.paths[0]);
 assert.equal((await f.create().view()).status,'unavailable');
});
