import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
process.env.SOLOMON_DATA_DIR = mkdtempSync(join(tmpdir(),'selector-capability-test-'));
async function main() {
  const { assessSelectedCapabilityGaps, observeSelectedCapabilities, getSelectorCapabilityNeeds } = await import('../../server/src/runtime/selector-capability-monitor.js');
  const engine = {id:'blender', role:'REQUIRED'} as any;
  const observation = {id:'blender', engine:'blender', repository:'blender/blender', status:'STAGED', pros:[], cons:[]} as any;
  const installation = [{engineId:'titan.blender', state:'MANAGED_INSTALL_REQUIRED'}] as any;
  const assess = (engines: any[], inventory: any = installation, observations: any[] = [observation]) => assessSelectedCapabilityGaps({query:'render a 3d model', engines, installation:inventory, observations});
  assert.equal(assess([engine])[0].status,'REQUIRES_EVALUATION');
  assert.equal(assess([engine])[0].implementationApplied,false);
  assert.equal(assess([{...engine,role:'SUPPORTING'}]).length,0);
  assert.equal(assess([engine],[{engineId:'titan.blender',state:'MANAGED_RUNTIME_READY'}]).length,0);
  assert.equal(assess([engine],[{engineId:'titan.blender',state:'UNSUPPORTED_DEVICE'}])[0].status,'REQUIRES_HARDWARE');
  assert.equal(assess([engine],installation,[{...observation,status:'REJECTED'}])[0].candidates.length,0);
  observeSelectedCapabilities({tenantId:'exact', requestId:'skip', query:'17 plus 25', engines:[engine],directToolResolved:true});
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(getSelectorCapabilityNeeds('exact').length,0);
  console.log('PASS task-relevant gaps, ready lane reuse, blocked candidates, hardware limits, exact-tool bypass');
}
main().catch(error => { console.error(error); process.exit(1); });
