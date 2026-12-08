// Resolve missing benign tool actions without turning discovery into execution authority.
const recoverable=new Set(['NO_REVIEWED_TOOL_INTERFACE','NO_MATCHING_TOOL_ACTION','TOOL_RESULT_NOT_VERIFIED']);
const id=/^[a-z][a-z0-9-]{0,63}$/;
const term=/^[A-Za-z0-9][A-Za-z0-9+.-]{0,31}$/;

export function createToolRepair({use,findAlternatives,makeWorkDir}) {
  if([use,findAlternatives,makeWorkDir].some(fn=>typeof fn!=='function')) throw Error('TOOL_REPAIR_DEPENDENCIES_REQUIRED');
  return async function repair({initial,request,publicTerms}={}) {
    if(!id.test(initial??'')||typeof request!=='string'||!request.trim()||request.length>4096||
       !Array.isArray(publicTerms)||!publicTerms.length||publicTerms.length>6||
       publicTerms.some(x=>typeof x!=='string'||!term.test(x))) throw Error('BOUNDED_REPAIR_REQUEST_REQUIRED');
    const candidates=[initial],seen=new Set(),dirs=new Set(),attempts=[];
    let searched=false;
    for(const candidate of candidates) {
      if(seen.size>=3) break;
      if(!id.test(candidate)||seen.has(candidate)) continue;
      seen.add(candidate);
      const workDir=await makeWorkDir();
      if(typeof workDir!=='string'||!workDir||dirs.has(workDir)) throw Error('REPAIR_NEEDS_FRESH_WORKSPACE');
      dirs.add(workDir);
      try {
        // The existing use function verifies reviewed operations and hashes
        // the real result. A candidate name never enlarges those rights.
        const result=await use(candidate,{request,workDir});
        if(!/^[0-9a-f]{64}$/.test(result?.receipt?.outputSha256??'')) throw Error('TOOL_RESULT_NOT_VERIFIED');
        attempts.push({tool:candidate,state:'verified'});
        return {state:'verified',attempts,result};
      } catch(error) {
        const reason=error?.message;
        if(!recoverable.has(reason)) throw error;
        attempts.push({tool:candidate,state:'not-verified',reason});
        if(!searched) {
          searched=true;
          // Raw task and document never go to the discovery callback.
          const alternatives=await findAlternatives({terms:[...publicTerms],reason});
          if(!Array.isArray(alternatives)||alternatives.length>8) throw Error('BOUNDED_ALTERNATIVES_REQUIRED');
          candidates.push(...alternatives.filter(x=>typeof x==='string'&&id.test(x)));
        }
      }
    }
    return {state:'not-verified',attempts};
  };
}
