import assert from 'node:assert/strict';
import { join } from 'node:path';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';

process.env.NODE_ENV='test';
process.env.SOLOMON_DATA_DIR=join(mkdtempSync(join(tmpdir(),'osiris-follow-')),'data');

async function main(){
  const {groundAnswer}=await import('../../server/src/intelligence/grounded-answer.js');
  const published=new Date(Date.now()-60_000).toISOString();
  const article='https://publisher.example/quantum-battery';
  const calls:string[]=[];
  const fetcher=async(url:string):Promise<any>=>{
    calls.push(url);
    if(url==='https://osirisai.live/api/news') return {ok:true,url,body:JSON.stringify({news:[{title:'Quantum battery prototype completes a new cycle test',description:'Researchers reported a quantum battery prototype and published details of the cycle test.',link:article,published,source:'Fixture wire'}]}),contentType:'application/json',status:200};
    if(url===article) return {ok:true,url,body:'<html><head><title>Quantum battery cycle test</title></head><body><p>Researchers reported that the quantum battery prototype completed a controlled cycle test, while warning that commercial performance has not been established.</p></body></html>',contentType:'text/html',status:200};
    if(url.includes('news.google.com/rss/search')||url.includes('bing.com/search?format=rss')) return {ok:true,url,body:'<rss><channel></channel></rss>',contentType:'application/rss+xml',status:200};
    throw new Error(`Unexpected fetch ${url}`);
  };
  const result=await groundAnswer('latest quantum battery news',{fetcher,forceRefresh:true});
  assert.equal(result.grounded,true);
  if(!result.grounded) throw new Error(result.reason);
  assert.equal(result.searchProvider,'current-news-multi-source');
  assert.equal(result.belowStrictFloor,false);
  assert.equal(result.sources[0]?.discoveredVia,'OSIRIS');
  assert.match(result.passages[0]?.text??'',/controlled cycle test/i);
  assert.ok(calls.includes('https://osirisai.live/api/news'));
  assert.ok(calls.includes(article),'The linked publisher page must be followed and read');
  console.log('PASS OSIRIS news source following: arbitrary topic discovery, publisher fetch, relevant passage grounding and provenance label');
}
void main();
