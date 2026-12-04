#!/usr/bin/env tsx
// SELF-ASSESSMENT-POSTURE — fail-honest ("nothing silently HEALTHY"). An unverified CORE layer (structurally
// unknown or never reported — e.g. voice/permissions on the normal server-only path with no Electron snapshot)
// must NOT read HEALTHY, even when no WARN/CRITICAL fired. The old posture logic
// (hasCritical?BLOCKED:hasWarn?DEGRADED:HEALTHY) ignored unverified layers, so it said HEALTHY while core
// layers were explicitly unknown. These cases FAIL against the old code (the helper did not exist / the
// unknown-core case returned HEALTHY).
import assert from 'node:assert/strict';
import { computeSelfAssessmentPosture, buildSelfAssessment } from '../../server/src/runtime/self-assessment-engine.js';

async function main(): Promise<void> {
  // ── the decision, unit-tested deterministically ──────────────────────────────────────────────
  assert.equal(computeSelfAssessmentPosture(false, false, 2), 'DEGRADED', 'SAP-01 unknown core layers + no WARN -> DEGRADED, never HEALTHY');
  assert.equal(computeSelfAssessmentPosture(false, false, 0), 'HEALTHY', 'SAP-02 all verified + quiet -> HEALTHY preserved');
  assert.equal(computeSelfAssessmentPosture(false, true, 0), 'DEGRADED', 'SAP-03 a WARN degrades');
  assert.equal(computeSelfAssessmentPosture(true, false, 0), 'BLOCKED', 'SAP-04 a CRITICAL blocks');
  assert.equal(computeSelfAssessmentPosture(true, false, 5), 'BLOCKED', 'SAP-05 CRITICAL wins over unknown layers');

  // ── the wiring: the server-only path really feeds voice/permissions in as unverified ─────────
  const a = await buildSelfAssessment({
    tenantId: 'sap-test',
    desktop: undefined, // no Electron snapshot -> voice + permissions are structurally UNKNOWN
    deps: { ollamaStatus: (async () => ({ available: false } as never)) as never, nimConfigured: () => false },
  });
  assert.ok(a.layersUnknown.includes('voice') && a.layersUnknown.includes('permissions'), 'SAP-06 voice+permissions surface as unknown on the server-only path');
  assert.notEqual(a.posture, 'HEALTHY', 'SAP-06 posture is never HEALTHY while core layers are unverified');

  console.log('PASS SAP-01..06 fail-honest posture: unknown core layers can never read HEALTHY');
  console.log('=== SELF-ASSESSMENT-POSTURE: PASS ===');
}
main().catch((e) => { console.error(e); process.exit(1); });
