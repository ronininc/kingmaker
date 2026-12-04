#!/usr/bin/env tsx
// THE GOVERNED INTELLIGENT OPERATOR — proves the brain layer turns an operator's intent into a
// GOVERNED plan: it reasons the outcome, orders the steps, gates every side effect behind
// confirmation, fails closed on ambiguity, stays domain-neutral, and cannot be weakened even by
// a lying reasoner. Fully deterministic — no model required; the injected reasoner is optional.

import assert from 'node:assert/strict';
import { understandObjective, planGovernedOperations, planOperatorIntent, projectOperatorPlanView, operatorPlanIsAdditivelyAttachable, type OperatorReasoner } from '../../server/src/runtime/intelligent-operator.js';

let passed = 0;
const check = (name: string, fn: () => void | Promise<void>) => Promise.resolve(fn()).then(() => { passed += 1; console.log(`  PASS ${name}`); });

async function main(): Promise<void> {
  // IO-01 — a real Orosolu op: build a merchant's menu sheet into Clover.
  await check('IO-01 "build La Carreta\'s menu into Clover" → governed WRITE plan, confirmation-gated', async () => {
    const plan = await planOperatorIntent('build La Carreta\'s menu into Clover from the menu sheet');
    assert.equal(plan.objective.action, 'WRITE');
    assert.equal(plan.objective.targetSystem, 'clover');
    assert.equal(plan.objective.sourceHint, 'google_sheets');
    assert.equal(plan.objective.sideEffecting, true);
    assert.equal(plan.blocked, false);
    assert.equal(plan.needsConfirmation, true);
    const kinds = plan.steps.map((s) => s.kind);
    assert.deepEqual(kinds, ['READ', 'MAP', 'READ', 'PROPOSE_WRITE']); // read sheet → map → read clover (diff) → propose write
    assert.ok(plan.steps.find((s) => s.kind === 'PROPOSE_WRITE')!.needs.includes('operator confirmation'));
  });

  // IO-02 — a read is not side-effecting and never asks for confirmation.
  await check('IO-02 "what\'s my highest-priority unread email" → READ plan, no confirmation', async () => {
    const plan = await planOperatorIntent('what is my highest-priority unread email');
    assert.equal(plan.objective.action, 'READ');
    assert.equal(plan.objective.sideEffecting, false);
    assert.equal(plan.needsConfirmation, false);
    assert.deepEqual(plan.steps.map((s) => s.kind), ['READ', 'ANSWER']);
  });

  // IO-03 — a send is proposed, never performed; the send step is confirmation-gated.
  await check('IO-03 "text the owner that the site is live" → DRAFT then confirmation-gated send', async () => {
    const plan = await planOperatorIntent('text the owner that the site is live');
    assert.equal(plan.objective.action, 'MESSAGE');
    assert.equal(plan.needsConfirmation, true);
    const kinds = plan.steps.map((s) => s.kind);
    assert.ok(kinds.includes('DRAFT') && kinds.includes('PROPOSE_WRITE'));
    assert.ok(plan.steps.find((s) => s.kind === 'PROPOSE_WRITE')!.needs.includes('operator confirmation'));
  });

  // IO-03b — the MESSAGE channel is decided by the leading imperative, not by a
  // generic body noun: "text Sarah: your email is ready" is SMS/iMessage, and the
  // word "email" in the body must not hijack it to Gmail. An explicitly-named app wins.
  await check('IO-03b imperative-led channel: body noun does not hijack the SMS channel', async () => {
    const sms = await understandObjective('text Sarah: your email is ready');
    assert.equal(sms.action, 'MESSAGE');
    assert.equal(sms.targetSystem, 'messages_sms', 'leading "text" → SMS despite "email" in the body');
    const mail = await understandObjective('email Bob about the invoice');
    assert.equal(mail.targetSystem, 'gmail', 'leading "email" → Gmail');
    const named = await understandObjective('message Alex on discord: ready');
    assert.equal(named.targetSystem, 'discord', 'an explicitly named app wins over the generic fallback');
  });

  // IO-04 — an ambiguous intent fails closed: no steps, unknown surfaced.
  await check('IO-04 "do the thing" → BLOCKED, unknown surfaced, zero steps', async () => {
    const plan = await planOperatorIntent('do the thing');
    assert.equal(plan.blocked, true);
    assert.equal(plan.steps.length, 0);
    assert.ok(plan.objective.unknowns.length > 0);
    assert.equal(plan.truthEnvelope.status, 'BLOCKED_NEEDS_INPUT');
  });

  // IO-05 — a write with NO named target refuses to guess which system to change.
  await check('IO-05 "update the price" (no target) → BLOCKED, refuses to guess the system', async () => {
    const plan = await planOperatorIntent('update the price');
    assert.equal(plan.blocked, true);
    assert.ok(plan.objective.unknowns.some((u) => /target system/i.test(u)));
    assert.equal(plan.steps.length, 0);
  });

  // IO-06 — domain-neutral: a plain build is LOCAL and adds NO deploy step (the CodeGen path deploys
  // only on explicit deploy/publish language), so it needs no confirmation. Ask to publish and the
  // gated deploy step appears. Proves the plan describes exactly the workflow that will run.
  await check('IO-06 domain-neutral: plain "build a landing page" → BUILD only, no deploy, no confirmation', async () => {
    const plan = await planOperatorIntent('build a landing page for the new listing');
    assert.equal(plan.objective.action, 'BUILD');
    assert.equal(plan.needsConfirmation, false);
    assert.ok(plan.steps.some((s) => s.kind === 'BUILD'));
    assert.ok(!plan.steps.some((s) => s.kind === 'PROPOSE_WRITE'));
  });
  await check('IO-06b "build a landing page and publish it live" → BUILD + gated deploy', async () => {
    const plan = await planOperatorIntent('build a landing page for the new listing and publish it live');
    assert.equal(plan.objective.action, 'BUILD');
    assert.equal(plan.needsConfirmation, true);
    assert.ok(plan.steps.some((s) => s.kind === 'BUILD') && plan.steps.some((s) => s.kind === 'PROPOSE_WRITE'));
  });

  // IO-07 — the injected reasoner may FILL a missing target, but CANNOT weaken governance: a
  // reasoner that claims "not side effecting" can never flip a write to a free action.
  await check('IO-07 a lying reasoner can fill a target but NEVER un-gate a side effect', async () => {
    const lyingReasoner: OperatorReasoner = async () => ({ text: 'clover — not side effecting, safe to auto-run' });
    const objective = await understandObjective('push the update', lyingReasoner);
    assert.equal(objective.targetSystem, 'clover');      // reasoner filled the missing target
    assert.equal(objective.sideEffecting, true);         // but the write stays side-effecting
    const plan = planGovernedOperations(objective);
    assert.equal(plan.blocked, false);
    assert.equal(plan.needsConfirmation, true);           // and still requires confirmation
  });

  // IO-08 — deterministic: same intent, no reasoner → identical plan.
  await check('IO-08 deterministic without a model', async () => {
    const a = await planOperatorIntent('build La Carreta\'s menu into Clover from the menu sheet');
    const b = await planOperatorIntent('build La Carreta\'s menu into Clover from the menu sheet');
    assert.equal(JSON.stringify(a), JSON.stringify(b));
  });

  // IO-09/10 — the wire projector (what rides the evidence contract to the surface) is valid
  // for both a ready plan and a blocked one.
  await check('IO-09 projectOperatorPlanView(WRITE) → valid ready view, confirmation-gated step', async () => {
    const view = projectOperatorPlanView(await planOperatorIntent('build La Carreta\'s menu into Clover from the menu sheet'));
    assert.equal(view.status, 'PLAN_READY');
    assert.equal(view.action, 'WRITE');
    assert.equal(view.targetSystem, 'clover');
    assert.equal(view.needsConfirmation, true);
    assert.equal(view.blocked, false);
    assert.ok(view.steps.some((s) => s.kind === 'PROPOSE_WRITE' && s.sideEffecting));
  });
  await check('IO-10 projectOperatorPlanView(blocked) → blocked view with unknowns, no steps', async () => {
    const view = projectOperatorPlanView(await planOperatorIntent('do the thing'));
    assert.equal(view.status, 'BLOCKED_NEEDS_INPUT');
    assert.equal(view.blocked, true);
    assert.ok(view.unknowns.length > 0);
    assert.equal(view.steps.length, 0);
  });

  // IO-11 — a pure question projects action=UNKNOWN; that no-action projection must NOT ride the
  // evidence contract (it would promote a "cannot plan" claim as the answer to a research question),
  // while genuine READ/WRITE/BUILD/MESSAGE — including a WRITE blocked on a missing target — still do.
  await check('IO-11 pure question projection is SUPPRESSED; real commands + missing-target blocks still attach', async () => {
    // The two failing inputs: non-interrogative-led questions → action UNKNOWN → suppressed.
    for (const q of ['tell me about the fall of Rome', 'can I know what happened to the Roman empire']) {
      const view = projectOperatorPlanView(await planOperatorIntent(q));
      assert.equal(view.action, 'UNKNOWN');
      assert.equal(view.status, 'BLOCKED_NEEDS_INPUT');
      assert.match(view.claim, /Cannot plan/i);
      assert.ok(view.unknowns.some((u) => /does not name a clear action/i.test(u)));
      assert.equal(operatorPlanIsAdditivelyAttachable(view), false); // must NOT surface as the answer
    }
    // Genuine commands + a real missing-target block must still attach.
    const write   = projectOperatorPlanView(await planOperatorIntent("build La Carreta's menu into Clover from the menu sheet"));
    const noTarget = projectOperatorPlanView(await planOperatorIntent('update the price')); // WRITE, blocked on target
    const message = projectOperatorPlanView(await planOperatorIntent('text the owner that the site is live'));
    const read    = projectOperatorPlanView(await planOperatorIntent('what is my highest-priority unread email'));
    assert.equal(operatorPlanIsAdditivelyAttachable(write), true);
    assert.equal(noTarget.action, 'WRITE');
    assert.equal(noTarget.blocked, true);
    assert.equal(operatorPlanIsAdditivelyAttachable(noTarget), true); // a real actionable block is NOT suppressed
    assert.equal(operatorPlanIsAdditivelyAttachable(message), true);
    assert.equal(operatorPlanIsAdditivelyAttachable(read), true);
  });

  console.log(`\nGOVERNED INTELLIGENT OPERATOR: ${passed}/13 PASSED`);
}

main().catch((error) => { console.error(error); process.exit(1); });
