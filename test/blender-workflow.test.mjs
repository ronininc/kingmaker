import test from 'node:test';import assert from 'node:assert/strict';
import {validateWorkflow,compileDemonstration,executeWorkflow} from '../lib/blender-workflow.mjs';
import { createBlenderReplication } from '../lib/blender-replication.mjs';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const workflow={schema:'kingmaker.blender-workflow/1',operations:[{op:'create',id:'Panel',kind:'cube'},{op:'bevel',id:'Panel',width:.03,segments:3}]};
test('bounded declarative operations reject code and excessive input',()=>{assert.equal(validateWorkflow(workflow).operations.length,2);for(const op of [{op:'python',code:'bad'},{op:'create',id:'../bad',kind:'cube'},{op:'bevel',id:'Panel',width:100,segments:3}])assert.throws(()=>validateWorkflow({...workflow,operations:[op]}));});
test('demo requires attested source and preserves exact source digest',async()=>{await assert.rejects(compileDemonstration({transcript:'bevel',compose:()=>workflow}));const m=await compileDemonstration({transcript:'create panel and bevel edges',source:{reference:'local:test',rights:'user-authored',rightsBasis:'original test fixture'},compose:()=>workflow});assert.equal(m.workflow.operations[1].segments,3);assert.match(m.source.sha256,/^[a-f0-9]{64}$/);});
test('tampered compiled recipe fails before Blender',async()=>{const method=await compileDemonstration({transcript:'bevel',source:{reference:'local:test',rights:'user-authored',rightsBasis:'original fixture'},compose:()=>workflow});method.workflow.operations[1].width=.2;await assert.rejects(executeWorkflow({method}),/changed/);});

test('subdivision and shading validate as bounded declarative operations', () => {
  const subdivide = { op: 'subdivide', id: 'Panel', levels: 3 };
  const shade = { op: 'shade', id: 'Panel', mode: 'smooth' };
  assert.deepEqual(validateWorkflow({ ...workflow, operations: [subdivide, shade] }).operations, [subdivide, shade]);
  for (const levels of [0, 5, 1.5]) {
    assert.throws(() => validateWorkflow({ ...workflow, operations: [{ ...subdivide, levels }] }));
  }
  assert.throws(() => validateWorkflow({ ...workflow, operations: [{ ...shade, mode: 'auto' }] }));
});

test('replication requires equality on recorded topology and zero remaining modifiers', async t => {
  const workDir = await mkdtemp(join(tmpdir(), 'blender-topology-test-'));
  t.after(() => rm(workDir, { recursive: true, force: true }));
  const artifactPath = join(workDir, 'project.blend');
  const bytes = Buffer.from('pinned project fixture');
  await writeFile(artifactPath, bytes);
  const observed = { id: 'Panel', type: 'MESH', vertices: 98, faces: 96, quadFaces: 96, closed: true, modifiers: [] };
  const adapter = createBlenderReplication({ workDir, run: async (binary, args) => {
    if (binary === '/usr/bin/codesign') return;
    await writeFile(args.at(-1), JSON.stringify({ schema: 'kingmaker.blender-replication-inspection/1', objects: [observed] }));
  } });
  const pin = '1'.repeat(64);
  const expectation = { id: 'Panel', type: 'MESH', exactVertices: 98, exactFaces: 96, quadFaces: 96, closed: true, modifiers: [] };
  const verify = async expected => (await adapter.verify({
    result: { artifactPath, artifactSha256: createHash('sha256').update(bytes).digest('hex'), methodSha256: pin },
    inputSha256: pin, methodSha256: pin, outcomeFrameSha256: pin, observedOutcome: { objects: [expected] },
  })).ok;
  assert.equal(await verify(expectation), true);
  for (const mismatch of [{ exactVertices: 97 }, { exactFaces: 95 }, { quadFaces: 95 }, { closed: false }]) {
    assert.equal(await verify({ ...expectation, ...mismatch }), false);
  }
  observed.modifiers.push('SUBSURF');
  assert.equal(await verify(expectation), false);
});
