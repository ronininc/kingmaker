import './isolated-data-root.js';
import { strict as assert } from 'node:assert';
import { initDb } from '../../server/src/storage/db.js';
import { ConnectorPermissionGrantRuntime } from '../../server/src/runtime/connector-permission-grants.js';
import {
  assertFrontierEgressConsent,
  frontierEgressConsentStatus,
  frontierConsentEnforced,
} from '../../server/src/runtime/frontier-egress-consent.js';

// Frontier egress consent gate proof: reaching an external brain is consent-gated (default-ON,
// never fails open). Propose→confirm; an ambiguous confirmation fails closed; revoke re-blocks;
// an explicit escape hatch can disable enforcement.

function main(): void {
  initDb();
  delete process.env.SOLOMON_FRONTIER_CONSENT_REQUIRED; // exercise the default
  const rt = new ConnectorPermissionGrantRuntime();
  const who = { tenantId: 'primary', connectorId: 'google' };

  // ── 1. Default-ON, never fails open ────────────────────────────────────────────────────────────
  assert.equal(frontierConsentEnforced(), true, 'consent enforcement is ON by default (never fails open)');

  // ── 2. No grant -> egress blocked ──────────────────────────────────────────────────────────────
  assert.equal(frontierEgressConsentStatus(who, rt).granted, false, 'no grant -> not consented');
  assert.throws(() => assertFrontierEgressConsent(who, rt), /FRONTIER_CONSENT_REQUIRED/, 'no grant -> egress blocked');
  console.log('  BLOCKED   default-ON: no grant -> frontier egress refused');

  // ── 3. Propose -> pending; still blocked until confirmed ───────────────────────────────────────
  const g1 = rt.request({ tenantId: 'primary', connectorId: 'google', requestedScope: 'external_llm', duration: 'persistent_until_revoked' });
  assert.equal(g1.status, 'pending_voice_confirmation', 'request -> pending voice confirmation');
  assert.throws(() => assertFrontierEgressConsent(who, rt), /FRONTIER_CONSENT_REQUIRED/, 'pending -> still blocked');
  console.log('  PROPOSED  request -> pending_voice_confirmation (still blocked)');

  // ── 4. Ambiguous confirmation fails closed ─────────────────────────────────────────────────────
  const ambiguous = rt.voiceConfirm({ grantId: g1.grantId, tenantId: 'primary', transcriptText: 'sure, whatever', transcriptReviewed: true, voiceConfirmed: true });
  assert.equal(ambiguous.status, 'clarification_required', 'an ambiguous "sure, whatever" fails closed on a persistent grant');
  assert.throws(() => assertFrontierEgressConsent(who, rt), /FRONTIER_CONSENT_REQUIRED/, 'ambiguous -> still blocked');
  console.log('  FAIL-CLOSED ambiguous "sure, whatever" -> clarification_required (still blocked)');

  // ── 5. Explicit confirmation grants; egress now allowed ────────────────────────────────────────
  const g2 = rt.request({ tenantId: 'primary', connectorId: 'google', requestedScope: 'external_llm', duration: 'persistent_until_revoked' });
  const granted = rt.voiceConfirm({ grantId: g2.grantId, tenantId: 'primary', transcriptText: 'Yes, allow it until I revoke.', transcriptReviewed: true, voiceConfirmed: true });
  assert.equal(granted.status, 'granted', 'an explicit yes + duration grants external_llm');
  assert.equal(frontierEgressConsentStatus(who, rt).granted, true, 'now consented');
  assert.doesNotThrow(() => assertFrontierEgressConsent(who, rt), 'granted -> egress allowed');
  console.log('  GRANTED   explicit "yes, until I revoke" -> granted -> egress allowed');

  // ── 6. Revoke re-blocks ────────────────────────────────────────────────────────────────────────
  const revoked = rt.revokeByConnector({ tenantId: 'primary', connectorId: 'google', reason: 'test' });
  assert.ok(revoked.revoked >= 1, 'the active grant is revoked');
  assert.throws(() => assertFrontierEgressConsent(who, rt), /FRONTIER_CONSENT_REQUIRED/, 'revoke -> egress blocked again');
  console.log('  REVOKED   revoke -> frontier egress blocked again');

  // ── 7. Explicit escape hatch disables enforcement ──────────────────────────────────────────────
  process.env.SOLOMON_FRONTIER_CONSENT_REQUIRED = '0';
  assert.equal(frontierConsentEnforced(), false, 'SOLOMON_FRONTIER_CONSENT_REQUIRED=0 disables enforcement');
  assert.doesNotThrow(() => assertFrontierEgressConsent(who, rt), 'enforcement off -> no-op escape hatch');
  delete process.env.SOLOMON_FRONTIER_CONSENT_REQUIRED;
  console.log('  ESCAPE    explicit SOLOMON_FRONTIER_CONSENT_REQUIRED=0 -> enforcement off (no-op)');

  console.log('frontier consent proof passed: default-ON propose→confirm; ambiguous fails closed; explicit yes grants; revoke re-blocks; explicit escape hatch disables. Never fails open by default.');
}

try { main(); process.exit(0); } catch (error) { console.error(error); process.exit(1); }
