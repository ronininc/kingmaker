import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtempSync,mkdirSync,realpathSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {stageBlenderReadback} from '../lib/blender-stage-playbook.mjs';
const digest=x=>createHash('sha256').update(x).digest('hex');
test('deterministic Blender readback isolates scratch, rejects unknown dials/stale bytes and never stages',async t=>{
 const root=realpathSync(mkdtempSync(join(tmpdir(),'km-stage-test-')));
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 const workDir=join(root,'work'), deliveryRoot=join(root,'delivery');
 const directory=join(workDir,'workflow-X42'), methodFile=join(root,'method'),runtimeFile=join(root,'runtime');
 mkdirSync(directory,{recursive:true});mkdirSync(deliveryRoot);
 writeFileSync(methodFile,'approved method');writeFileSync(runtimeFile,'runtime identity only');
 writeFileSync(join(directory,'resume-input.blend'),'original');
 const method={schema:'kingmaker.blender-workflow/1',operations:[]};
 const pins={method:digest('approved method'),runtime:digest('runtime identity only'),scene:digest(JSON.stringify(method)),checkpoint:digest('original')};
 const artifacts=['project.blend','state.json'].map(name=>{
  const path=join(directory,name);writeFileSync(path,name);return {path,bytes:Buffer.byteLength(name),sha256:digest(name)};
 });
 const options={render:false,device:'CPU'}, result={directory,artifacts,status:'prepared-not-rendered',
  handoff:{parentProjectSha256:pins.checkpoint,workflowSha256:pins.scene,projectSha256:artifacts[0].sha256}};
 const params={workDir,deliveryRoot,job:'demo-job',shot:'shot-01',method,methodRef:'blender-still-render@1.0',
  methodFile,runtimeFile,pins,options,result,approveScope:()=>true};
 const output=await stageBlenderReadback(params);
 assert.deepEqual(output,await stageBlenderReadback(params));
 assert.equal(output.manifestPath,'jobs/demo-job/shots/shot-01/manifest.json');
 assert.deepEqual(output.artifacts.map(r=>r.path),['jobs/demo-job/shots/shot-01/project.blend','jobs/demo-job/shots/shot-01/state.json']);
 assert.equal(output.staged,false);assert.equal(output.crossMachineBitwiseClaim,false);
 await assert.rejects(stageBlenderReadback({...params,approveScope:()=>false}),/BLENDER_STAGE_APPROVAL/);
 await assert.rejects(stageBlenderReadback({...params,options:{...options,samples:25}}),/BLENDER_STAGE_OPTIONS/);
 await assert.rejects(stageBlenderReadback({...params,pins:{...pins,runtime:'f'.repeat(64)}}),/BLENDER_STAGE_INPUT_PIN/);
 writeFileSync(join(directory,'resume-input.blend'),'changed');
 await assert.rejects(stageBlenderReadback(params),/BLENDER_STAGE_CHECKPOINT_CHANGED/);
 writeFileSync(join(directory,'resume-input.blend'),'original');
 writeFileSync(artifacts[0].path,'modified');
 await assert.rejects(stageBlenderReadback(params),/BLENDER_STAGE_STALE_ARTIFACT/);
 mkdirSync(join(deliveryRoot,'jobs/demo-job/shots/shot-01'),{recursive:true});
 await assert.rejects(stageBlenderReadback(params),/BLENDER_STAGE_COLLISION/);
});
