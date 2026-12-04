import assert from 'node:assert/strict';
import { buildContextualEngineActivation } from '../../server/src/runtime/engine-knowledge-router.js';
import { buildTaskSelectionReceipt, decideCloudAssistance, deriveTaskRequirements, selectToolsForTask } from '../../server/src/runtime/task-capability-selector.js';

const gameText='Build a playable 3D game scene with physics, animated characters, and a working local preview.';
const gameEngines=buildContextualEngineActivation({query:gameText,route:'world'});
const gameIds=gameEngines.map(item=>item.id);
for(const id of ['conductor','titan','blender','godot','codegen'])assert.ok(gameIds.includes(id as never),`${id} should be selected from the requested result`);
const gameRequirements=deriveTaskRequirements({text:gameText,route:'world'});
assert.ok(gameRequirements.verbs.includes('BUILD'));
assert.ok(gameRequirements.verbs.includes('RENDER'));
assert.ok(gameRequirements.verbs.includes('SIMULATE'));
assert.ok(gameRequirements.outputs.includes('INTERACTIVE_WORLD'));
assert.equal(gameRequirements.resourceClass,'HEAVY');

const investigationText='Investigate the relationship network among these entities and verify it with independent sources.';
const investigationEngines=buildContextualEngineActivation({query:investigationText,route:'research'});
const investigationIds=investigationEngines.map(item=>item.id);
assert.ok(investigationIds.includes('evidence'));
assert.ok(investigationIds.includes('openaleph'));
assert.ok(!investigationIds.includes('titan'));

const liveText='Summarize current earthquakes and maritime port conditions with sources.';
const liveRequirements=deriveTaskRequirements({text:liveText,route:'research'});
assert.deepEqual(selectToolsForTask(liveRequirements,liveText).map(item=>item.id),['osiris-live-intelligence']);

const githubText='Read GitHub ronininc/TSS issues, pull requests and workflows for a detailed summary.';
const githubRequirements=deriveTaskRequirements({text:githubText,route:'connector'});
assert.ok(githubRequirements.inputs.includes('REPOSITORY'));
assert.deepEqual(selectToolsForTask(githubRequirements,githubText).map(item=>item.id),['github-workspace-read']);

const googleText='Summarize my Google Workspace Gmail, Drive, and Calendar.';
const googleRequirements=deriveTaskRequirements({text:googleText,route:'connector'});
assert.deepEqual(selectToolsForTask(googleRequirements,googleText).map(item=>item.id),['google-browser-workspace-read']);

const sendRequirements=deriveTaskRequirements({text:'Send this client an email with the approved proposal.',route:'connector'});
assert.equal(sendRequirements.sideEffect,'COMMUNICATION');
assert.equal(sendRequirements.requiresConfirmation,true);
const emailReadRequirements=deriveTaskRequirements({text:'Summarize my latest email from the client.',route:'connector'});
assert.equal(emailReadRequirements.sideEffect,'NONE');
assert.equal(emailReadRequirements.requiresConfirmation,false);

const documentResearch=buildContextualEngineActivation({query:'Check the case documents for a summary.',route:'research'});
assert.ok(!documentResearch.some(item=>item.id==='openaleph'));
const freshBuild=buildContextualEngineActivation({query:"That's not what I meant. Build a REST API for inventory.",route:'codegen',context:{activeSurfaceKind:'live-weather',activeEngineIds:['titan','evidence']}});
assert.ok(freshBuild.some(item=>item.id==='codegen'));
assert.ok(!freshBuild.some(item=>item.id==='titan'&&item.role==='REQUIRED'));

const receiptA=buildTaskSelectionReceipt({text:gameText,route:'world',engines:gameEngines});
const receiptB=buildTaskSelectionReceipt({text:gameText,route:'world',engines:gameEngines});
assert.equal(receiptA.digest,receiptB.digest);
assert.deepEqual(receiptA,receiptB);

assert.equal(decideCloudAssistance({localConfidence:.4,localCapacitySufficient:false,independentSourceCount:null,independentSourcesRequired:false,sensitive:false,cloudAvailable:true}).eligible,true);
assert.equal(decideCloudAssistance({localConfidence:.4,localCapacitySufficient:true,independentSourceCount:null,independentSourcesRequired:false,sensitive:false,cloudAvailable:true}).eligible,false);
assert.equal(decideCloudAssistance({localConfidence:null,localCapacitySufficient:null,independentSourceCount:null,independentSourcesRequired:true,sensitive:false,cloudAvailable:true}).eligible,false);
assert.equal(decideCloudAssistance({localConfidence:.4,localCapacitySufficient:false,independentSourceCount:0,independentSourcesRequired:true,sensitive:true,cloudAvailable:true}).eligible,false);

console.log(JSON.stringify({ok:true,gameEngines:gameIds,investigationEngines:investigationIds,liveTools:['osiris-live-intelligence'],receiptDigest:receiptA.digest,cloudPolicy:'two-measured-signals'},null,2));
