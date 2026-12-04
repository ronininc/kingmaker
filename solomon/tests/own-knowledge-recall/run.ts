// A QUESTION ABOUT WHAT SOLOMON HOLDS IS NOT A RESEARCH QUESTION.
//
// The router had no own-knowledge intent, so every recall phrasing fell to the general
// question lane, which reaches the internet. Measured on the operator's own machine
// (2026-09-22), with both subjects sitting in local knowledge:
//
//   "what do you know about Valley Titans"              -> Greek text about Cottus and divine wisdom
//   "remind me what my quality bar is for client sites" -> "Israel has said it would bomb anything
//                                                          along the Canal"
//
// Confident, fluent, and about someone else's material entirely. These checks pin the
// classifier that decides a turn is asking what Solomon HOLDS, and — just as important —
// that an explicit reach outward still wins, so this can never answer a world question
// from a stale local note.

import { readOwnKnowledgeRecall, isOwnKnowledgeRecall, rankHeldKnowledge, isConversationRecord } from '../../server/src/runtime/own-knowledge-recall.js';

let pass = 0;
let planned = 0;
function check(id: string, ok: boolean, detail: string): void {
  planned++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'} ${id} ${detail}`);
  if (ok) pass++;
}

function main(): void {
  console.log('\n=== OWN-KNOWLEDGE RECALL ===\n');

  // ── The operator's own failing utterances, verbatim ──────────────────────────
  for (const [label, text] of [
    ['the Valley Titans question', 'what do you know about Valley Titans'],
    ['the quality-bar question', 'remind me what my quality bar is for client sites'],
  ] as const) {
    check(`OKR-01 ${label}`, isOwnKnowledgeRecall(text) === true, `"${text}"`);
  }

  // ── Recall phrasings that must reach local knowledge ─────────────────────────
  for (const text of [
    'what did we decide about the Clover connector',
    'do you remember what I said about pricing',
    'what have I told you about Wavelygth',
    'check my notes on the Maskadores launch items',
    'what do you have on Long Wongs',
    'what is in my knowledge base about Cultura Mia',
    'do you know anything about the Case Plug deal',
  ]) {
    check('OKR-02', isOwnKnowledgeRecall(text) === true, `recall: "${text}"`);
  }

  // ── World questions must NOT be hijacked into local recall ───────────────────
  // A false positive here is the dangerous direction: it would answer a question about
  // the world from a stale local note.
  for (const text of [
    'what is the capital of France',
    'what is the square root of 995',
    'code me a black and white landing page',
    'show me London',
    'design a poster for Valley Titans',
    'what is working right now',
    'tell me what happened in AI this week',
  ]) {
    check('OKR-03', isOwnKnowledgeRecall(text) === false, `not recall: "${text}"`);
  }

  // ── An explicit reach outward always wins over recall phrasing ───────────────
  for (const text of [
    'remind me what the latest news on Clover is',
    'do you know the current price online',
    'what do you know about the latest OpenAI release',
  ]) {
    const reading = readOwnKnowledgeRecall(text);
    check('OKR-04', reading.isRecall === false && reading.outwardOverride === true,
      `outward override: "${text}"`);
  }

  // ── The reading is auditable, not a bare boolean ─────────────────────────────
  const audited = readOwnKnowledgeRecall('what do you know about Valley Titans');
  check('OKR-05', typeof audited.matched === 'string' && audited.matched.length > 0,
    `the matched pattern is reported for the feed line (${String(audited.matched).slice(0, 40)})`);

  check('OKR-06', isOwnKnowledgeRecall('') === false && isOwnKnowledgeRecall('  ') === false,
    'an empty transcript is never recall');

  // ── ECHOES MUST NOT OUTRANK REAL KNOWLEDGE ──────────────────────────────────
  // Measured 2026-09-22: the top held source for "what do you know about Valley Titans"
  // was `conductor · domain:general — Operator: what do you know about Valley Titans` —
  // the record of the question being asked, presented as the answer to it.
  const QUERY = 'what do you know about Valley Titans';
  const items = [
    { title: 'conductor · domain:general', summary: 'Operator: what do you know about Valley Titans\nSolomon: I could not ground that.' },
    { title: 'valleytitans.com', summary: 'Valley Titans are a Mesa, Arizona arena football team; contact Jared Cook.' },
    { title: 'conductor · domain:general', summary: 'Operator: book the Valley Titans photo shoot for Tuesday at the Mesa arena\nSolomon: Booked.' },
  ];
  const ranked = rankHeldKnowledge(items, QUERY);

  check('OKR-07', ranked.droppedCircular === 1,
    `an echo of the asked question is dropped as circular (dropped=${ranked.droppedCircular})`);
  check('OKR-08', ranked.ranked[0]?.item.title === 'valleytitans.com' && ranked.ranked[0]?.kind === 'SUBSTANTIVE',
    `real knowledge ranks first, not the transcript (top=${ranked.ranked[0]?.item.title})`);
  check('OKR-09', ranked.ranked[1]?.kind === 'CONVERSATION_RECORD',
    'a transcript that carries NEW content is kept, just ranked beneath substance');
  check('OKR-10', ranked.substantiveCount === 1 && ranked.conversationCount === 1,
    `the counts are reportable for the feed line (${ranked.substantiveCount} substantive, ${ranked.conversationCount} conversation)`);
  check('OKR-11', !ranked.ranked.some((entry) => entry.item.summary.startsWith('Operator: what do you know about Valley Titans')),
    'the exact echo never appears in the answer material');

  check('OKR-12', isConversationRecord('Operator: hi\nSolomon: hello') === true
    && isConversationRecord('Valley Titans are a Mesa arena football team.') === false,
    'a filed transcript is distinguishable from subject material');

  // ── THE SHAPE THAT ACTUALLY SHIPPED ─────────────────────────────────────────
  // The echo reached the operator as a corpus hit, not a palace entry: the whole palace
  // record serialized into the summary, with the transcript buried in a JSON field. A
  // detector anchored to "starts with Operator:" missed it entirely, and the live answer
  // still led with the question read back. Pinned so it cannot regress to that.
  const serialized = {
    title: 'project_memory:MEMPALACE_SOLOMON_ADAPTER',
    summary: 'MEMPALACE_SOLOMON_ADAPTER project_memory {"schemaVersion":"solomon-mempalace-v1","wing":"primary","room":"domain:general","drawer":"conductor","verbatim":"Operator: what do you know about Valley Titans\\nSolomon: I could not ground that."}',
  };
  check('OKR-14', isConversationRecord(serialized.summary) === true,
    'a transcript serialized inside a palace record is still recognised as a conversation record');

  const serialRank = rankHeldKnowledge([serialized, items[1]], QUERY);
  check('OKR-15', serialRank.droppedCircular === 1 && serialRank.ranked.length === 1
    && serialRank.ranked[0]?.item.title === 'valleytitans.com',
    `the serialized echo is dropped and real knowledge leads (dropped=${serialRank.droppedCircular}, top=${serialRank.ranked[0]?.item.title})`);

  // ── A THIRD CONTAINER FOR THE SAME ECHO, ALSO FOUND LIVE ────────────────────
  // A `source_memory` whose identity IS the question — `web-question:<slug>` carrying
  // {"question":"..."} — is a record that the question was once asked and researched. It is
  // provenance, not an answer, and it outranked everything for exactly the query that had
  // created it.
  const QBAR = 'remind me what my quality bar is for client sites';
  const questionRecord = {
    title: 'source_memory:web-question:remind-my-quality-bar-client-sites',
    summary: 'web-question:remind-my-quality-bar-client-sites source_memory {"question":"remind me what my quality bar is for client sites","answered":true}',
  };
  check('OKR-16', isConversationRecord(questionRecord.summary) === true,
    'a stored question record is a conversation record, not subject material');

  const qbarRank = rankHeldKnowledge([
    questionRecord,
    { title: 'operator preference', summary: 'Client sites ship editorial and spatial, never AI card-grid slop.' },
  ], QBAR);
  check('OKR-17', qbarRank.droppedCircular === 1 && qbarRank.ranked[0]?.item.title === 'operator preference',
    `the stored question is dropped and the real preference leads (dropped=${qbarRank.droppedCircular}, top=${qbarRank.ranked[0]?.item.title})`);

  // A question record about a DIFFERENT subject is still real provenance — keep it, rank it low.
  const otherQuestion = rankHeldKnowledge([
    { title: 'source_memory', summary: 'web-question:clover-refund-policy source_memory {"question":"what is the clover refund policy"}' },
  ], QBAR);
  check('OKR-18', otherQuestion.droppedCircular === 0 && otherQuestion.conversationCount === 1,
    'a question record about something else is kept, just ranked beneath substance');

  // Nothing substantive and only an echo must read as HOLDING NOTHING, not as an answer.
  const echoOnly = rankHeldKnowledge([items[0]], QUERY);
  check('OKR-13', echoOnly.ranked.length === 0 && echoOnly.droppedCircular === 1,
    'when the only match is the question itself, nothing is held — it cannot answer itself');

  console.log(`\n=== OWN-KNOWLEDGE RECALL: ${pass}/${planned} passed ===\n`);
  if (pass !== planned) { console.error(`INCOMPLETE: ${pass}/${planned}`); process.exit(1); }
}

main();
