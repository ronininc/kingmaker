// The ability forge from the CLI (lib/ability-cli.mjs): requirement + draft file + rights file → GATED proposal,
// fail-closed rejections, reviewed catalog mint, and the local review gap. Never approves or graduates anything.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FLEET_DISCLOSURE_DIGEST, BOX_WORDING_VERSION } from '../lib/sharing.mjs';
import { ABILITY_USAGE, cmdAbility } from '../lib/ability-cli.mjs';

const temp = (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'km-ability-cli-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const sink = () => { let text = ''; return { write(s) { text += s; }, get text() { return text; } }; };
async function run(args, opts = {}) {
  const output = sink(), errors = sink();
  const code = await cmdAbility(args, { output, errors, ...opts });
  return { code, out: output.text, err: errors.text };
}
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

test('the CLI needs a verb, a requirement and a rights file; bad options fail with usage', async (t) => {
  const state = temp(t);
  for (const bad of [[], ['wat'], ['forge'], ['forge', 'Summarize a tide table.'], ['forge', 'x', '--rights'], ['mint-skill'], ['gap', '--bogus']]) {
    const r = await run(bad, { state });
    assert.equal(r.code, 2, JSON.stringify(bad));
    assert.ok(r.err.includes(ABILITY_USAGE), JSON.stringify(bad));
  }
  const gap = await run(['gap', '--json'], { state });
  assert.equal(gap.code, 0);
  const parsed = JSON.parse(gap.out);
  assert.equal(parsed.status, 'blocked');
  assert.equal(parsed.reason, 'INDEPENDENT_LOCAL_REVIEW_REQUIRED');
});

test('a requirement, draft file and rights file reach a GATED proposal; nothing is approved or minted', async (t) => {
  const state = temp(t); consentOn(state);
  const draftFile = join(temp(t), 'method.md'), rightsFile = join(temp(t), 'rights.json');
  writeFileSync(draftFile, method());
  writeFileSync(rightsFile, JSON.stringify(rights));
  const r = await run(['forge', 'Summarize a tide table in one line.', '--draft', draftFile, '--rights', rightsFile, '--json'], { state, reasoner });
  assert.equal(r.code, 0, r.err + r.out);
  const result = JSON.parse(r.out);
  assert.equal(result.status, 'gated');
  assert.equal(result.graduated, false);
  assert.deepEqual(result.gates, { oraclePassed: true, ownerApprovalRequired: true, approved: false, accepted: false, graduated: false });
  assert.equal(result.evidence.passed, true, JSON.stringify(result.evidence.checks));
  assert.deepEqual(outboxFiles(state), ['tide-table-summary-1.0.proposal.json']);
  assert.equal(existsSync(join(state, 'fleet', 'abilities')), false);
  assert.equal(existsSync(join(state, 'fleet', 'accepted.jsonl')), false);
  assert.equal(existsSync(join(state, 'skills')), false);

  const human = await run(['forge', 'Summarize a tide table in one line.', '--draft', draftFile, '--rights', rightsFile], { state: temp(t), reasoner });
  // No fleet consent in that state: the method stays local and nothing is proposed.
  assert.equal(human.code, 1);
  assert.match(human.out, /^Forge result: kept-local \(proposal\)/);
  assert.match(human.out, /no_current_fleet_consent/);
});

test('a failed Oracle, missing files and private requirements fail closed', async (t) => {
  const state = temp(t); consentOn(state);
  const dir = temp(t), draftFile = join(dir, 'method.md'), rightsFile = join(dir, 'rights.json');
  writeFileSync(draftFile, method());
  writeFileSync(rightsFile, JSON.stringify({ ...rights, testInput: { prompt: 'x', expect: 'this text never appears' } }));
  const rejected = await run(['forge', 'Summarize a tide table.', '--draft', draftFile, '--rights', rightsFile, '--json'], { state, reasoner });
  assert.equal(rejected.code, 1);
  const result = JSON.parse(rejected.out);
  assert.equal(result.status, 'rejected');
  assert.equal(result.stage, 'oracle');
  assert.ok(result.reasons.includes('oracle_independent-test'));
  assert.deepEqual(outboxFiles(state), []);

  const missingDraft = await run(['forge', 'Summarize a tide table.', '--draft', join(dir, 'nope.md'), '--rights', rightsFile], { state, reasoner });
  assert.equal(missingDraft.code, 1);
  assert.match(missingDraft.err, /the draft cannot be read/);
  const badRights = join(dir, 'bad.json');
  writeFileSync(badRights, 'not json');
  const noRightsFile = await run(['forge', 'Summarize a tide table.', '--draft', draftFile, '--rights', badRights], { state, reasoner });
  assert.equal(noRightsFile.code, 1);
  assert.match(noRightsFile.err, /rights file cannot be read as JSON/);
  const notObject = join(dir, 'list.json');
  writeFileSync(notObject, '[]');
  const listRights = await run(['forge', 'Summarize a tide table.', '--draft', draftFile, '--rights', notObject], { state, reasoner });
  assert.equal(listRights.code, 1);
  assert.match(listRights.err, /one JSON object/);
});

test('mint-skill mints only a release-reviewed catalog method and refuses others', async (t) => {
  const state = temp(t);
  const ok = await run(['mint-skill', 'file-review'], { state });
  assert.equal(ok.code, 0, ok.err);
  assert.match(ok.out, /Minted reviewed skill file-review at /);
  assert.equal(readFileSync(join(state, 'skills', 'file-review', 'REUSABLE-METHOD.json'), 'utf8').includes('file-review'), true);
  const refused = await run(['mint-skill', 'my-drafted-ability'], { state });
  assert.equal(refused.code, 1);
  assert.match(refused.out, /^Refused: .*\(unknown_content_or_rights\)/);
  assert.equal(existsSync(join(state, 'skills', 'my-drafted-ability')), false);
});

test('the installed command reaches ability gap and ability forge usage', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'km-ability-cli-home-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const km = (args) => new Promise((done) => {
    const c = spawn(process.execPath, [fileURLToPath(new URL('../lib/kingmaker.mjs', import.meta.url)), ...args],
      { env: { ...process.env, HOME: home, KINGMAKER_ADDONS: 'off' }, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '';
    c.stdout.on('data', (d) => { out += d; }); c.stderr.on('data', (d) => { err += d; });
    c.on('close', (code) => done({ code, out, err }));
  });
  const [gap, usage] = await Promise.all([km(['ability', 'gap', '--json']), km(['ability', 'forge'])]);
  assert.equal(gap.code, 0, gap.err);
  assert.equal(JSON.parse(gap.out).reason, 'INDEPENDENT_LOCAL_REVIEW_REQUIRED');
  assert.equal(usage.code, 2);
  assert.match(usage.err, /usage: kingmaker ability forge/);
});
