// A scheduler invokes this task; creating or running an app locally never calls
// it. The cloud catalog is a separate projection of approved GitHub releases.
const PHOENIX_OFFSET=7*3_600_000;
const DAY_KEY=/^\d{4}-\d{2}-\d{2}$/;
export const SHARED_ASSETS_CRON='0 7 * * *'; // 00:00 Phoenix, no DST.
export function sharedAssetsDay(now=Date.now()){
 if(!Number.isSafeInteger(now)||now<PHOENIX_OFFSET)throw Error('invalid schedule time');
 return new Date(now-PHOENIX_OFFSET).toISOString().slice(0,10);
}
export function createDailySharedAssetsSync({claimDay,fetchApprovedSnapshot,verifySnapshot,replaceVerifiedMirror,now=Date.now}={}){
 if([claimDay,fetchApprovedSnapshot,verifySnapshot,replaceVerifiedMirror].some(f=>typeof f!=='function'))
  throw Error('trusted scheduler and catalog hooks required');
 return async function refresh(){
  const at=now(), day=sharedAssetsDay(at);
  if(!DAY_KEY.test(day)||await claimDay({day,at})!==true)return {state:'already-checked',day};
  // claimDay is an atomic durable reservation. A failure leaves the last good
  // mirror intact and does not retry on every app launch.
  try{
   const candidate=await fetchApprovedSnapshot();
   const verdict=await verifySnapshot(candidate,{now:at});
   if(verdict?.ok!==true)return {state:'not-verified',day};
   await replaceVerifiedMirror({snapshot:candidate,verdict,day});
   return {state:'updated',day};
  }catch{return {state:'refresh-failed',day};}
 };
}
