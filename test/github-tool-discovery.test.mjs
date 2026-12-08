import assert from 'node:assert/strict';
import test from 'node:test';
import {createGithubToolDiscovery,parseGithubToolSearch} from '../lib/github-tool-discovery.mjs';
const row=(name,overrides={})=>({full_name:'test-org/'+name,private:false,archived:false,fork:false,license:{spdx_id:'MIT'},...overrides});
test('GitHub search filters licenses server-side and independently drops unsafe or unverifiable rows',async()=>{
 const calls=[];
 const fn=createGithubToolDiscovery({fetchImpl:async (url,init)=>{
   calls.push({url,init});
   if(url.searchParams.get('q').includes('license:apache-2.0')) return new Response('',{status:429});
   return Response.json({items:[row('markdown-docx'),row('archive',{archived:true}),row('private',{private:true}),row('fork',{fork:true}),row('unknown',{license:null}),row('wrong',{license:{spdx_id:'GPL-3.0'}}),row('..')]});
 }});
 const r=await fn({terms:['markdown','docx'],licenses:['mit','apache-2.0'],limit:8});
 assert.equal(calls.length,2);
 assert.ok(calls.every(({url,init})=>url.origin==='https://api.github.com'&&url.pathname==='/search/repositories'&&init.redirect==='error'&&!init.headers.Authorization));
 assert.match(calls[0].url.searchParams.get('q'),/^markdown docx .*is:public .*license:mit$/);
 assert.deepEqual(r.candidates,[{repository:'test-org/markdown-docx',url:'https://github.com/test-org/markdown-docx',description:'',license:'MIT',status:'discovered-not-verified'}]);
 assert.deepEqual(r.checks,[{license:'mit',result:'ok'},{license:'apache-2.0',result:'http-429'}]);
});
test('rejects raw briefs, injected qualifiers, and unsupported license filters before network calls',async()=>{
 let calls=0;const discover=createGithubToolDiscovery({fetchImpl:()=>{calls++;}});
 for(const o of [{terms:['org:test']},{terms:['password']},{terms:['build a big site']},{terms:['docs'],licenses:['noassertion']}]) await assert.rejects(discover(o));
 assert.equal(calls,0);
});

test('exact directional phrases search repository names and descriptions',async()=>{
 let query;const discover=createGithubToolDiscovery({fetchImpl:async u=>{query=u.searchParams.get('q');return Response.json({items:[]});}});
 await discover({terms:['markdown','to','docx'],licenses:['mit'],exactPhrase:true});
 assert.match(query,/^"markdown to docx" in:name,description is:public/);
});

test('explicit conversational composer request sends a directed public phrase, not unrelated work',()=>{
 assert.deepEqual(parseGithubToolSearch('Find me a GitHub tool that converts Markdown to Microsoft Word.'),{
   terms:['Markdown','to','docx'],exactPhrase:true,licenses:['mit','apache-2.0'],limit:6
 });
 assert.equal(parseGithubToolSearch('Convert this private draft to Word'),null);
 assert.equal(parseGithubToolSearch('/use github /Users/me/private.md'),null);
});
