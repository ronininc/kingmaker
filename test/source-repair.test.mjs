import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createHash} from 'node:crypto';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createVerifiedSourceRepair} from '../lib/source-repair.mjs';
const digest=x=>createHash('sha256').update(x).digest('hex');

test('repair a staged regression in Kingmaker GitHub discovery and rerun the unchanged objective check',async t=>{
 const root=await mkdtemp(join(tmpdir(),'kingmaker-source-repair-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const target='lib/github-tool-discovery.mjs',actual=await readFile(new URL('../'+target,import.meta.url),'utf8');
 const expected='in:name,description';
 // Simulate an old regression in the production code without editing the real checkout.
 const before=' in:name,description'+"'";
 const after=' in:readme'+"'";
 const regressed=actual.replace(before,after);
 assert.notEqual(regressed,actual);
 const files=[];
 const stage=async ({source,sha256})=>{const path=join(root,sha256+'.mjs');await writeFile(path,source);files.push(path);return path;};
 const revert=createVerifiedSourceRepair({approvedPaths:[target],requiredChecks:['search-scope'],read:async()=>regressed,stage,discard:path=>rm(path,{force:true}),
   diagnose:async({source,failedChecks})=>{assert.deepEqual(failedChecks,['search-scope']);return {target,baseSha:digest(source),before:after,after:before};},
   verify:async({source,sha256,workspace})=>{
      const path=workspace??await stage({source,sha256});
      const m=await import(pathToFileURL(path));let q='';
      const search=m.createGithubToolDiscovery({fetchImpl:async u=>{q=u.searchParams.get('q');return Response.json({items:[]});}});
      await search({terms:['markdown','to','docx'],licenses:['mit'],exactPhrase:true});
      return [{id:'search-scope',state:q.includes(expected)?'pass':'fail'}];
   },
 });
 const r=await revert({target});
 assert.equal(r.state,'verified-candidate');
 assert.equal(r.attempts.length,1);
 assert.equal(await readFile(r.workspace,'utf8'),actual);
 assert.equal(r.sha256,digest(actual));
});

test('rejects protected paths and never accepts missing or skipped regression checks',async()=>{
 const d={read:async()=>'',verify:async()=>[],diagnose:()=>{},stage:()=>{},discard:()=>{},requiredChecks:['objective']};
 assert.throws(()=>createVerifiedSourceRepair({...d,approvedPaths:['lib/release-signing.mjs']}),/REPAIR_SCOPE_REQUIRED/);
 const r=createVerifiedSourceRepair({...d,read:async()=> 'export const a = 1;',verify:async()=>[{id:'objective',state:'skipped'}],approvedPaths:['lib/text-format.mjs']});
 await assert.rejects(r({target:'lib/text-format.mjs'}),/REPAIR_CHECKS_INVALID/);
});
