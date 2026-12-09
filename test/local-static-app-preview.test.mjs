import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {exportOfflineAppPreview} from '../lib/local-static-app-preview.mjs';
const sha=s=>createHash('sha256').update(s).digest('hex');
async function fixture(t){
 const root=await mkdtemp('/private/tmp/km-app-preview-test-');
 t.after(()=>rm(root,{recursive:true,force:true}));const dist=join(root,'dist');
 await mkdir(join(dist,'assets'),{recursive:true});
 const files=[['index.html','<html><head><script type="module" crossorigin src="/assets/entry.js"></script></head><body><output id="test"></output></body></html>'],
 ['assets/entry.js','document.getElementById("test").textContent="fixture";']];
 for (const [f,text] of files)await writeFile(join(dist,f),text);
 const inventory=files.map(([f,text])=>[f,Buffer.byteLength(text),sha(text)]);
 const output={index:join(dist,'index.html'),files:inventory,outputSha256:sha(JSON.stringify(inventory))};
 const seal=()=>writeFile(join(root,'behavior-receipt.json'),JSON.stringify({schema:'kingmaker.static-app-behavior/1',verified:true,outputSha256:output.outputSha256}));
 return {output,seal,dist,js:files[1][1]};
}
test('exports only exact checked app bytes with restrictive policy and defers execution until after markup',async t=>{
 const f=await fixture(t);await f.seal();const r=await exportOfflineAppPreview(f.output);const s=await readFile(r.path,'utf8');
 assert.equal(sha(s),r.sha256);assert.equal(r.network,false);assert.match(s,/connect-src 'none'/);
 assert.ok(s.indexOf('<output')<s.indexOf('<script>'));assert.ok(s.includes(f.js));assert.ok(!s.includes('/assets/entry.js'));
});
test('fails closed without the matching behavior receipt or when the script changes',async t=>{
 const f=await fixture(t);await assert.rejects(exportOfflineAppPreview(f.output));await f.seal();
 await writeFile(join(f.dist,'assets','entry.js'),f.js.replace('fixture','changed'));
 await assert.rejects(exportOfflineAppPreview(f.output),/checksum mismatch/);
});
