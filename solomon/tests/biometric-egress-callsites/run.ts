#!/usr/bin/env tsx
// BIOMETRIC EGRESS — THE CALL SITES THE FUNNEL TEST DOES NOT REACH.
//
// tests/biometric-egress-shield proves executeConnectorTransport (the merchant transport
// funnel: gmail/clover/twilio/google_chat) refuses a voiceprint. Its BES-03 claims "EVERY
// adapter" — but only for adapters that pass THROUGH that funnel. Three egress families do
// NOT: the generic REST provider adapter, the generic webhook provider adapter, and the
// Google Drive write transport each issue their OWN fetch and never touch the transport
// funnel. Before this fix each had a network-channel gate (assertOutboundChannelAllowed /
// assertInternetAllowed) but NO biometric check — so a speaker embedding in the outbound
// body would have left on the wire.
//
// This suite drives a real 192-float voiceprint (what sherpa speaker-ID emits) THROUGH each
// adapter's execute path and proves it is refused BEFORE the fetch, and — the other half of
// fail-closed — that a clean business payload is NOT blocked (it fails later, at the wire,
// for an ordinary reason, never as "biometric"). Nothing here persists a biometric.
//
// GATE-SENSITIVE: delete any one guard and its case flips — the payload reaches fetch and the
// rejection reason is a network/HTTP error, not /FAIL_CLOSED: biometric/, so the assert fails.

import assert from 'node:assert/strict';
import { loadEnvironment } from '../../server/src/config/load-env.js';
loadEnvironment();
process.env.SOLOMON_INTERNET_ACCESS = '1'; // Drive case: online enabled so the guard, not the online gate, is what fires.

import { connectorModule as restModule } from '../../server/src/providers/adapters/generic-rest.js';
import { connectorModule as webhookModule } from '../../server/src/providers/adapters/generic-webhook.js';
import { uploadFile } from '../../server/src/runtime/google-drive-write.js';
import { initDb } from '../../server/src/storage/db.js';
import { executeConnectorOperation, installReferenceConnectors } from '../../server/src/connectors/connector-runtime.js';

/** 192 floats — the shape sherpa speaker-ID actually emits; an irrevocable biometric. */
const voiceprint = Array.from({ length: 192 }, (_, i) => Number((Math.sin(i) * 0.9).toFixed(6)));
const voiceprintPayload = { note: 'returning customer', speaker_embedding: voiceprint };
const cleanPayload = { name: 'Lunch Burger', price: 1300 };

// A https://localhost/ base means assertOutboundChannelAllowed short-circuits (isLocalhostUrl),
// so the ONLY thing standing between the payload and fetch is the biometric guard under test.
const runCtx = (payload: unknown) => ({
  intent: 'execute', capability: 'Execute', payload,
  requireStructuredJson: false, requireToolCalling: false, allowImageInput: false, allowStreaming: false,
} as never);

const rejectionMessage = async (fn: () => Promise<unknown>): Promise<string | null> => {
  try { await fn(); return null; } catch (error) { return error instanceof Error ? error.message : String(error); }
};

async function main(): Promise<void> {
  let passed = 0;

  // CS-01: generic REST provider adapter — its own fetch, previously biometric-unchecked.
  const restAdapter = restModule.createAdapter({
    id: 'test-rest', label: 'Test REST', type: 'rest', baseUrl: 'https://localhost/',
    endpointTemplates: { requestPath: 'ingest' }, config: { httpMethod: 'POST' },
  } as never);
  await assert.rejects(() => restAdapter.execute(runCtx(voiceprintPayload)), /FAIL_CLOSED: biometric/,
    'generic REST adapter must refuse a voiceprint before its fetch');
  console.log('PASS CS-01 generic REST adapter refuses a voiceprint at the wire');
  passed += 1;

  // CS-02: generic webhook provider adapter — same independent-fetch gap.
  const webhookAdapter = webhookModule.createAdapter({
    id: 'test-webhook', label: 'Test Webhook', type: 'webhook', baseUrl: 'https://localhost/',
    endpointTemplates: { deliveryPath: 'hook' }, config: { httpMethod: 'POST' },
  } as never);
  await assert.rejects(() => webhookAdapter.execute(runCtx(voiceprintPayload)), /FAIL_CLOSED: biometric/,
    'generic webhook adapter must refuse a voiceprint before its fetch');
  console.log('PASS CS-02 generic webhook adapter refuses a voiceprint at the wire');
  passed += 1;

  // CS-03: Google Drive write transport — an uploaded file body is exactly where a voiceprint
  // could ride out. uploadFile catches the guard throw and reports it as a no-work reason.
  const drive = await uploadFile({
    fileName: 'clip.json',
    content: JSON.stringify(voiceprintPayload),
    env: { GOOGLE_DRIVE_ACCESS_TOKEN: 'test-token' } as never,
  });
  assert.equal(drive.performedWork, false, 'a voiceprint Drive upload must not perform work');
  assert.ok(/biometric/i.test(String(drive.noWorkReason)), `Drive write must refuse for a biometric reason, got: ${drive.noWorkReason}`);
  console.log('PASS CS-03 Google Drive write refuses a voiceprint file body');
  passed += 1;

  // CS-04: FAIL CLOSED, NOT SHUT. A clean business payload is not blocked as biometric — it
  // passes the guard and fails (if at all) later at the wire for an ordinary reason. Proves the
  // guard adds no false positive to the adapters' real job.
  // Only the local-loopback REST path is exercised here — a clean payload passes the guard
  // and fails later at the wire (connection refused on localhost), never as "biometric". The
  // Drive guard's benign-pass property is the same scanForBiometricData code proven above; we
  // deliberately do NOT issue a real googleapis request from a test about egress control.
  const cleanRestMsg = await rejectionMessage(() => restAdapter.execute(runCtx(cleanPayload)));
  assert.ok(cleanRestMsg === null || !/biometric/i.test(cleanRestMsg),
    `a clean payload must not be blocked as biometric (got: ${cleanRestMsg})`);
  console.log('PASS CS-04 a clean business payload passes the biometric guard (fail-closed, not shut)');
  passed += 1;

  // CS-05: the governed-connector dispatch funnel (executeConnectorOperation). Not every
  // connector runtime routes through the merchant transport funnel or the guarded leaf
  // adapters, so the guard also sits at the dispatch point, scanning the outbound parameters
  // before connector.runtime.execute — covering the whole governed-connector family at once.
  try { initDb(); } catch { /* already initialised in this process — fine */ }
  installReferenceConnectors();
  const funnelMsg = await rejectionMessage(() => executeConnectorOperation({
    tenantId: 'primary', userId: 'robbie', connectorId: 'filesystem', operationId: 'filesystem_read',
    approvalState: 'approved', parameters: { speaker_embedding: voiceprint },
  }));
  assert.ok(funnelMsg !== null && /FAIL_CLOSED: biometric/.test(funnelMsg),
    `connector dispatch funnel must refuse a voiceprint in parameters (got: ${funnelMsg})`);
  // clean control: an approved read with a benign parameter is dispatched normally (resolves).
  const funnelCleanMsg = await rejectionMessage(() => executeConnectorOperation({
    tenantId: 'primary', userId: 'robbie', connectorId: 'filesystem', operationId: 'filesystem_read',
    approvalState: 'approved', parameters: { path: 'file:notes.txt' },
  }));
  assert.ok(funnelCleanMsg === null || !/biometric/i.test(funnelCleanMsg),
    `a clean connector operation must not be blocked as biometric (got: ${funnelCleanMsg})`);
  console.log('PASS CS-05 the governed-connector dispatch funnel refuses a voiceprint in outbound parameters');
  passed += 1;

  console.log(`biometric egress call-site proof PASS (${passed}/5): generic REST, generic webhook, Google Drive, and the governed-connector dispatch funnel each refuse a voiceprint before it leaves; clean payloads unaffected.`);
}

main().catch((error) => { console.error(error instanceof Error ? error.stack : error); process.exit(1); });
