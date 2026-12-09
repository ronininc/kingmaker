// The local model writes bounded static source data. This module never executes
// model output and does not permit forwards to an external model endpoint.
const allowed=new Set(['index.html','main.js','style.css']);
const tinyNumber=/^[a-zA-Z0-9][a-zA-Z0-9._:-]{1,90}$/;
const deniedCss=/(?:@import|url\s*\()/i;
const deniedJs=/\b(?:fetch|XMLHttpRequest|WebSocket|EventSource|serviceWorker|Worker|sendBeacon|eval|Function|localStorage|indexedDB|sessionStorage)\b|\bimport\s*\(|\b(?:window\s*\.\s*open|document\s*\.\s*cookie)\b/;
const deniedHtml=/<\s*(?:iframe|object|embed|form|base|img|video|audio|svg)\b|\bon[a-z]{3,25}\s*=|\b(?:http|https|javascript):|<meta\b[^>]*http-equiv/i;

export function parseLocalAppFiles(raw) {
 if(typeof raw!=='string'||Buffer.byteLength(raw)>48*1024)throw Error('bounded app plan required');
 const text=raw.trim().replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/i,'$1');
 const obj=JSON.parse(text);
 if(Object.keys(obj??{}).length!==1||!obj.files||typeof obj.files!=='object'||Array.isArray(obj.files))throw Error('invalid JSON app plan');
 const files=obj.files;
 if(!Object.hasOwn(files,'index.html')||!Object.hasOwn(files,'main.js')||Object.keys(files).length>3)throw Error('HTML and JavaScript entries required');
 for(const [name,data] of Object.entries(files)){
  if(!allowed.has(name)||typeof data!=='string'||!data.trim()||data.includes('\0')||Buffer.byteLength(data)>24*1024)throw Error('unsupported app plan file');
 }
 if(deniedHtml.test(files['index.html'])||deniedJs.test(files['main.js'])||/<\s*\/?script\b/i.test(files['main.js'])||
    (files['style.css']&&deniedCss.test(files['style.css'])))throw Error('unsupported external or active app feature');
 const scripts=[...files['index.html'].matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)];
 if(scripts.length!==1||scripts[0][2].trim()||
   !/^\s+(?:(?:src=["']\.?\/?main\.js["']|type=["']module["'])\s*){1,2}$/i.test(scripts[0][1])||
   (scripts[0][1].match(/\bsrc=/gi)??[]).length!==1)throw Error('single relative module entry required');
 // Vite needs the module marker. Normalize only the already checked,
 // local script tag; the model's program and UI are never rewritten.
 files['index.html']=files['index.html'].replace(scripts[0][0],'<script type="module" src="/main.js"></script>');
 for(const m of files['index.html'].matchAll(/\b(?:src|href)\s*=\s*(["'])(.*?)\1/gi)){
  if(!/^(?:\.?\/?(?:main\.js|style\.css)|#[A-Za-z0-9_-]*)$/.test(m[2]))throw Error('external app asset URL is not allowed');
 }
 return structuredClone(files);
}

export async function generateLocalAppFiles({brief,model,fetchImpl=fetch}={}){
 if(typeof brief!=='string'||brief.trim().length<12||Buffer.byteLength(brief)>1600||!tinyNumber.test(model??''))throw Error('bounded local app brief and configured model required');
 const answer=await fetchImpl('http://127.0.0.1:11434/api/chat',{
  method:'POST',redirect:'error',headers:{'content-type':'application/json'},
  signal:AbortSignal.timeout(100_000),
  body:JSON.stringify({model,stream:false,think:false,keep_alive:0,format:'json',options:{temperature:0.25,num_ctx:3072,num_predict:1800},messages:[
   {role:'system',content:'You are a frontend programmer. Build the working app now. Your response must be JSON, a single object with a files property. The value of files maps filenames to their COMPLETE source code strings, not placeholders. Required filenames: index.html and main.js; optional style.css. In index.html link to main.js with a relative module script tag. Define all behavior in plain JavaScript in main.js, with no markup in that file. Use standard DOM controls and addEventListener. No inline event handlers, form tags, network, browser storage, dynamic imports or eval. Do not return pseudocode.'},
   {role:'user',content:brief}]}),
 });
 if(!answer.ok)throw Error('the configured local model did not answer');
 const data=await answer.json();
 return parseLocalAppFiles(data.message?.content);
}
