// W4 invocation router: the conversation surface's single entry point.
// classify (src/intent.js) -> route. Every outcome is a door, never a
// dead end:
//
//   question       -> answered from records (topic rides along)
//   approval       -> the intent-approval path (src/approval.js)
//   unclear        -> conversation continues; nothing is filed
//   order+reserved -> parked-reserved: the reserved-set screen fires at
//                     the surface; never mapped, never hunted
//   order+method   -> selected: plan hand-off to W1 (unchanged mapper
//                     behaviour)
//   order+ambiguous-> clarification naming the candidates (unchanged)
//   order+NO method-> HUNT. Bounty-hunting doctrine (Robbie, 2026-10-30):
//                     every daemon bounty-hunts the solution to its job.
//                     An order no method can take is NOT bounced back to
//                     the owner ("which tool should I use?" is a banned
//                     question) and never silently dropped: the job is
//                     ACCEPTED, its text preserved verbatim as the bounty,
//                     and a research request escalates in the escalation
//                     loop's shape — Kingmaker researches in the
//                     background; the W2 safe-box intake is the authoring
//                     seam when research lands or writes a method. The
//                     daemon-side hunt machinery (the search itself) is
//                     W1-track work; this layer owns the door.
'use strict';
const { classifyIntent } = require('./intent');
const { map } = require('./mapper');

function invoke(text, opts = {}) {
  const classification = classifyIntent(text);
  const base = { utterance: classification.utterance, classification };

  if (classification.kind === 'question') {
    return { ...base, outcome: 'question',
      route: `answer in place from ${classification.topic} — never filed as an order` };
  }
  if (classification.kind === 'approval') {
    return { ...base, outcome: 'approval',
      route: 'intent-approval path: mint the release record for the parked job this answers (src/approval.js)' };
  }
  if (classification.kind === 'unclear') {
    return { ...base, outcome: 'unclear',
      route: 'conversation continues — a statement, discussion, or hedge files nothing' };
  }
  // kind === 'order'. The reserved-set screen precedes every other door:
  // a reserved act is parked for the owner, and a hunt must never launder
  // it into a research job.
  if (classification.reserved) {
    return { ...base, outcome: 'parked-reserved',
      route: `reserved-set screen (${classification.reserved.category}) — parked for the owner at the surface; not executed, not mapped, not hunted` };
  }
  const m = map(text, opts);
  if (m.kind === 'selected') {
    return { ...base, outcome: 'method', map: m,
      route: 'method selected — method_plan is the hand-off to the W1 box/runner' };
  }
  if (m.kind === 'clarification') {
    return { ...base, outcome: 'clarification', map: m,
      route: 'one conversational ask naming the candidates — clarification over misexecution' };
  }
  // m.kind === 'no-method' -> HUNT.
  return { ...base, outcome: 'hunt', map: m,
    bounty: {
      text: classification.utterance,
      issuedAs: 'order',
      huntFor: 'a method — found in the wider catalog, researched, or authored — that can do this job',
      state: 'accepted',
    },
    escalation: {
      shape: 'escalation-loop research request',
      research: 'Kingmaker researches the solution in the background; the owner is not asked which tool to use and is not bounced a question',
      authoringSeam: m.seam,
      claim: 'when a method is found or authored, the job proceeds under it and the outcome reports back through the loop',
    },
    route: 'job accepted as a bounty — hunt escalated, daemon-side hunt machinery is the W1 track' };
}

module.exports = { invoke };
