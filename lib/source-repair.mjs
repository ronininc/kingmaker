// Bounded repair of reviewed benign source surfaces. No live edits, activation,
// network tool invocation, model-authored shell commands, or release action.
import {createHash} from 'node:crypto';
const sha=s=>createHash('sha256').update(s).digest('hex');
const checkId=/^[a-z][a-z0-9-]{0,63}$/;
const sourcePath=/^lib\/[a-z][a-z0-9-]{0,63}\.mjs$/;
const restricted=/(?:armor|auth|broker|browser|credential|daemon|installer|network|policy|release|sandbox|security|sign|tool-runner|trust|update)/;
export function createVerifiedSourceRepair({read,verify,diagnose,stage,discard,approvedPaths,requiredChecks}) {
  if([read,verify,diagnose,stage,discard].some(f=>typeof f!=='function')||
     !Array.isArray(approvedPaths)||!approvedPaths.length||approvedPaths.length>8||
     approvedPaths.some(p=>!sourcePath.test(p)||restricted.test(p))||
     !Array.isArray(requiredChecks)||!requiredChecks.length||requiredChecks.length>16||
     requiredChecks.some(c=>!checkId.test(c))) throw Error('REPAIR_SCOPE_REQUIRED');
  const scope=new Set(approvedPaths), expected=new Set(requiredChecks);
  function results(value) {
    if(!Array.isArray(value)||value.length!==expected.size) throw Error('REPAIR_CHECKS_MISSING');
    const seen=new Set();
    const failures=[];
    for(const item of value) {
      if(!expected.has(item?.id)||seen.has(item.id)||!['pass','fail'].includes(item.state)) throw Error('REPAIR_CHECKS_INVALID');
      seen.add(item.id);
      if(item.state==='fail') failures.push(item.id);
    }
    return failures;
  }
  return async function repair({target}={}) {
    if(!scope.has(target)) throw Error('REPAIR_PATH_NOT_APPROVED');
    const baseline=await read(target);
    if(typeof baseline!=='string'||!baseline||Buffer.byteLength(baseline)>128*1024) throw Error('REPAIR_SOURCE_UNAVAILABLE');
    const baseSha=sha(baseline);
    let failures=results(await verify({target,source:baseline,sha256:baseSha}));
    if(!failures.length)return {state:'baseline-passed',attempts:[]};
    const attempts=[];
    let source=baseline;
    const tried=new Set([baseSha]);
    for(let i=0;i<3;i++) {
      const candidate=await diagnose({target,source,failedChecks:[...failures]});
      if(!candidate||candidate.target!==target||candidate.baseSha!==sha(source)||
         typeof candidate.before!=='string'||!candidate.before||candidate.before.length>4000||
         typeof candidate.after!=='string'||candidate.after.length>4000) return {state:'no-scoped-repair',attempts};
      const first=source.indexOf(candidate.before);
      if(first<0||first!==source.lastIndexOf(candidate.before)) return {state:'stale-or-ambiguous-repair',attempts};
      const next=source.slice(0,first)+candidate.after+source.slice(first+candidate.before.length), digest=sha(next);
      if(tried.has(digest))return {state:'no-scoped-repair',attempts};
      tried.add(digest);
      const workspace=await stage({target,baseSha,source:next,sha256:digest});
      try {
        failures=results(await verify({target,source:next,sha256:digest,workspace}));
        attempts.push({sha256:digest,failedChecks:[...failures]});
        if(!failures.length) return {state:'verified-candidate',target,baseSha,sha256:digest,workspace,attempts};
      } catch(e) {
        await discard(workspace);
        throw e;
      }
      await discard(workspace);
      source=next;
    }
    return {state:'checks-still-failing',attempts};
  };
}
