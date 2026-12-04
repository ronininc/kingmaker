import assert from 'node:assert/strict';

// "bot" / "CRM" mishearings, corrected ONLY where nothing else is a reading (server transcript-correction).
//
// Live 2026-10-06 23:34Z the operator said "the status of my bots in my CRM"; whisper wrote
//   "Solomon, tell me what the status of my butt to my CRMR."
// and the very next turn — a joke, spoken literally — was
//   "…you heard me say but instead of bought. Of course you don't know where my butt is."
// The first must be repaired; the second must NOT be touched. That pair is the whole design: "CRMR" and
// spelled letters are never literal, but "butt", "but" and "bought" are ordinary English and are only
// rewritten when a determiner owns them AND the CRM or the word bot(s) is within four words, or when
// "butt(s)" sits directly against a CRM phrase.
//
// FAILING-FIRST on f085ec206: BC-01..BC-07 (no CRM/bot rules existed).
async function main() {
  const { correctVoiceTranscript } = await import('../../server/src/runtime/transcript-correction.js');
  let passed = 0;
  const fixes = (raw: string, expected: string, label: string) => {
    const r = correctVoiceTranscript(raw, 'voice');
    assert.equal(r.corrected, expected, `${label}: "${raw}" → "${r.corrected}"`);
    assert.equal(r.raw, raw, `${label}: raw transcript preserved verbatim`);
    assert.equal(r.changed, true, `${label}: changed`);
    passed += 1;
    console.log(`PASS ${label}: "${raw}" → "${r.corrected}"`);
    return r;
  };
  const keeps = (raw: string, label: string) => {
    const r = correctVoiceTranscript(raw, 'voice');
    assert.equal(r.corrected, raw, `${label}: must be untouched, got "${r.corrected}"`);
    assert.equal(r.changed, false, label);
    passed += 1;
    console.log(`PASS ${label}: untouched`);
  };

  // ── The live mishearing, end to end ─────────────────────────────────────────────────────────────
  const live = fixes('Solomon, tell me what the status of my butt to my CRMR.', 'Solomon, tell me what the status of my bot to my CRM.', 'BC-01 live 23:34Z');
  assert.deepEqual(live.corrections.map((c: { rule: string }) => c.rule), ['crm-trailing-r', 'bot-misheard-determiner'], 'BC-01 both rules recorded, CRM first so the bot rule sees its context');
  fixes('tell me what the status of the workflows in my CRMR.', 'tell me what the status of the workflows in my CRM.', 'BC-02 live 10-05 "CRMR"');

  // ── CRM spelled out ─────────────────────────────────────────────────────────────────────────────
  fixes('open the C R M', 'open the CRM', 'BC-03 "C R M"');
  fixes('open the C. R. M.', 'open the CRM.', 'BC-03a "C. R. M."');
  fixes('c-r-m status please', 'CRM status please', 'BC-03b "c-r-m"');
  fixes('load my C.R.M', 'load my CRM', 'BC-03c "C.R.M"');

  // ── bot heard as butt / but / bought, in CRM/bot context ────────────────────────────────────────
  fixes('restart my butts in the CRM', 'restart my bots in the CRM', 'BC-04 "my butts in the CRM"');
  fixes('how are the bought in my CRM doing', 'how are the bot in my CRM doing', 'BC-04a "the bought in my CRM"');
  fixes('is the but on the Ronin CRM running', 'is the bot on the Ronin CRM running', 'BC-04b "the but on the Ronin CRM"');
  fixes('pause my bots and the butt', 'pause my bots and the bot', 'BC-04c a "bots" mention is bot context');
  fixes('check butts in my CRM', 'check bots in my CRM', 'BC-05 bare "butts" directly before "in my CRM"');
  fixes('show me the CRM butts', 'show me the CRM bots', 'BC-06 "CRM butts"');
  fixes('STATUS OF MY BUTTS IN THE CRM', 'STATUS OF MY BOTS IN THE CRM', 'BC-07 case preserved for an all-caps transcript');

  // ── NEGATIVES — ordinary English is never rewritten ─────────────────────────────────────────────
  keeps("Yeah, Solomon, that's because you heard me say but instead of bought. Of course you don't know where my butt is.", 'BC-N1 the live 23:35Z joke (no CRM/bot context)');
  keeps('my butt hurts', 'BC-N2 no context at all');
  keeps('My butt hurts from sitting at the CRM all day', 'BC-N3 the CRM is more than four words away');
  keeps('I looked everywhere but in my CRM', 'BC-N4 "but" as a conjunction before a CRM phrase');
  keeps('what I bought on the CRM store', 'BC-N5 "bought" as a verb (no determiner)');
  keeps('I updated the CRM but it failed', 'BC-N6 "CRM but" is a conjunction');
  keeps('the CRM bought nothing yesterday', 'BC-N7 "CRM bought" is a verb');
  keeps('CRMs are great', 'BC-N8 "CRMs" is a real word');
  // "bought" as a participle ADJECTIVE in the operator's own business (buying leads, selling packs): a
  // head noun follows it, so it is literal even beside the CRM.
  keeps('show me the bought leads in my CRM', 'BC-N7a "the bought leads" — adjective + head noun, beside the CRM');
  keeps('how many of my bought packs are in the CRM', 'BC-N7b "my bought packs" — adjective + head noun');
  fixes('is my bought in the Ronin CRM running', 'is my bot in the Ronin CRM running', 'BC-04d "my bought" before a preposition is still the bot');
  fixes('restart the bought, it is in the CRM', 'restart the bot, it is in the CRM', 'BC-04e "the bought" at a clause end is still the bot');
  keeps('ask C R Mason about it', 'BC-N9 letters that run into a name are not the acronym');
  keeps('the abc r m code', 'BC-N10 a "c" inside a word is not a spelled letter');

  // ── The existing doctrine still holds ───────────────────────────────────────────────────────────
  const typed = correctVoiceTranscript('status of my butt to my CRMR', 'text');
  assert.equal(typed.changed, false, 'typed text is never corrected');
  passed += 1; console.log('PASS BC-G1 typed transcripts are authoritative');
  const guarded = correctVoiceTranscript('send my butt to my CRMR', 'voice');
  assert.equal(guarded.guarded, true);
  assert.equal(guarded.corrected, guarded.raw, 'a side-effecting command passes RAW');
  passed += 1; console.log('PASS BC-G2 a send/side-effect command is guarded: raw passthrough, no rewrite');
  assert.deepEqual(correctVoiceTranscript('my butts in the CRMR', 'voice'), correctVoiceTranscript('my butts in the CRMR', 'voice'));
  passed += 1; console.log('PASS BC-G3 deterministic');

  console.log(`transcript-correction bot/CRM PASS (${passed}/${passed})`);
}
main().catch((error) => { console.error(error); process.exit(1); });
