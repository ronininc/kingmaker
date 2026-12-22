import test from 'node:test';
import assert from 'node:assert/strict';
import {reviewWebsiteOpportunity} from '../lib/website-opportunity-review.mjs';
const fixture=()=>({
 caseId:'sample-car-brand',goal:'model-exploration',nowMs:1000,
 observations:['primary-action','mobile-layout','keyboard-access','hierarchy','identity','asset-fit','motion'].map((check,i)=>({
  check,status:'pass',view:check==='mobile-layout'?'mobile':check==='keyboard-access'?'keyboard':'desktop',
  element:'synthetic example',evidenceId:'evidence-'+i,atMs:900
 })),
 skill:{id:'prose:website-build-standard',version:'f295a60fbab5bdcea273f9b83cb2d185428d2af9e4398b2734caade888b2e2f4'},
 verifyObserved:()=>true,verifySkill:()=>true,
});
test('known good and absent animation are no-lead outcomes',()=>{
 const f=fixture();
 assert.equal(reviewWebsiteOpportunity(f).lead,null);
 Object.assign(f.observations[6],{status:'gap',fact:'animation-absent'});
 assert.equal(reviewWebsiteOpportunity(f).state,'pass');
});
test('unknown views, unsupported gaps and missing authorization hold',()=>{
 const f=fixture();
 f.observations[1].status='not-verified';
 assert.equal(reviewWebsiteOpportunity(f).state,'hold');
 f.observations[1].status='gap';
 assert.equal(reviewWebsiteOpportunity(f).reason,'gap-not-substantiated');
 f.observations[1].fact='content-clipped-or-overlaps';
 assert.equal(reviewWebsiteOpportunity({...f,verifySkill:()=>false}).reason,'approved-skill-coverage-missing');
 f.observations[1].view='desktop';
 assert.equal(reviewWebsiteOpportunity(f).reason,'evidence-not-bound');
});
test('visible material mobile issue maps to exact approved bundled skill, private review only',()=>{
 const f=fixture();
 Object.assign(f.observations[1],{status:'gap',fact:'content-clipped-or-overlaps',caseId:'injected'});
 const out=reviewWebsiteOpportunity({...f,verifyObserved:e=>e.caseId===f.caseId});
 assert.equal(out.state,'review');
 assert.equal(out.lead.suggestions[0].skillVersion,f.skill.version);
 assert.equal(out.outreach,false);assert.equal(out.crmWrite,false);assert.equal(out.publication,false);
});
