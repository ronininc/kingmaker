import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.SOLOMON_DATA_DIR=join(mkdtempSync(join(tmpdir(),'solomon-human-direction-')),'data');

async function main():Promise<void>{
  const {fabricationChecklist,mediaChecklist}=await import('../../server/src/intelligence/requirement-elicitation.js');
  const {nextHumanCreativeQuestion,compileHumanCreativeDirection}=await import('../../server/src/runtime/human-creative-direction.js');
  const {recordHumanCreativeAnswer,getHumanCreativeIntake}=await import('../../server/src/runtime/human-creative-direction-store.js');
  const {buildCadPrompt}=await import('../../server/src/runtime/fabrication/cad-fabrication.js');
  const {planRoute}=await import('../../server/src/runtime/route-dispatch.js');
  assert.equal(mediaChecklist().slots.length,6);
  assert.equal(fabricationChecklist().slots.length,6);
  assert.match(fabricationChecklist().slots[0]!.question,/operating environment/i);
  assert.match(fabricationChecklist().slots[3]!.question,/loads.*tolerances/i);
  assert.match(fabricationChecklist().slots[4]!.question,/failure modes/i);
  assert.match(fabricationChecklist().slots[5]!.question,/measurable Digital Twin tests/i);
  assert.throws(()=>compileHumanCreativeDirection({purposeAudience:'shop floor'},'fabrication'),/INCOMPLETE/);
  const answers={
    purposeAudience:'A field technician uses it outdoors in dust and rain.',
    meaningStory:'A folding linkage should turn one deliberate motion into a rigid support.',
    visualTaste:'Compact, glove-friendly, honest machined surfaces with no decorative bulk.',
    mustHave:'100 mm envelope, 25 kg static load, M6 interface, 0.2 mm fit tolerance, 6061 aluminum.',
    mustAvoid:'Finger pinch points, water traps, fatigue at the hinge and inaccessible fasteners.',
    successTest:'Factor of safety at least 2 under 25 kg, deflection under 0.5 mm, and 10,000 cycles without interference.',
  } as const;
  let i=0;
  for(const [field,value] of Object.entries(answers)){
    const record=recordHumanCreativeAnswer({tenantId:'operator',taskId:'twin-1',domain:'fabrication',field:field as keyof typeof answers,value});
    assert.equal(record.revision,++i);
  }
  const stored=getHumanCreativeIntake('operator','twin-1');
  assert.ok(stored?.compiledDirection);
  assert.equal(stored!.compiledDirection!.source,'OPERATOR_RESPONSES');
  assert.equal(stored!.revisions[0]!.previousDigest.length,64);
  const next=nextHumanCreativeQuestion({kind:'digital twin',answers:stored!.answers});
  assert.equal(next.ready,true);
  const prompt=buildCadPrompt({subject:'folding support',humanDirection:stored!.compiledDirection!,digitalTwinTestPlan:[answers.successTest]});
  for(const expected of ['field technician','folding linkage','Finger pinch points','Factor of safety at least 2','Digital Twin checks']) assert.match(prompt,new RegExp(expected,'i'));
  const base={tenantId:'operator',userId:'root',conversationId:'cockpit-fab',liveTaskId:'cockpit-fab',transcript:'fabricate a concept mounting bracket'};
  let plan=await planRoute('fabrication',base);
  for(const [field,value] of Object.entries(answers)){
    assert.equal(plan.kind,'NEEDS');
    if(plan.kind!=='NEEDS') throw new Error('expected fabrication question');
    assert.equal(plan.slotId,`human.fabrication.${field}`);
    plan=await planRoute('fabrication',{...base,answeredSlotId:plan.slotId,answeredSlotValue:value});
  }
  assert.equal(plan.kind,'READY','six operator answers should unlock the real CAD execution plan');

  const mediaAnswers={
    purposeAudience:'Restaurant customers choosing a late-night meal from the front window.',
    meaningStory:'The kitchen is still alive after the rest of the block has gone quiet.',
    visualTaste:'Warm tungsten light, deep ink shadows, handmade type and restrained metallic accents.',
    mustHave:'The real restaurant name, Friday hours and one clear order-now action.',
    mustAvoid:'Generic neon gradients, invented reviews, fake food photography and clutter.',
    successTest:'The name and order action read in three seconds at phone size and no fact is invented.',
  } as const;
  const mediaBase={tenantId:'operator',userId:'root',conversationId:'cockpit-media',liveTaskId:'cockpit-media',transcript:'create a poster for Ronin Kitchen'};
  // BUILD FIRST, ASK AS YOU GO (operator decision 2026-09-27): an un-briefed creative request
  // PRODUCES a provisional design from what the operator said and asks the next open direction
  // field alongside it (followUp), instead of walling production behind six questions. The
  // contract under test: every field the operator has NOT supplied is still asked, each at most
  // once; a provisional design never carries OPERATOR_RESPONSES authority; and the complete brief
  // is stamped OPERATOR_RESPONSES and actually SHAPES the design (taste → palette, never headline).
  let mediaPlan=await planRoute('create',mediaBase);
  const asked:string[]=[];
  let mediaResult:any=null;
  for(let turn=0;turn<8;turn++){
    let slotId:string|undefined;
    if(mediaPlan.kind==='NEEDS'){ slotId=mediaPlan.slotId; }
    else{
      assert.equal(mediaPlan.kind,'READY');
      if(mediaPlan.kind!=='READY') throw new Error('expected media execution plan');
      mediaResult=await mediaPlan.execute();
      assert.equal(mediaResult.executed,true,'build-first: every turn produces a design');
      slotId=mediaResult.followUp?.slotId;
      if(!slotId) break;
      assert.equal(mediaResult.output?.humanAuthority,'OPERATOR_REQUEST_PARTIAL','a provisional design must not claim operator authority');
    }
    assert.match(String(slotId),/^human\.media\.(?:purposeAudience|meaningStory|visualTaste|mustHave|mustAvoid|successTest)$/,`unexpected brief slot ${slotId}`);
    assert.ok(!asked.includes(String(slotId)),`Solomon asked for ${slotId} twice`);
    asked.push(String(slotId));
    const field=String(slotId).replace('human.media.','') as keyof typeof mediaAnswers;
    mediaPlan=await planRoute('create',{...mediaBase,answeredSlotId:slotId,answeredSlotValue:mediaAnswers[field]});
    assert.ok(asked.length<=6,'the brief must never ask more than its six fields');
  }
  assert.ok(asked.length>0,'an un-briefed creative request must still be asked about');
  assert.ok(mediaResult && !mediaResult.followUp,'six operator answers should complete the brief');
  assert.equal(mediaResult.executed,true);
  assert.equal(mediaResult.output?.humanAuthority,'OPERATOR_RESPONSES');
  assert.equal(mediaResult.output?.directionStatus,'COMPLETE');
  assert.equal(mediaResult.output?.humanDirection?.meaningStory,mediaAnswers.meaningStory);
  assert.match(String(mediaResult.output?.generationInput),/kitchen is still alive/i);
  // The direction shapes the design as structured choices — "warm tungsten light" selects the warm
  // palette — while the headline stays the request, never the six-answer brief.
  assert.equal(mediaResult.output?.directedDesign?.palette,'warm-amber');
  assert.ok(mediaResult.output?.directedDesign?.tasteTerms?.includes('tungsten'));
  assert.match(String(mediaResult.output?.svg),/>RONIN</);
  assert.doesNotMatch(String(mediaResult.output?.svg),/CREATIVE DIRECTION|PURPOSE AND AUDIENCE/i);
  console.log('HUMAN_CREATIVE_DIRECTION_PASS · media/fabrication questions, revision chain, immutable human authority, CAD Digital Twin bridge, and real media artifact proven');
}
main().catch((error)=>{console.error(error);process.exitCode=1;});
