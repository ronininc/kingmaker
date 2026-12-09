import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {describePackageEntrypoint,githubAcquisition,vetGithubLink} from '../lib/link-acquisition.mjs';
const url='https://github.com/vitejs/vite';
test('plain language repo request selects a real repository and rejects unrelated links',()=>{
 assert.deepEqual(githubAcquisition('Learn how to use '+url+' as a local app-building tool and write a reusable method.'),{owner:'vitejs',repo:'vite',url});
 assert.equal(githubAcquisition('Open '+url),null);
 const commit='e6dcf986d63006cf31fdaa3dc31fdfa4237f11b6';
 const pinned=url+'/tree/'+commit;
 assert.deepEqual(githubAcquisition('Learn how to use '+pinned+' as a local tool'),{owner:'vitejs',repo:'vite',url:pinned,commit});
 assert.equal(githubAcquisition('Learn how to use '+url+' and https://github.com/evanw/esbuild'),null);
});
test('oversized tree retains pinned license and documentation without installing or running',async(t)=>{
 const state=await mkdtemp(join(tmpdir(),'km-readonly-repo-source-'));
 const savedFetch=globalThis.fetch;
 t.after(async()=>{globalThis.fetch=savedFetch;await rm(state,{recursive:true,force:true});});
 const record=(path,text,extra={})=>{
   const data=Buffer.from(text);
   return {path,encoding:'base64',content:data.toString('base64'),size:data.length,
     sha:createHash('sha1').update('blob '+data.length+'\0').update(data).digest('hex'),...extra};
 };
 const commit='a'.repeat(40),tree='b'.repeat(40);
 const docs=record('README.md','# Test builder');
 const calls=[];
 globalThis.fetch=async(input,init)=>{
   const parsed=new URL(input); calls.push(parsed.pathname+parsed.search);
   assert.equal(parsed.origin,'https://api.github.com');
   assert.equal(init.redirect,'error');
   const endpoint=parsed.pathname.slice('/repos/vitejs/vite'.length);
   if(!endpoint)return Response.json({private:false,full_name:'vitejs/vite',default_branch:'main',license:{spdx_id:'MIT'}});
   if(endpoint==='/commits/main')return Response.json({sha:commit,commit:{tree:{sha:tree}}});
   if(endpoint==='/license')return Response.json(record('LICENSE','MIT license test',{license:{spdx_id:'MIT'}}));
   if(endpoint==='/readme'){
     assert.equal(parsed.searchParams.get('ref'),commit);
     return Response.json(docs);
   }
   if(endpoint==='/git/trees/'+tree)return new Response('x'.repeat(262_145));
   throw new Error('Unexpected endpoint '+endpoint);
 };
 const r=await vetGithubLink({reference:{owner:'vitejs',repo:'vite',url},state});
 assert.equal(r.verdict,'interface-only');
 assert.equal(r.commit,commit);
 assert.equal(r.license,'MIT');
 assert.equal(r.documentation.path,'README.md');
 assert.equal(r.documentation.sha256,createHash('sha256').update('# Test builder').digest('hex'));
 assert.match(r.reason,/exceeded the review budget/);
 assert.equal(r.scanned.length,0);
 assert.equal(calls.length,5);
});

test('draft interface accepts a declared JS bin but rejects arbitrary scripts or escaping paths',()=>{
 const describe=manifest=>describePackageEntrypoint({text:JSON.stringify(manifest),path:'packages/vite/package.json',sha256:'a'.repeat(64)},'vite');
 const base={name:'vite',version:'7.0.0',scripts:{build:'unexpected shell code'}};
 assert.deepEqual(describe({...base,bin:{vite:'./bin/vite.js'}}),{name:'vite',version:'7.0.0',
   manifestPath:'packages/vite/package.json',manifestSha256:'a'.repeat(64),command:'vite',entry:'bin/vite.js'});
 for (const bin of ['../bin/vite.js','bin/../vite.js','/bin/vite.js','bin/vite.js; command','bin/vite.sh','https://example.com/vite.js']) {
   assert.equal(describe({...base,bin:{vite:bin}}),null);
 }
 assert.equal(describe(base),null);
 assert.equal(describe({...base,private:true,bin:'vite.js'}),null);
});
