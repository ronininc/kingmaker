import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {mkdtemp,rm,writeFile,readFile} from 'node:fs/promises';
import {cloneReviewedToolSource,reviewedClonePlan} from '../lib/clone-reviewed-tool-source.mjs';
import {createLocalToolPluginApp} from '../lib/local-tool-plugin-app.mjs';
const sha=s=>createHash('sha256').update(s).digest('hex');
const commit='a'.repeat(40),binding='b'.repeat(64),release='1.0.0';
const content=['Small permissive license','Documented tool','{"name":"app-tool","version":"1.0.0"}'];
const reviewed={public:true,sourceVerified:true,sourceCommit:commit,owner:'fixture',repo:'app-tool',license:'MIT',version:release,
 manifestPath:'package.json',licensePath:'LICENSE',licenseSha256:sha(content[0]),readmeSha256:sha(content[1]),manifestSha256:sha(content[2])};
test('only the exact approved public commit is fetched; no checkout or hooks run',async t=>{
 const seen=[];
 const out=await cloneReviewedToolSource({proof:reviewed,binding,authorise:async x=>x===binding,
  exec:async(_exe,args,opts)=>{
   seen.push(args);assert.equal(opts.env.GIT_TERMINAL_PROMPT,'0');
   assert.ok(args.includes('core.hooksPath=/dev/null'));assert.ok(args.includes('fetch.recurseSubmodules=false'));
   if(args.includes('rev-parse'))return {stdout:commit+'\n'};
   if(args.includes('-t'))return {stdout:'blob\n'};
   if(args.includes('cat-file')){
    const file=args.at(-1).split(':').at(-1),v=content[['LICENSE','README.md','package.json'].indexOf(file)];
    return {stdout:args.includes('-s')?String(Buffer.byteLength(v)):Buffer.from(v)};
   }
   return {stdout:''};
  }});
 t.after(()=>rm(out.root,{recursive:true,force:true}));
 assert.equal(out.receipt.sourceExecuted,false);assert.equal(out.receipt.checkout,false);
 assert.ok(seen.some(x=>x.includes('fetch')&&x.at(-1)===commit));assert.ok(seen.every(x=>!x.includes('checkout')));
 await assert.rejects(cloneReviewedToolSource({proof:reviewed,binding,authorise:async()=>false}),/approval required/);
 assert.throws(()=>reviewedClonePlan({...reviewed,public:false},binding),/trusted exact public/);
});
test('a tested clone packages a private app, drives the saved method, and holds if the shell changes',async t=>{
 const state=await mkdtemp('/private/tmp/km-fixture-tool-app-');t.after(()=>rm(state,{recursive:true,force:true}));
 const clone={schema:'kingmaker.public-tool-source-clone/1',source:'https://github.com/fixture/tool.git',commit,license:'MIT',
  version:release,binding,checkout:false,sourceExecuted:false,sourceFiles:['LICENSE','README.md','package.json'].map(path=>({path,sha256:sha(path)}))};
 const job=randomUUID(),proof=sha('fixture-proof'),calls=[];
 const workflow={async use(tool,files){calls.push([tool,files]);return {output:{verified:true},receipt:{outputSha256:proof}};},
  async enqueueInstall(){return {id:job};},async drain(){},async status(){return {state:'ready',skillSha256:sha('method')};},
  async replay(id,files){calls.push([id,files]);return {output:{verified:true}};}};
 const app=createLocalToolPluginApp({state,workflow,resolveReviewedClone:async()=>clone,authorise:async()=>true,
  reviewPackage:async r=>sha(r.app)===r.appSha256&&sha(r.manifest)===r.manifestSha256});
 const first=await app.packageApp({tool:'fixture-tool',binding,proofProject:{x:'first'}});
 assert.equal(first.descriptor.private,true);
 assert.match(await readFile(first.app,'utf8'),/kingmakerToolAction/);
 const scoped={id:first.id,manifestSha256:first.manifestSha256,action:'build-static-app',files:{x:'second'}};
 await app.invoke(scoped);
 assert.deepEqual(calls,[['fixture-tool',{x:'first'}],[job,{x:'second'}]]);
 await writeFile(first.app,'tampered');
 await assert.rejects(app.invoke(scoped),/changed/);
});
