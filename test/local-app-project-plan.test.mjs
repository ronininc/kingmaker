import {test} from 'node:test';
import assert from 'node:assert/strict';
import {parseLocalAppFiles,generateLocalAppFiles} from '../lib/local-app-project-plan.mjs';
const files={'index.html':'<output id="temperature"></output><script type="module" src="/main.js"></script>',
 'main.js':'document.getElementById("temperature").textContent="72";'};
test('allows only the bounded static JSON plan and an explicit relative module',()=>{
 assert.deepEqual(parseLocalAppFiles(JSON.stringify({files})),files);
 const generated={...files,'index.html':files['index.html'].replace('type="module" ',''),'main.js':'function setTemperature() { return 72; }'};
 const normalized=parseLocalAppFiles(JSON.stringify({files:generated}));
 assert.equal(normalized['index.html'],files['index.html']);
 assert.equal(normalized['main.js'],generated['main.js']);
 for(const input of [
 {...files,'vite.config.js':'x'},
 {...files,'main.js':"fetch('/api');"},
 {...files,'index.html':'<iframe src="https://example.com"></iframe>'+files['index.html']},
 {...files,'index.html':files['index.html'].replace('type="module"', 'type="module" onload="x"')},
 {...files,'index.html':files['index.html'].replace('/main.js','//elsewhere/main.js')},
 {...files,'style.css':'body{background:url(http://example.com/x)}'},
 ])assert.throws(()=>parseLocalAppFiles(JSON.stringify({files:input})));
});
test('uses only the configured small loopback model and unloads it after a brief',async ()=>{
 let calls=0;
 const out=await generateLocalAppFiles({brief:'Make a local temperature converter.',model:'example-coder:0.6b',fetchImpl:async (url,opts)=>{
  calls++;assert.equal(url,'http://127.0.0.1:11434/api/chat');assert.equal(opts.redirect,'error');
  const p=JSON.parse(opts.body);assert.equal(p.keep_alive,0);assert.equal(p.model,'example-coder:0.6b');assert.equal(p.messages[1].content,'Make a local temperature converter.');
  return Response.json({message:{content:JSON.stringify({files})}});
 }});
 assert.equal(calls,1);assert.deepEqual(out,files);
});
