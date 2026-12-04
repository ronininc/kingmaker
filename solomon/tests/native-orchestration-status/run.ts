import assert from 'node:assert/strict';
import express from '../../server/node_modules/express/index.js';
import { initDb } from '../../server/src/storage/db.js';
import { nativeOrchestrationStatusRouter } from '../../server/src/routes/native-orchestration-status.js';
import { createTenant } from '../../server/src/storage/tenants.js';
initDb();createTenant('native-status-test','Native status test');const app=express();app.use('/status',nativeOrchestrationStatusRouter);const server=app.listen(0);const base=`http://127.0.0.1:${(server.address() as any).port}`;
async function main(){const response=await fetch(`${base}/status`,{headers:{'x-tenant-id':'native-status-test'}});assert.equal(response.status,200);const body:any=await response.json();assert.equal(body.ok,true);assert.ok(['GOVERNED_NATIVE_READY','PARTIAL_OR_CONFIG_REQUIRED'].includes(body.data.overallState));assert.equal(body.data.internet.nativeProviderTokenRequired,false);assert.equal(body.data.device.rootConfirmationRequired,true);assert.equal(body.data.orchestration.missionRuntime,true);assert.equal(body.data.orchestration.universalSkillRegistry,true);assert.equal(body.data.boundaries.noHiddenInternet,true);assert.equal(body.data.boundaries.noBackgroundSend,true);assert.ok(Array.isArray(body.data.orchestration.localFallback));console.log('native-orchestration-status 10/10');}
main().catch(error=>{console.error(error);process.exitCode=1;}).finally(()=>server.close());
