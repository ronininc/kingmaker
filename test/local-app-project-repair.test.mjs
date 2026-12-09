import {test} from 'node:test';
import assert from 'node:assert/strict';
import {applyLocalAppEdits,repairLocalAppFiles} from '../lib/local-app-project-repair.mjs';
const files={'index.html':'<output id="temperature"></output><script type="module" src="/main.js"></script>',
 'main.js':'const unit = "celsius";\ndocument.getElementById("temperature").textContent=unit;'};
const find='const unit = "celsius";', replace='const unit = "fahrenheit";';
const patch=JSON.stringify({edits:[{find,replace}]});
test('only replaces an exact single authorized source anchor',()=>{
 const ok=applyLocalAppEdits(files,patch,{anchors:[find]});
 assert.match(ok['main.js'],/fahrenheit/);assert.equal(ok['index.html'],files['index.html']);assert.match(files['main.js'],/celsius/);
 assert.throws(()=>applyLocalAppEdits(files,patch,{anchors:['other exact line']}),/exceeds/);
 assert.throws(()=>applyLocalAppEdits({...files,'main.js':files['main.js']+'\n'+find},patch),/ambiguous/);
 assert.throws(()=>applyLocalAppEdits(files,JSON.stringify({edits:[{find,replace:'fetch("https://example.com");'}]})),/unsupported/);
});
test('repair sends the selected snippets only to the local model',async()=>{
 await repairLocalAppFiles({files,model:'example:0.6',anchors:[find],diagnostic:'Unit should be displayed correctly.',
  fetchImpl:async(url,opts)=>{
   assert.equal(url,'http://127.0.0.1:11434/api/chat');assert.equal(opts.redirect,'error');
   const b=JSON.parse(opts.body);assert.equal(b.keep_alive,0);
   assert.match(b.messages[1].content,/celsius/);assert.doesNotMatch(b.messages[1].content,/getElementById/);
   return Response.json({message:{content:patch}});
  }});
});
