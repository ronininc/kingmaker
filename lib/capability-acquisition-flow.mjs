// Connect need detection, public options, owner choice, verified use, and optional save.
import {randomUUID} from 'node:crypto';
const key=/^[a-z][a-z0-9-]{0,63}$/;
const term=/^[A-Za-z0-9][A-Za-z0-9+.-]{0,31}$/;

export function createCapabilityAcquisition({identifyNeed,discover,reviewCandidate,workflow,now=Date.now}={}) {
  if ([identifyNeed,discover,reviewCandidate,workflow?.use,workflow?.enqueueInstall].some(f=>typeof f!=='function')) throw Error('ACQUISITION_DEPENDENCIES_REQUIRED');
  const offers=new Map();
  const busy=new Set();
  async function start({conversation,request,workDir,allowPublicSearch=false}={}) {
    if(typeof conversation!=='string'||!conversation||conversation.length>80||typeof request!=='string'||!request.trim()||request.length>4096) throw Error('INVALID_ACQUISITION_REQUEST');
    if(busy.has(conversation)) return {state:'request-busy'};
    busy.add(conversation);
    try {
      offers.delete(conversation);
      const need=await identifyNeed({request});
      if(key.test(need?.availableTool??'')) return {state:'already-available',tool:need.availableTool};
      if(!need?.missing||!Array.isArray(need.publicTerms)||!need.publicTerms.length||need.publicTerms.length>6||
        need.publicTerms.some(x=>typeof x!=='string'||!term.test(x))) return {state:'needs-specific-capability'};
      if(!allowPublicSearch) return {state:'public-search-approval-required',terms:[...need.publicTerms]};
      // Pass only approved public search words, never the original task or files.
      const result=await discover({terms:[...need.publicTerms],exactPhrase:true,limit:6});
      const options=[];
      const seen=new Set();
      for(const row of (result?.candidates??[]).slice(0,6)) {
        const k=await reviewCandidate(row);
        if(!k||k.repository!==row.repository||!key.test(k.tool??'')||seen.has(k.tool)||
          !['MIT','Apache-2.0','GPL-2.0-only','GPL-3.0-only','GPL-2.0','GPL-3.0','MPL-2.0','BSD-3-Clause'].includes(k.license)||
          typeof k.bestFor!=='string'||!k.bestFor.trim()||k.bestFor.length>160||
          typeof k.tradeoff!=='string'||!k.tradeoff.trim()||k.tradeoff.length>160) continue;
        seen.add(k.tool);
        options.push(Object.freeze({id:randomUUID(),...Object.fromEntries(['tool','repository','license','bestFor','tradeoff'].map(p=>[p,k[p]]))}));
        if(options.length===3) break;
      }
      if(!options.length) return {state:'no-reviewed-matching-tools'};
      const offer={id:randomUUID(),expires:now()+5*60_000,options,request,workDir};
      if(offers.size>=16) offers.delete(offers.keys().next().value);
      offers.set(conversation,offer);
      return {state:'awaiting-choice',offerId:offer.id,options:[...options]};
    } finally {busy.delete(conversation);}
  }
  async function choose({conversation,offerId,optionId,owner=false,keep=false}={}) {
    const offer=offers.get(conversation);
    if(owner!==true||!offer||offer.id!==offerId||now()>=offer.expires) throw Error('OWNER_CHOICE_REQUIRED');
    const option=offer.options.find(x=>x.id===optionId);
    if(!option) throw Error('UNKNOWN_TOOL_CHOICE');
    if(busy.has(conversation)) return {state:'request-busy'};
    offers.delete(conversation);
    busy.add(conversation);
    try {
      const used=await workflow.use(option.tool,{request:offer.request,workDir:offer.workDir});
      if(!/^[0-9a-f]{64}$/.test(used?.receipt?.outputSha256??'')) throw Error('TOOL_RESULT_NOT_VERIFIED');
      if(keep!==true)return {state:'verified',...used};
      try {
        const saved=await workflow.enqueueInstall(used.receipt);
        return {state:'verified',...used,saved};
      } catch {
        return {state:'verified',...used,saved:{state:'not-queued'}};
      }
    } finally {busy.delete(conversation);}
  }
  return {start,choose};
}
