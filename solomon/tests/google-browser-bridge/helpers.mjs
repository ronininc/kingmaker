import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
const code = readFileSync(new URL('../../extensions/solomon-google-browser/helpers.js', import.meta.url), 'utf8');
let now=0, creates=0, removes=0, sends=0, destination='https://claude.ai/new', enabled=['claude'];
const chrome={storage:{local:{get:async()=>({helpers:enabled})}},tabs:{create:async()=>{creates++;return{id:1}},get:async()=>({status:'complete',url:destination}),remove:async()=>{removes++}},scripting:{executeScript:async({args})=>{if(args[1]==='send')sends++;return[{result:args[1]==='read'?{ok:true,output:'Checked helper response',url:'https://claude.ai/chat/test'}:{ok:true}}]}}};
const context={chrome,URL,Date:{now:()=>now},setTimeout:fn=>{now+=1500;queueMicrotask(fn)}};
runInNewContext(code,context);
const job={brain:'claude',prompt:'Summarize this synthetic example.'};
assert.equal((await context.runBrowserHelper(job)).ok,true);assert.equal(sends,1);assert.equal(removes,1);
destination='https://accounts.example/signin';
assert.equal((await context.runBrowserHelper(job)).ok,false);assert.equal(sends,1);assert.equal(removes,2);
enabled=[];assert.equal((await context.runBrowserHelper(job)).ok,false);assert.equal(creates,2);
assert.equal((await context.runBrowserHelper({...job,brain:'unknown'})).ok,false);
// Page-side guard refuses a composer without a verified account control.
const pageContext={location:{hostname:'claude.ai'},document:{querySelector:()=>null}};
assert.equal(runInNewContext(`(${context.helperPage.toString()})('claude','send','test')`,pageContext).ok,false);
console.log('Website helpers: explicit enablement, bounded single submission, redirect hold, owned-tab cleanup and signed-in composer guard passed. Provider DOM remains a live-validation requirement.');
