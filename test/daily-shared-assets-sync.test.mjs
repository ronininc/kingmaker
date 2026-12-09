import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createDailySharedAssetsSync,sharedAssetsDay,SHARED_ASSETS_CRON} from '../lib/daily-shared-assets-sync.mjs';

test('daily mirror aligns to Arizona midnight, regardless of app jobs',async()=>{
 assert.equal(SHARED_ASSETS_CRON,'0 7 * * *');
 let now=Date.parse('2026-12-09T06:59:59Z');
 assert.equal(sharedAssetsDay(now),'2026-12-08');
 const calls=[], due=new Set();
 const api={claimDay:async({day})=>{if(due.has(day))return false;due.add(day);return true;},
  fetchApprovedSnapshot:async()=>{calls.push('catalog');return {bytes:'signed catalog only'};},
  verifySnapshot:async()=>({ok:true}), replaceVerifiedMirror:async()=>calls.push('replace'),now:()=>now};
 const refresh=createDailySharedAssetsSync(api);
 assert.equal((await refresh()).state,'updated');
 assert.equal((await createDailySharedAssetsSync(api)()).state,'already-checked');
 now+=1000;
 assert.equal(sharedAssetsDay(now),'2026-12-09');
 assert.equal((await refresh()).state,'updated');
 assert.deepEqual(calls,['catalog','replace','catalog','replace']);
});
test('a bad snapshot never replaces the last verified mirror or triggers an install',async()=>{
 const ran=[];
 const refresh=createDailySharedAssetsSync({claimDay:async()=>true,fetchApprovedSnapshot:async()=>({}),verifySnapshot:async()=>({ok:false}),
 replaceVerifiedMirror:async()=>{ran.push('replace');}});
 assert.equal((await refresh()).state,'not-verified');
 assert.deepEqual(ran,[]);
});
