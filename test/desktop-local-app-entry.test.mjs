import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createDesktopLocalAppEntry} from '../lib/desktop-local-app-entry.mjs';
const fixture=()=>{
 let tool={admitted:true,id:'vite-local',version:'8.4.2',releaseBindingSha256:'a'.repeat(64)},seen=[],shown=[];
 const entry=createDesktopLocalAppEntry({
  getApprovedTool:async()=>tool,build:async input=>(seen.push(input),{state:'verified',output:{ok:true}}),
  publish:async ({output})=>{assert.equal(output.ok,true);return {id:randomUUID(),sha256:'b'.repeat(64)};},
  openPreview:async payload=>shown.push(payload),say:async text=>shown.push(text),
 });
 return {entry,seen,shown,setTool:t=>{tool=t;}};
};
test('native owner approval must match the proposal and exact release in one chat',async()=>{
 const f=fixture(),conversation=randomUUID();const call=(text,c=conversation,source='typed')=>f.entry({text,source,conversation:c});
 assert.equal(await call('Build a local app: Create an offline tip calculator.'),true);
 assert.equal(await call('Build with vite-local',conversation,'job'),false);
 await call('Build with vite-local',randomUUID());assert.equal(f.seen.length,0);
 await call('Build with vite-local and keep the method');
 assert.deepEqual(f.seen,[{brief:'Create an offline tip calculator.',tool:'vite-local',keep:true}]);
 assert.ok(f.shown.some(x=>x?.sha256==='b'.repeat(64)));
 await call('Build with vite-local');assert.equal(f.seen.length,1);
});
test('edited or unapproved builder never starts generation',async()=>{
 const f=fixture(),conversation=randomUUID();const run=text=>f.entry({source:'typed',conversation,text});
 await run('Build a local app: Create a local length converter.');
 f.setTool({id:'vite-local',version:'8.4.2',admitted:true,releaseBindingSha256:'0'.repeat(64)});
 await run('Build with vite-local');
 assert.equal(f.seen.length,0);assert.match(f.shown.at(-1),/changed/);
});
