// Repair proposals are local text edits only. Exact matches, a bounded edit
// set and the same source/build/behavior gates still apply before adoption.
import {parseLocalAppFiles} from './local-app-project-plan.mjs';
export function applyLocalAppEdits(files,raw,{anchors}={}) {
 if(typeof raw!=='string'||Buffer.byteLength(raw)>12_288)throw Error('bounded edit response required');
 const patch=JSON.parse(raw.trim().replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/i,'$1'));
 if(Object.keys(patch??{}).length!==1||!Array.isArray(patch.edits)||patch.edits.length<1||patch.edits.length>3)throw Error('one to three exact JavaScript edits required');
 let code=files?.['main.js'];
 if(typeof code!=='string')throw Error('existing JavaScript required');
 for(const edit of patch.edits){
  if(!edit||Object.keys(edit).sort().join(',')!=='find,replace'||typeof edit.find!=='string'||
     typeof edit.replace!=='string'||edit.find.length<8||edit.find.length>400||edit.replace.length>500||
     edit.find===edit.replace)throw Error('invalid bounded edit');
  if(anchors&&!anchors.includes(edit.find))throw Error('edit exceeds reviewed source excerpt');
  const at=code.indexOf(edit.find);
  if(at<0||code.indexOf(edit.find,at+edit.find.length)>=0)throw Error('edit anchor missing or ambiguous');
  code=code.slice(0,at)+edit.replace+code.slice(at+edit.find.length);
 }
 return parseLocalAppFiles(JSON.stringify({files:{...files,'main.js':code}}));
}
export async function repairLocalAppFiles({files,diagnostic,anchors,model,fetchImpl=fetch}={}){
 const code=files?.['main.js'];
 if(typeof diagnostic!=='string'||Buffer.byteLength(diagnostic)>900||typeof code!=='string'||Buffer.byteLength(code)>7_000||
   !/^[a-zA-Z0-9][a-zA-Z0-9._:-]{1,90}$/.test(model??''))throw Error('bounded local repair context required');
 const selected=anchors===undefined?code:anchors;
 if(anchors!==undefined&&(!Array.isArray(anchors)||anchors.length<1||anchors.length>3||
   anchors.some(a=>typeof a!=='string'||a.length<8||a.length>200||!code.includes(a))))throw Error('repair excerpts must be actual source anchors');
 const context=Array.isArray(selected)?selected.join('\n'):selected;
 const schema={type:'object',properties:{edits:{type:'array',minItems:1,maxItems:3,items:{type:'object',
   properties:{find:{type:'string'},replace:{type:'string'}},required:['find','replace'],additionalProperties:false}}},
   required:['edits'],additionalProperties:false};
 const response=await fetchImpl('http://127.0.0.1:11434/api/chat',{method:'POST',redirect:'error',
   signal:AbortSignal.timeout(90_000),headers:{'content-type':'application/json'},
   body:JSON.stringify({model,stream:false,think:false,keep_alive:0,format:schema,options:{temperature:0.1,num_ctx:2048,num_predict:540},
    messages:[{role:'system',content:'You repair JavaScript with tiny exact text substitutions. Output JSON containing only edits: an array of objects with find (verbatim existing code) and replace (new code) strings. Keep all working behavior. No prose, no full file, no HTML, no new features.'},
    {role:'user',content:'Verified local browser failure: '+diagnostic+'\nPatch these exact main.js lines. Only use the listed lines as find values:\n'+context}]})});
 if(!response.ok)throw Error('the configured local repair model did not answer');
 return applyLocalAppEdits(files,(await response.json()).message?.content,{anchors});
}
