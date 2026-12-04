#!/usr/bin/env tsx
// A voiceprint is irrevocable PII. A password can be changed after a breach; a
// voice cannot. It has no egress lane on ANY channel — including a connector the
// operator has approved for business operations. Approving Clover for menu writes
// is not consent to send a customer's biometric to Clover.
//
// assertNoBiometricEgress had ZERO call sites in the entire server, despite its
// own doc instructing "call at every egress site (research AND connector)". The
// research lanes were covered only incidentally, because assertResearchEgressClean
// calls it first — 16 sites getting it for free. Connectors called neither.

import assert from 'node:assert/strict';
import { loadEnvironment } from '../../server/src/config/load-env.js';
loadEnvironment();
import { scanForBiometricData, assertNoBiometricEgress } from '../../server/src/runtime/egress-firewall.js';
import { executeConnectorTransport } from '../../server/src/runtime/connector-transports.js';

/** 192 floats — what sherpa speaker-ID actually emits. */
const voiceprint = Array.from({ length: 192 }, (_, i) => Number((Math.sin(i) * 0.9).toFixed(6)));

const proposal = (payload: Record<string, unknown>) => ({
  tenantId: 'primary', userId: 'robbie', actionKind: 'write', payload,
} as never);

async function main(): Promise<void> {
  let passed = 0;

  // BES-01: the detector recognises a real speaker embedding on several markers.
  const hits = scanForBiometricData({ body: { speaker_embedding: voiceprint } });
  assert.ok(hits.includes('BIOMETRIC_EMBEDDING_KEY'));
  assert.ok(hits.includes('RAW_EMBEDDING_VECTOR') || hits.includes('EMBEDDING_ARRAY_KEY'));
  // A bare vector with no naming still trips the raw-vector check — renaming the
  // field is the obvious evasion and must not work.
  assert.ok(scanForBiometricData({ features: voiceprint }).length > 0, 'renaming the field must not defeat the shield');
  console.log(`PASS BES-01 a 192-float speaker embedding is detected on ${hits.length} markers, even renamed`);
  passed += 1;

  // BES-02: THE HOLE THAT WAS OPEN. A connector write carrying a voiceprint must
  // now be refused at the funnel, before any credential is even resolved.
  await assert.rejects(
    () => executeConnectorTransport({
      adapterId: 'clover',
      proposal: proposal({ endpoint: 'items', body: { note: 'regular customer', voiceprint } }),
      credential: null,
    }),
    /FAIL_CLOSED: biometric data/,
    'a voiceprint must not reach a merchant connector',
  );
  console.log('PASS BES-02 a voiceprint through the Clover connector is refused at the funnel');
  passed += 1;

  // BES-03: EVERY adapter, not just the one that was checked. A per-adapter guard
  // is one the next adapter forgets — which is how this defect existed at all.
  for (const adapterId of ['gmail', 'sms_twilio', 'google_chat'] as const) {
    await assert.rejects(
      () => executeConnectorTransport({
        adapterId,
        proposal: proposal({ to: 'someone@example.com', body: { speaker_embedding: voiceprint } }),
        credential: null,
      }),
      /FAIL_CLOSED: biometric data/,
      `${adapterId} must refuse a biometric payload`,
    );
  }
  console.log('PASS BES-03 gmail, twilio and google_chat all refuse — the guard is at the funnel, not per adapter');
  passed += 1;

  // BES-04: IT BLOCKS BEFORE THE SECRET IS READ. A refused payload must not cause
  // a credential to be pulled out of governed storage.
  //
  // credential: null means resolveSecret would fail with CONFIG_REQUIRED — a
  // RESOLVED promise. Getting a REJECTION instead proves the biometric guard ran
  // first, ahead of credential resolution.
  await assert.rejects(
    () => executeConnectorTransport({
      adapterId: 'clover',
      proposal: proposal({ body: { voiceprint } }),
      credential: null,
    }),
    /biometric/i,
    'the guard must run before the credential path, or a blocked payload still touches a secret',
  );
  console.log('PASS BES-04 the block happens before any credential is resolved');
  passed += 1;

  // BES-05: a clean business payload still goes through. Failing closed must not
  // mean refusing the connector's actual job.
  const clean = await executeConnectorTransport({
    adapterId: 'clover',
    proposal: proposal({ endpoint: 'items', body: { name: 'Lunch Burger', price: 1300 } }),
    credential: null,
  });
  // No credential configured, so it refuses for THAT reason — not a biometric one.
  // CONFIG_REQUIRED — it refused for a missing credential, which is the honest
  // reason. What matters is that it did NOT refuse as a biometric.
  assert.equal((clean as { state: string }).state, 'CONFIG_REQUIRED');
  assert.ok(!JSON.stringify(clean).toLowerCase().includes('biometric'), 'a clean menu write must not be blocked as biometric');
  console.log('PASS BES-05 a clean menu write is not blocked — this fails closed, not shut');
  passed += 1;

  // BES-06: the shield refuses on every channel, with no exemption for one the
  // operator has approved. Approval for business ops is not consent for PII.
  for (const channel of ['crm', 'rest', 'webhook', 'backup', 'support'] as const) {
    assert.throws(() => assertNoBiometricEgress(channel, { voiceprint }), /must NEVER egress/,
      `channel ${channel} must have no biometric exemption`);
  }
  console.log('PASS BES-06 no channel is exempt — an approved connector is not consent to send a biometric');
  passed += 1;

  console.log(`biometric egress shield PASS (${passed}/6)`);
}
main().catch((e) => { console.error(e instanceof Error ? e.stack : e); process.exit(1); });
