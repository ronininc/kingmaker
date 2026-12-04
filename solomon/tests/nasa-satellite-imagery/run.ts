// Keyless reads: NASA GIBS is public (auth type 'none'). Until this suite's fix the executor
// demanded a VERIFIED credential binding for EVERY invocation, which a placeholder
// `…:unused` reference can never satisfy — so this suite never passed and the live
// satellite lane could never fetch. Unscoped reads on a keyless manifest are now exempt;
// writes and scoped ops still require a binding (asserted below).
import assert from 'node:assert/strict';
import { initMetaGovernanceTestRuntime, bootstrapMetaGovernanceStorage } from '../meta-governance/setup.js';

async function main() {
  initMetaGovernanceTestRuntime('solomon-nasa-test-');
  await bootstrapMetaGovernanceStorage();
  const { nasaImageryManifest, isSatelliteImageryRequest } = await import('../../server/src/runtime/nasa-imagery-manifest.js');
  const { generateCapabilitySkill, registerCapabilitySkill } = await import('../../server/src/runtime/capability-skill-registry.js');
  const { invokeCapabilitySkill, listCapabilitySkillInvocations } = await import('../../server/src/runtime/capability-skill-executor.js');
  const { acquireSatelliteImagery, latestImageryDate, validateSatelliteRequest } = await import('../../server/src/runtime/nasa-satellite-imagery.js');
  const { inferWorkflowRoute } = await import('../../server/src/runtime/governed-voice-workflow.js');
  const { isWorldRequest } = await import('../../server/src/runtime/world-command.js');
  const tenant = 'primary';
  for (const text of ['Show global satellite imagery', 'Get satellite imagery of Phoenix', 'Render satellite imagery of Paris', 'I need a global sat feed']) {
    assert.ok(isSatelliteImageryRequest(text));
    assert.equal(inferWorkflowRoute(text, 'UNKNOWN'), 'question');
    assert.equal(isWorldRequest(text), false);
  }
  assert.equal(isSatelliteImageryRequest('Explain how satellite imagery works'), false);
  assert.equal(isSatelliteImageryRequest('Connect NASA GIBS to the registry'), false);
  await assert.rejects(acquireSatelliteImagery({ tenantId: tenant }), /NOT_REGISTERED/);
  const skill = generateCapabilitySkill(tenant, nasaImageryManifest(tenant));
  registerCapabilitySkill(tenant, skill.id, true);
  let calls = 0;
  const png = Buffer.alloc(24); Buffer.from('89504e470d0a1a0a','hex').copy(png); png.writeUInt32BE(1024,16); png.writeUInt32BE(512,20);
  const transport = async (request: any) => {
    calls++;
    assert.equal(request.headers.authorization, undefined);
    // Every capability request identifies itself (GitHub 403s a request without a User-Agent).
    assert.equal(request.headers['user-agent'], 'Solomon-Capability-Skill/1.0');
    assert.equal(new URL(request.url).origin, 'https://gibs.earthdata.nasa.gov');
    if (request.url.includes('DescribeDomains')) return { status: 200, body: '<Domains><Domain>2020-01-01/2020-01-03/P1D</Domain></Domains>' };
    assert.match(request.url, /WIDTH=1024/);
    assert.match(request.url, /HEIGHT=512/);
    return { status: 200, body: { encoding: 'base64', contentType: 'image/png', base64: png.toString('base64') } };
  };
  const invoke = ((input: any) => invokeCapabilitySkill(input, transport)) as typeof invokeCapabilitySkill;
  const image = await acquireSatelliteImagery({ tenantId: tenant }, invoke);
  assert.equal(calls, 2); assert.equal(image.imageryDate, '2020-01-03'); assert.equal(image.cached, false);
  assert.equal(listCapabilitySkillInvocations(tenant, skill.id).length, 2);
  assert.match(image.imageUrl, /^\/generated-media\/nasa-satellite-/);
  const cached = await acquireSatelliteImagery({ tenantId: tenant }, invoke);
  assert.equal(cached.cached, true); assert.equal(calls, 2);
  process.env.SOLOMON_OFFLINE = '1';
  assert.match((await acquireSatelliteImagery({ tenantId: tenant }, invoke)).notice, /Offline saved image/);
  await assert.rejects(acquireSatelliteImagery({ tenantId: tenant, date: '2020-02-01' }, invoke), /OFFLINE_NO_SAVED_IMAGE/);
  delete process.env.SOLOMON_OFFLINE;
  await assert.rejects(acquireSatelliteImagery({ tenantId: 'another' }, invoke), /NOT_REGISTERED/);
  assert.throws(() => validateSatelliteRequest({ tenantId: tenant, bbox: [-200,0,0,10] }), /BOUNDS_INVALID/);
  assert.throws(() => validateSatelliteRequest({ tenantId: tenant, date: '2020-02-31' }), /DATE_INVALID/);
  assert.throws(() => latestImageryDate('<ServiceException>bad request</ServiceException>'), /AVAILABILITY_MISSING/);
  const invalid = ((input: any) => invokeCapabilitySkill(input, async () => ({ status: 200, body: '<ServiceException>not an image</ServiceException>' }))) as typeof invokeCapabilitySkill;
  await assert.rejects(acquireSatelliteImagery({ tenantId: tenant, date: '2020-03-01' }, invalid), /IMAGE_RESPONSE_INVALID/);
  const rejected = ((input: any) => invokeCapabilitySkill(input, async () => ({ status: 503, body: 'unavailable' }))) as typeof invokeCapabilitySkill;
  await assert.rejects(acquireSatelliteImagery({ tenantId: tenant, date: '2020-04-01' }, rejected), /IMAGERY_HTTP_503/);
  const privateSkill = generateCapabilitySkill(tenant, { ...nasaImageryManifest(tenant), name: 'credential-required-test', auth: { type: 'bearer', credentialReference: 'sealed:missing:credential', tokenRefreshRequired: false } });
  registerCapabilitySkill(tenant, privateSkill.id, true);
  await assert.rejects(invokeCapabilitySkill({ tenantId: tenant, skillId: privateSkill.id, operationId: 'read-imagery' }, transport), /VERIFIED_CREDENTIAL_BINDING_REQUIRED/);
  // The keyless exemption is READ-ONLY: a keyless manifest with a write op is refused at
  // registration (AUTH_REQUIRED_FOR_WRITE), and the executor exempts only unscoped reads.
  const keylessWrite = generateCapabilitySkill(tenant, { ...nasaImageryManifest(tenant), name: 'keyless-write-test', operations: [{ operationId: 'post-note', method: 'POST', pathTemplate: '/notes', mode: 'write', requiredScopes: [], idempotency: { location: 'header', field: 'idempotency-key' } }] } as any);
  assert.throws(() => registerCapabilitySkill(tenant, keylessWrite.id, true), /AUTH_REQUIRED_FOR_WRITE/);
  console.log('PASS: satellite registry invocation, no-key reads, credential boundaries, routing, receipts, cache/offline, invalid dates/bounds, HTTP/XML failures. No network or render jobs.');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
