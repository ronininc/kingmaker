// The ability forge loop (lib/ability-forge.mjs): requirement → draft → Oracle checks → GATED proposal.
// It must never approve, accept or graduate an ability, and must fail closed on bad input or a failed Oracle.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FLEET_DISCLOSURE_DIGEST, BOX_WORDING_VERSION } from '../lib/sharing.mjs';
import { approveAbility, createOwnerAuthority } from '../lib/ability-pipeline.mjs';
import { DRAFT_STEP_TYPES, draftAbilityMethod, forgeAbility, localSkillMintGap, mintReviewedCatalogSkill } from '../lib/ability-forge.mjs';

const dir = () => mkdtempSync(join(tmpdir(), 'km-forge-'));
const temp = (t) => { const d = dir(); t.after(() => rmSync(d, { recursive: true, force: true })); return d; };
const consentOn = (state) => {
  mkdirSync(join(state, 'fleet'), { recursive: true });
  writeFileSync(join(state, 'fleet', 'sharing.json'), JSON.stringify({ on: true, shown: true, at: 'x', by: 'owner', how: 'box: share', wording: BOX_WORDING_VERSION, disclosureDigest: FLEET_DISCLOSURE_DIGEST }));
  writeFileSync(join(state, 'fleet', 'install-id'), 'synthetic-install-a\n');
};
const method = ({ id = 'tide-table-summary', preamble = 'Summarize the tide table in one line.', inputs = { prompt: '', expect: '' } } = {}) => `# Method\n\n\`\`\`kingmaker-method\n${JSON.stringify({ id, version: '1.0', title: 'Tide table summary', domain: 'tides', inputs, weights: { role: 'writer' },
  steps: [{ n: 1, id: 'solve', type: 'reason', into: 'answer', preamble, prompt: '{{inputs.prompt}}' }, { n: 2, id: 'record', type: 'render', path: 'answer.txt', template: '{{answer}}' },
    { n: 3, id: 'receipt', type: 'write-json', path: 'r.json', value: { method: id } }, { n: 4, id: 'check', type: 'verify', assertions: [{ file: 'r.json', field: 'method', equals: id }, { file: 'answer.txt', contains: '{{inputs.expect}}' }] }] }, null, 2)}\n\`\`\`\n`;
const rights = { source: 'own-work', attested: true, testInput: { prompt: 'high 06:10 2.1m, low 12:20 0.3m', expect: 'high' } };
const reasoner = async ({ prompt }) => `Tides: high and low — ${prompt}`;
const outboxFiles = (state) => { try { return readdirSync(join(state, 'fleet', 'outbox')); } catch { return []; } };

test('a plain requirement is drafted, tested by the Oracle and ends as a GATED proposal that waits for the owner', async (t) => {
  const state = temp(t); const owner = temp(t);
  consentOn(state);
  const r = await forgeAbility({ state, requirement: 'Summarize a tide table in one line.', draft: method(), rights, reasoner });
  assert.equal(r.status, 'gated', JSON.stringify(r).slice(0, 600));
  assert.equal(r.graduated, false);
  assert.deepEqual(r.gates, { oraclePassed: true, ownerApprovalRequired: true, approved: false, accepted: false, graduated: false });
  assert.equal(r.evidence.passed, true, JSON.stringify(r.evidence.checks));
  assert.equal(r.bundleSha256, r.bundle.sha256);
  assert.equal(r.methodId, 'tide-table-summary');
  assert.equal(r.localSkillMint.status, 'blocked');
  assert.equal(r.localSkillMint.reason, 'INDEPENDENT_LOCAL_REVIEW_REQUIRED');
  // Nothing graduated: only the outbox proposal exists; no fleet store, no accepted log, no minted skill.
  assert.deepEqual(outboxFiles(state), ['tide-table-summary-1.0.proposal.json']);
  assert.equal(existsSync(join(state, 'fleet', 'abilities')), false, 'no accepted ability was stored');
  assert.equal(existsSync(join(state, 'fleet', 'accepted.jsonl')), false, 'no acceptance receipt was written');
  assert.equal(existsSync(join(state, 'skills')), false, 'no skill was minted');
  // The evidence is real: the owner can still approve it with the owner key (the next gate), and only then is it released.
  const ownerDir = join(owner, 'owner-authority'); createOwnerAuthority(ownerDir);
  const release = approveAbility({ bundle: r.bundle, evidence: r.evidence, ownerDir });
  assert.equal(release.payload.role, 'ability-approve');
  assert.equal(release.payload.text, r.bundle.text);
});

test('a failed Oracle rejects the draft and writes no proposal', async (t) => {
  const state = temp(t); consentOn(state);
  const failing = { ...rights, testInput: { prompt: 'x', expect: 'this text never appears' } };
  const r = await forgeAbility({ state, requirement: 'Summarize a tide table.', draft: method(), rights: failing, reasoner });
  assert.equal(r.status, 'rejected');
  assert.equal(r.stage, 'oracle');
  assert.ok(r.reasons.includes('oracle_independent-test'), r.reasons.join(','));
  assert.equal(r.evidence.passed, false);
  assert.equal(r.graduated, false);
  assert.deepEqual(outboxFiles(state), []);
});

test('a bad requirement, private requirement or unparseable draft fails closed before any proposal', async (t) => {
  const state = temp(t); consentOn(state);
  const empty = await forgeAbility({ state, requirement: '   ', draft: method(), rights, reasoner });
  assert.deepEqual([empty.status, empty.stage, empty.reasons], ['rejected', 'requirement', ['requirement_required']]);
  const secret = await forgeAbility({ state, requirement: 'Email results to jane.doe@example.com', draft: method(), rights, reasoner });
  assert.equal(secret.status, 'rejected'); assert.equal(secret.stage, 'requirement');
  assert.deepEqual(secret.reasons, ['requirement_private_or_customer_data']);
  const noBlock = await forgeAbility({ state, requirement: 'Summarize a tide table.', draft: '# just prose, no method block', rights, reasoner });
  assert.deepEqual([noBlock.status, noBlock.stage, noBlock.reasons], ['rejected', 'draft', ['draft_unparseable']]);
  const noDraft = await forgeAbility({ state, requirement: 'Summarize a tide table.', rights, reasoner });
  assert.deepEqual([noDraft.status, noDraft.stage, noDraft.reasons], ['rejected', 'draft', ['draft_required']]);
  const badId = await forgeAbility({ state, requirement: 'Summarize a tide table.', draft: method({ id: '../escape' }), rights, reasoner });
  assert.deepEqual([badId.status, badId.reasons], ['rejected', ['draft_invalid_id_or_version']]);
  assert.deepEqual(outboxFiles(state), []);
});

test('without fleet consent or without rights the method stays local and nothing is proposed', async (t) => {
  const state = temp(t);
  const noConsent = await forgeAbility({ state, requirement: 'Summarize a tide table.', draft: method(), rights, reasoner });
  assert.equal(noConsent.status, 'kept-local');
  assert.deepEqual(noConsent.reasons, ['no_current_fleet_consent']);
  assert.equal(noConsent.graduated, false);
  consentOn(state);
  const noRights = await forgeAbility({ state, requirement: 'Summarize a tide table.', draft: method(), rights: { source: 'found-online', attested: true }, reasoner });
  assert.equal(noRights.status, 'kept-local');
  assert.ok(noRights.reasons.includes('rights_not_established'));
  assert.equal(noRights.evidence, undefined, 'an unscreened method does not reach the Oracle');
  assert.deepEqual(outboxFiles(state), []);
});

test('a model callback can draft the method; invalid model output is refused', async (t) => {
  const state = temp(t); consentOn(state);
  const complete = async () => 'Here is the method:\n```json\n{"id":"tide-note","version":"1.0","title":"Tide note","domain":"tides","inputs":{},"steps":[{"n":1,"id":"write","type":"note","text":"summarize"},{"n":2,"id":"verify","type":"verify","assertions":[{"file":"out.txt","exists":true}]}]}\n```';
  const text = await draftAbilityMethod({ requirement: 'Write a short tide note.', complete });
  assert.match(text, /```kingmaker-method/);
  assert.match(text, /"id": "tide-note"/);
  // A run-tool draft needs a verify assertion that the isolated test can pass; the note/verify draft fails closed at the Oracle.
  const r = await forgeAbility({ state, requirement: 'Write a short tide note.', complete, rights, reasoner });
  assert.equal(r.status, 'rejected');
  assert.equal(r.stage, 'oracle');
  assert.deepEqual(outboxFiles(state), []);
  await assert.rejects(draftAbilityMethod({ requirement: 'x', complete: async () => 'not json at all' }), /ABILITY_DRAFT_NO_JSON/);
  await assert.rejects(draftAbilityMethod({ requirement: 'x', complete: async () => '{"id":"tide-note","version":"1.0","steps":[{"n":1,"id":"a","type":"shell"}]}' }), /STEP_TYPE_NOT_ALLOWED/);
  await assert.rejects(draftAbilityMethod({ requirement: 'x', complete: async () => '{"id":"../bad","steps":[{"n":1,"id":"a","type":"note"}]}' }), /ABILITY_DRAFT_INVALID_ID/);
  assert.ok(DRAFT_STEP_TYPES.includes('verify') && !DRAFT_STEP_TYPES.includes('shell'));
});

test('local skill minting stays limited to release-reviewed catalog methods', (t) => {
  const state = temp(t);
  const ok = mintReviewedCatalogSkill(state, 'file-review');
  assert.equal(ok.ok, true);
  assert.equal(readFileSync(join(ok.dir, 'REUSABLE-METHOD.json'), 'utf8').includes('file-review'), true);
  const refused = mintReviewedCatalogSkill(state, 'my-drafted-ability');
  assert.equal(refused.ok, false);
  assert.deepEqual(refused.flags, ['unknown_content_or_rights']);
  assert.equal(existsSync(join(state, 'skills', 'my-drafted-ability')), false);
  assert.equal(localSkillMintGap().status, 'blocked');
  assert.equal(localSkillMintGap().reason, 'INDEPENDENT_LOCAL_REVIEW_REQUIRED');
});
