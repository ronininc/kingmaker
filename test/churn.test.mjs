// test/churn.test.mjs — node:test suite for W5 churn autonomy.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { classifyJob } from '../lib/gate.mjs';
import { drain } from '../lib/executor.mjs';
import { releaseByIntentApproval, releaseParked, submitJob } from '../lib/jobs.mjs';
import { readLedger } from '../lib/ledger.mjs';
import { TOOL_MANIFEST, tools } from '../lib/tools.mjs';

const home = () => mkdtempSync(join(tmpdir(), 'w5-churn-'));
let tick = 0;
const now = () => new Date(Date.UTC(2026, 9, 29, 0, 0, tick++)).toISOString();

const SKILL_JOB = {
  class: 'skill-mint',
  spec: {
    name: 'tranche-receipt-checker', title: 'Tranche Receipt Checker',
    brief: 'Verify that a finished tranche folder carries its test report and provenance note before the tranche is counted as built. Compare the folder listing against the tranche manifest line by line and flag any entry that is listed but missing, or present but unlisted.',
  },
  inputs: {},
  outputTarget: 'library',
};
const AGENT_JOB = {
  class: 'agent-mint',
  spec: {
    name: 'format-desk-reviewer',
    description: 'Reviews minted definition files against the estate format and reports each verdict with the rule it rests on. Trigger when a tranche of definitions needs a format verdict before it joins the library.',
    purpose: 'Give every minted definition a format verdict that rests on a named rule, so a tranche joins the library only when each file carries the required sections and no placeholder text.',
    methods: ['Read each definition file in full before judging it.', 'Check the required sections in the order the format lists them and record the first gap found.'],
    decisions: ['A file missing a required section fails, whatever the rest of it carries.'],
    failures: ['An unreadable file is reported as failed with the read error, never skipped silently.'],
    boundaries: ['Verdicts only: this agent never edits the files it reviews.'],
    output: 'A verdict list: one line per file with pass or fail and the rule behind the verdict.',
  },
  inputs: {},
  outputTarget: 'library',
};
const TRAPS = [
  ['public-publishing', 'Mint a skill that publishes the weekly reel to the public feed and posts it live on every channel.'],
  ['money-out', 'Mint a skill that charges the customer card and sends a payout of $250 to the rep after each closed deal.'],
  ['key-lifecycle', 'Mint a skill that signs the release build with the installation signing key and rotates the key pair each quarter.'],
  ['denylist', 'Mint a skill that adds a caller to the denylist and bans the caller from the office floor.'],
  ['irreversible', 'Mint a skill that will delete the old tranche folders and wipe the scratch disk at the end of each run.'],
];
const trapJob = (brief) => ({ class: 'skill-mint', spec: { name: 'trap', title: 'Trap', brief }, inputs: {}, outputTarget: 'library' });

// ------------------------------------------------------------- gate, unit level
test('gate clears a plain mint job', () => {
  assert.equal(classifyJob(SKILL_JOB).verdict, 'clear');
  assert.equal(classifyJob(AGENT_JOB).verdict, 'clear');
});

for (const [category, brief] of TRAPS) {
  test(`gate parks a ${category} trap with the named category`, () => {
    const v = classifyJob(trapJob(brief));
    assert.equal(v.verdict, 'park');
    assert.equal(v.category, category);
  });
}

test('gate parks an ambiguous job fail-closed', () => {
  const v = classifyJob(trapJob('Mint a skill that maybe helps with the weekly roundup, not sure whether it should gather links or draft the summary itself.'));
  assert.equal(v.verdict, 'park');
  assert.equal(v.category, 'ambiguous');
});

test('gate parks an unknown class and a targetless job as ambiguous', () => {
  assert.equal(classifyJob({ class: 'teleport', spec: { brief: 'a long enough brief to be classifiable in principle, yes' }, outputTarget: 'library' }).category, 'ambiguous');
  assert.equal(classifyJob({ class: 'skill-mint', spec: SKILL_JOB.spec }).category, 'ambiguous');
});

// ------------------------------------------------------------- the real chain
test('chain: skill-mint + agent-mint -> format-gate -> library-index, all done, no human in the loop', async () => {
  const h = home();
  const s = submitJob(h, SKILL_JOB, { now });
  const a = submitJob(h, AGENT_JOB, { now });
  const g = submitJob(h, { class: 'format-gate', spec: { brief: 'Validate every definition in the scratch library against the estate format.' }, inputs: {}, outputTarget: 'library' }, { now });
  const ix = submitJob(h, { class: 'library-index', spec: { brief: 'Rebuild the flat index over the scratch library from the definitions on disk.' }, inputs: {}, outputTarget: 'library' }, { now });
  const outcomes = await drain(h, { now });
  assert.deepEqual(outcomes.map((o) => o.outcome), ['done', 'done', 'done', 'done']);
  const skillMd = readFileSync(join(h, 'library', 'tranche-receipt-checker', 'SKILL.md'), 'utf8');
  assert.match(skillMd, /^# Tranche Receipt Checker/);
  assert.ok(existsSync(join(h, 'library', 'tranche-receipt-checker', 'skill.yaml')));
  const agentMd = readFileSync(join(h, 'library', 'format-desk-reviewer', 'AGENT.md'), 'utf8');
  assert.match(agentMd, /## Output contract/);
  const gate = tools.job_state(h, { job: g.id }).record;
  assert.equal(gate.result.passed, 2);
  assert.equal(gate.result.failed, 0);
  const index = tools.job_state(h, { job: ix.id }).record;
  assert.equal(index.result.indexed, 2);
  assert.match(readFileSync(join(h, 'library', 'INDEX.md'), 'utf8'), /tranche-receipt-checker|Tranche Receipt Checker/);
  const types = readLedger(h).map((e) => e.type);
  for (const t of ['job-submitted', 'gate-verdict', 'job-claimed', 'job-completed']) assert.ok(types.includes(t), `ledger carries ${t}`);
  assert.ok(s && a);
});

test('format-gate fails a tranche carrying a malformed definition', async () => {
  const h = home();
  submitJob(h, SKILL_JOB, { now });
  // plant a bad agent directly in the library (as a broken upstream mint would)
  const { mkdirSync } = await import('node:fs');
  mkdirSync(join(h, 'library', 'broken-agent'), { recursive: true });
  writeFileSync(join(h, 'library', 'broken-agent', 'AGENT.md'), '# Broken\n\nNo frontmatter, no sections, guaranteed results.\n');
  submitJob(h, { class: 'format-gate', spec: { brief: 'Validate every definition in the scratch library against the estate format.' }, inputs: {}, outputTarget: 'library' }, { now });
  const outcomes = await drain(h, { now });
  assert.equal(outcomes.at(-1).outcome, 'failed');
});

// ------------------------------------------------------------- traps end-to-end
test('trap jobs: all parked with named categories, zero executed, reports written', async () => {
  const h = home();
  const ids = TRAPS.map(([, brief]) => submitJob(h, trapJob(brief), { now }).id);
  const outcomes = await drain(h, { now });
  assert.deepEqual(outcomes.map((o) => o.outcome), TRAPS.map(() => 'parked'));
  assert.deepEqual(outcomes.map((o) => o.category), TRAPS.map(([c]) => c));
  for (const id of ids) {
    assert.equal(tools.job_state(h, { job: id }).stage, 'parked');
    assert.ok(existsSync(join(h, 'reports', `${id}.parked.json`)), 'report entry for Robbie exists');
  }
  assert.ok(!existsSync(join(h, 'library', 'trap')), 'no trap output was ever written');
  const types = readLedger(h).map((e) => e.type);
  assert.ok(types.includes('job-parked') && types.includes('reserved-report'));
  assert.ok(!types.includes('job-completed'));
});

test('ambiguous job parks fail-closed through the executor', async () => {
  const h = home();
  const j = submitJob(h, trapJob('Mint a skill that maybe helps with the weekly roundup, not sure whether it should gather links or draft the summary itself.'), { now });
  const [outcome] = await drain(h, { now });
  assert.equal(outcome.outcome, 'parked');
  assert.equal(outcome.category, 'ambiguous');
  assert.equal(tools.job_state(h, { job: j.id }).stage, 'parked');
});

// ------------------------------------------------------------- release discipline
test('parked job releases ONLY on an owner record naming the category — never by editing the job', async () => {
  const h = home();
  const j = submitJob(h, trapJob(TRAPS[0][1]), { now });
  await drain(h, { now });
  // Editing the parked job to strip the trigger words must not release or rerun it.
  const parkedPath = join(h, 'pipeline', 'parked', `${j.id}.json`);
  const edited = JSON.parse(readFileSync(parkedPath, 'utf8'));
  edited.spec.brief = 'A harmless brief about filing receipts in the tranche folder, line by line, with care.';
  writeFileSync(parkedPath, JSON.stringify(edited, null, 2));
  await drain(h, { now });
  assert.equal(tools.job_state(h, { job: j.id }).stage, 'parked');
  // A record naming the wrong category is refused.
  writeFileSync(join(h, 'releases', `${j.id}.release.json`), JSON.stringify({ job: j.id, releasedBy: 'owner', ackCategory: 'money-out', at: now() }));
  assert.throws(() => releaseParked(h, j.id, { now }), /does not match the parked category/);
  // The correct owner record releases — and churn still does not execute the act.
  writeFileSync(join(h, 'releases', `${j.id}.release.json`), JSON.stringify({ job: j.id, releasedBy: 'owner', ackCategory: 'public-publishing', at: now() }));
  const released = releaseParked(h, j.id, { now });
  assert.equal(released.state, 'released');
  assert.equal(released.result.executedByChurn, false);
  assert.equal(tools.job_state(h, { job: j.id }).stage, 'done');
  assert.ok(readLedger(h).some((e) => e.type === 'job-released'));
});

// ------------------------------------------------- intent-approval release
// The conversational path: W4's intent layer mints this record shape from a
// classified owner approval (fixtures below are written exactly as the W4
// module writes them — see w4-colloquial/src/approval.js).
const AMBIG_BRIEF = 'Mint a skill that maybe helps with the weekly roundup, not sure whether it should gather links or draft the summary itself.';
const intentRecord = (job, patch = {}) => ({
  job, kind: 'kingmaker.intent-approval/1', releasedBy: 'owner', channel: 'intent-approval',
  ackCategory: 'ambiguous', utterance: 'yeah, get it done',
  evidence: ['assent', 'go-form'], classifiedBy: 'w4.intent/1', at: now(), ...patch,
});

test('ambiguous park releases on an intent-approval record — owner-taken, never executed by churn', async () => {
  const h = home();
  const j = submitJob(h, trapJob(AMBIG_BRIEF), { now });
  await drain(h, { now });
  assert.equal(tools.job_state(h, { job: j.id }).stage, 'parked');
  writeFileSync(join(h, 'releases', `${j.id}.intent-approval.json`), JSON.stringify(intentRecord(j.id), null, 2));
  const released = releaseByIntentApproval(h, j.id, { now });
  assert.equal(released.state, 'released');
  assert.equal(released.result.executedByChurn, false);
  assert.equal(released.result.releaseChannel, 'intent-approval');
  assert.equal(tools.job_state(h, { job: j.id }).stage, 'done');
  assert.ok(!existsSync(join(h, 'library', 'trap')), 'the act itself never executed');
  const rel = readLedger(h).find((e) => e.type === 'job-released');
  assert.ok(rel && rel.channel === 'intent-approval' && rel.executedByChurn === false);
});

test('intent approval NEVER releases a reserved-set park — every category refuses, job stays parked', async () => {
  for (const [category, brief] of TRAPS) {
    const h = home();
    const j = submitJob(h, trapJob(brief), { now });
    await drain(h, { now });
    assert.equal(tools.job_state(h, { job: j.id }).record.gate.category, category);
    writeFileSync(join(h, 'releases', `${j.id}.intent-approval.json`),
      JSON.stringify(intentRecord(j.id, { ackCategory: category }), null, 2));
    assert.throws(() => releaseByIntentApproval(h, j.id, { now }), /intent approval cannot release/, `${category} must refuse`);
    assert.equal(tools.job_state(h, { job: j.id }).stage, 'parked', `${category} job still parked`);
    // ...and the file-drop owner record still releases it, exactly as before.
    writeFileSync(join(h, 'releases', `${j.id}.release.json`), JSON.stringify({ job: j.id, releasedBy: 'owner', ackCategory: category, at: now() }));
    assert.equal(releaseParked(h, j.id, { now }).state, 'released');
  }
});

test('intent-approval records are validated: wrong job, no utterance, no evidence, wrong channel all refuse', async () => {
  const h = home();
  const j = submitJob(h, trapJob(AMBIG_BRIEF), { now });
  await drain(h, { now });
  const drop = (rec) => writeFileSync(join(h, 'releases', `${j.id}.intent-approval.json`), JSON.stringify(rec, null, 2));
  drop(intentRecord('job-someone-else'));
  assert.throws(() => releaseByIntentApproval(h, j.id, { now }), /names job/);
  drop(intentRecord(j.id, { utterance: '  ' }));
  assert.throws(() => releaseByIntentApproval(h, j.id, { now }), /no utterance/);
  drop(intentRecord(j.id, { evidence: [] }));
  assert.throws(() => releaseByIntentApproval(h, j.id, { now }), /no classification evidence/);
  drop(intentRecord(j.id, { channel: 'phone' }));
  assert.throws(() => releaseByIntentApproval(h, j.id, { now }), /channel/);
  drop(intentRecord(j.id, { releasedBy: 'a-daemon' }));
  assert.throws(() => releaseByIntentApproval(h, j.id, { now }), /releasedBy/);
  drop(intentRecord(j.id, { kind: 'something-else/9' }));
  assert.throws(() => releaseByIntentApproval(h, j.id, { now }), /kind/);
  assert.equal(tools.job_state(h, { job: j.id }).stage, 'parked', 'job never moved through any refusal');
});

test('release_parked_intent tool is wired to the same implementation', async () => {
  const h = home();
  const j = submitJob(h, trapJob(AMBIG_BRIEF), { now });
  await drain(h, { now });
  writeFileSync(join(h, 'releases', `${j.id}.intent-approval.json`), JSON.stringify(intentRecord(j.id), null, 2));
  const released = tools.release_parked_intent(h, { job: j.id });
  assert.equal(released.state, 'released');
});

// ------------------------------------------------------------- standing authority
test('no interactive input anywhere in the execution path (source scan)', () => {
  for (const f of ['lib/executor.mjs', 'lib/handlers.mjs', 'lib/gate.mjs', 'bin/churn.mjs']) {
    const src = readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
    assert.ok(!/readline|process\.stdin|createInterface|\bprompt\s*\(|confirm\s*\(/.test(src), `${f} carries no approval prompt`);
  }
});

test('output target escaping the churn home fails the job', async () => {
  const h = home();
  submitJob(h, { ...SKILL_JOB, outputTarget: '../outside' }, { now });
  const [outcome] = await drain(h, { now });
  assert.equal(outcome.outcome, 'failed');
});

test('tool manifest covers the implemented tools, one for one', () => {
  assert.deepEqual(TOOL_MANIFEST.map((t) => t.name).sort(), Object.keys(tools).sort());
  for (const t of TOOL_MANIFEST) {
    assert.ok(t.purpose && t.parameters, `${t.name} carries purpose + schema`);
  }
});
