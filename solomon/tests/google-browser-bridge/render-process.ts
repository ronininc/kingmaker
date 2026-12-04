import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { stopRenderProcess } from '../../server/src/runtime/render-process-stop.js';
if (process.platform !== 'win32') {
  const script = `const {spawn}=require('node:child_process');const child=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'inherit'});console.log(child.pid);setInterval(()=>{},1000);`;
  const child=spawn(process.execPath,['-e',script],{detached:true,stdio:['ignore','pipe','pipe']});
  const pid=await new Promise<number>(resolve=>child.stdout.once('data',data=>resolve(Number(String(data).trim()))));
  assert.ok(pid>0);
  const closed=new Promise(resolve=>child.once('close',resolve));
  stopRenderProcess(child);
  let timer: ReturnType<typeof setTimeout>;
  try { await Promise.race([closed,new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error('Descendant still holds render stdout')),3000)})]); }
  finally { clearTimeout(timer!); }
  // A dead grandchild may briefly remain a zombie until the OS reaps it;
  // closed stdio proves it cannot keep the render promise running.
  assert.equal(child.signalCode,'SIGKILL');
  console.log('Render timeout: shell launcher and descendant terminate together; shared stdout closes.');
}
