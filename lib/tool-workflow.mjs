// Use a reviewed tool now; saving a reusable declaration is a separate job.
// An interface is data, never executable instructions or a source of authority.
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const key = /^[a-z][a-z0-9-]{0,63}$/;
const hex = /^[a-f0-9]{64}$/;
const atom = /^[a-zA-Z0-9][a-zA-Z0-9 ._-]{0,119}$/;
const fail = reason => { throw Error(reason); };
const identity = row => sha(JSON.stringify({
  id: row.id, sourceSha256: row.sourceSha256,
  operations: row.operations.map(({id,effect,description}) => ({ id,effect,description })),
}));

export function createToolWorkflow({ state, resolve, plan, scan, prepareInstall = async () => {}, record = () => {} }) {
  if (!state || [resolve,plan,scan,prepareInstall].some(fn => typeof fn !== 'function')) fail('TOOL_WORKFLOW_DEPENDENCIES_REQUIRED');
  const dir = join(state,'tool-workflow');
  const issued = new WeakSet();
  const queued = new WeakSet();
  let jobs = 0;
  let pending = Promise.resolve();
  const notify = data => { try { record(data); } catch {} };
  const file = (kind,id) => join(dir,kind+'-'+id+'.json');
  async function write(kind,id,data) {
    await mkdir(dir,{recursive:true,mode:0o700});
    const target=file(kind,id);
    const temp=target+'.'+randomUUID()+'.tmp';
    await writeFile(temp,JSON.stringify(data)+'\n',{flag:'wx',mode:0o600});
    await rename(temp,target);
  }
  async function read(kind,id) {
    return JSON.parse(await readFile(file(kind,id),'utf8'));
  }
  async function review(target) {
    const row=await resolve(target);
    if (!row || row.reviewed !== true || !key.test(row.id ?? '') ||
      !hex.test(row.sourceSha256 ?? '') || !Array.isArray(row.operations) ||
      !row.operations.length || row.operations.length > 32) fail('NO_REVIEWED_TOOL_INTERFACE');
    const ops=new Map();
    for (const op of row.operations) {
      if (!key.test(op.id ?? '') || ops.has(op.id) ||
        !['read-only','workspace-output'].includes(op.effect) ||
        !atom.test(op.description ?? '') ||
        [op.validate,op.invoke,op.verify].some(fn => typeof fn !== 'function')) fail('UNSAFE_TOOL_INTERFACE');
      ops.set(op.id,{...op});
    }
    const descriptors=[...ops.values()].map(({id,effect,description}) => ({id,effect,description}));
    return { id:row.id, ops, descriptors, digest:identity({...row,operations:descriptors}) };
  }
  async function execute({ target, request, workDir, expected = null }) {
    if (typeof request !== 'string' || !request.trim() || request.length > 4096 || typeof workDir !== 'string' || !workDir) fail('BOUNDED_TOOL_REQUEST_REQUIRED');
    const tool=await review(target);
    if (expected && (tool.id!==expected.tool || tool.digest!==expected.interfaceSha256)) fail('TOOL_INTERFACE_CHANGED');
    const options=tool.descriptors.filter(op => !expected || op.id===expected.operation);
    const choice=await plan({ request, operations:structuredClone(options) });
    if (!choice || !options.some(op => op.id===choice.operation)) fail('NO_MATCHING_TOOL_ACTION');
    const op=tool.ops.get(choice.operation);
    const params=op.validate(structuredClone(choice.inputs),{workDir});
    const outcome=await op.invoke(params,{workDir,replay:expected!==null});
    const verified=await op.verify(outcome,params,{workDir});
    if (verified?.ok!==true || !hex.test(verified.outputSha256 ?? '')) fail('TOOL_RESULT_NOT_VERIFIED');
    const receipt=Object.freeze({id:randomUUID(),tool:tool.id,interfaceSha256:tool.digest,operation:op.id,outputSha256:verified.outputSha256});
    issued.add(receipt);
    return { output:outcome,receipt };
  }
  async function use(target,{request,workDir}) {
    return execute({target,request,workDir});
  }
  async function enqueueInstall(receipt) {
    if (!issued.has(receipt) || queued.has(receipt)) fail('VERIFIED_TOOL_RUN_REQUIRED');
    if (jobs >= 8) fail('TOOL_SAVE_QUEUE_FULL');
    jobs++;
    queued.add(receipt);
    const id=receipt.id;
    try { await write('job',id,{id,state:'queued'}); }
    catch(error) { jobs--; queued.delete(receipt); throw error; }
    const capability={
      schema:'kingmaker.replayable-tool-method/1',
      tool:receipt.tool,operation:receipt.operation,interfaceSha256:receipt.interfaceSha256,
    };
    pending=pending.then(async () => {
      try {
        const bytes=JSON.stringify(capability)+'\n';
        const verdict=await scan(bytes);
        if (verdict?.sha256!==sha(bytes) || verdict.record?.verdict!=='pass') fail('TOOL_METHOD_ADMISSION_REQUIRED');
        await prepareInstall(capability);
        await write('skill',id,capability);
        await write('job',id,{id,state:'ready',skillSha256:sha(bytes)});
        notify({id,state:'ready'});
      } catch {
        await write('job',id,{id,state:'held'}).catch(()=>{});
        notify({id,state:'held'});
      } finally { jobs--; }
    });
    return {id,state:'queued'};
  }
  async function status(id) {
    if (!/^[a-f0-9-]{36}$/.test(id)) fail('INVALID_TOOL_JOB_ID');
    return read('job',id);
  }
  async function replay(id,{request,workDir}) {
    const job=await status(id);
    if (job.state!=='ready') fail('TOOL_METHOD_NOT_READY');
    const bytes=await readFile(file('skill',id));
    if (sha(bytes)!==job.skillSha256) fail('TOOL_METHOD_CHANGED');
    const skill=JSON.parse(bytes);
    if (skill?.schema!=='kingmaker.replayable-tool-method/1'||!key.test(skill.tool??'')||
      !key.test(skill.operation??'')||!hex.test(skill.interfaceSha256??'')) fail('TOOL_METHOD_INVALID');
    return execute({target:skill.tool,request,workDir,expected:skill});
  }
  return {use,enqueueInstall,status,replay,drain:()=>pending};
}
