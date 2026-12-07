import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { mkdir, mkdtemp, open, realpath, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';
import { validateWorkflow } from './blender-workflow.mjs';
import { scanLearningMethod } from './learning-armor-scan.mjs';
import { parseMethodFile } from './method-conductor.mjs';
import { storeAdd } from './method-writing.mjs';

const digest = value => createHash('sha256').update(value).digest('hex');
const isDigest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);

async function readBounded(path, maxBytes) {
  const fd = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await fd.stat();
    if (!stat.isFile() || stat.size < 1 || stat.size > maxBytes) throw Error('DISTILL_PAIR_FILE_INVALID');
    const bytes = Buffer.alloc(stat.size + 1);
    const { bytesRead } = await fd.read(bytes);
    if (bytesRead !== stat.size) throw Error('DISTILL_PAIR_FILE_CHANGED');
    return bytes.subarray(0, bytesRead);
  } finally {
    await fd.close();
  }
}

export async function readDistillationPairInputs({ paths, runtimeHome }) {
  if (!Array.isArray(paths) || paths.length !== 2 ||
      paths.some(path => typeof path !== 'string' || !isAbsolute(path) || !path.endsWith('.json'))) {
    throw Error('DISTILL_PAIR_TWO_ABSOLUTE_RECEIPTS_REQUIRED');
  }
  const artifacts = await realpath(join(runtimeHome, 'data', 'artifacts'));
  const receipts = await Promise.all(paths.map(async path => {
    const directory = await realpath(dirname(path));
    const subdir = relative(artifacts, directory);
    if (!subdir || subdir === '..' || subdir.startsWith('..' + sep) || isAbsolute(subdir)) {
      throw Error('DISTILL_PAIR_RECEIPT_OUTSIDE_ARTIFACTS');
    }
    return JSON.parse(await readBounded(join(directory, basename(path)), 512 * 1024));
  }));
  const [video, repository] = receipts;
  return { video, repository };
}

async function registeredMethod({ store, index, receipt }) {
  if (!isDigest(receipt?.methodSha256) || typeof receipt.methodPath !== 'string') {
    throw Error('DISTILL_PAIR_METHOD_PIN_REQUIRED');
  }
  const path = receipt.methodPath;
  const file = basename(path);
  if (!/^[a-z0-9-]+\.method\.md$/.test(file) || await realpath(dirname(path)) !== store) {
    throw Error('DISTILL_PAIR_METHOD_OUTSIDE_PROFILE');
  }
  const text = (await readBounded(path, 128 * 1024)).toString('utf8');
  if (digest(text) !== receipt.methodSha256) throw Error('DISTILL_PAIR_METHOD_PIN_MISMATCH');
  const spec = parseMethodFile(text);
  if (!index.methods.some(item => item.id === spec.id && item.file === file)) {
    throw Error('DISTILL_PAIR_METHOD_NOT_REGISTERED');
  }
  return { text, spec };
}

/** Pair an independently replicated demonstration with an already proven repository dock. */
export async function pairDistilledMethods({ video, repository, state, directory }) {
  if (video?.state === 'hardware-gated' || video?.hardware?.status === 'hardware-gated') {
    throw Error('DISTILL_PAIR_VIDEO_HARDWARE_REQUIRED');
  }
  const verification = video?.verification;
  if (video?.watched !== true || video.state !== 'acquired' || video.replication !== 'verified' ||
      video.distillation !== 'registered' || verification?.ok !== true ||
      verification.methodSha256 !== video.methodSha256 || !isDigest(verification.artifactSha256) ||
      !isDigest(verification.inputSha256) ||
      !Array.isArray(video.events) || !video.events.some(event =>
        event.event === 'demonstration-replication-verified' && event.ok === true &&
        ['methodSha256', 'inputSha256', 'artifactSha256', 'outcomeFrameSha256']
          .every(key => event[key] === verification[key]))) throw Error('DISTILL_PAIR_VERIFIED_VIDEO_REQUIRED');
  const invocation = repository?.invocation;
  if (repository?.status !== 'acquired' || repository.checkerStatus !== 'passed' ||
      typeof repository.revision !== 'string' || !/^[a-f0-9]{40}$/.test(repository.revision) ||
      invocation?.schema !== 'kingmaker.repository-dock-invocation/1' ||
      invocation.revision !== repository.revision || !isDigest(invocation.sha256) ||
      !isDigest(invocation.egressSha256) || invocation.output !== repository.artifactPath) {
    throw Error('DISTILL_PAIR_VERIFIED_REPOSITORY_REQUIRED');
  }

  const store = await realpath(join(state, 'abilities', 'methods'));
  const index = JSON.parse(await readBounded(join(store, 'index.json'), 512 * 1024));
  if (index?.schema !== 'kingmaker.methods/1' || !Array.isArray(index.methods)) {
    throw Error('DISTILL_PAIR_PROFILE_INDEX_INVALID');
  }
  const [demonstration, repo] = await Promise.all([
    registeredMethod({ store, index, receipt: video }),
    registeredMethod({ store, index, receipt: repository }),
  ]);
  const replay = demonstration.spec.steps.find(step => step.type === 'replicate-blender');
  const drives = repo.spec.steps.filter(step => step.type === 'repository-tool');
  const [drive] = drives;
  if (!replay || replay.evidence?.inputSha256 !== verification.inputSha256 ||
      !isDigest(replay.evidence.outcomeFrameSha256) ||
      replay.evidence.outcomeFrameSha256 !== verification.outcomeFrameSha256 ||
      !replay.evidence.observedOutcome) throw Error('DISTILL_PAIR_VIDEO_REPLAY_MISMATCH');
  if (drives.length !== 1 || repo.spec.steps.some(step => !['repository-tool', 'verify'].includes(step.type)) ||
      drive.binding?.revision !== repository.revision ||
      typeof drive.binding.id !== 'string' || !/^[a-z0-9-]+$/.test(drive.binding.id) ||
      typeof repo.spec.inputs.prompt !== 'string' || !repo.spec.inputs.prompt.trim()) {
    throw Error('DISTILL_PAIR_REPOSITORY_BINDING_MISMATCH');
  }
  const workflowRows = [...demonstration.text.matchAll(/^- blenderWorkflow: (\{[^\r\n]+\})$/gm)];
  if (workflowRows.length !== 1) throw Error('DISTILL_PAIR_VIDEO_WORKFLOW_REQUIRED');
  const workflow = validateWorkflow(JSON.parse(workflowRows[0][1]));
  if (!workflow.operations.length || workflow.operations.some(operation => operation.op === 'import-glb')) {
    throw Error('DISTILL_PAIR_VIDEO_WORKFLOW_REFUSED');
  }

  const provenance = {
    videoMethodSha256: video.methodSha256,
    videoInputSha256: verification.inputSha256,
    videoArtifactSha256: verification.artifactSha256,
    repositoryMethodSha256: repository.methodSha256,
    repositoryRevision: repository.revision,
    repositoryArtifactSha256: invocation.sha256,
    repositoryEgressSha256: invocation.egressSha256,
  };
  const id = 'distilled-pair-' + digest(JSON.stringify(provenance)).slice(0, 24);
  const title = ('Pair ' + demonstration.spec.title + ' with ' + repo.spec.title).replace(/[\r\n]/g, ' ').slice(0, 120);
  const domain = 'distillation';
  const spec = {
    id, version: '1.0', title, domain, inputs: { prompt: repo.spec.inputs.prompt },
    steps: [
      { id: 'replay-video', type: 'replicate-blender', into: 'video', evidence: replay.evidence },
      { id: 'drive-repository', type: 'repository-tool', into: 'repository', binding: drive.binding },
      { id: 'record-pair', type: 'write-json', path: 'paired-results.json', value: { video: '{{video}}', repository: '{{repository}}' } },
      { id: 'verify-pair', type: 'verify', objective: true, assertions: [
        { file: 'paired-results.json', field: 'video.verification.ok', equals: true },
        { file: 'paired-results.json', field: 'repository.revision', equals: repository.revision },
        { file: 'paired-results.json', field: 'repository.sha256', exists: true },
      ] },
    ],
  };
  const text = [
    '# ' + title, '', '## Provenance', '',
    ...Object.entries(provenance).map(([key, value]) => '- ' + key + ': ' + value),
    '- blenderWorkflow: ' + JSON.stringify(workflow), '',
    '\x60\x60\x60kingmaker-method', JSON.stringify(spec, null, 2), '\x60\x60\x60', '',
  ].join('\n');
  const methodSha256 = digest(text);
  const admission = await scanLearningMethod(text);
  if (admission.sha256 !== methodSha256 || admission.record.verdict !== 'pass') {
    throw Error('DISTILL_PAIR_METHOD_ADMISSION_REQUIRED');
  }

  const file = id + '.method.md';
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const run = await mkdtemp(join(directory, 'distill-pair-'));
  const output = join(run, 'Pairing receipt.json');
  await writeFile(join(run, file), text, { flag: 'wx', mode: 0o600 });
  await storeAdd(store, {
    id, file, text, title, domain,
    quality: { tier: 'draft', score: 50, basis: 'Paired verified video replay and repository dock binding' },
  });
  const methodPath = join(store, file);
  if (digest(await readBounded(methodPath, 128 * 1024)) !== methodSha256) {
    throw Error('DISTILL_PAIR_REGISTRATION_READBACK_MISMATCH');
  }
  const receipt = {
    schema: 'kingmaker.distillation-pair/1', id, status: 'acquired', distillation: 'registered',
    methodPath, methodSha256, provenance, output,
  };
  await writeFile(output, JSON.stringify(receipt, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  return receipt;
}
