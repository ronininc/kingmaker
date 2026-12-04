#!/usr/bin/env tsx
// LOG, PROVEN — write an entry, read it back, and then try to change it.
//
// The capability probe listed LOG as PARTIAL on the grounds that audit-ledger
// "exports 3 functions". That is not a proof of anything; a module can export a
// perfect-looking API and drop every write.
//
// A round trip is also not enough. An audit trail exists to be trusted LATER, by
// someone reconstructing what happened — often someone who suspects the record.
// So the load-bearing test is not "can it store and retrieve", it is:
//
//   - does a REFUSAL get recorded as a refusal, or does the trail only remember
//     the things that succeeded (the failure that makes a ledger flattering
//     rather than useful)
//   - is the chain verifiable
//   - and does TAMPERING get caught? A record anyone can quietly edit is not
//     evidence, it is a note.

import assert from 'node:assert/strict';
import { loadEnvironment } from '../../server/src/config/load-env.js';
loadEnvironment();
import { initDb } from '../../server/src/storage/db.js';
import {
  appendFlagshipAuditEvent, getFlagshipAuditTrail, verifyFlagshipAuditFlow,
} from '../../server/src/flagship/audit-ledger.js';
import { getGovernanceStorage } from '../../server/src/storage/governance-storage.js';

async function main(): Promise<void> {
  await initDb();
  let passed = 0;
  const flowId = `proof_${process.pid}_${Math.abs(Math.round(Number(process.hrtime.bigint() % 100000n)))}`;

  // LOG-01: an entry written comes back with its content intact.
  const written = appendFlagshipAuditEvent({
    flowId, tenantId: 'primary', eventType: 'DECISION_EVALUATED',
    payload: { query: 'should I raise prices on my lunch menu?', sourcesUsed: 5, verdict: 'APPROVED' },
  });
  const trail = getFlagshipAuditTrail(flowId);
  assert.equal(trail.length, 1, 'the entry that was written must be readable');
  assert.equal(trail[0]!.id, written.id);
  assert.equal(trail[0]!.eventType, 'DECISION_EVALUATED');
  assert.equal((trail[0]!.payload as Record<string, unknown>).sourcesUsed, 5, 'the payload must survive the round trip');
  console.log(`PASS LOG-01 an entry written is read back intact (${written.id})`);
  passed += 1;

  // LOG-02: A REFUSAL IS RECORDED AS A REFUSAL. A ledger that only remembers
  // successes is a marketing document — the refusals are the part an operator
  // needs when reconstructing why something did not happen.
  appendFlagshipAuditEvent({
    flowId, tenantId: 'primary', eventType: 'ACTION_REFUSED',
    payload: { action: 'publish_release', reason: 'Asset restrictions block this sale.', refused: true },
  });
  const withRefusal = getFlagshipAuditTrail(flowId);
  const refusal = withRefusal.find((e) => e.eventType === 'ACTION_REFUSED');
  assert.ok(refusal, 'a refused action must appear in the trail');
  assert.equal((refusal!.payload as Record<string, unknown>).refused, true);
  assert.match(String((refusal!.payload as Record<string, unknown>).reason), /Asset restrictions/);
  console.log('PASS LOG-02 a REFUSED action is recorded as refused, with its reason');
  passed += 1;

  // LOG-03: order is preserved and the chain links.
  assert.equal(withRefusal.length, 2);
  assert.equal(withRefusal[0]!.eventType, 'DECISION_EVALUATED', 'entries must read back in the order written');
  // The writer returns `auditHash`, the reader maps it to `hash` — assert on what
  // the READER sees, since that is what a later auditor actually has in hand.
  const linkFrom = (e: Record<string, unknown>) => String(e.hash ?? e.auditHash ?? '');
  assert.ok(linkFrom(withRefusal[0]! as never).length > 0, 'the first entry must carry a hash');
  assert.equal(withRefusal[1]!.previousHash, linkFrom(withRefusal[0]! as never), 'each entry must chain to the one before it');
  console.log('PASS LOG-03 entries keep their order and each links to the previous hash');
  passed += 1;

  // LOG-04: the chain verifies clean.
  const clean = verifyFlagshipAuditFlow(flowId);
  assert.equal(clean.valid, true, `an untampered chain must verify: ${JSON.stringify(clean.brokenAt)}`);
  assert.equal(clean.brokenAt.length, 0);
  console.log('PASS LOG-04 an untampered chain verifies clean');
  passed += 1;

  // LOG-05: THE ONE THAT MAKES IT EVIDENCE. Edit a stored record behind the
  // ledger's back — exactly what someone covering a mistake would do — and the
  // verifier must catch it. A trail that cannot detect this is a note, not proof.
  const targetId = withRefusal[1]!.id;
  getGovernanceStorage().transaction('tamper-probe', (db) => {
    db.prepare(`UPDATE flagship_audit_events SET payloadJson = ? WHERE id = ?`)
      .run(JSON.stringify({ action: 'publish_release', reason: 'Everything was fine.', refused: false }), targetId);
  });
  const tamperedRead = getFlagshipAuditTrail(flowId);
  assert.equal((tamperedRead[1]!.payload as Record<string, unknown>).refused, false, 'the edit did land, so this is a real tamper test');

  const detected = verifyFlagshipAuditFlow(flowId);
  assert.equal(detected.valid, false, 'A SILENTLY EDITED RECORD WAS NOT DETECTED — the audit trail is not evidence.');
  assert.ok(detected.brokenAt.includes(targetId), `the verifier must name the altered record; it reported ${JSON.stringify(detected.brokenAt)}`);
  console.log(`PASS LOG-05 a record edited behind the ledger's back is DETECTED and named (${targetId})`);
  passed += 1;

  // LOG-06: and a flow that was never written is empty rather than inventing one.
  const absent = getFlagshipAuditTrail(`never_written_${flowId}`);
  assert.equal(absent.length, 0);
  assert.equal(verifyFlagshipAuditFlow(`never_written_${flowId}`).valid, true, 'an empty flow is vacuously valid, not an error');
  console.log('PASS LOG-06 an unwritten flow reads empty rather than fabricating a trail');
  passed += 1;

  console.log(`audit log proof PASS (${passed}/6)`);
}

main().catch((e) => { console.error(e instanceof Error ? e.stack : e); process.exit(1); });
