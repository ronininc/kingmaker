// Tests for studio modules that were already on main without any.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { bindOwnerGitHubWorkflowIntake, workflowIntake } from '../lib/workflow-intake.mjs';
import { receiptBytes, reviewApprovedDraft, sha } from '../lib/reviewed-mint.mjs';
import { checkedGrant, grantBytes, previewReceipt, rowHash, tenantAuthority } from '../studio/agnostic-crm-container/protocol.mjs';

const revision = 'c'.repeat(40), repository = 'acme/site', path = '.github/workflows/ci.yml', source = 'name: ci\n';
const blob = text => createHash('sha1').update(`blob ${Buffer.byteLength(text)}\0${text}`).digest('hex');
const s = { type: 'string' }, tool = { name: 'get_file_contents', inputSchema: { type: 'object', properties: { owner: s, repo: s, sha: s, path: s, fields: { type: 'array' } } } };
function hub({ url = 'https://api.githubcopilot.com/mcp/', text = source, at = revision, servers = 1, tools = [tool] } = {}) {
  const calls = [];
  return { calls, bind: () => bindOwnerGitHubWorkflowIntake({ tenantId: 'studio', serverId: 'github', repository, revision,
    ownerRead: async route => route.includes('/tools') ? { ok: true, json: { tools } } : { ok: true, json: { servers: Array(servers).fill({ serverId: 'github', url }) } },
    invokeRegistered: async request => { calls.push(request); return request.args.fields ? { structuredContent: { directory: [{ type: 'file', path, sha: blob(source), size: source.length }] } }
      : { content: [{ type: 'resource', resource: { uri: `repo://${repository}/sha/${at}/contents/${path}`, text } }] }; } }) };
}
test('row 34: the GitHub connector is revalidated against the enrolled server, commit and blob', async () => {
  const h = hub(), out = await (await h.bind())({ select: [path] });
  assert.deepEqual([out.workflows[0].source, out.executed, out.registered], [source, false, false]);
  assert.ok(h.calls.every(c => c.toolName === 'get_file_contents' && c.args.sha === revision));
  for (const bad of [{ url: 'https://api.githubcopilot.com.evil.test/mcp/' }, { servers: 0 }, { servers: 2 }, { tools: [] }]) await assert.rejects(hub(bad).bind());
  await assert.rejects((await hub({ text: 'name: xx\n' }).bind())({ select: [path] }), /did not match/);
  await assert.rejects((await hub({ at: 'd'.repeat(40) }).bind())({ select: [path] }), /bind exact/);
  await assert.rejects(workflowIntake({ id: 'fake', list: async () => [], read: async () => Buffer.alloc(0) }, { repo: repository, commit: revision }), /approved MCP host/);
});
test('row 32: a private skill is minted only from an independent signed review', () => {
  const k = generateKeyPairSync('ed25519'), body = Buffer.from('# source'), reviewSha = 'e'.repeat(64);
  const draft = { slug: 'word-motion', type: 'kinetic', steps: ['bait-hook', 'word-sync-type', 'icon-beats', 'glow-silhouette', 'final-word'], fallback: 'still', externalScriptsOnly: true };
  const receipt = { tenant: 'studio', job: 'job-1', sourceJob: 'job-0', sourceSha: sha(body), draftSha: sha(Buffer.from(JSON.stringify(draft))), writer: 'writer', reviewer: 'reviewer', reviewSuite: 'local-csp-motion-invariants-v1', reviewSha, expires: 60_000 };
  const trusted = { privateTwin: true, source: body, owner: 'owner', now: () => 0, tenant: 'studio', job: 'job-1', sourceJob: 'job-0', expectedSourceSha: sha(body), expectedReviewSha: reviewSha, writer: 'writer', reviewer: 'reviewer', reviewerKey: k.publicKey };
  const make = (r = receipt, d = draft) => ({ draft: d, receipt: r, signature: sign(null, receiptBytes(r), k.privateKey).toString('base64') });
  assert.equal(reviewApprovedDraft(make(), trusted).provenance.reviewer, 'reviewer');
  assert.throws(() => reviewApprovedDraft(make({ ...receipt, reviewer: 'writer' }), { ...trusted, reviewer: 'writer' }), /independent/);
  assert.throws(() => reviewApprovedDraft(make(receipt, { ...draft, slug: 'other-name' }), trusted), /mismatch/);
  assert.throws(() => reviewApprovedDraft({ ...make(), signature: `${'A'.repeat(86)}==` }, trusted), /mismatch/);
  assert.throws(() => reviewApprovedDraft(make(), { ...trusted, now: () => 60_000 }), /invalid independent/);
});
test('row 12: the CRM worker accepts only its own tenant, unexpired and signed, and writes nothing', () => {
  const k = generateKeyPairSync('ed25519'), authority = tenantAuthority({ tenant: 'fixture', boardId: 'board', authorityPublicKey: k.publicKey.export({ type: 'spki', format: 'pem' }) });
  const grant = { tenant: 'fixture', boardId: 'board', jobId: 'job', rowSha256: rowHash({ id: 'job' }), kind: 'crm.quote-check.v1', quoteId: 'QT-7', subtotalCents: 100, taxCents: 8, totalCents: 109, expiresAt: Date.now() + 60_000 };
  const packet = g => ({ grant: g, signature: sign(null, grantBytes(g), k.privateKey).toString('base64url') });
  const receipt = previewReceipt(checkedGrant(packet(grant), authority)); assert.deepEqual([receipt.result, receipt.writes], ['quote-total-mismatch', 0]);
  for (const change of [{ tenant: 'other' }, { expiresAt: Date.now() - 1 }, { expiresAt: Date.now() + 3_600_000 }, { kind: 'crm.write' }]) assert.throws(() => checkedGrant(packet({ ...grant, ...change }), authority), /GRANT_REQUIRED/);
  assert.throws(() => checkedGrant({ ...packet(grant), grant: { ...grant, totalCents: 108 } }, authority), /GRANT_REQUIRED/);
});
