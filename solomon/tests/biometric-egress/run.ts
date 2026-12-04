import { strict as assert } from 'node:assert';
import {
  scanForBiometricData,
  assertNoBiometricEgress,
  assertResearchEgressClean,
  scanForCustomerData,
} from '../../server/src/runtime/egress-firewall.js';

// Solomon's biometric egress shield — proof that a voiceprint / speaker embedding (IRREVOCABLE
// biometric PII) can never leave on ANY channel, including the connector lanes the customer-data
// path is allowed to use, while ordinary business/research traffic passes untouched. A voiceprint
// has NO egress lane at all: it is local-only, sealed at rest. Nothing here persists a biometric.

const ALL_CHANNELS = ['external-llm', 'search', 'crm', 'rest', 'webhook', 'backup', 'update', 'support'] as const;
const CONNECTOR_LANES = ['crm', 'rest', 'webhook'] as const; // the lanes customer data MAY use — a voiceprint may not

// A realistic 192-dim voiceprint record (the shape a later store/plumbing step would carry).
// Every entry is fractional and non-zero so the keyless shape-backstop is exercised too.
const embedding = Array.from({ length: 192 }, (_, i) => Number((0.5 + 0.3 * Math.sin(i)).toFixed(5)));
const voiceprintRecord = { kind: 'voiceprint', personId: 'guest-1', embedding };
const bareVector = JSON.stringify(embedding); // keyless raw array — caught by the shape backstop
const keyedVariants: unknown[] = [
  { voiceprint: embedding },
  { speakerEmbedding: embedding },
  { biometric: { speakerId: 'x', vec: embedding } },
  'stored voiceprint for the returning speaker',
];

// A Float32Array / Buffer JSON-serializes to an object with numeric keys — a common way an
// embedding could slip past an array-only detector. The shield must catch this form too.
const typedArrayForm = JSON.stringify(Object.fromEntries(embedding.map((v, i) => [i, v]))); // {"0":..,"1":..}

// 1) The detector fires on every biometric shape.
assert.ok(scanForBiometricData(voiceprintRecord).length > 0, 'voiceprint record must be flagged');
assert.ok(scanForBiometricData(bareVector).includes('RAW_EMBEDDING_VECTOR'), 'bare array embedding must be flagged by the shape backstop');
assert.ok(scanForBiometricData(typedArrayForm).includes('RAW_EMBEDDING_VECTOR'), 'typed-array/object embedding form must be flagged by the shape backstop');
for (const ch of ALL_CHANNELS) {
  assert.throws(() => assertNoBiometricEgress(ch, typedArrayForm), /FAIL_CLOSED: biometric/, `typed-array embedding must be blocked on ${ch}`);
}

// 2) Blocked on EVERY channel — a biometric has no egress lane at all.
for (const ch of ALL_CHANNELS) {
  assert.throws(() => assertNoBiometricEgress(ch, voiceprintRecord), /FAIL_CLOSED: biometric/, `voiceprint must be blocked on ${ch}`);
  assert.throws(() => assertNoBiometricEgress(ch, bareVector), /FAIL_CLOSED: biometric/, `bare embedding must be blocked on ${ch}`);
  for (const v of keyedVariants) {
    assert.throws(() => assertNoBiometricEgress(ch, v), /FAIL_CLOSED: biometric/, `keyed biometric must be blocked on ${ch}`);
  }
}

// 3) The exemption gap the ground-truth map flagged is closed: the CONNECTOR lanes (which the
//    customer-data path is allowed to use) still block a biometric.
for (const ch of CONNECTOR_LANES) {
  assert.throws(() => assertNoBiometricEgress(ch, voiceprintRecord), /FAIL_CLOSED: biometric/, `connector lane ${ch} must block biometric`);
}

// 4) The research lane blocks a biometric through the shared guard too.
assert.throws(() => assertResearchEgressClean('external-llm', voiceprintRecord), /FAIL_CLOSED: biometric/);
assert.throws(() => assertResearchEgressClean('search', bareVector), /FAIL_CLOSED: biometric/);

// 5) NO false positives — ordinary business/research payloads pass the biometric shield on every channel.
const benign: unknown[] = [
  'What are typical profit margins for a coffee shop in 2026?',
  { revenue: 4200.5, tier: 'gold' },                    // customer data, but NOT biometric
  { prices: [4.5, 5.25, 6.0], counts: [1, 2, 3] },      // short fractional + integer arrays
  { series: Array.from({ length: 200 }, (_, i) => i) }, // analytical integer series is not a biometric embedding
  'The vendor meeting is scheduled for Thursday afternoon.',
];
for (const ch of ALL_CHANNELS) {
  for (const p of benign) {
    assert.doesNotThrow(() => assertNoBiometricEgress(ch, p), `benign payload must pass on ${ch}: ${JSON.stringify(p).slice(0, 40)}`);
  }
}
assert.equal(scanForBiometricData({ series: Array.from({ length: 200 }, (_, i) => i) }).length, 0, 'integer analytics must not be misclassified as a biometric embedding');
assert.equal(scanForBiometricData({ prices: [4.5, 5.25, 6.0] }).length, 0, 'short float array must not be flagged');

// 6) Regression — the existing customer-data firewall is intact.
assert.ok(scanForCustomerData({ revenue: 4200.5 }).length > 0, 'customer data still detected');
assert.throws(() => assertResearchEgressClean('external-llm', { customerContext: 'acme, ltv 90000' }), /FAIL_CLOSED: customer/, 'customer data still blocked on the research lane');
assert.doesNotThrow(() => assertResearchEgressClean('crm', { revenue: 4200.5 }), 'customer data still allowed on the approved connector lane (and it is biometric-clean)');

console.log(`biometric egress shield proof passed: voiceprint blocked on all ${ALL_CHANNELS.length} channels incl. connector lanes; 0 false positives on business/integer/short-float payloads; customer-data firewall intact.`);
