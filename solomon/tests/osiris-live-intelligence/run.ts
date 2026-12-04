import assert from 'node:assert/strict';
import { join } from 'node:path';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
async function main() {
process.env.SOLOMON_DATA_DIR=join(mkdtempSync(join(tmpdir(),'osiris-live-')),'data');
process.env.NODE_ENV='test';
const {initDb}=await import('../../server/src/storage/db.js'); initDb();
const {createTenant}=await import('../../server/src/storage/tenants.js'); createTenant('test','Test','standard');
const {ensureOsirisLiveSkill,parseOsirisResearch,parseOsirisNewsItems,readOsirisLiveIntelligence}=await import('../../server/src/runtime/osiris-live-intelligence.js');
const {osirisLiveIntelligenceManifest}=await import('../../server/src/runtime/osiris-live-intelligence-manifest.js');
const {validateCapabilitySkill}=await import('../../server/src/runtime/capability-skill-registry.js');

assert.equal(validateCapabilitySkill(osirisLiveIntelligenceManifest('test')).valid,true);
assert.deepEqual(parseOsirisResearch('Use Osiris to summarize earthquakes, maritime, cables and live news')?.operations,['earthquakes','maritime','submarine-cables']);
assert.equal(parseOsirisResearch('Use Osiris to research the latest AI news'),null,'News-only asks must use the corroborating research lane');
assert.equal(parseOsirisResearch('What is the latest semiconductor news?'),null,'Arbitrary news must not stop at an OSIRIS summary');
assert.equal(parseOsirisResearch('Post this to Osiris'),null);
assert.deepEqual(parseOsirisResearch('check live CCTV in Arizona'),{operations:['regional-cctv-directory'],cctvRegion:'arizona'});
assert.deepEqual(parseOsirisResearch('Show me a live view of Kentucky.'),{operations:['regional-cctv-directory'],cctvRegion:'kentucky',cctvProviderRegion:'us-east'});
assert.deepEqual(parseOsirisResearch('Show me life feeds in Kentucky.'),{operations:['regional-cctv-directory'],cctvRegion:'kentucky',cctvProviderRegion:'us-east'},'STT life/live substitution still reaches the intended feed lane');
assert.equal(parseOsirisResearch('Show me Kentucky'),null,'A normal place view remains outside the OSIRIS live-evidence lane');
assert.equal(parseOsirisResearch('Create a live 3D view of Kentucky'),null,'An explicit 3-D creation remains a Titan/world request');
ensureOsirisLiveSkill('test');
const calls:string[]=[];
const result=await readOsirisLiveIntelligence('test',{operations:['earthquakes','global-incidents','maritime']},async(input:any)=>{
  calls.push(input.operationId);
  const response=input.operationId==='earthquakes'?{earthquakes:[{magnitude:4.2,place:'Test ridge'}],timestamp:'2026-09-06T00:00:00Z'}
    :input.operationId==='global-incidents'?{events:[{name:'Test incident'}],source:'GDACS RSS API',timestamp:'2026-09-06T00:01:00Z'}
    :{ports:[{name:'Test port',congestion:'HIGH'}],chokepoints:[],ships:[],timestamp:'2026-09-06T00:02:00Z'};
  return {invocationId:`receipt-${input.operationId}`,state:'SUCCEEDED',httpStatus:200,response} as any;
});
assert.deepEqual(calls,['earthquakes','global-incidents','maritime']);
assert.equal(result.ok,true); assert.equal(result.partial,false); assert.equal(result.pollMode,'ON_DEMAND');
assert.equal(result.observations.length,3); assert.equal(result.confidence,0.42);
assert.equal(result.evidenceViews.length,3); assert.match(result.displayUrl,/layers=earthquakes,global_incidents,maritime/);
assert.match(result.summary,/not independently verified/i); assert.match(result.summary,/upstream as-of/);
const news=parseOsirisNewsItems({news:[
  {title:'Research team publishes a new result',description:'The linked report describes the result and its limits.',link:'https://example.org/report',published:'2026-09-06T01:00:00Z',source:'Example'},
  {title:'Bad scheme',description:'ignored',link:'javascript:alert(1)',published:'2026-09-06T01:00:00Z'},
]});
assert.equal(news.length,1); assert.equal(news[0]?.publishedAt,'2026-09-06T01:00:00.000Z');
const newsResult=await readOsirisLiveIntelligence('test',{operations:['news']},async(input:any)=>({invocationId:'receipt-news',state:'SUCCEEDED',httpStatus:200,response:{news:[{title:'Research team publishes a new result',description:'The linked report describes the result and its limits.',link:'https://example.org/report',published:'2026-09-06T01:00:00Z'}],timestamp:'2026-09-06T01:01:00Z'}} as any));
assert.equal(newsResult.ok,true); assert.match(newsResult.summary,/require subject filtering, page reads and independent corroboration/i);
const oversized=await readOsirisLiveIntelligence('test',{operations:['regional-cctv-directory']},async()=>{throw new Error('must not call');});
assert.equal(oversized.ok,false); assert.match(oversized.summary,/name a supported region/);
const cameras=await readOsirisLiveIntelligence('test',{operations:['regional-cctv-directory'],cctvRegion:'arizona'},async()=>({invocationId:'receipt-cctv',state:'SUCCEEDED',httpStatus:200,response:{cameras:[
  {name:'Fuel plaza camera',stream_url:'https://camera.example/live'},
  {name:'Directory-only camera'},
]}} as any));
assert.equal(cameras.evidenceViews.length,2);
assert.equal(cameras.evidenceViews[0]?.liveUrl,'https://camera.example/live');
assert.equal(cameras.evidenceViews[1]?.status,'METADATA_ONLY');
assert.match(cameras.evidenceViews[0]?.claimLimit??'',/legible timestamped capture/i);
const kentucky=await readOsirisLiveIntelligence('test',{operations:['regional-cctv-directory'],cctvRegion:'kentucky',cctvProviderRegion:'us-east'},async(input:any)=>{
  assert.equal(input.query.region,'us-east');
  return {invocationId:'receipt-kentucky',state:'SUCCEEDED',httpStatus:200,response:{cameras:[
    {name:'Hamilton, OH',external_url:'https://example.org/ohio'},
    {name:'Cincinnati-Covington EarthCam',city:'Covington',feed_url:'https://example.org/kentucky.jpg',external_url:'https://www.earthcam.com/usa/kentucky/covington/'},
  ]}} as any;
});
assert.equal(kentucky.ok,true); assert.equal(kentucky.evidenceViews.length,1);
assert.equal(kentucky.evidenceViews[0]?.previewUrl,'https://example.org/kentucky.jpg');
assert.match(kentucky.evidenceViews[0]?.liveUrl??'',/earthcam\.com\/usa\/kentucky/);
const noKentucky=await readOsirisLiveIntelligence('test',{operations:['regional-cctv-directory'],cctvRegion:'kentucky-empty',cctvProviderRegion:'us-east'},async()=>({invocationId:'receipt-no-kentucky',state:'SUCCEEDED',httpStatus:200,response:{cameras:[{name:'Hamilton, OH'}]}} as any));
assert.equal(noKentucky.ok,false); assert.match(noKentucky.summary,/NO_CAMERAS_FOUND_FOR_KENTUCKY_EMPTY/);
console.log('OSIRIS live intelligence: arbitrary news selection, bounded discovery parsing, exact read-only skill, source timestamps, confidence inheritance, CCTV size guard and no-poll behavior passed.');
}
void main();
