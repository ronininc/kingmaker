import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
process.env.NODE_ENV='test';
process.env.SOLOMON_DATA_DIR=join(mkdtempSync(join(tmpdir(),'solomon-news-latency-')),'data');

const wait=(ms:number)=>new Promise((resolve)=>setTimeout(resolve,ms));
async function main():Promise<void>{
  const {groundAnswer,resetGroundingCache}=await import('../../server/src/intelligence/grounded-answer.js');
  const {buildAnswerEvidence,packetSourceNodes}=await import('../../server/src/intelligence/answer-evidence.js');
  resetGroundingCache();
  const now=new Date(Date.now()-86_400_000).toUTCString();
  const rss=(prefix:string)=>`<rss><channel>${Array.from({length:5},(_,i)=>`<item><title>${prefix} AI report ${i}</title><link>https://publisher${i}.example/article</link><pubDate>${now}</pubDate><description>Artificial intelligence development ${i}</description><source url="https://publisher${i}.example">Publisher ${i}</source></item>`).join('')}</channel></rss>`;
  const calls:string[]=[];
  const started=Date.now();
  const result=await groundAnswer('what happened in ai this week',{forceRefresh:true,perFetchTimeoutMs:7_000,fetcher:async(url)=>{
    calls.push(url);
    if(url.includes('news.google.com/rss/search')){await wait(100);return{ok:true,url,body:rss(url.includes('major')?'Major':'Current'),contentType:'application/rss+xml',status:200} as any;}
    if(url.includes('osirisai.live')){await wait(1_200);return{ok:false,url,code:'TIMEOUT',reason:'slow discovery'} as any;}
    await wait(10_000);return{ok:false,url,code:'TIMEOUT',reason:'slow publisher'} as any;
  }});
  const elapsed=Date.now()-started;
  assert.equal(result.grounded,true);
  if(!result.grounded) throw new Error(result.reason);
  assert.ok(result.sources.length>=3);
  assert.equal(result.belowStrictFloor,true);
  assert.ok(elapsed<7_000,`shallow fallback should beat outer 18s deadline; elapsed=${elapsed}`);
  // Research-effort budget (Machine UI branch, tests/research-effort-budget): a SIMPLE world-update question runs ONE search, not two.
  assert.equal(calls.filter((url)=>url.includes('news.google.com/rss/search')).length,1);
  // Same budget: SIMPLE consults OSIRIS only as a replacement when the one search yields nothing usable — here it yielded 5.
  assert.ok(!calls.some((url)=>url.includes('osirisai.live')),'a SIMPLE ask with usable search results does not fan out to OSIRIS discovery');
  const packetNodes=packetSourceNodes({renderPlan:[{nodes:[{kind:'source',label:'Bounded research',sourceRef:'local-tool:bounded-research-timeout',accessibleText:'timeout'}]}]});
  assert.equal(packetNodes.length,0,'a timeout receipt is runtime state, not a source');
  const failedEvidence=buildAnswerEvidence({query:'what happened in ai this week',operationalFailure:true,answerText:'Research timed out.',packetNodes});
  assert.equal(failedEvidence.sources.length,0,'an operational failure must not manufacture a one-source evidence board');
  console.log(`CURRENT_NEWS_LATENCY_PASS · ${result.sources.length} accepted shallow sources returned in ${elapsed}ms while publisher reads stalled`);
}
main().catch((error)=>{console.error(error);process.exitCode=1;});
