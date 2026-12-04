// Proof of the governed external-brain delegation spine — Solomon as AUTHORITY over Claude/OpenAI.
// The pipeline is proven end to end with an INJECTED fake brain; the real runner is the only wire
// left unplugged (RUNNER_NOT_WIRED is a first-class, tested state). Hermetic: no network, no keys.

import { createResultsHarness } from '../meta-governance/setup.js';
import {
  composeTaskPacket, delegateToExternalBrain, failClosedVerifier,
  type BrainRunner, type AcceptanceVerifier,
} from '../../server/src/runtime/external-brain-delegation.js';

const h = createResultsHarness('EXTERNAL-BRAIN DELEGATION (governed)');
h.start();

const draftBrain: BrainRunner = async ({ packet, brain }) => ({ brain, output: `DRAFT for: ${packet.goal}` });
let calls = 0;
const spyBrain: BrainRunner = async ({ packet, brain }) => { calls += 1; return { brain, output: `ran: ${packet.goal}` }; };
const passVerifier: AcceptanceVerifier = (packet) => packet.acceptanceCriteria.map((criterion) => ({ criterion, met: true }));

async function main(): Promise<void> {
  // ED-01 compose redacts hard PII from the context; the egress firewall sees clean text.
  const composed = composeTaskPacket({
    goal: 'draft a reply to the customer',
    acceptanceCriteria: ['is under 40 words', 'is polite'],
    context: 'reply to maria@lacarreta.com, phone 602-555-1212, about her order',
  });
  h.check('ED-01 compose redacts email + phone from context', composed.redactions >= 1 && composed.packet.context.includes('«redacted-email»') && composed.packet.context.includes('«redacted-phone»'), composed.packet.context);

  // ED-02 no runner wired → RUNNER_NOT_WIRED, nothing fabricated, advisory, not approved.
  const notWired = await delegateToExternalBrain(composed);
  h.check('ED-02 no runner → RUNNER_NOT_WIRED, output null, advisory, unapproved', notWired.status === 'RUNNER_NOT_WIRED' && notWired.output === null && notWired.advisory === true && notWired.approved === false, notWired.status);

  // ED-03 a brain ran + a passing verification pass → ADVISORY_ACCEPTED, approved, still advisory (never certified).
  const accepted = await delegateToExternalBrain(composed, { runner: draftBrain, verifier: passVerifier });
  h.check('ED-03 brain + passing verify → ADVISORY_ACCEPTED, approved, advisory', accepted.status === 'ADVISORY_ACCEPTED' && accepted.approved === true && accepted.advisory === true && typeof accepted.output === 'string', accepted.status);

  // ED-04 a brain ran but the DEFAULT (fail-closed) verifier is used → ADVISORY_REJECTED, not approved.
  const unverified = await delegateToExternalBrain(composed, { runner: draftBrain });
  h.check('ED-04 brain + default fail-closed verify → ADVISORY_REJECTED, unapproved', unverified.status === 'ADVISORY_REJECTED' && unverified.approved === false && unverified.output !== null, unverified.status);
  h.check('ED-04b failClosedVerifier marks every criterion unmet', failClosedVerifier(composed.packet).every((c) => c.met === false), '');

  // ED-05 egress backstop: a packet composed WITHOUT redaction that carries a Luhn card is REFUSED,
  //       and the runner is NEVER called — customer data cannot leave even if a caller forgot to redact.
  calls = 0;
  const leaky = composeTaskPacket({
    goal: 'summarize this order',
    acceptanceCriteria: ['one sentence'],
    context: 'charge card 4111 1111 1111 1111 for the order',
    redact: false,
  });
  const refused = await delegateToExternalBrain(leaky, { runner: spyBrain, verifier: passVerifier });
  h.check('ED-05 un-redacted customer data → EGRESS_REFUSED', refused.status === 'EGRESS_REFUSED' && refused.approved === false, refused.status);
  h.check('ED-05b the brain runner was NEVER called on a refused packet', calls === 0, `calls=${calls}`);

  // ED-06 a runner that throws → BRAIN_ERROR (honest), not a fabricated result.
  const boom: BrainRunner = async () => { throw new Error('rate limited'); };
  const errored = await delegateToExternalBrain(composed, { runner: boom, verifier: passVerifier });
  h.check('ED-06 runner throw → BRAIN_ERROR, unapproved, output null', errored.status === 'BRAIN_ERROR' && errored.approved === false && errored.output === null, errored.reason);

  // ED-07 the distillation sink sees every result (the learning-ledger hook).
  let sunk = 0;
  await delegateToExternalBrain(composed, { runner: draftBrain, verifier: passVerifier, onResult: () => { sunk += 1; } });
  h.check('ED-07 onResult distillation sink is offered the result', sunk === 1, `sunk=${sunk}`);

  // ED-08 compose fails closed on a malformed packet (no goal / no criteria).
  let threw = false;
  try { composeTaskPacket({ goal: '', acceptanceCriteria: [] }); } catch { threw = true; }
  h.check('ED-08 compose rejects a packet with no goal / no criteria', threw, '');

  h.finish();
}

void main();
