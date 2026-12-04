#!/usr/bin/env tsx
// DOES SAYING IT OUT LOUD ACTUALLY RUN THE ENGINE?
//
// Before this lane existed the honest answer was no, for seven of nine routes.
// The router named an engine and nothing called it, so "fabricate an enclosure"
// produced the sentence "Fabrication route identified" and stopped. Worse, that
// sentence asked for confirmation the path could not hear: "go ahead" carries no
// route, classified as 'unknown', and was answered with "clarify whether this is
// a decision, CRM action, CodeGen artifact, Fabrication plan..." — one word after
// the operator agreed.
//
// These cases pin the three properties that were missing, because each one failed
// silently and looked like success from the outside:
//   1. a route reaches its ENGINE, not a sentence describing the route
//   2. a proposal survives to the confirmation that executes it
//   3. a missing fact produces a QUESTION, and the ANSWER to that question is
//      rejoined to the request rather than routed on its own
//
// The dispatch layer is exercised directly. The HTTP turn is verified live in the
// session that built it; what needs pinning here is the logic that decides.

import assert from 'node:assert/strict';
import { isExplicitActivationCommand, planRoute } from '../../server/src/runtime/route-dispatch.js';
import {
  rememberIntent, resolveIntentConfirmation, rememberSlotRequest, consumeSlotAnswer,
  __resetPendingIntents, __setPendingIntentClock, peekPendingIntent,
} from '../../server/src/runtime/pending-intent.js';
import { CS_KEYS, nonePrincipal, registerControlService, resetControlSurfaceForTests, runWithTurnPrincipal, type Principal } from '../../server/src/runtime/control-surface/contracts.js';
import { createPrincipalVerifier } from '../../server/src/runtime/control-surface/authority/principal-verifier.js';
import { classifyFabricationType, getFabricationTypeLabel } from '../../server/src/runtime/fabrication-workflow.js';

const ctx = (transcript: string) => ({ tenantId: 'primary', userId: 'operator', conversationId: 'test-conv', transcript });

async function main(): Promise<void> {
  let passed = 0;
  __resetPendingIntents();

  // VED-01: THE WORD THAT NAMED THE ENGINE BROKE IT. classifyFabricationType
  // matched keywords with String.includes, so "fabricate" contained "fabric" and
  // every spoken fabrication request scored for TEXTILE. Measured live: an
  // enclosure was classified Textile / Garment Manufacturing and the operator was
  // asked for a pattern file.
  assert.notEqual(
    getFabricationTypeLabel(classifyFabricationType('fabricate an enclosure for the sensor')),
    'Textile / Garment Manufacturing',
    'the substring match on "fabric" inside "fabricate" is back',
  );
  // The real textile vocabulary must still classify as textile.
  assert.equal(getFabricationTypeLabel(classifyFabricationType('sew a jacket')), 'Textile / Garment Manufacturing');
  console.log('PASS VED-01 "fabricate" no longer matches the textile keyword "fabric"');
  passed += 1;

  // VED-02: fabrication reaches the real classifiers and proposes something
  // specific enough to confirm — not "route identified".
  const fab = await planRoute('fabrication', ctx('fabricate an enclosure for the sensor'));
  assert.equal(fab.kind, 'READY', `fabrication did not become actionable: ${fab.kind}`);
  if (fab.kind === 'READY') {
    assert.ok(!/route identified/i.test(fab.spoken), 'fabrication still speaks the routing notice');
    const done = await fab.execute();
    // GOVERNED-TRUTH (SOLOMON_HERMES_PERMISSION_ARCHITECTURE.md §4.2 fake-success): fabrication has
    // no actuator lane wired, so opening the plan is real but NOTHING is produced. It must report
    // executed:false (PLAN_ONLY/DEFERRED), never the old fake executed:true.
    assert.equal(done.executed, false, 'fabrication must be PLAN_ONLY (executed:false), not fake-executed');
    assert.match(done.spoken, /PLAN_ONLY/, 'fabrication result must declare it produced nothing');
  }
  console.log('PASS VED-02 fabrication plans from the real engine and defers as PLAN_ONLY (no fake execution)');
  passed += 1;

  // VED-03: a CRM write with no name, and then no number, ASKS. captureCrmCustomer
  // FAIL_CLOSEDs under seven digits, so inventing one would write a record nobody
  // can call — the case where asking beats guessing most clearly.
  const noName = await planRoute('crm', ctx('add a lead'));
  assert.equal(noName.kind, 'NEEDS');
  const noPhone = await planRoute('crm', ctx("add a lead for Vito's"));
  assert.equal(noPhone.kind, 'NEEDS');
  if (noPhone.kind === 'NEEDS') assert.equal(noPhone.slotId, 'crm.phone');
  console.log('PASS VED-03 a CRM write missing a name or a number asks for it');
  passed += 1;

  // VED-04: THE CONFIRMATION SURVIVES. This is the loop that did not exist — the
  // proposal is stored against the conversation and returned to the word that
  // agrees to it, because "go ahead" describes nothing on its own.
  __resetPendingIntents();
  rememberIntent('conv-a', { route: 'fabrication', transcript: 'fabricate an enclosure', proposalSpoken: 'plan' });
  const yes = resolveIntentConfirmation('conv-a', 'go ahead');
  assert.equal(yes.kind, 'EXECUTE');
  if (yes.kind === 'EXECUTE') assert.equal(yes.intent.transcript, 'fabricate an enclosure');
  // Consumed: a confirmation answers exactly one question and cannot be replayed.
  assert.equal(resolveIntentConfirmation('conv-a', 'go ahead').kind, 'NONE');
  console.log('PASS VED-04 a proposal survives to the confirmation and is consumed once');
  passed += 1;

  // VED-05: "no" cancels, and a long sentence that merely opens with "yes" is a
  // new request rather than agreement to the old plan.
  __resetPendingIntents();
  rememberIntent('conv-b', { route: 'crm', transcript: 'add a lead', proposalSpoken: 'p' });
  assert.equal(resolveIntentConfirmation('conv-b', 'no, cancel that').kind, 'CANCELLED');
  rememberIntent('conv-c', { route: 'crm', transcript: 'add a lead', proposalSpoken: 'p' });
  assert.equal(
    resolveIntentConfirmation('conv-c', 'yes and while you are at it rebuild the whole menu').kind,
    'NONE',
    'a long sentence starting with yes must not execute the pending plan',
  );
  console.log('PASS VED-05 cancellation works and a trailing new request is not a confirmation');
  passed += 1;

  // VED-06: THE ANSWER TO SOLOMON'S QUESTION IS NOT A NEW REQUEST. A bare phone
  // number routed on its own is 'unknown'; rejoined to what was asked it completes
  // the record. Without this, asking was the same dead end confirming had been.
  __resetPendingIntents();
  rememberSlotRequest('conv-d', { route: 'crm', transcript: "add a lead for Vito's", slotId: 'crm.phone' });
  const joined = consumeSlotAnswer('conv-d', '555 0134 is the number');
  assert.ok(joined, 'the reply to a question was not rejoined to the request');
  assert.equal(joined?.route, 'crm');
  assert.match(joined?.transcript ?? '', /Vito/);
  assert.match(joined?.transcript ?? '', /555 0134/);
  // Asked once, answered once — a later unrelated sentence is not glued on.
  assert.equal(consumeSlotAnswer('conv-d', 'what is the weather'), null);
  console.log('PASS VED-06 the reply to a question is rejoined to the request it answers');
  passed += 1;

  // VED-07: a joined CRM request becomes executable — the whole point of asking.
  const complete = await planRoute('crm', ctx("add a lead for Vito's 555 0134"));
  assert.equal(complete.kind, 'READY', 'a complete CRM request still did not become actionable');
  console.log('PASS VED-07 once the missing fact arrives the request becomes executable');
  passed += 1;

  // VED-08: a proposal does not outlive its conversation by a day. Ten-minute TTL,
  // matching the showcase lane it generalises.
  __resetPendingIntents();
  let now = 1_000_000;
  __setPendingIntentClock(() => now);
  rememberIntent('conv-e', { route: 'crm', transcript: 'add a lead', proposalSpoken: 'p' });
  now += 11 * 60 * 1000;
  assert.equal(resolveIntentConfirmation('conv-e', 'yes').kind, 'NONE', 'a stale proposal still executed');
  __resetPendingIntents();
  console.log('PASS VED-08 a proposal expires rather than executing on a later "yes"');
  passed += 1;

  // VED-09: routes with no dispatch say so by returning NONE, rather than
  // reporting work that did not happen.
  const none = await planRoute('project', ctx('create a project'));
  assert.equal(none.kind, 'NONE');
  console.log('PASS VED-09 an undispatched route returns NONE instead of implying execution');
  passed += 1;

  // VED-10: a fully specified imperative is the activation edge; a question or
  // descriptive thought is not. Route safety/slot gates still decide readiness.
  // Operator decision 2026-09-27 (route-dispatch.ts isExplicitActivationCommand): builds START on the
  // local engine, so a POLITE request that names a thing to produce ("could you fabricate an enclosure…",
  // "can you build me a site") is the same command. A capability question with no object ("can you make
  // videos?"), a "could WE…" musing and a topic stay non-activating.
  assert.equal(isExplicitActivationCommand('make a commercial of everything you can currently do'), true);
  assert.equal(isExplicitActivationCommand('Solomon, please fabricate an enclosure for the sensor'), true);
  assert.equal(isExplicitActivationCommand('could you fabricate an enclosure for the sensor'), true);
  assert.equal(isExplicitActivationCommand('can you build me a site'), true);
  assert.equal(isExplicitActivationCommand('can you make videos?'), false);
  assert.equal(isExplicitActivationCommand('could we build something like that someday'), false);
  assert.equal(isExplicitActivationCommand('tell me about fabricating an enclosure'), false);
  console.log('PASS VED-10 explicit (and polite, object-naming) commands activate; capability questions and topics do not');
  passed += 1;

  // VED-11: THE ONE GRAMMAR (contract cs-v2 §B4). 'ok', 'okay', 'sure', 'go' and 'sounds good' are
  // ambient speech, not agreement — they must not execute a pending plan, and must not consume it either.
  for (const ambient of ['ok', 'okay', 'sure', 'go', 'sounds good', 'Okay.']) {
    __resetPendingIntents();
    rememberIntent('conv-f', { route: 'crm', transcript: 'add a lead', proposalSpoken: 'p' });
    const r = resolveIntentConfirmation('conv-f', ambient);
    assert.equal(r.kind, 'NONE', `"${ambient}" executed a pending plan`);
    assert.ok(peekPendingIntent('conv-f'), `"${ambient}" consumed the pending plan`);
  }
  assert.equal(resolveIntentConfirmation('conv-f', 'yes, go ahead').kind, 'EXECUTE', 'a real yes after ambient speech still executes');
  console.log('PASS VED-11 ok/okay/sure/go/sounds good neither execute nor consume a pending plan');
  passed += 1;

  // VED-12: a negation anywhere in a short reply cancels — "yes but don't send it" is a NO.
  __resetPendingIntents();
  rememberIntent('conv-g', { route: 'crm', transcript: 'add a lead', proposalSpoken: 'p' });
  assert.equal(resolveIntentConfirmation('conv-g', "yes but don't send it").kind, 'CANCELLED', 'a negated yes executed');
  rememberIntent('conv-g', { route: 'crm', transcript: 'add a lead', proposalSpoken: 'p' });
  assert.equal(resolveIntentConfirmation('conv-g', "no, don't go ahead").kind, 'CANCELLED');
  console.log('PASS VED-12 a negation anywhere in a short reply cancels instead of executing');
  passed += 1;

  // The owner's decision is spent through the registered verifier's replay store (fail closed without one).
  resetControlSurfaceForTests();
  registerControlService(CS_KEYS.principal, createPrincipalVerifier({ env: {} }));
  // VED-13: THE PRINCIPAL GATE. In an enforced turn, a yes from a voice that is not the verified owner
  // returns NONE WITHOUT consuming the plan (the interceptor speaks the NEEDS_OWNER line); the owner's
  // yes then executes it. Anyone may still cancel.
  __resetPendingIntents();
  const stranger: Principal = { ...nonePrincipal('primary', 'operator', 'owner_mismatch', true), kind: 'unverified_voice' };
  const owner: Principal = { ...nonePrincipal('primary', 'operator', 'owner_match', true), kind: 'owner_voice', decisionId: 'dec_ved13' };
  rememberIntent('conv-h', { route: 'crm', transcript: 'add a lead', proposalSpoken: 'p' });
  const strangerYes = runWithTurnPrincipal(stranger, () => resolveIntentConfirmation('conv-h', 'yes'));
  assert.equal(strangerYes.kind, 'NONE', 'an unverified voice executed a pending plan');
  assert.ok(peekPendingIntent('conv-h'), 'an unverified yes consumed the pending plan');
  const unenforced = runWithTurnPrincipal({ ...stranger, enforced: false }, () => resolveIntentConfirmation('conv-h', 'yes'));
  assert.equal(unenforced.kind, 'EXECUTE', 'a headless (unenforced) server keeps legacy semantics');
  rememberIntent('conv-h', { route: 'crm', transcript: 'add a lead', proposalSpoken: 'p' });
  const ownerYes = runWithTurnPrincipal(owner, () => resolveIntentConfirmation('conv-h', 'go ahead'));
  assert.equal(ownerYes.kind, 'EXECUTE', 'the verified owner could not confirm');
  rememberIntent('conv-h', { route: 'crm', transcript: 'add a lead', proposalSpoken: 'p' });
  assert.equal(runWithTurnPrincipal(stranger, () => resolveIntentConfirmation('conv-h', 'cancel')).kind, 'CANCELLED', 'anyone may cancel');
  __resetPendingIntents();
  console.log('PASS VED-13 an unverified yes is NONE without consuming; the owner confirms; anyone cancels');
  passed += 1;

  // VED-14: ONE ATTESTED DECISION COMMITS ONCE on the legacy lane too. A second request carrying the same
  // owner token (a principal with the same decisionId) must not execute another pending plan, and must not
  // consume it; a fresh owner decision then can. Without a registered verifier, owner voice fails closed.
  __resetPendingIntents();
  const spent: Principal = { ...nonePrincipal('primary', 'operator', 'owner_match', true), kind: 'owner_voice', decisionId: 'dec_ved14' };
  rememberIntent('conv-i', { route: 'crm', transcript: 'add a lead', proposalSpoken: 'p' });
  assert.equal(runWithTurnPrincipal(spent, () => resolveIntentConfirmation('conv-i', 'yes')).kind, 'EXECUTE', 'the first owner yes did not execute');
  rememberIntent('conv-i', { route: 'crm', transcript: 'add another lead', proposalSpoken: 'p' });
  const replayed = runWithTurnPrincipal({ ...spent }, () => resolveIntentConfirmation('conv-i', 'yes'));
  assert.equal(replayed.kind, 'NONE', 'a replayed owner decision executed a second pending plan');
  assert.ok(peekPendingIntent('conv-i'), 'a replayed owner decision consumed the pending plan');
  assert.equal(runWithTurnPrincipal({ ...spent, decisionId: 'dec_ved14b' }, () => resolveIntentConfirmation('conv-i', 'yes')).kind, 'EXECUTE', 'a fresh owner decision could not confirm');
  resetControlSurfaceForTests();
  rememberIntent('conv-i', { route: 'crm', transcript: 'add a third lead', proposalSpoken: 'p' });
  assert.equal(runWithTurnPrincipal({ ...spent, decisionId: 'dec_ved14c' }, () => resolveIntentConfirmation('conv-i', 'yes')).kind, 'NONE', 'owner voice committed with no verifier registered');
  __resetPendingIntents();
  console.log('PASS VED-14 an owner decision commits once on the legacy lane; a replay neither executes nor consumes');
  passed += 1;

  console.log(`\nvoice-engine-dispatch ${passed}/14`);
  if (passed !== 14) { console.error('INCOMPLETE'); process.exit(1); }
}

main().catch((e) => { console.error(e); process.exit(1); });
