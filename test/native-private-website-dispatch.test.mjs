// The native private website dispatch path (lib/native-private-website-dispatch.mjs) and the owner console
// (lib/private-skill-console.mjs) pass an optional openBotUiSession to /jobs/website-draft.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { dispatchPrivateWebsite, privateWebsiteText } from '../lib/native-private-website-dispatch.mjs';
import { privateSkillConsole, ownerBytes } from '../lib/private-skill-console.mjs';
import { approvalBytes } from '../lib/governed-hermes-issuer.mjs';

const sha = text => createHash('sha256').update(text).digest('hex');
const SKILL = '# Motion skill\nUse only local assets.';

function keys(n) {
  return Array.from({ length: n }, () => generateKeyPairSync('ed25519'));
}

/** A private state folder with the website authority and a live-looking inbox, with fetch stubbed. */
function fixture(t, job = 'order-0001') {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'km-native-dispatch-')));
  const state = join(dir, 'state');
  const website = join(state, 'studio-website');
  mkdirSync(website, { recursive: true, mode: 0o700 });
  const [owner, observer, renderer, provider, reviewer] = keys(5);
  const cfg = {
    scope: 'website-draft-only', instanceId: 'instance-0001', tenantId: 'tenant-0001',
    approvalPublicKey: owner.publicKey.export({ type: 'spki', format: 'pem' }),
    observerPublicKey: observer.publicKey.export({ type: 'spki', format: 'pem' }),
    rendererPublicKey: renderer.publicKey.export({ type: 'spki', format: 'pem' }),
    nativeProviderObserverPublicKey: provider.publicKey.export({ type: 'spki', format: 'pem' }),
  };
  const write = (file, text) => { writeFileSync(file, text, { mode: 0o600 }); chmodSync(file, 0o600); };
  write(join(website, 'authority.json'), JSON.stringify(cfg));
  write(join(state, 'job-inbox.json'), JSON.stringify({ url: 'http://127.0.0.1:1', port: 1, pid: process.pid }));
  write(join(state, 'bar-link.key'), 'k'.repeat(64));
  const binding = { tenant: cfg.tenantId, job, skillDigest: sha(SKILL), skillMarkdown: SKILL };
  const approvalFor = (orderId, ttlMs = 120000) => {
    const body = { instanceId: cfg.instanceId, tenantId: cfg.tenantId, orderId,
      textSha256: sha(privateWebsiteText(binding)), expiresAt: Date.now() + ttlMs };
    return { ...body, signature: sign(null, approvalBytes(body), owner.privateKey).toString('base64url') };
  };
  const requests = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    requests.push({ url: String(url), body: JSON.parse(init.body) });
    return { ok: true, json: async () => ({ ok: true, result: { state: 'failed', error: 'HERMES_DRAFT_FAILED' } }) };
  };
  t.after(() => {
    globalThis.fetch = originalFetch;
    rmSync(dir, { recursive: true, force: true });
  });
  return { state, website, cfg, binding, approvalFor, requests, write, keys: { owner, observer, renderer, provider, reviewer } };
}

test('dispatchPrivateWebsite sends an optional openBotUiSession and rejects a bad one before any request', async t => {
  const f = fixture(t);
  await assert.rejects(
    dispatchPrivateWebsite(f.state, f.binding, f.approvalFor('order-0001'), { openBotUiSession: 'short' }),
    /OPENBOT_UI_SESSION_INVALID/);
  assert.equal(f.requests.length, 0, 'a bad session sends nothing');
  await assert.rejects(
    dispatchPrivateWebsite(f.state, f.binding, f.approvalFor('order-0001'), { openBotUiSession: 'openbot-ui-0001' }),
    /PRIVATE_WEBSITE_SIGNED_NATIVE_RECEIPT_REQUIRED/);
  assert.equal(f.requests.length, 1);
  assert.equal(f.requests[0].url, 'http://127.0.0.1:1/jobs/website-draft');
  assert.equal(f.requests[0].body.openBotUiSession, 'openbot-ui-0001');
  await assert.rejects(
    dispatchPrivateWebsite(f.state, f.binding, f.approvalFor('order-0001')),
    /PRIVATE_WEBSITE_SIGNED_NATIVE_RECEIPT_REQUIRED/);
  assert.equal(f.requests.length, 2);
  assert.equal('openBotUiSession' in f.requests[1].body, false, 'no session means no field');
});

test('the private skill console passes an optional openBotUiSession into the native dispatch', async t => {
  const f = fixture(t, 'order-0004');
  const consoleDir = join(f.state, 'private-skill-console');
  const skillsDir = join(consoleDir, 'skills');
  const claimDir = join(consoleDir, 'owner-claims');
  mkdirSync(join(skillsDir, 'motion-one'), { recursive: true, mode: 0o700 });
  mkdirSync(claimDir, { recursive: true, mode: 0o700 });
  const dir = p => { chmodSync(p, 0o700); };
  dir(consoleDir); dir(skillsDir); dir(claimDir);
  const source = Buffer.from('# source');
  const review = Buffer.from('{"ok":true}');
  const policy = {
    enabled: true, tenant: f.cfg.tenantId, owner: 'owner-1', job: 'order-0000', sourceJob: 'source-1',
    writer: 'writer-1', reviewer: 'reviewer-1',
    expectedSourceSha: sha(source), expectedReviewSha: sha(review),
    reviewerPublicKey: f.keys.reviewer.publicKey.export({ type: 'spki', format: 'pem' }),
  };
  f.write(join(consoleDir, 'authority.json'), JSON.stringify(policy));
  f.write(join(consoleDir, 'source.md'), source);
  f.write(join(consoleDir, 'independent-review.json'), review);
  f.write(join(skillsDir, 'motion-one', 'SKILL.md'), SKILL);
  f.write(join(skillsDir, 'motion-one', 'PRIVATE-REVIEW.json'), JSON.stringify({
    exportable: false, scope: 'isolated-private', tenant: f.cfg.tenantId, job: policy.job,
    sourceJob: policy.sourceJob, sourceSha: policy.expectedSourceSha, reviewer: policy.reviewer,
    reviewSha: policy.expectedReviewSha, writer: policy.writer,
  }));
  const grantFor = (orderId, name) => {
    const grant = { phase: 'invoke', tenant: f.cfg.tenantId, job: orderId, originJob: policy.job,
      sourceJob: policy.sourceJob, sourceSha: policy.expectedSourceSha, digest: sha(SKILL), name,
      issued: Date.now() - 1000, expires: Date.now() + 60000, nonce: 'nonce-' + orderId };
    return { grant, signature: sign(null, ownerBytes(grant), f.keys.owner.privateKey).toString('base64') };
  };
  const api = privateSkillConsole(f.state);
  const { grant, signature } = grantFor('order-0004', 'motion-one');
  await assert.rejects(api.invoke(grant, signature, f.approvalFor('order-0004', 30000), { openBotUiSession: 'bad' }),
    /OPENBOT_UI_SESSION_INVALID/);
  assert.equal(f.requests.length, 0, 'a bad session sends nothing');
  await assert.rejects(api.invoke(grant, signature, f.approvalFor('order-0004', 30000), { openBotUiSession: 'openbot-ui-0002' }),
    /PRIVATE_WEBSITE_SIGNED_NATIVE_RECEIPT_REQUIRED/);
  assert.equal(f.requests.length, 1);
  assert.equal(f.requests[0].body.openBotUiSession, 'openbot-ui-0002');
  assert.equal(f.requests[0].body.approval.orderId, 'order-0004');
});
