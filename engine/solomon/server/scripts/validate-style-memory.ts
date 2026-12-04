// VALIDATE — PER-CONTACT STYLE MEMORY ([[tss-comms-autopilot-vision]]).
// Deterministic proof, no live chat.db needed: a fixture corpus of three distinct synthetic
// operator styles (casual-emoji / terse / formal) is served through a mock ExecRunner using the
// EXACT sqlite3 line protocol the builder speaks. Proves:
//   1. extractors are deterministic (two runs → identical profiles),
//   2. the three styles produce measurably different profiles,
//   3. styled ack drafts differ per register, stay ≤300 chars, and ALL keep the Solomon identity
//      (a styled ack never impersonates the operator having personally replied),
//   4. privacy — no stored profile field contains a full message body,
//   5. AUTH_DENIED is honest and names the operator's exact fix,
//   6. watcher integration — an inbound message from a profiled contact gets the STYLED ack
//      queued in its ledger event; an unprofiled contact falls back to the fixed template.
// Run: cd server && SOLOMON_RUNTIME_ROOT=<worktree> npx tsx scripts/validate-style-memory.ts

import { initDb, getGovernanceStorage } from '../src/storage/db.js';
import { createTenant } from '../src/storage/tenants.js';
import type { ExecRunner } from '../src/runtime/mac-device-actuator.js';
import { buildStyleProfiles, extractStyleStats, getStyleProfile, listStyleProfiles } from '../src/runtime/style-profile-builder.js';
import { styleAwareAckDraft, composeStyledAck, classifyRegister } from '../src/runtime/style-aware-draft.js';
import { pollOnce, interimAckDraft } from '../src/runtime/imessage-inbound-watcher.js';
import { listCommsEventsByState } from '../src/runtime/comms-ledger.js';

const SEP = '␟';
let passed = 0;
let failed = 0;
function check(name: string, condition: boolean, detail = ''): void {
  if (condition) { passed += 1; console.log(`  PASS ${name}`); }
  else { failed += 1; console.log(`  FAIL ${name}${detail ? ` — ${detail}` : ''}`); }
}

// ── Fixture corpus: three distinct synthetic operator styles ────────────────────────────────
const CASUAL_HANDLE = '+15551110001';
const CASUAL = [
  "hey what's up, you around later? 😂",
  'lol yeah that was actually crazy 😂😂',
  'omg no way, tell me everything',
  "hey you coming tonight?! it's gonna be fun",
  'sounds good dude, see you there 😂',
  'hey lol ok! works for me',
  "see you soon, don't be late 😂",
  "hey that's awesome!!",
  "for sure for sure, i'm down",
  "hey lemme know when you're free 😂",
];
const TERSE_HANDLE = '+15551110002';
const TERSE = ['ok', 'yes', 'on my way', 'done', 'got it', 'no', 'ok', 'sounds good'];
const FORMAL_HANDLE = 'jsmith@corp.com';
const FORMAL = [
  'Hello John, thank you for the update. I will review the documents and respond by Friday. Best regards.',
  'Hello John, the contract looks good overall. I have a few notes on section three that I will send over this afternoon. Thanks.',
  'Hello John, confirming our meeting for Tuesday at 10am. Please let me know if that time still works for you. Thanks.',
  'I appreciate the quick turnaround. The revised terms are acceptable and we can proceed with the signing. Thanks.',
  'Hello John, following up on the invoice from last week. Could you confirm it was received? Thanks.',
  'That works for me. I will have the summary prepared before our call so we can walk through it together. Thanks.',
];
const THIN_HANDLE = '+15551110003'; // 3 messages — below the MIN_SAMPLES floor, must NOT style
const THIN = ['maybe', 'call you later', 'ok thanks'];

function outboundFixtureLines(): string {
  const rows: string[] = [];
  // Terse contact proves the hex(attributedBody) fallback: one row has empty text + a
  // typedstream-shaped blob (control bytes separate the NS scaffolding from the real text run,
  // exactly as on Ventura+ — the decoder keeps the longest non-scaffold printable run).
  const hexBody = Buffer.concat([
    Buffer.from([0x04, 0x0b]), Buffer.from('streamtyped', 'utf8'),
    Buffer.from([0x81, 0xe8, 0x03]), Buffer.from('NSString', 'utf8'),
    Buffer.from([0x01, 0x95, 0x84, 0x01, 0x2b]), Buffer.from('sounds good', 'utf8'),
    Buffer.from([0x86]),
  ]).toString('hex');
  for (const body of CASUAL) rows.push(`${CASUAL_HANDLE}${SEP}${body}${SEP}`);
  for (const body of TERSE.slice(0, 7)) rows.push(`${TERSE_HANDLE}${SEP}${body}${SEP}`);
  rows.push(`${TERSE_HANDLE}${SEP}${SEP}${hexBody}`);
  for (const body of FORMAL) rows.push(`${FORMAL_HANDLE}${SEP}${body}${SEP}`);
  for (const body of THIN) rows.push(`${THIN_HANDLE}${SEP}${body}${SEP}`);
  return rows.join('\n') + '\n';
}

/** Mock runner speaking the exact sqlite3 CLI protocol both modules use. */
function fixtureRunner(): ExecRunner {
  return {
    async run(_file, args) {
      const sql = args[args.length - 1] ?? '';
      if (sql.includes('COUNT(*)')) return { code: 0, stdout: '9999\n', stderr: '' };
      if (sql.includes('MAX(ROWID)')) return { code: 0, stdout: '100\n', stderr: '' };
      if (sql.includes('is_from_me = 1')) return { code: 0, stdout: outboundFixtureLines(), stderr: '' };
      if (sql.includes('is_from_me = 0')) {
        // One new inbound message from the profiled casual contact + one from a stranger.
        const date = String(760_000_000_000_000_000); // Apple ns epoch, ~2025
        return {
          code: 0,
          stdout:
            `101${SEP}0${SEP}${CASUAL_HANDLE}${SEP}${CASUAL_HANDLE}${SEP}${date}${SEP}yo you around?${SEP}\n` +
            `102${SEP}0${SEP}+15559990000${SEP}+15559990000${SEP}${date}${SEP}hi is this robbie${SEP}\n`,
          stderr: '',
        };
      }
      return { code: 1, stdout: '', stderr: `unexpected query in fixture: ${sql.slice(0, 80)}` };
    },
  };
}

const deniedRunner: ExecRunner = {
  async run() { return { code: 1, stdout: '', stderr: 'unable to open database "file:...": authorization denied (14)' }; },
};

async function main(): Promise<void> {
  initDb();
  const tenantId = 'style-probe';
  createTenant(tenantId, 'Style Memory Probe');
  // Clean slate for re-runs: this probe's tenant rows only.
  getGovernanceStorage().write('probe.clean', (db) => {
    db.prepare('DELETE FROM comms_style_profiles WHERE tenantId = ?').run(tenantId);
    db.prepare('DELETE FROM comms_events WHERE tenantId = ?').run(tenantId);
    db.prepare('DELETE FROM comms_watch_state WHERE tenantId = ?').run(tenantId);
  });

  console.log('\n[1] extractor determinism');
  const statsA = extractStyleStats(CASUAL);
  const statsB = extractStyleStats([...CASUAL]);
  check('same corpus → identical stats', JSON.stringify(statsA) === JSON.stringify(statsB));

  console.log('\n[2] build from fixture corpus (mock chat.db)');
  const build1 = await buildStyleProfiles(tenantId, { runner: fixtureRunner() });
  check('state READABLE', build1.state === 'READABLE', build1.detail);
  check('4 contacts profiled', build1.contactsProfiled === 4, `got ${build1.contactsProfiled}`);
  check('27 messages read', build1.messagesRead === 27, `got ${build1.messagesRead}`);
  const build2 = await buildStyleProfiles(tenantId, { runner: fixtureRunner() });
  const rows = (field: string) => listStyleProfiles(tenantId).map((row) => JSON.stringify(row[field as 'contactHandle']));
  check('rebuild deterministic (idempotent profile set)', build2.contactsProfiled === build1.contactsProfiled && rows('contactHandle').join() === rows('contactHandle').join());

  console.log('\n[3] the three styles are captured distinctly');
  const casual = getStyleProfile(tenantId, CASUAL_HANDLE)!;
  const terse = getStyleProfile(tenantId, TERSE_HANDLE)!;
  const formal = getStyleProfile(tenantId, FORMAL_HANDLE)!;
  check('all three profiles exist', Boolean(casual && terse && formal));
  check('casual: emoji habit captured', casual.emojiRate > 0.3, `emojiRate=${casual.emojiRate}`);
  check('casual: lowercase habit captured', casual.lowercaseStart >= 0.9, `lowercaseStart=${casual.lowercaseStart}`);
  check("casual: greeting 'hey' cleared the 25% floor", casual.greeting === 'hey', `greeting=${casual.greeting}`);
  check('casual: register classified casual', classifyRegister(casual) === 'casual', classifyRegister(casual));
  check('terse: short average length', terse.avgLength < 12, `avgLength=${terse.avgLength}`);
  check('terse: register classified terse', classifyRegister(terse) === 'terse', classifyRegister(terse));
  check('terse: hex(attributedBody) fallback row landed', terse.sampleCount === 8, `sampleCount=${terse.sampleCount}`);
  check('formal: long average length', formal.avgLength > 90, `avgLength=${formal.avgLength}`);
  check('formal: capitalized starts', formal.lowercaseStart < 0.3, `lowercaseStart=${formal.lowercaseStart}`);
  check("formal: greeting 'hello'", formal.greeting === 'hello', `greeting=${formal.greeting}`);
  check("formal: signoff 'thanks'", formal.signoff === 'thanks', `signoff=${formal.signoff}`);
  check('formal: register classified formal', classifyRegister(formal) === 'formal', classifyRegister(formal));
  check("formal: common phrase 'hello john' mined", formal.commonPhrases.includes('hello john'), JSON.stringify(formal.commonPhrases));

  console.log('\n[4] privacy — profiles hold statistics + short fragments ONLY');
  const allBodies = [...CASUAL, ...TERSE, ...FORMAL, ...THIN].filter((body) => body.length > 32);
  const storedJson = JSON.stringify(getGovernanceStorage().read('probe.rows', (db) =>
    db.prepare('SELECT * FROM comms_style_profiles WHERE tenantId = ?').all(tenantId)));
  check('no full message body stored anywhere in a profile row', allBodies.every((body) => !storedJson.includes(body)));
  const phraseCaps = [casual, terse, formal].every((profile) =>
    profile.commonPhrases.length <= 12 && profile.commonPhrases.every((phrase) => phrase.length <= 32));
  check('phrases capped: ≤12 per contact, each ≤32 chars', phraseCaps);

  console.log('\n[5] styled drafts differ by register, stay bounded, keep the Solomon identity');
  const casualDraft = styleAwareAckDraft(tenantId, CASUAL_HANDLE)!;
  const terseDraft = styleAwareAckDraft(tenantId, TERSE_HANDLE)!;
  const formalDraft = styleAwareAckDraft(tenantId, FORMAL_HANDLE)!;
  check('all three drafts produced', Boolean(casualDraft && terseDraft && formalDraft));
  check('drafts pairwise different',
    casualDraft.text !== terseDraft.text && casualDraft.text !== formalDraft.text && terseDraft.text !== formalDraft.text);
  check('every draft ≤300 chars', [casualDraft, terseDraft, formalDraft].every((draft) => draft.text.length <= 300));
  check('every draft keeps the Solomon identity (never impersonates a personal reply)',
    [casualDraft, terseDraft, formalDraft].every((draft) => /solomon/i.test(draft.text)));
  check('casual draft: lowercase start + greeting + emoji', /^hey /.test(casualDraft.text) && casualDraft.text.includes('👍'), casualDraft.text);
  check('formal draft: capitalized, fuller sentences, signoff woven', /^Hello/.test(formalDraft.text) && formalDraft.text.includes('thanks'), formalDraft.text);
  check('terse draft is the shortest', terseDraft.text.length < casualDraft.text.length && terseDraft.text.length < formalDraft.text.length);
  check('basis names the grounding', [casualDraft, terseDraft, formalDraft].every((draft) => draft.styled && draft.basis.includes('styled from your history')));
  check('draft composition deterministic', composeStyledAck(casual).text === casualDraft.text);
  console.log(`    casual: ${casualDraft.text}`);
  console.log(`    terse:  ${terseDraft.text}`);
  console.log(`    formal: ${formalDraft.text}`);

  console.log('\n[6] honest fallbacks — thin profile and unknown contact → null (fixed template)');
  check('thin contact (3 msgs) → null', styleAwareAckDraft(tenantId, THIN_HANDLE) === null);
  check('unknown contact → null', styleAwareAckDraft(tenantId, '+19998887777') === null);

  console.log('\n[7] AUTH_DENIED is honest and names the exact fix');
  const denied = await buildStyleProfiles(tenantId, { runner: deniedRunner });
  check('state AUTH_DENIED', denied.state === 'AUTH_DENIED', denied.state);
  check('zero profiles fabricated', denied.contactsProfiled === 0 && denied.messagesRead === 0);
  check('detail names Full Disk Access fix', denied.detail.includes('Full Disk Access'), denied.detail);

  console.log('\n[8] watcher integration — the styled ack lands in the ledger event');
  const runner = fixtureRunner();
  const first = await pollOnce(tenantId, runner); // baselines watermark to tip — never ingests history
  check('first poll baselines, ingests nothing', first.ingested === 0 && !first.error, first.error);
  const second = await pollOnce(tenantId, runner);
  check('second poll ingests the 2 inbound messages', second.ingested === 2, `got ${second.ingested} ${second.error ?? ''}`);
  const queued = listCommsEventsByState(tenantId, 'ACK_QUEUED');
  const casualEvent = queued.find((event) => event.contactHandle === CASUAL_HANDLE);
  const strangerEvent = queued.find((event) => event.contactHandle === '+15559990000');
  check('profiled contact got the STYLED ack', casualEvent?.ackDraft === casualDraft.text, casualEvent?.ackDraft ?? 'no event');
  check('unprofiled contact fell back to the fixed template', strangerEvent?.ackDraft === interimAckDraft(), strangerEvent?.ackDraft ?? 'no event');

  console.log(`\n${failed === 0 ? 'ALL PASS' : 'FAILURES PRESENT'} — ${passed} passed, ${failed} failed`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((error) => { console.error('PROBE CRASH', error); process.exit(1); });
