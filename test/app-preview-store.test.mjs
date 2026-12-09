import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,createHash} from 'node:crypto';
import {mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {openVerifiedAppPreview,stageVerifiedAppPreview} from '../lib/app-preview-store.mjs';
const hash=s=>createHash('sha256').update(s).digest('hex');
test('verified app previews open only through typed native chat and exact bound bytes',async t=>{
 const work=await mkdtemp('/private/tmp/km-offline-store-');
 t.after(()=>rm(work,{recursive:true,force:true}));
 const state=join(work,'state');
 const root=await mkdtemp('/private/tmp/km-app-build-fixture-');
 t.after(()=>rm(root,{recursive:true,force:true}));
 await mkdir(state);const dist=join(root,'dist');await mkdir(join(dist,'assets'),{recursive:true});
 const sources=[
  ['index.html','<html><head><script type="module" crossorigin src="/assets/app.js"></script></head><body><output></output></body></html>'],
  ['assets/app.js','document.querySelector("output").textContent="fixture";']
 ];
 for(const [name,source] of sources)await writeFile(join(dist,name),source);
 const files=sources.map(([name,src])=>[name,Buffer.byteLength(src),hash(src)]);
 const output={index:join(dist,'index.html'),files,outputSha256:hash(JSON.stringify(files))};
 await writeFile(join(root,'behavior-receipt.json'),JSON.stringify({schema:'kingmaker.static-app-behavior/1',verified:true,outputSha256:output.outputSha256}));
 const conversation=randomUUID(),source='typed',text='Open the latest verified app in K Browser';
 const preview=await stageVerifiedAppPreview({state,conversation,output});
 const req={state,conversation,source,text};
 assert.equal(await openVerifiedAppPreview({...req,source:'job'}),null);
 assert.equal(await openVerifiedAppPreview({...req,text:'Open /tmp/anything.html'}),null);
 assert.deepEqual(await openVerifiedAppPreview({...req,conversation:randomUUID()}),{handled:true,preview:null});
 assert.deepEqual(await openVerifiedAppPreview(req),{handled:true,preview:{id:preview.id,sha256:preview.sha256}});
 await writeFile(join(state,'app-previews',preview.id+'.html'),'changed');
 assert.deepEqual(await openVerifiedAppPreview(req),{handled:true,preview:null});
});
test('native preview verifies digest and installs a non-persistent, file-only webview',async()=>{
 const source=await readFile(new URL('../app/Kingmaker.swift',import.meta.url),'utf8');
 const preview=source.slice(source.indexOf('  func openVerifiedAppPreview('),source.indexOf('  private func restoreBrowserWindows()'));
 assert.match(preview,/requestId == activeRequestId/);
 assert.match(preview,/SHA256\.hash\(data: contents\)/);
 assert.match(preview,/current == contents/);
 assert.match(preview,/websiteDataStore = \.nonPersistent\(\)/);
 assert.match(preview,/userContentController\.add\(list\)/);
 assert.match(preview,/loadFileURL\(path, allowingReadAccessTo: path\)/);
 assert.doesNotMatch(preview,/NSWorkspace/);
});
