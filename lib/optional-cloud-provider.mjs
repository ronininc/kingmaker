// Optional, owner-operated provider lane. No session or key discovery, no automatic routing,
// no implicit/context enrichment, no agent tools, no retry or fallback. Each request needs
// the person's approval after displaying the destination, exact text and price ceiling.
import { execFileSync } from 'node:child_process';
import { createInterface } from 'node:readline/promises';
import { stdin, stdout, stderr } from 'node:process';

export const PROVIDERS = Object.freeze([
  Object.freeze({ id:'uncensored-ai', name:'Uncensored AI', web:'https://uncensored.ai/', docs:'https://uncensored.ai/api',
    api:Object.freeze({ endpoint:'https://xpasfhcxsldtjymqemey.functions.supabase.co/functions/v1/uncensoredlm-api/v1/chat/completions',
      models:Object.freeze(['uncensored-lm','uncensored-lm-respectful']), costCents:5 }) }),
  Object.freeze({ id:'freebuff', name:'Freebuff', web:'https://freebuff.com/', docs:'https://freebuff.com/terms-of-service',
    api:Object.freeze({ endpoint:'https://api.freebuff.page/v1/chat/completions',
      models:Object.freeze(['deepseek/deepseek-v4-flash-fast']), costCents:0, free:true }) }),
]);
const select = (id) => PROVIDERS.find(p=>p.id===id);
const MAX_OUTPUT = 512;
const MAX_TEXT_BYTES = 8000;
const MAX_RESPONSE_BYTES = 1024 * 1024;
const fail = (message) => { throw new Error(message); };
function checkedProfile(profile) {
  if (!profile?.api) fail('No official API lane is configured for this provider.');
  const url = new URL(profile.api.endpoint);
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || url.port ||
      !url.pathname.endsWith('/chat/completions')) fail('Invalid official API profile.');
  const freeOk = profile.api.free === true && profile.api.costCents === 0;
  if (!Array.isArray(profile.api.models) || !profile.api.models.length ||
      !Number.isSafeInteger(profile.api.costCents) || (profile.api.costCents <= 0 && !freeOk))
    fail('Provider model list or per-inference cost is not verified.');
  return profile;
}
export function prepareProviderRequest(id, model, text) {
  const profile = checkedProfile(select(id));
  if (!profile.api.models.includes(model)) fail('Choose an exact documented model.');
  if (typeof text !== 'string' || !text.trim() || Buffer.byteLength(text,'utf8') > MAX_TEXT_BYTES) fail('Enter a text-only prompt of 1–8000 bytes.');
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u.test(text)) fail('Prompt includes unsafe control characters.');
  const body = JSON.stringify({ model,messages:[{role:'user',content:text}],max_tokens:MAX_OUTPUT,stream:false });
  return Object.freeze({ provider:profile.id, name:profile.name, endpoint:profile.api.endpoint, model, costCents:profile.api.costCents, free:profile.api.free === true, body, text });
}
// Called only with a human-confirmed plan; tests inject transport rather than contacting provider.
// The explicit approve callback receives a read-only plan, never a credential. Its answer
// is consumed for that one exact request. The key is requested only after consent.
export async function sendProviderRequest({ id, model, text, approve, key, fetchImpl=fetch }) {
  const plan = prepareProviderRequest(id,model,text);
  if (typeof approve !== 'function' || await approve(plan) !== true) return { state:'cancelled' };
  const credential = await key();
  if (typeof credential !== 'string' || credential.length < 12 || credential.length > 4096 || /[\s\u0000-\u001f]/u.test(credential)) fail('No valid provider API key supplied.');
  let response;
  try {
    response = await fetchImpl(plan.endpoint, { method:'POST', headers:{ 'content-type':'application/json', accept:'application/json', authorization:'Bearer '+credential },
      body:plan.body, signal:AbortSignal.timeout(45000), redirect:'error', credentials:'omit' });
  } catch { fail(plan.free ? 'Free API request did not return. Check the free key and allowance before trying again; no retry was made.' : 'Provider request did not return. Review credits before trying again; no retry was made.'); }
  if (!response.ok) fail(plan.free ? 'Free API HTTP '+response.status+'. Check the free key and remaining allowance; no retry was made.' : 'Provider HTTP '+response.status+'. Review its account/credits; no retry was made.');
  if (!response.body) fail('Provider returned no response body.');
  const reader = response.body.getReader(), chunks=[]; let n=0;
  try {
    for (;;) {
      const {value,done}=await reader.read(); if(done)break;
      n+=value.byteLength;if(n>MAX_RESPONSE_BYTES){await reader.cancel();fail('Provider response exceeded the local limit.');}
      chunks.push(Buffer.from(value));
    }
  } catch { fail('Provider response unreadable; no retry was made.'); }
  let result;
  try { result=JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { fail('Provider did not return JSON.'); }
  const content=result?.choices?.[0]?.message?.content;
  if(typeof content!=='string') fail('No text answer returned; no action was executed.');
  return {state:'answered',content,finishReason:result.choices[0].finish_reason??null,usage:{
    input:Number.isSafeInteger(result.usage?.prompt_tokens)?result.usage.prompt_tokens:null,
    output:Number.isSafeInteger(result.usage?.completion_tokens)?result.usage.completion_tokens:null},costCents:plan.costCents};
}
function hiddenKey(input=stdin,output=stderr) {
  // Prompt without echo. No shell arguments/history, environment scan, persisted key or vault changes.
  return new Promise((resolve,reject)=>{
    let bytes='';const raw=input.isRaw;output.write('Provider API key (hidden): ');
    const end=(err)=>{ input.removeListener('data',data); input.setRawMode(raw??false);input.pause();output.write('\n');err?reject(err):resolve(bytes);bytes='';};
    function data(chunk){for(const ch of chunk.toString('utf8')){if(ch==='\r'||ch==='\n')return end();if(ch==='\u0003')return end(new Error('Cancelled.'));if(ch==='\u007f'||ch==='\b')bytes=bytes.slice(0,-1);else if(bytes.length<4096)bytes+=ch;}}
    input.setRawMode(true);input.resume();input.on('data',data);
  });
}
function openExternal(url){
  const command=process.platform==='darwin'?'/usr/bin/open':process.platform==='linux'?'xdg-open':null;
  if(!command)fail('Open the official site in your own browser: '+url);
  execFileSync(command,[url],{stdio:'ignore'});
}
export async function cmdProvider(args,{input=stdin,output=stdout,error=stderr,opener=openExternal,fetchImpl=fetch,readKey=hiddenKey,makeInterface=createInterface}={}){
  const [verb='list',id,model,...extra]=args;
  if(verb==='list'&&!id){for(const p of PROVIDERS)output.write(p.id+' · '+p.name+' · '+(p.api?(p.api.free?'Free API lane available (fb-free- key, no credits, disabled until each request)':'Owner-approved API available; separate credits, disabled until each request'):'Human-operated website only; no API relay')+'\n'); return 0;}
  const p=select(id);
  if(!p||extra.length){error.write('Usage: kingmaker provider list | open ID | docs ID | ask ID MODEL\n');return 2;}
  if((verb==='open'||verb==='docs')&&!model){if(!input.isTTY||!output.isTTY){error.write('Open this official site yourself: '+(verb==='open'?p.web:p.docs)+'\n');return 2;}opener(verb==='open'?p.web:p.docs);return 0;}
  if(verb!=='ask'||!model||!p.api){error.write('This provider does not have an enabled API action for that request.\n');return 2;}
  if(!input.isTTY||!output.isTTY){error.write('A visible interactive terminal and explicit owner approval are required.\n');return 2;}
  let rl=makeInterface({input,output});
  try{
    const text=await rl.question('Text to send (only this line; do not include private data): ');
    const result=await sendProviderRequest({id,model,text,fetchImpl,approve:async plan=>{
      output.write('\nDestination: '+plan.endpoint+'\nModel: '+plan.model+'\n'+(plan.free?'Estimated provider charge: $0.00 (free API key lane; no credits).\n':'Estimated provider charge: $'+(plan.costCents/100).toFixed(2)+' (separate credits; verify current pricing).\n')+'Exact text: '+JSON.stringify(plan.text)+'\nNo files, history, tools or library context will be sent.\n');
      const decision=await rl.question('Type SEND to authorize this one request, or anything else to cancel: ');
      rl.close();rl=null;return decision==='SEND';
    },key:()=>readKey(input,error)});
    if(result.state==='cancelled'){output.write('Cancelled; nothing sent.\n');return 0;}
    // JSON-encode untrusted response text to avoid terminal control sequences.
    output.write(JSON.stringify(result)+'\n');return 0;
  }catch(e){error.write(e.message+'\n');return 2;}finally{rl?.close();}
}
