#!/usr/bin/env tsx
// SOLOMON OWNS THE CHECKLIST.
//
// "We're building a website today" is a complete sentence and a useless brief.
// The operator knows everything about their business and none of it as a
// specification — asking them to produce one is asking them to do the job they
// came to delegate.
//
// The rule that decides whether this is helpful or exhausting: NEVER ASK FOR
// SOMETHING YOU CAN FIND OUT. RE-03 is that test.

import assert from 'node:assert/strict';
import {
  websiteChecklist, autoFill, nextQuestion, readyToBuild, openingRemark,
  deriveSlotsFromEvidence, buildResearchedChecklist, checklistResearchQuery,
  buildStartPlan, factsFromRequest, placeholderMarker,
} from '../../server/src/intelligence/requirement-elicitation.js';

const GUIDE = [
  { url: 'https://a.example/guide', extract: 'Every restaurant site must include your opening hours and a phone number. You should also have photos of the room.' },
  { url: 'https://b.example/best', extract: 'Make sure you include reviews from customers — social proof converts. Needs a clear call-to-action above the fold.' },
  { url: 'https://c.example/checklist', extract: 'Essential: hours, contact details, and the menu. Must have online ordering if you deliver.' },
];

async function main(): Promise<void> {
  let passed = 0;

  // RE-01: from a bare intent, I have a list and starts asking.
  const fresh = autoFill(websiteChecklist(), {});
  const first = nextQuestion(fresh);
  assert.ok(first, '"we are building a website" must produce a question, not a blank stare');
  assert.equal(first!.slotId, 'purpose', 'purpose comes first — everything else follows from it');
  assert.match(first!.question, /\?$/, 'a question asked aloud must sound like one');
  assert.ok(first!.why.length > 20, 'the operator can push back on a question they understand');
  console.log(`PASS RE-01 a bare intent produces a real question: "${first!.question.slice(0, 56)}..."`);
  passed += 1;

  // RE-02: BLOCKING FIRST, then whatever unlocks the most. Asking about colour
  // before purpose is how an interview becomes a form.
  const order: string[] = [];
  let walking = fresh;
  const answers: Record<string, string> = {};
  for (let i = 0; i < 9; i += 1) {
    const q = nextQuestion(walking);
    if (!q) break;
    order.push(q.slotId);
    answers[q.slotId] = 'answered';
    walking = autoFill(websiteChecklist(), { answered: answers });
  }
  assert.equal(order[0], 'purpose');
  assert.equal(order[1], 'primary_action', 'the action unlocks two others, so it precedes plain facts');
  assert.ok(order.indexOf('differentiator') > order.indexOf('contact'), 'blocking facts precede optional colour');
  console.log(`PASS RE-02 questions come blocking-first, highest-unlock-first: ${order.slice(0, 4).join(' -> ')}`);
  passed += 1;

  // RE-03: THE RULE. Never ask for what is already known. Asking the operator to
  // read their own Clover data back is asking them to do a system's job.
  const connected = autoFill(websiteChecklist(), {
    connected: { business_name: 'Twin Cafe', contact: '201-555-0100, 14 Main St', hours: 'Mon-Sat 7-3', offering: '22 menu items' },
  });
  const asked: string[] = [];
  let c = connected;
  const a2: Record<string, string> = {};
  for (let i = 0; i < 9; i += 1) {
    const q = nextQuestion(c);
    if (!q) break;
    asked.push(q.slotId);
    a2[q.slotId] = 'x';
    c = autoFill(websiteChecklist(), { connected: { business_name: 'Twin Cafe', contact: '201-555-0100, 14 Main St', hours: 'Mon-Sat 7-3', offering: '22 menu items' }, answered: a2 });
  }
  for (const known of ['business_name', 'contact', 'hours', 'offering']) {
    assert.ok(!asked.includes(known), `"${known}" is already in the connected data and must NEVER be asked`);
  }
  console.log(`PASS RE-03 with Clover connected it asks ${asked.length} questions instead of ${order.length} — nothing known is asked`);
  passed += 1;

  // RE-04: research fills the generic, so it is not an interview question. "What
  // pages does a restaurant site need" is a lookup, not something the operator
  // owes an answer to.
  const researched = autoFill(websiteChecklist(), { researched: { pages: 'Home, Menu, About, Contact' } });
  const pagesSlot = researched.slots.find((s) => s.id === 'pages')!;
  assert.equal(pagesSlot.filledFrom, 'RESEARCH');
  assert.equal(pagesSlot.value, 'Home, Menu, About, Contact');
  console.log('PASS RE-04 a generic requirement is filled by research rather than asked');
  passed += 1;

  // RE-05: THE OPERATOR OVERRIDES THEIR OWN DATA. A Clover record can be stale
  // and they are the authority on their own business.
  const overridden = autoFill(websiteChecklist(), {
    connected: { hours: 'Mon-Sat 7-3' },
    answered: { hours: 'We changed to 7-5 last month' },
  });
  const hours = overridden.slots.find((s) => s.id === 'hours')!;
  assert.equal(hours.filledFrom, 'OPERATOR');
  assert.match(hours.value!, /7-5/);
  console.log('PASS RE-05 what the operator says beats what a connected system holds');
  passed += 1;

  // RE-06: NEVER GUESS A GAP CLOSED. An unfilled slot stays unfilled — a spec the
  // operator never agreed to is one they meet in the finished artifact.
  const gap = autoFill(websiteChecklist(), { answered: { purpose: 'bookings' } });
  const action = gap.slots.find((s) => s.id === 'primary_action')!;
  assert.equal(action.value, undefined, '"bookings" must not be inferred into the primary action');
  assert.equal(action.filledFrom, undefined);
  console.log('PASS RE-06 an adjacent answer never silently fills a neighbouring slot');
  passed += 1;

  // RE-07: it will not build on invented requirements, and says exactly what is
  // missing.
  const notReady = readyToBuild(autoFill(websiteChecklist(), { answered: { purpose: 'bookings' } }));
  assert.equal(notReady.ready, false);
  assert.ok(notReady.missingBlocking.includes('primary_action'));
  // BUILD FIRST (operator decision 2026-09-27): `ready` still means COMPLETE, and the reason still
  // names every gap — but it now says the build carries marked placeholders, never invented values.
  assert.match(notReady.reason, /marked placeholders/);
  assert.match(notReady.reason, /nothing is invented/);
  console.log(`PASS RE-07 it is not complete with ${notReady.missingBlocking.length} blocking gaps, names them, and invents none`);
  passed += 1;

  // RE-08: OPTIONAL SLOTS DO NOT HOLD A BUILD HOSTAGE. Insisting on "any
  // particular pages?" is how an assistant becomes something you work around.
  const blocking = { purpose: 'bookings', primary_action: 'call us', business_name: 'Twin Cafe', contact: '201-555-0100', hours: '7-3', offering: 'menu' };
  const ready = readyToBuild(autoFill(websiteChecklist(), { answered: blocking }));
  assert.equal(ready.ready, true, `optional slots must not block: ${ready.missingBlocking.join(', ')}`);
  assert.equal(ready.filled.length, 6);
  console.log('PASS RE-08 all blocking answered means ready, even with optional slots still open');
  passed += 1;

  // RE-09: the operator can audit where every value came from.
  const mixed = readyToBuild(autoFill(websiteChecklist(), {
    connected: { business_name: 'Twin Cafe', contact: '201-555-0100', hours: '7-3', offering: 'menu' },
    answered: { purpose: 'bookings', primary_action: 'call us' },
  }));
  assert.equal(mixed.ready, true);
  assert.equal(mixed.filled.filter((f) => f.from === 'OPERATOR').length, 2);
  assert.equal(mixed.filled.filter((f) => f.from === 'CONNECTED_DATA').length, 4);
  assert.match(mixed.reason, /2 from the operator, 4 from connected systems/);
  console.log('PASS RE-09 every filled value is attributable to its source');
  passed += 1;

  // RE-10: the opening tells the operator this has an END. An open-ended
  // interrogation is one people abandon.
  const remark = openingRemark(websiteChecklist(), { connected: { business_name: 'Twin Cafe', contact: 'x', hours: 'y', offering: 'z' } });
  assert.match(remark, /I already have 4 of the details/);
  // NO WALL: never "I need N things … then I can build it" up front; it names what is open instead.
  assert.doesNotMatch(remark, /I need \d+ things?|then I can build it/);
  assert.match(remark, /marked placeholder, never a guess/);
  assert.match(remark, /what the site is for and the main call to action/);
  assert.doesNotMatch(remark, /I've started/, 'without a dispatched build the opening never claims work is running');
  const started = openingRemark(websiteChecklist(), {}, { buildStarted: true });
  assert.match(started, /^I've started building it/);
  console.log(`PASS RE-10 the opening states the scope with no wall: "${remark}"`);
  passed += 1;

  // RE-18: BUILD FIRST. A build plan always CAN start; a missing blocking fact becomes a visible,
  // exact placeholder marker in the builder instruction — never a plausible invented value.
  const said = 'Make me a website for a taco shop called Taco Loco';
  assert.deepEqual(factsFromRequest(said), { business_name: 'Taco Loco' }, 'the name the operator said is theirs, verbatim');
  assert.deepEqual(factsFromRequest('build a site for my bakery'), {}, 'no marked name → nothing inferred');
  assert.equal(factsFromRequest('make a poster for a bakery named Sweet Spot in phoenix').business_name, 'Sweet Spot');
  const start = buildStartPlan(websiteChecklist(), { answered: factsFromRequest(said) });
  assert.equal(start.canStart, true);
  assert.equal(start.complete, false);
  assert.deepEqual(start.placeholders.map((p) => p.id), ['purpose', 'primary_action', 'contact', 'hours', 'offering']);
  assert.equal(placeholderMarker({ id: 'hours' }), '[TO CONFIRM: hours]');
  for (const p of start.placeholders) assert.ok(start.builderInstruction.includes(p.marker), `builder is told to render ${p.marker}`);
  assert.match(start.builderInstruction, /business name: Taco Loco/);
  assert.match(start.builderInstruction, /Do not invent them/);
  assert.ok(!/\b\d{3}[-. ]\d{3}[-. ]\d{4}\b|\b\d{1,2}\s*(?:am|pm)\b/i.test(start.builderInstruction), 'no phone number or hours were supplied by Solomon');
  assert.match(start.ask, /^I've started building it\. .*Still open \(5\): what the site is for, the main call to action, phone and address, hours and menu or offering\. First — /);
  assert.doesNotMatch(start.ask, /I need \d+ things?/, 'never the old wall phrasing');
  assert.equal(start.next?.slotId, 'purpose', 'the first question asked alongside is still the one that unlocks the most');
  const done = buildStartPlan(websiteChecklist(), { answered: { purpose: 'bookings', primary_action: 'call us', business_name: 'Twin Cafe', contact: '201-555-0100', hours: '7-3', offering: 'menu' } });
  assert.equal(done.complete, true); assert.equal(done.placeholders.length, 0); assert.equal(done.ask, '');
  console.log('PASS RE-18 a build starts now: known facts verbatim, unknown ones as visible markers, questions alongside');
  passed += 1;

  // RE-11: THE CHECKLIST IS RESEARCHED, not just asserted. A requirement Solomon
  // cannot point at is a requirement it made up.
  const derived = deriveSlotsFromEvidence(GUIDE);
  assert.ok(derived.slots.length >= 4, `expected several derived slots, got ${derived.slots.length}`);
  const ids = derived.slots.map((s) => s.id);
  for (const expected of ['hours', 'contact', 'offering', 'social_proof']) {
    assert.ok(ids.includes(expected), `"${expected}" appears in the guidance and should be derived`);
  }
  console.log(`PASS RE-11 derived ${derived.slots.length} requirements from 3 sources: ${ids.slice(0, 5).join(', ')}`);
  passed += 1;

  // RE-12: EVERY DERIVED SLOT CITES ITS SOURCE, so "why are you asking me that?"
  // has an answer instead of an assertion.
  const hoursSlot = derived.slots.find((s) => s.id === 'hours')!;
  assert.ok(hoursSlot.evidence.length >= 1);
  assert.ok(hoursSlot.evidence[0]!.url.startsWith('https://'));
  assert.match(hoursSlot.why, /sources I read call for this/);
  assert.match(hoursSlot.why, /hours/i, 'the citation must quote the phrase that produced the slot');
  console.log(`PASS RE-12 a derived slot cites its source: "${hoursSlot.why.slice(0, 70)}..."`);
  passed += 1;

  // RE-13: AGREEMENT IS COUNTED, and one source repeating itself is not two
  // sources agreeing.
  assert.ok(hoursSlot.support >= 2, 'hours appears in two different sources');
  const dupe = deriveSlotsFromEvidence([
    { url: 'https://one.example', extract: 'Must have hours. Should have hours. Needs hours.' },
  ]);
  assert.equal(dupe.slots.find((s) => s.id === 'hours')!.support, 1,
    'one source saying a thing three times is still one source');
  console.log('PASS RE-13 support counts distinct SOURCES — one page repeating itself counts once');
  passed += 1;

  // RE-14: requirement language matching no known slot is REPORTED, not dropped.
  // It is the signal the table is behind, and discarding it is how it stays behind.
  const novel = deriveSlotsFromEvidence([
    { url: 'https://x.example', extract: 'You must include a cookie consent banner for EU visitors.' },
  ]);
  assert.ok(novel.unrecognised.length >= 1, 'an unmapped requirement must surface');
  // "Found nothing" and "found requirements I could not map" are different facts.
  // Reporting the second as the first is what hides the table falling behind.
  assert.match(novel.reason, /none matched a known slot/);
  assert.ok(!/No requirement language was found/.test(novel.reason),
    'requirement language WAS found — saying otherwise hides that the table needs extending');
  console.log(`PASS RE-14 an unrecognised requirement is surfaced, not silently dropped: "${novel.unrecognised[0]!.slice(0, 46)}..."`);
  passed += 1;

  // RE-15: research CONFIRMS preset slots rather than replacing them — and never
  // weakens one. A thin search result must not delete a real requirement.
  const merged = buildResearchedChecklist(websiteChecklist(), GUIDE);
  assert.equal(merged.grounded, true);
  const mergedHours = merged.slots.find((s) => s.id === 'hours')!;
  assert.equal(mergedHours.blocking, true, 'a blocking preset slot stays blocking');
  assert.match(mergedHours.why, /sources I read/, 'but its justification is upgraded to a citation');
  assert.ok(merged.slots.some((s) => s.id === 'business_name'),
    'a preset slot the research never mentioned must SURVIVE — absence from six snippets is not evidence a site needs no name');
  assert.ok(merged.slots.some((s) => s.id === 'social_proof'), 'and research adds slots the preset lacked');
  console.log(`PASS RE-15 merged to ${merged.slots.length} slots: preset kept, blocking preserved, research adds and cites`);
  passed += 1;

  // RE-16: FAILS SOFT. No research means the preset still runs — refusing to
  // interview because a lookup failed would punish the operator for a network
  // problem — but `grounded` never claims otherwise.
  const offline = buildResearchedChecklist(websiteChecklist(), []);
  assert.equal(offline.grounded, false, 'a preset-only checklist must not be presented as researched');
  assert.equal(offline.slots.length, websiteChecklist().slots.length);
  assert.match(offline.derivation, /No requirement language was found/);
  console.log('PASS RE-16 with no evidence the preset still runs, and honestly reports itself as ungrounded');
  passed += 1;

  // RE-17: the research query carries nothing of the operator's.
  const q = checklistResearchQuery('website', 'restaurant');
  assert.match(q, /restaurant website/);
  assert.ok(!/\d/.test(q), 'no figures');
  assert.ok(!/\b(my|our|we|us)\b/i.test(q), 'no possessives — this is a question about the world');
  console.log(`PASS RE-17 the checklist lookup is generic: "${q}"`);
  passed += 1;

  console.log(`requirement elicitation PASS (${passed}/18)`);
}
main().catch((e) => { console.error(e instanceof Error ? e.stack : e); process.exit(1); });
