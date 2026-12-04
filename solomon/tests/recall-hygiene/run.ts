#!/usr/bin/env tsx
/**
 * RECALL HYGIENE (WP5, failing-first)
 *
 * Three learning/recall loops were contaminating answers:
 *
 *   1. own-knowledge-recall treated ANY "remind me …" as "what do you already hold?", so
 *      "remind me to call mom tomorrow at 6pm" was answered from held material — and the held
 *      material was the previous turn's raw memory-palace record, spoken as JSON
 *      ('{"schemaVersion":"solomon-mempalace-v1",…,"verbatim":"Operator: …"}').
 *   2. Every ACCEPTED turn was recorded as a routing_outcome at confidence 0.9, which the learning
 *      boundary auto-ACCEPTS (>= 0.8). Nobody confirmed those routes.
 *   3. learned-voice-intent then trained on those unconfirmed outcomes — including misroutes.
 *
 *   RH-01  'remind me to|in|at …' is not a recall; 'remind me what my quality bar is' still is.
 *   RH-02  End to end: after an accepted turn has been filed in the palace, "remind me to call mom
 *          tomorrow at 6pm" surfaces no palace JSON and is not answered from held material.
 *   RH-03  rankHeldKnowledge never passes raw palace JSON through: it uses the verbatim field or
 *          drops the item, and it drops items whose relevance overlap is below 0.3.
 *   RH-04  routing_outcome is recorded at confidence 0.5 with explicitSignal null → PENDING_REVIEW.
 *   RH-05  learned-voice-intent ignores implicit (signal-less) ACCEPTED outcomes, trains on
 *          confirmed/used ones, and treats a correction as a negative for the corrected-away route.
 *   RH-06  a generic recall ("what do you remember", "what did we decide") has no topic words, so the
 *          0.3 relevance floor is skipped for it (held material is surfaced, never "I hold nothing");
 *          topical recalls keep the floor; echoes and raw records are still dropped.
 *   RH-07  [R7] generic / time-qualified recalls ("what did we talk about yesterday", "… in the meeting",
 *          "… over the weekend") take a RECENCY path (most recent held items, live included); "call",
 *          "meeting", "session", "weekend" are topical unless they are a placement.
 *   RH-08  [R7 fix] the recency path keeps the palace membrane: tenant + room + the room's KNOWLEDGE drawers
 *          (as recallFromPalace does). An item filed in one of the room's EXCLUDED drawers is never surfaced
 *          by a generic recall — neither by the helper nor by a live "what do you remember" turn.
 *
 * Hermetic: fetch is stubbed to throw; NIM is off; no model is reachable.
 * Run: node --experimental-sqlite ./server/node_modules/tsx/dist/cli.mjs tests/recall-hygiene/run.ts
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.NODE_ENV = 'test';
process.env.SOLOMON_DATA_DIR = join(mkdtempSync(join(tmpdir(), 'solomon-recall-hygiene-')), 'data');
process.env.SOLOMON_NIM_ENABLED = '0';
globalThis.fetch = (async () => { throw new Error('offline recall-hygiene test'); }) as typeof fetch;

type Check = { name: string; ok: boolean; detail: string };
const results: Check[] = [];
function check(name: string, ok: boolean, detail = ''): void {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
}
const PALACE_JSON = /schemaVersion|solomon-mempalace-v1|\{"|MEMPALACE_SOLOMON_ADAPTER/;

async function main(): Promise<void> {
  const { initDb, getGovernanceStorage } = await import('../../server/src/storage/db.js');
  const { initCommandRuntimeStorage } = await import('../../server/src/storage/evidence-runtime.js');
  const { initDigitalTwinStorage } = await import('../../server/src/digital_twin/digital-twin-runtime.js');
  const { initWorkspaceStreamStorage } = await import('../../server/src/live_workspace/workspace-stream.js');
  const { createTenant } = await import('../../server/src/storage/tenants.js');
  const { runGovernedConversationTurn, __resetGovernedConversationState } = await import('../../server/src/runtime/governed-conversation-service.js');
  const { readOwnKnowledgeRecall, rankHeldKnowledge } = await import('../../server/src/runtime/own-knowledge-recall.js');
  const { recordLearningBoundary } = await import('../../server/src/runtime/control-plane/learning-boundary.js');
  const { classifyLearnedVoiceIntent } = await import('../../server/src/runtime/learned-voice-intent.js');

  initDb(); initCommandRuntimeStorage(); initDigitalTwinStorage(); initWorkspaceStreamStorage();
  createTenant('primary', 'Recall hygiene tenant');
  __resetGovernedConversationState();

  // ── RH-01 ───────────────────────────────────────────────────────────────────────────────────────
  for (const t of ['remind me to call mom tomorrow at 6pm', 'remind me in two hours to stretch', 'remind me at 6 to take the bins out', 'Remind me tomorrow to email Dana']) {
    check(`RH-01 "${t}" is not a recall`, readOwnKnowledgeRecall(t).isRecall === false);
  }
  for (const t of ['remind me what my quality bar is for client sites', 'what do you know about Valley Titans', 'remind me about the Acme proposal']) {
    check(`RH-01 "${t}" is still a recall`, readOwnKnowledgeRecall(t).isRecall === true);
  }

  // ── RH-02 ───────────────────────────────────────────────────────────────────────────────────────
  // An ordinary accepted turn is filed into the palace (conductor drawer) as a governed memory.
  const first = await runGovernedConversationTurn({ tenantId: 'primary', userId: 'operator', transcript: 'What is 17 plus 25?', mode: 'voice', conversationId: 'rh-conv', requestId: 'rh-1' });
  check('RH-02 setup: the first turn is accepted', first.disposition === 'ACCEPTED', `${first.disposition}/${first.answerSource}`);
  await new Promise((resolve) => setTimeout(resolve, 100)); // let the fire-and-forget palace filing land
  const reminder = await runGovernedConversationTurn({ tenantId: 'primary', userId: 'operator', transcript: 'remind me to call mom tomorrow at 6pm', mode: 'voice', conversationId: 'rh-conv', requestId: 'rh-2' });
  const said = String(reminder.responsePlain ?? '');
  check('RH-02 the reminder turn surfaces no palace JSON', !PALACE_JSON.test(said), said.slice(0, 160).replace(/\n/g, ' | '));
  check('RH-02 the reminder turn is not answered from held material', !/From what I hold|I do not hold anything on that/i.test(said), said.slice(0, 120));

  // An unrelated held record must not answer a recall question either (relevance floor on the live path).
  const unrelated = await runGovernedConversationTurn({ tenantId: 'primary', userId: 'operator', transcript: 'do you remember what we decided about the office lease', mode: 'voice', conversationId: 'rh-conv', requestId: 'rh-3' });
  const unrelatedSaid = String(unrelated.responsePlain ?? '');
  check('RH-02 an unrelated held record does not answer a recall question', !/17 plus 25|17 \+ 25|42/.test(unrelatedSaid) && !PALACE_JSON.test(unrelatedSaid), unrelatedSaid.slice(0, 160).replace(/\n/g, ' | '));

  // ── RH-03 ───────────────────────────────────────────────────────────────────────────────────────
  const rawRecord = 'MEMPALACE_SOLOMON_ADAPTER project_memory {"schemaVersion":"solomon-mempalace-v1","wing":"primary","room":"domain:general","drawer":"conductor","verbatim":"Our quality bar for client sites is Lighthouse 95 and zero layout shift"}';
  const ranked = rankHeldKnowledge([
    { title: 'conductor · domain:general', summary: rawRecord },
    { title: 'unrelated', summary: 'The warehouse inventory count for pallets in bay seven was updated' },
    { title: 'raw-no-verbatim', summary: 'MEMPALACE_SOLOMON_ADAPTER project_memory {"schemaVersion":"solomon-mempalace-v1","room":"x"}' },
  ], 'remind me what my quality bar is for client sites', { minRelevance: 0.3 });
  const surfaced = ranked.ranked.map((entry) => String(entry.item.summary));
  check('RH-03 raw palace JSON is replaced by its verbatim field', surfaced.some((s) => /Lighthouse 95/.test(s)) && surfaced.every((s) => !PALACE_JSON.test(s)), JSON.stringify(surfaced).slice(0, 200));
  check('RH-03 a raw record without a verbatim field is dropped', !surfaced.some((s) => /"room":"x"/.test(s)));
  check('RH-03 an item below the 0.3 relevance overlap is dropped', !surfaced.some((s) => /warehouse inventory/.test(s)), JSON.stringify(surfaced).slice(0, 200));

  // ── RH-06 ───────────────────────────────────────────────────────────────────────────────────────
  // A generic recall question has no topic words, so the relevance floor cannot apply to it: dropping
  // everything there made Solomon say "I hold nothing on that yet" while it held material.
  const held = [
    { title: 'pricing', summary: 'We settled on pricing the starter plan at $20 per month.' },
    { title: 'launch', summary: 'The Maskadores launch is on October 12.' },
  ];
  // [R5] Time-qualified and conversation-frame recalls ("last week", "earlier", "talk", "discuss") have no topic either.
  for (const q of ['what do you remember', 'what did we decide', 'what have I told you', 'what did we decide last week',
    'what did we decide earlier', 'what did I tell you last time', 'what did we talk about', 'what did we discuss yesterday',
    'what did we decide this morning', 'what did I mention before', 'what did we talk about a few days ago']) {
    const r = rankHeldKnowledge(held, q, { minRelevance: 0.3 });
    check(`RH-06 "${q}" keeps held material under the live 0.3 floor`, readOwnKnowledgeRecall(q).isRecall && r.ranked.length === 2 && r.droppedIrrelevant === 0,
      `kept=${r.ranked.length} dropped=${r.droppedIrrelevant}`);
  }
  const topical = rankHeldKnowledge(held, 'what did we decide about the Maskadores launch', { minRelevance: 0.3 });
  check('RH-06 a topical recall still applies the floor', topical.ranked.length === 1 && /Maskadores/.test(String(topical.ranked[0]?.item.summary)) && topical.droppedIrrelevant === 1,
    `kept=${topical.ranked.length} dropped=${topical.droppedIrrelevant}`);
  const topicalTimed = rankHeldKnowledge(held, 'what did we decide about pricing last week', { minRelevance: 0.3 });
  check('RH-06 a time-qualified topical recall still applies the floor to its topic', topicalTimed.ranked.length === 1 && /pricing/.test(String(topicalTimed.ranked[0]?.item.summary)) && topicalTimed.droppedIrrelevant === 1,
    `kept=${topicalTimed.ranked.length} dropped=${topicalTimed.droppedIrrelevant}`);
  // [R6] A context noun is non-topical only as a PLACE ("in the meeting"); introduced by "about"/"regarding" it
  // is the topic, so the floor still applies. "regarding" itself is a frame word, never the topic.
  const { recallTopicTokens } = await import('../../server/src/runtime/own-knowledge-recall.js');
  const heldMeeting = [...held, { title: 'standup', summary: 'In the Monday meeting we moved standup to 9am.' }];
  for (const [q, want] of [
    ['what did we decide about the meeting', ['meeting']], ['what did we decide regarding the call', ['call']],
    ['what did we talk about regarding pricing yesterday', ['pricing']], ['what did we decide about the weekend', ['weekend']],
    ['what did we decide in the meeting', []], ['what did we decide on monday', []],
  ] as Array<[string, string[]]>) {
    const got = recallTopicTokens(q);
    check(`RH-06 topic of "${q}" is [${want.join(', ')}]`, JSON.stringify(got) === JSON.stringify(want), JSON.stringify(got));
  }
  const aboutMeeting = rankHeldKnowledge(heldMeeting, 'what did we decide about the meeting', { minRelevance: 0.3 });
  check('RH-06 "about the meeting" is topical: the floor keeps the meeting item and drops the rest',
    aboutMeeting.ranked.length === 1 && /standup/.test(String(aboutMeeting.ranked[0]?.item.summary)) && aboutMeeting.droppedIrrelevant === 2,
    `kept=${aboutMeeting.ranked.length} dropped=${aboutMeeting.droppedIrrelevant}`);
  const inMeeting = rankHeldKnowledge(heldMeeting, 'what did we decide in the meeting', { minRelevance: 0.3 });
  check('RH-06 "in the meeting" places the recall: nothing is dropped', inMeeting.ranked.length === 3 && inMeeting.droppedIrrelevant === 0,
    `kept=${inMeeting.ranked.length} dropped=${inMeeting.droppedIrrelevant}`);
  const offTopic = rankHeldKnowledge(held, 'do you remember anything about the office lease', { minRelevance: 0.3 });
  check('RH-06 an off-topic recall still drops unrelated material', offTopic.ranked.length === 0 && offTopic.droppedIrrelevant === 2, `kept=${offTopic.ranked.length}`);
  const echo = rankHeldKnowledge([...held, { title: 'conductor', summary: 'Operator: what do you remember\nSolomon: I hold nothing on that yet' }], 'what do you remember', { minRelevance: 0.3 });
  check('RH-06 a generic recall still drops its own contentless echo', echo.ranked.length === 2 && echo.droppedCircular === 1, `kept=${echo.ranked.length} circular=${echo.droppedCircular}`);
  const rawOnly = rankHeldKnowledge([{ title: 'raw', summary: 'MEMPALACE_SOLOMON_ADAPTER project_memory {"schemaVersion":"solomon-mempalace-v1","room":"x"}' }], 'what do you remember', { minRelevance: 0.3 });
  check('RH-06 a generic recall still drops raw palace records', rawOnly.ranked.length === 0 && rawOnly.droppedRawRecords === 1);
  // Live path: the filed "17 plus 25" turn IS held material for a generic "what do you remember".
  const generic = await runGovernedConversationTurn({ tenantId: 'primary', userId: 'operator', transcript: 'what do you remember', mode: 'voice', conversationId: 'rh-conv', requestId: 'rh-6' });
  const genericSaid = String(generic.responsePlain ?? '');
  check('RH-06 live: "what do you remember" does not claim to hold nothing when it holds material',
    /^From what I hold/.test(genericSaid) && !/^(?:I hold nothing|I do not hold anything|I don't hold anything)/i.test(genericSaid) && /17 \+ 25 = 42/.test(genericSaid),
    genericSaid.slice(0, 160).replace(/\n/g, ' | '));
  // No raw serialized record is read out (the corpus hit's source TITLE label is a separate, pre-existing matter).
  check('RH-06 live: the generic recall answer carries no raw palace JSON', !/schemaVersion|solomon-mempalace-v1|\{"/.test(genericSaid), genericSaid.slice(0, 160).replace(/\n/g, ' | '));

  // ── RH-07 ───────────────────────────────────────────────────────────────────────────────────────
  // [R7] Generic / time-qualified recalls take a RECENCY path (most recent held items first, no floor); topical
  // recalls keep the floor. A context noun ("call", "meeting", "session", "weekend") is a PLACEMENT only when it
  // says when/where ("in the meeting", "on the call", "over the weekend"); otherwise it is the topic.
  const { isGenericRecall } = await import('../../server/src/runtime/own-knowledge-recall.js');
  for (const [q, want] of [
    ['do you remember the meeting', ['meeting']], ['what do you remember about the call', ['call']],
    ['remind me about the weekend', ['weekend']], ['do you remember the session', ['session']],
    ['do you remember the call with Dana', ['call', 'dana']],
    ['what did we talk about yesterday', []], ['what do you remember', []], ['what did we discuss in the meeting', []],
    ['what did we discuss over the weekend', []], ['what did we decide on the call', []], ['what did we cover in our last session', []],
    ['what did we talk about last weekend', []], ['what did we decide during the call yesterday', []],
  ] as Array<[string, string[]]>) {
    const got = recallTopicTokens(q);
    check(`RH-07 topic of "${q}" is [${want.join(', ')}]`, readOwnKnowledgeRecall(q).isRecall && JSON.stringify(got) === JSON.stringify(want) && isGenericRecall(q) === (want.length === 0), JSON.stringify(got));
  }
  const dated = [
    { title: 'old', summary: 'We settled on pricing the starter plan at $20 per month.', at: '2026-09-20T10:00:00.000Z' },
    { title: 'newest', summary: 'The Maskadores launch is on October 12.', at: '2026-09-28T10:00:00.000Z' },
    { title: 'meeting', summary: 'In the Monday meeting we moved standup to 9am.', at: '2026-09-25T10:00:00.000Z' },
    { title: 'undated', summary: 'On the call with Dana we agreed to ship on Friday.' },
  ];
  for (const q of ['what did we talk about yesterday', 'what do you remember', 'what did we discuss in the meeting', 'what did we discuss over the weekend']) {
    const r = rankHeldKnowledge(dated, q, { minRelevance: 0.3 });
    check(`RH-07 "${q}" takes the recency path: every held item, most recent first`,
      r.mode === 'generic_recency' && r.droppedIrrelevant === 0 && r.ranked.map((e) => e.item.title).join('|') === 'newest|meeting|old|undated',
      `${r.mode}: ${r.ranked.map((e) => e.item.title).join('|')} dropped=${r.droppedIrrelevant}`);
  }
  const meetingTopic = rankHeldKnowledge(dated, 'do you remember the meeting', { minRelevance: 0.3 });
  check('RH-07 "do you remember the meeting" is topical: the floor keeps only the meeting item',
    meetingTopic.mode === 'topical' && meetingTopic.ranked.map((e) => e.item.title).join('|') === 'meeting' && meetingTopic.droppedIrrelevant === 3,
    `${meetingTopic.mode}: ${meetingTopic.ranked.map((e) => e.item.title).join('|')}`);
  const callTopic = rankHeldKnowledge(dated, 'what do you remember about the call', { minRelevance: 0.3 });
  check('RH-07 "about the call" is topical: the floor keeps only the call item', callTopic.mode === 'topical' && callTopic.ranked.map((e) => e.item.title).join('|') === 'undated',
    `${callTopic.mode}: ${callTopic.ranked.map((e) => e.item.title).join('|')}`);
  const weekendTopic = rankHeldKnowledge(dated, 'remind me about the weekend', { minRelevance: 0.3 });
  check('RH-07 a topical recall with nothing on topic still holds nothing (floor kept)', weekendTopic.mode === 'topical' && weekendTopic.ranked.length === 0 && weekendTopic.droppedIrrelevant === 4);
  // Live: time-qualified / placed generic recalls answer from the most recent held material, never "I hold nothing".
  for (const [i, q] of ['what did we talk about yesterday', 'what did we discuss in the meeting', 'what did we discuss over the weekend'].entries()) {
    const live = await runGovernedConversationTurn({ tenantId: 'primary', userId: 'operator', transcript: q, mode: 'voice', conversationId: `rh-conv-7-${i}`, requestId: `rh-7-${i}` });
    const liveSaid = String(live.responsePlain ?? '');
    check(`RH-07 live: "${q}" answers from held material (recency path)`,
      /^From what I hold/.test(liveSaid) && /17 \+ 25 = 42/.test(liveSaid) && !/schemaVersion|solomon-mempalace-v1|\{"/.test(liveSaid), liveSaid.slice(0, 160).replace(/\n/g, ' | '));
  }

  // ── RH-08 ───────────────────────────────────────────────────────────────────────────────────────
  const { rememberInPalace } = await import('../../server/src/runtime/mempalace-solomon-adapter.js');
  const { selectRecentPalaceItems } = await import('../../server/src/runtime/own-knowledge-recall.js');
  const { listGovernedMemory } = await import('../../server/src/storage/memory.js');
  const listRecentPalaceEntries = (input: { tenantId: string; room: string; drawers: readonly string[]; limit: number }) =>
    selectRecentPalaceItems(listGovernedMemory({ tenantId: input.tenantId, projectId: input.room, limit: 200 }), { room: input.room, drawers: input.drawers, limit: input.limit })
      .map(({ memory, drawer, verbatim }) => ({ memoryId: memory.memoryId, verbatim, address: { drawer, room: memory.projectId } }));
  const { buildMemoryPalaceMembrane } = await import('../../server/src/runtime/memory-palace-membrane.js');
  const membrane = buildMemoryPalaceMembrane({ tenantId: 'primary', query: 'what do you remember', conversationId: 'rh-conv-8' });
  const excludedDrawer = membrane.excludedDrawers[0];
  const allowedDrawer = membrane.knowledgeDrawers[0];
  check('RH-08 setup: the generic-recall room has an allowed and an excluded drawer', Boolean(excludedDrawer && allowedDrawer && !membrane.knowledgeDrawers.includes(excludedDrawer)),
    `${membrane.room}: allowed=${membrane.knowledgeDrawers.join(',')} excluded=${membrane.excludedDrawers.join(',')}`);
  const canary = await rememberInPalace({ tenantId: 'primary', userId: 'operator', room: membrane.room, drawer: excludedDrawer as never, verbatim: 'Excluded drawer canary: the tungsten alloy ratio is seven to three.', evidenceReceiptIds: ['rcpt_rh8_excluded'] });
  const kept = await rememberInPalace({ tenantId: 'primary', userId: 'operator', room: membrane.room, drawer: allowedDrawer as never, verbatim: 'Allowed drawer note: the harbor survey is due Thursday.', evidenceReceiptIds: ['rcpt_rh8_allowed'] });
  // Same tenant, another room: never surfaced from this room either.
  await rememberInPalace({ tenantId: 'primary', userId: 'operator', room: 'domain:rh8-other-room', drawer: allowedDrawer as never, verbatim: 'Other room canary: the vault code is 5150.', evidenceReceiptIds: ['rcpt_rh8_other'] });
  const recent = listRecentPalaceEntries({ tenantId: 'primary', room: membrane.room, drawers: membrane.knowledgeDrawers.slice(0, membrane.retrievalBudget.maxKnowledgeDrawers), limit: 20 });
  check('RH-08 the recency helper returns the allowed-drawer item and never the excluded-drawer one',
    recent.some((e) => e.memoryId === kept.memoryId) && !recent.some((e) => e.memoryId === canary.memoryId) && recent.every((e) => membrane.knowledgeDrawers.includes(e.address.drawer) && e.address.room === membrane.room),
    recent.map((e) => `${e.address.drawer}:${e.verbatim.slice(0, 30)}`).join(' | '));
  createTenant('rh8-other-tenant', 'Recall hygiene other tenant');
  check('RH-08 the recency helper is tenant-scoped and yields nothing for an empty drawer set',
    listRecentPalaceEntries({ tenantId: 'rh8-other-tenant', room: membrane.room, drawers: membrane.knowledgeDrawers, limit: 20 }).length === 0
      && listRecentPalaceEntries({ tenantId: 'primary', room: membrane.room, drawers: [], limit: 20 }).length === 0);
  const row = (memoryId: string, over: Partial<{ projectId: string; source: string; stale: boolean; drawer: string; validUntil: string | null }> = {}) => ({
    memoryId, projectId: over.projectId ?? 'room-a', source: over.source ?? 'MEMPALACE_SOLOMON_ADAPTER', stale: over.stale ?? false, updatedAt: '2026-09-28T00:00:00.000Z',
    content: { drawer: over.drawer ?? 'conductor', verbatim: `v-${memoryId}`, validUntil: over.validUntil ?? null },
  });
  const pure = selectRecentPalaceItems([
    row('ok'), row('excluded', { drawer: 'fabrication' }), row('other-room', { projectId: 'room-b' }), row('stale', { stale: true }),
    row('expired', { validUntil: '2026-01-01T00:00:00.000Z' }), row('foreign', { source: 'OPERATOR' }), row('seen'), row('ok2'),
  ], { room: 'room-a', drawers: ['conductor'], excludeMemoryIds: ['seen'], limit: 5, now: Date.parse('2026-09-29T00:00:00.000Z') });
  check('RH-08 the recency filter keeps the recallFromPalace membrane (room, allowed drawer, adapter source, not stale, not expired)',
    pure.map((p) => p.memory.memoryId).join('|') === 'ok|ok2', pure.map((p) => p.memory.memoryId).join('|'));
  const live8 = await runGovernedConversationTurn({ tenantId: 'primary', userId: 'operator', transcript: 'what do you remember', mode: 'voice', conversationId: 'rh-conv-8', requestId: 'rh-8' });
  const live8Said = String(live8.responsePlain ?? '');
  check('RH-08 live: a generic recall answers from held material but never from an excluded drawer or another room',
    /^From what I hold/.test(live8Said) && /harbor survey/.test(live8Said) && !/tungsten|Excluded drawer canary/.test(live8Said) && !/vault code|5150/.test(live8Said),
    live8Said.slice(0, 240).replace(/\n/g, ' | '));

  // ── RH-04 ───────────────────────────────────────────────────────────────────────────────────────
  const rows = getGovernanceStorage().read('rh-routing-outcomes', (db) => db.prepare(
    "SELECT status, confidenceScore, payloadJson FROM meta_learning_boundary_records WHERE tenantId = ? AND recordType = 'routing_outcome'",
  ).all('primary')) as Array<{ status: string; confidenceScore: number; payloadJson: string }>;
  check('RH-04 at least one routing_outcome was recorded', rows.length > 0, String(rows.length));
  check('RH-04 routing_outcome confidence is 0.5', rows.length > 0 && rows.every((row) => Number(row.confidenceScore) === 0.5), rows.map((r) => r.confidenceScore).join(','));
  check('RH-04 routing_outcome is never auto-accepted', rows.length > 0 && rows.every((row) => row.status === 'PENDING_REVIEW'), rows.map((r) => r.status).join(','));
  check('RH-04 routing_outcome carries explicitSignal null', rows.length > 0 && rows.every((row) => {
    const payload = JSON.parse(row.payloadJson || '{}') as Record<string, unknown>;
    return 'explicitSignal' in payload && payload.explicitSignal === null;
  }));

  // ── RH-05 ───────────────────────────────────────────────────────────────────────────────────────
  // A fresh tenant so the only adaptive examples are the ones this check writes.
  createTenant('learn-tenant', 'Learned intent tenant');
  const probe = 'zorblax quantum widget calibration';
  const before = classifyLearnedVoiceIntent(probe, 'learn-tenant');
  // Implicit outcomes: ACCEPTED at 0.9 (what the old loop wrote) but with NO explicit signal.
  for (let i = 0; i < 6; i += 1) {
    recordLearningBoundary({ tenantId: 'learn-tenant', sourceType: 'runtime_verified_outcome', sourceLabel: 'rh-test', recordType: 'routing_outcome', confidence: 0.9, payload: { transcript: probe, route: 'fabrication' } });
  }
  const afterImplicit = classifyLearnedVoiceIntent(probe, 'learn-tenant');
  check('RH-05 implicit outcomes do not train the learned intent',
    (afterImplicit?.modelId ?? null) === (before?.modelId ?? null) && (afterImplicit?.route ?? null) === (before?.route ?? null),
    `${before?.modelId ?? 'null'}:${before?.route ?? 'null'} -> ${afterImplicit?.modelId ?? 'null'}:${afterImplicit?.route ?? 'null'}`);

  createTenant('confirmed-tenant', 'Confirmed intent tenant');
  for (let i = 0; i < 6; i += 1) {
    recordLearningBoundary({ tenantId: 'confirmed-tenant', sourceType: 'runtime_verified_outcome', sourceLabel: 'rh-test', recordType: 'routing_outcome', confidence: 0.9, payload: { transcript: probe, route: 'fabrication', explicitSignal: 'confirmed' } });
  }
  const confirmed = classifyLearnedVoiceIntent(probe, 'confirmed-tenant');
  check('RH-05 confirmed outcomes do train it', confirmed?.route === 'fabrication' && /adaptive/.test(confirmed?.modelId ?? ''), `${confirmed?.modelId}:${confirmed?.route}`);

  createTenant('corrected-tenant', 'Corrected intent tenant');
  for (let i = 0; i < 6; i += 1) {
    recordLearningBoundary({ tenantId: 'corrected-tenant', sourceType: 'runtime_verified_outcome', sourceLabel: 'rh-test', recordType: 'routing_outcome', confidence: 0.9, payload: { transcript: probe, route: 'fabrication', explicitSignal: 'confirmed' } });
  }
  recordLearningBoundary({ tenantId: 'corrected-tenant', sourceType: 'runtime_verified_outcome', sourceLabel: 'rh-test', recordType: 'routing_outcome', confidence: 0.9, payload: { transcript: probe, route: 'fabrication', explicitSignal: 'corrected' } });
  const corrected = classifyLearnedVoiceIntent(probe, 'corrected-tenant');
  check('RH-05 a correction is a negative: the corrected-away route is not returned for that request', corrected?.route !== 'fabrication', `${corrected?.modelId}:${corrected?.route}`);

  const failed = results.filter((r) => !r.ok);
  console.log(`\nrecall-hygiene ${results.length - failed.length}/${results.length}`);
  process.exit(failed.length ? 1 : 0);
}

main().catch((error) => { console.error(error); process.exit(1); });
