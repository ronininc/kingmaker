import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
const code = readFileSync(new URL('../../extensions/solomon-google-browser/worker.js', import.meta.url), 'utf8');
let listener, messages, disconnected, storage = { account: 'owner@example.com' }, created = 0, removed = 0, ports = 0, sends = [];
const chrome = {
  storage:{local:{get:async()=>storage,set:async value=>Object.assign(storage,value)}},
  runtime:{id:'test',getManifest:()=>({version:'0.3.1'}),getURL:p=>`chrome-extension://test/${p}`,onMessage:{addListener:fn=>listener=fn},
    connectNative:name=>{
      assert.equal(name,'com.ronin.solomon'); ports++;
      return {onMessage:{addListener:fn=>messages=fn},onDisconnect:{addListener:fn=>disconnected=fn},postMessage:m=>sends.push(m),disconnect:()=>disconnected()};
    }},
  tabs:{create:async()=>{created++;return{id:1}},get:async()=>({status:'complete',url:'https://mail.google.com/'}),remove:async()=>{removed++}},
  scripting:{executeScript:async()=>[{result:{service:'gmail',state:'READ',account:storage.account,lines:['Test preview']}}]},
};
let timers=[];
runInNewContext(code,{chrome,URL,Date,console,setTimeout:fn=>{timers.push(fn);return timers.length},clearTimeout:()=>{}});
const settle=async()=>{await new Promise(resolve=>setImmediate(resolve));}; await settle();
assert.equal(ports,1);assert.equal(sends[0].kind,'connect');
messages({kind:'status',connected:true});await settle(); assert.equal(storage.nativeStatus.connected,true);
messages({kind:'google-read',job:{id:'j1',account:storage.account,services:['gmail'],query:''}});await settle();
timers.shift()();await settle();assert.equal(created,1);assert.equal(removed,1);assert.equal(sends[1].id,'j1');
assert.equal(sends[1].pages[0].state,'READ');
messages({kind:'google-read',job:{id:'j2',account:'other@example.com',services:['gmail'],query:''}});await settle();assert.equal(created,1);assert.equal(sends[2].pages[0].state,'BLOCKED');
assert.equal(listener({kind:'disconnect'},{id:'test',tab:{url:'https://mail.google.com/'},url:'https://mail.google.com/'},()=>{}),false);
assert.equal(storage.nativeStatus.connected,true);
listener({kind:'disconnect'},{id:'test',url:'chrome-extension://test/popup.html'},()=>{});await settle();assert.equal(storage.nativeStatus.connected,false);
assert.equal(ports,1);
console.log('Native worker: startup, status, Google job/result, wrong account refusal, page cannot control connection, popup disconnect and tab cleanup passed. Chrome is simulated.');
