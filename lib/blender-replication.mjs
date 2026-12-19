import { createHash } from 'node:crypto';
import { stat, readFile, mkdtemp, mkdir, realpath, writeFile } from 'node:fs/promises';
import { join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { executeWorkflow, validateWorkflow } from './blender-workflow.mjs';
import { runFilmTool } from './film-production.mjs';

const bundle = '/Applications/Blender.app';
const blender = join(bundle, 'Contents/MacOS/Blender');
const requirement = 'identifier "org.blenderfoundation.blender" and anchor apple generic and certificate leaf[subject.OU] = "68UA947AUU"';
const inspector = fileURLToPath(new URL('../assets/film/inspect-replicated-project.py', import.meta.url));
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const sha = /^[a-f0-9]{64}$/;
const name = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
const close = (observed, expected) => Array.isArray(expected) && expected.length === 3 &&
  expected.every((value, index) => Number.isFinite(value) &&
    Math.abs(observed?.[index] - value) <= Math.max(0.01, Math.abs(value) * 0.01));

function inspectExpectation(outcome, meshes) {
  if (!Array.isArray(outcome?.objects) || !outcome.objects.length || outcome.objects.length > 32) return false;
  if (outcome.exactMeshCount !== undefined &&
      (!Number.isSafeInteger(outcome.exactMeshCount) || outcome.exactMeshCount !== meshes.length)) return false;
  const expectedIds = new Set();
  for (const expected of outcome.objects) {
    const countFields = { exactVertices: 'vertices', exactFaces: 'faces', quadFaces: 'quadFaces' };
    if (!name.test(expected?.id ?? '') || expected.type !== 'MESH' || expectedIds.has(expected.id) ||
        !['dimensions', 'minVertices', 'modifiers', 'closed', ...Object.keys(countFields)]
          .some(key => expected[key] !== undefined)) return false;
    expectedIds.add(expected.id);
    const got = meshes.find(mesh => mesh.id === expected.id && mesh.type === 'MESH');
    if (!got || !Number.isSafeInteger(got.vertices) || got.vertices < 4) return false;
    for (const key of ['dimensions', 'position', 'scale']) {
      if (expected[key] !== undefined && !close(got[key], expected[key])) return false;
    }
    if (expected.minVertices !== undefined &&
        (!Number.isSafeInteger(expected.minVertices) || expected.minVertices < 4 || got.vertices < expected.minVertices)) return false;
    for (const [field, measurement] of Object.entries(countFields)) {
      if (expected[field] !== undefined &&
          (!Number.isSafeInteger(expected[field]) || expected[field] < 0 || expected[field] !== got[measurement])) return false;
    }
    if (expected.closed !== undefined &&
        (typeof expected.closed !== 'boolean' || expected.closed !== got.closed)) return false;
    if (expected.modifiers !== undefined &&
        (!Array.isArray(expected.modifiers) || !Array.isArray(got.modifiers) ||
          (!expected.modifiers.length && got.modifiers.length > 0) ||
          !expected.modifiers.every(mod => typeof mod === 'string' && got.modifiers.includes(mod)))) return false;
  }
  return true;
}

// One signature pin for both signed Blender execution lanes. No PATH fallback.
export async function verifiedStudioBlender(cwd, run = runFilmTool) {
  await run('/usr/bin/codesign', ['--verify', '--strict', '-R=' + requirement, bundle],
    { cwd, timeoutMs: 25_000 });
  return blender;
}

export function createBlenderReplication({ workDir, run = runFilmTool }) {
  const checkedBlender = cwd => verifiedStudioBlender(cwd, run);
  return {
    async renderGeneratedGeometry({ receipt, workflow, render = true, device = 'AUTO' } = {}) {
      const root = await realpath(workDir);
      await checkedBlender(root);
      return executeWorkflow({ method: workflow, workDir: root, blender, run, render, device, generatedGeometry: receipt });
    },
    async replicate({ methodPath, methodSha256, render = false, admittedAssets = null }) {
      if (!sha.test(methodSha256 ?? '') || (await stat(methodPath)).size > 128 * 1024) throw Error('BLENDER_METHOD_REFUSED');
      const bytes = await readFile(methodPath);
      if (digest(bytes) !== methodSha256) throw Error('BLENDER_METHOD_PIN_MISMATCH');
      const fields = [...bytes.toString('utf8').matchAll(/^- blenderWorkflow: (\{[^\r\n]+\})$/gm)];
      if (fields.length !== 1) throw Error('BLENDER_METHOD_WORKFLOW_MISSING');
      const workflow = validateWorkflow(JSON.parse(fields[0][1]));
      if (!workflow.operations.length || (workflow.operations.some(operation => operation.op === 'import-glb') && !admittedAssets)) {
        throw Error('BLENDER_METHOD_WORKFLOW_REFUSED');
      }
      await mkdir(workDir, { recursive: true, mode: 0o700 });
      const root = await realpath(workDir);
      await checkedBlender(root);
      // The approved method can opt into a real local render, not a declared shell command.
      // It uses the same signed Blender, bounded typed operations, and scratch workspace.
      const result = await executeWorkflow({ method: workflow, workDir: root, blender, run, render: render === true,
        manifest: admittedAssets?.manifest, assetRoot: admittedAssets?.assetRoot });
      const artifact = result.artifacts.find(item => item.path === result.project);
      if (!artifact || !sha.test(artifact.sha256)) throw Error('BLENDER_REPLICATION_ARTIFACT_MISSING');
      const picture = result.artifacts.find(item => item.path.endsWith('/render.png'));
      if (render === true && (!picture || !sha.test(picture.sha256))) throw Error('BLENDER_NATIVE_RENDER_MISSING');
      return { methodSha256, artifactSha256: artifact.sha256, artifactPath: result.project,
        ...(picture ? { renderPath: picture.path, renderSha256: picture.sha256 } : {}) };
    },

    async verify({ result, inputSha256, methodSha256, observedOutcome, outcomeFrameSha256, requireRender = false }) {
      if (!sha.test(inputSha256 ?? '') || !sha.test(outcomeFrameSha256 ?? '') ||
          !sha.test(result?.artifactSha256 ?? '') || result.methodSha256 !== methodSha256 ||
          !observedOutcome || !sha.test(methodSha256 ?? '')) throw Error('BLENDER_OUTCOME_EVIDENCE_MISSING');
      const root = await realpath(workDir);
      const project = await realpath(result.artifactPath);
      if (!project.startsWith(root + sep) || !project.endsWith('/project.blend') ||
          (await stat(project)).size > 32 * 1024 * 1024) throw Error('BLENDER_ARTIFACT_PIN_MISMATCH');
      if (requireRender) {
        const image = await realpath(result.renderPath);
        if (image !== join(project,'..','render.png') || !sha.test(result.renderSha256??'') ||
            (await stat(image)).size > 32*1024*1024) throw Error('BLENDER_RENDER_PIN_MISMATCH');
        const pixels=await readFile(image);
        if (!pixels.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])) ||
            digest(pixels)!==result.renderSha256) throw Error('BLENDER_RENDER_PIN_MISMATCH');
      }
      const pinned = await readFile(project);
      if (digest(pinned) !== result.artifactSha256) throw Error('BLENDER_ARTIFACT_PIN_MISMATCH');
      await checkedBlender(root);
      const check = await mkdtemp(join(root, 'verify-'));
      const snapshot = join(check, 'project.blend');
      await writeFile(snapshot, pinned, { flag: 'wx', mode: 0o400 });
      await run(blender, ['--factory-startup', '--disable-autoexec', '--background', snapshot, '--python',
        inspector, '--', join(check, 'observed.json')], { cwd: check, timeoutMs: 60_000 });
      const bytes = await readFile(join(check, 'observed.json'));
      const observed = JSON.parse(bytes);
      const ok = observed.schema === 'kingmaker.blender-replication-inspection/1' &&
        Array.isArray(observed.objects) && inspectExpectation(observedOutcome, observed.objects);
      return { ok, inputSha256, methodSha256, artifactSha256: result.artifactSha256, outcomeFrameSha256,
        inspectionSha256: digest(bytes), inspectionPath: join(check, 'observed.json') };
    },
  };
}
