// Private, deterministic review of previously admitted observations. Does not
// browse, crawl, invoke skills, create CRM records, or authorize engagement.
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
const standard=Object.freeze({
 id:'prose:website-build-standard',
 version:'f295a60fbab5bdcea273f9b83cb2d185428d2af9e4398b2734caade888b2e2f4',
 path:'core/skills/website-build-standard/SKILL.md',
});
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const bounded=(s,n=96)=>typeof s==='string'&&s.length>0&&s.length<=n&&!/[\u0000-\u001f]/.test(s);
const scopeId=s=>typeof s==='string'&&/^[A-Za-z0-9_-]{4,64}$/.test(s);
const policy=Object.freeze({
 'primary-action':{priority:3,impact:'Visitors cannot reach the intended next step.',fact:'intended-action-unreachable'},
 'mobile-layout':{priority:3,impact:'Mobile visitors cannot see or use key content.',fact:'content-clipped-or-overlaps'},
 'keyboard-access':{priority:3,impact:'Keyboard visitors cannot complete a key action.',fact:'required-control-not-keyboard-operable'},
 hierarchy:{priority:2,impact:'Visitors cannot identify the primary information.',fact:'primary-content-obscured'},
 identity:{priority:2,impact:'Visitors cannot identify the organization or offering.',fact:'identity-obscured'},
 'asset-fit':{priority:2,impact:'A missing or obstructive asset prevents understanding.',fact:'content-understanding-blocked'},
 motion:{priority:1,impact:'Observed motion interferes with using the page.',fact:'observed-motion-blocks-use'},
});
const required=['primary-action','mobile-layout','keyboard-access','hierarchy','identity','asset-fit','motion'];

function bundledStandard(){
 const source=new URL('../',import.meta.url);
 const registry=JSON.parse(readFileSync(new URL('catalog/core-skill-registry.json',source),'utf8'));
 const entries=registry.entries.filter(entry=>entry.id===standard.id);
 if(entries.length!==1)return false;
 const {descriptor,provenance}=entries[0];
 if(descriptor.path!==standard.path||descriptor.sha256!==standard.version||
    !Array.isArray(provenance)||!provenance.length||
    !provenance.every(item=>item.path.startsWith('core/skills/website-build-standard/')&&
     !item.path.includes('..')&&sha(readFileSync(new URL(item.path,source)))===item.sha256))return false;
 return sha(readFileSync(new URL(descriptor.path,source)))===standard.version;
}
export function reviewWebsiteOpportunity({caseId,goal,observations,skill,verifyObserved,verifySkill,nowMs}={}){
 const result=(state,reason,details={})=>Object.freeze({state,reason,...details,private:true,outreach:false,crmWrite:false,publication:false});
 try{
  if(!scopeId(caseId)||!['model-exploration','service-discovery','informational'].includes(goal)||
     !Array.isArray(observations)||observations.length!==required.length||!Number.isSafeInteger(nowMs)||
     typeof verifyObserved!=='function')return result('hold','scope-or-coverage-missing');
  const seen=new Set(), gaps=[];
  for(const item of observations){
   if(!item||!Object.hasOwn(policy,item.check)||seen.has(item.check)||!['pass','gap','not-applicable','not-verified'].includes(item.status))
    return result('hold','invalid-evidence');
   seen.add(item.check);
   if(item.status==='not-verified')return result('hold','coverage-not-verified');
   if(!['desktop','mobile','keyboard','reduced-motion'].includes(item.view)||!bounded(item.element)||
      !scopeId(item.evidenceId)||!Number.isSafeInteger(item.atMs)||item.atMs>nowMs||
      nowMs-item.atMs>30*86400000||verifyObserved(Object.freeze({...item,caseId,goal}))!==true||
      (item.check==='mobile-layout'&&item.view!=='mobile')||(item.check==='keyboard-access'&&item.view!=='keyboard'))
     return result('hold','evidence-not-bound');
   if(item.status==='not-applicable'&&(!['motion','asset-fit'].includes(item.check)||!bounded(item.basis)))
     return result('hold','no-applicability-basis');
   if(item.status==='gap'){
    if(item.check==='motion'&&item.fact==='animation-absent')continue;
    if(item.fact!==policy[item.check].fact)return result('hold','gap-not-substantiated');
    gaps.push({check:item.check,evidenceId:item.evidenceId,view:item.view,visitorImpact:policy[item.check].impact});
   }
  }
  if(!gaps.length)return result('pass','no-material-gap',{lead:null});
  if(skill?.id!==standard.id||skill?.version!==standard.version||typeof verifySkill!=='function'||
     !bundledStandard()||verifySkill(Object.freeze({caseId,goal,...standard,checks:gaps.map(g=>g.check)}))!==true)
   return result('hold','approved-skill-coverage-missing');
  const suggestions=gaps.sort((a,b)=>policy[b.check].priority-policy[a.check].priority||
    (a.check<b.check?-1:a.check>b.check?1:0)).slice(0,3).map(g=>Object.freeze({...g,skillId:standard.id,skillVersion:standard.version}));
  return result('review','material-visible-gap',{lead:Object.freeze({caseId,goal,suggestions:Object.freeze(suggestions)})});
 }catch{return result('hold','evidence-or-catalog-unavailable');}
}
