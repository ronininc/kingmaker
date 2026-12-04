import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { upstreamArtifacts, codegenArtifactResult } from '../../server/src/runtime/production-artifact-contract.js';
import { createProductionJob } from '../../server/src/runtime/production-jobs.js';

const job = createProductionJob({ id:'proof', request:'3d model showroom website render', tenantId:'proof', createdAt:new Date().toISOString() });
const fab = job.stages.find(s => s.engine === 'FABRICATION')!;
const titan = job.stages.find(s => s.engine === 'TITAN')!;
const code = job.stages.find(s => s.engine === 'CODEGEN')!;
fab.status = 'COMPLETE'; fab.artifact = '/generated/mesh.stl';
titan.status = 'COMPLETE'; titan.artifact = '/generated/render.png';
assert.deepEqual(upstreamArtifacts(job, code), { FABRICATION:fab.artifact, TITAN:titan.artifact });
titan.status = 'FAILED';
assert.deepEqual(upstreamArtifacts(job, code), { FABRICATION:fab.artifact });
const root = mkdtempSync(join(tmpdir(), 'production-contract-'));
const artifactOpenPath = join(root, 'index.html');
writeFileSync(artifactOpenPath, '<h1>Proof</h1>');
assert.equal(codegenArtifactResult({ outputTruth:'TESTED', artifactOpenPath }).ok, true);
for (const input of [
  { outputTruth:'GENERATED_ONLY', artifactOpenPath },
  { outputTruth:'PARTIALLY_VALIDATED', artifactOpenPath },
  { outputTruth:'TESTED', artifactOpenPath, blockedReasons:['failed behavior'] },
  { outputTruth:'TESTED', artifactOpenPath, completionBlockedUntilPreview:true },
  { outputTruth:'TESTED' },
  { outputTruth:'TESTED', artifactOpenPath:join(root, 'missing.html') },
  { outputTruth:'TESTED', artifactOpenPath:root },
]) assert.equal(codegenArtifactResult(input).ok, false);
writeFileSync(artifactOpenPath, '');
assert.equal(codegenArtifactResult({ outputTruth:'TESTED', artifactOpenPath }).ok, false);
console.log('PASS soft dependency artifacts reach downstream; failed, partial, missing, blocked, directory, and empty outputs cannot complete production');
