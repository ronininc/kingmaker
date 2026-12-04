import assert from 'node:assert/strict';
import express from '../../server/node_modules/express/index.js';
import { readmeScopeFlagshipRouter } from '../../server/src/routes/readme-scope-flagship.js';
import { bootstrapMetaGovernanceStorage, initMetaGovernanceTestRuntime } from '../meta-governance/setup.js';
const app=express(); app.use('/api/readme-scope-flagship', readmeScopeFlagshipRouter);
const server=app.listen(0); const port=(server.address() as any).port; const base=`http://127.0.0.1:${port}`;
async function get(path:string){const r=await fetch(base+path); const text=await r.text(); assert.equal(r.status,200,text); return JSON.parse(text) as any}
async function main() {
initMetaGovernanceTestRuntime('solomon-readme-scope-'); await bootstrapMetaGovernanceStorage();
try { for (const ep of ['/status','/lanes','/project-twin','/build-tree','/truth-envelope','/voice','/codegen','/fabrication','/crm','/merchant','/evidence','/runtime-profiles','/release-readiness','/release-gates']) { const body=await get('/api/readme-scope-flagship'+ep); assert.equal(body.ok,true); for (const k of ['notAChatbot','governanceIsProduct','allLanesVisible','incompleteLanesLabeled','noUnauthorizedSideEffects','noUngovernedAutoExecution','connectorWritesRequireCapability','localInteractionRetentionGoverned','publicDistributionScopedSeparately','noManufacturingReadinessClaim']) assert.equal(body[k],true,k); if (body.data?.lanes) { assert.ok(body.data.lanes.every((l:any)=>l.visible===true)); assert.ok(body.data.lanes.every((l:any)=>!['TITAN_RUNTIME_STATUS','KINGMAKER_RUNTIME_STATUS'].includes(l.laneId)||l.status!=='BLOCKED')); } assert.ok(body.dangerousActions.every((a:any)=>a.enabled===false && a.applyEnabled===false && a.autoExecute===false)); assert.ok(body.scopedActions.some((a:any)=>a.id==='executeGovernedConnectorProposal'&&a.enabled===true)); } console.log('readme scope flagship runtime endpoints PASS'); } finally { server.close(); }
}
main().catch((error) => { server.close(); console.error(error); process.exit(1); });
