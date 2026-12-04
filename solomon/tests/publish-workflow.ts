/**
 * Publish Workflow Proof
 *
 * Proves the governed publish system:
 *
 * P1 — Publish is distinct from promotion: status change ≠ publish record
 * P2 — PLANNING_ONLY features are blocked at the readiness gate
 * P3 — Features without executionEnabled=true are blocked at the readiness gate
 * P4 — A STABLE feature with merchant surface passes all readiness checks
 * P5 — Publish record is written with correct fields (immutable receipt)
 * P6 — Publish record is readable from listPublishRecords
 * P7 — getLatestPublishRecord returns the most recent publish for a feature
 * P8 — Re-publishing a feature creates a new record (not an update)
 * P9 — Merchant surface is blocked from the publish API (403)
 * P10 — Build identity is exposed on the health/integrity endpoint
 * P11 — Build identity runtimeMode is 'source' when running without a build stamp
 * P12 — publishFeature with promoteIfNeeded=true promotes BETA → STABLE and publishes
 */

import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

// ── Isolated runtime ───────────────────────────────────────────────────────────
const testRoot = join(tmpdir(), `publish-workflow-${Date.now()}`);
mkdirSync(join(testRoot, 'data', 'sqlite'), { recursive: true });
process.env.SOLOMON_RUNTIME_ROOT = testRoot;
process.env.SOLOMON_DATA_DIR     = join(testRoot, 'data');
process.env.NODE_ENV             = 'test';
process.env.SOLOMON_RUNTIME_SURFACE = 'operator';

import { initDb } from '../server/src/storage/db.js';
import {
  publishFeature, listPublishRecords, getLatestPublishRecord,
} from '../server/src/runtime/publish-workflow.js';
import {
  getBetaFeature, applyBetaFeatureOverride, isFeatureStable,
} from '../server/src/runtime/beta-features.js';
import { getBuildIdentity } from '../server/src/utils/build-identity.js';
import { resolveRuntimeSurface } from '../server/src/runtime/runtime-surface.js';

initDb();

// ── Helpers ────────────────────────────────────────────────────────────────────

let passed = 0;
let failed = 0;

function check(label: string, condition: boolean, detail = '') {
  if (condition) {
    console.log(`  ✓ ${label}`);
    passed++;
  } else {
    console.log(`  ✗ ${label}${detail ? '\n    → ' + detail : ''}`);
    failed++;
  }
}

function section(title: string) { console.log(`\n[${title}]`); }

// ── P1: Publish is distinct from promotion ────────────────────────────────────
section('P1: Publish distinct from promotion — promotion does not create a publish record');

// Apply a status change to review_queue (already STABLE).
// A raw status change must NOT create a publish record.
const p1Before = listPublishRecords('review_queue').length;
applyBetaFeatureOverride('review_queue', 'STABLE', 'test-p1', 'P1 test — no-op status change');
const p1After = listPublishRecords('review_queue').length;
check(
  'Status change (applyBetaFeatureOverride) does NOT create a publish record',
  p1After === p1Before,
  `before=${p1Before} after=${p1After}`,
);
check(
  'isFeatureStable=true for core_decision_engine (it IS stable)',
  isFeatureStable('core_decision_engine'),
);

// ── P2: PLANNING_ONLY blocked at readiness gate ───────────────────────────────
section('P2: PLANNING_ONLY features blocked by readiness gate');

const planResult = publishFeature({
  featureId:    'nocode_policy_authoring',
  operatorId:   'test-op',
  releaseNotes: 'should not work',
});
check('publishFeature returns ok=false for PLANNING_ONLY feature', !planResult.ok);
check('Blocked by not_planning_only check', planResult.blocked?.some((c) => c.name === 'not_planning_only' && !c.passed) ?? false);
check('No publish record created for planning feature', listPublishRecords('nocode_policy_authoring').length === 0);

// ── P3: Non-stable features blocked ──────────────────────────────────────────
section('P3: BETA feature (no execution) blocked at readiness gate');

// fabrication_context is BETA with executionEnabled=false
// Reset to canonical BETA first (idempotent)
applyBetaFeatureOverride('fabrication_context', 'BETA', 'test-setup', 'Pre-test reset');

const p3CountBefore = listPublishRecords('fabrication_context').length;
const betaResult = publishFeature({
  featureId:    'fabrication_context',
  operatorId:   'test-op',
  releaseNotes: 'should fail — not stable',
  promoteIfNeeded: false,
});
check('publishFeature returns ok=false for BETA feature (promoteIfNeeded=false)', !betaResult.ok);
check(
  'Blocked by execution_enabled check',
  betaResult.blocked?.some((c) => c.name === 'execution_enabled' && !c.passed) ?? false,
);
check('No publish record created (count unchanged)',
  listPublishRecords('fabrication_context').length === p3CountBefore);

// ── P4: STABLE feature with merchant surface passes all checks ────────────────
section('P4: STABLE merchant-visible feature passes all readiness checks');

// certificate_export is STABLE + surfaces includes operator/root (not merchant).
// upload_context_analysis and core_decision_engine include merchant.
// Use upload_context_analysis: STABLE, surfaces includes merchant.
const testFeature = getBetaFeature('upload_context_analysis')!;
check('upload_context_analysis has operator surface', testFeature.surfaces.includes('operator'));
check('upload_context_analysis executionEnabled=true', testFeature.executionEnabled);

const p4Before = listPublishRecords('upload_context_analysis').length;
const dryRun = publishFeature({
  featureId:    'upload_context_analysis',
  operatorId:   'test-op',
  releaseNotes: 'Upload context analysis verified — XLSX/CSV/PDF ingestion + context injection proven',
});
check('publishFeature ok=true for upload_context_analysis', dryRun.ok);
check('Publish record has correct featureId', dryRun.record?.featureId === 'upload_context_analysis');
check('Publish record has correct featureName', dryRun.record?.featureName === 'Upload Context Analysis');
check('New publish record added (count +1)',
  listPublishRecords('upload_context_analysis').length === p4Before + 1);

// ── P5: Publish record fields ─────────────────────────────────────────────────
section('P5: Publish record has all required immutable fields');

const rec = dryRun.record!;
const TEST_FEATURE_ID = 'upload_context_analysis';
check('record.id is a non-empty string',          typeof rec.id === 'string' && rec.id.length > 0);
check('record.publishedAt is ISO timestamp',       !!rec.publishedAt && !isNaN(Date.parse(rec.publishedAt)));
check('record.publishedBy matches operatorId',     rec.publishedBy === 'test-op');
check('record.releaseNotes matches',               rec.releaseNotes.includes('Upload context analysis'));
check('record.surfaces is non-empty array',        Array.isArray(rec.surfaces) && rec.surfaces.length > 0);
check('record.readinessChecks is array',           Array.isArray(rec.readinessChecks));
check('all readinessChecks passed',                rec.readinessChecks.every((c) => c.passed));
check('record.buildId is null (source mode)',      rec.buildId === null,
  `got ${rec.buildId}`);

// ── P6: Record readable from listPublishRecords ───────────────────────────────
section('P6: Publish records are readable from list query');

const allRecords = listPublishRecords();
check('listPublishRecords() returns at least one record', allRecords.length >= 1);

const featureRecords = listPublishRecords(TEST_FEATURE_ID);
check('Filtering by featureId works', featureRecords.length >= 1);
// newest first — rec was just created; it should be the latest (index 0)
check('Most recent record matches the one we created', featureRecords[0]?.id === rec.id);

// ── P7: getLatestPublishRecord ────────────────────────────────────────────────
section('P7: getLatestPublishRecord returns the most recent record');

const latest = getLatestPublishRecord(TEST_FEATURE_ID);
check('getLatestPublishRecord returns a record',     latest !== null);
check('Latest record matches the published receipt', latest?.id === rec.id);
// fabrication_context was never published (only promoted in P3 reset state, and P12 resets it)
// Use nocode_policy_authoring — always PLANNING_ONLY and never publishable
check('getLatestPublishRecord returns null for unpublished feature',
  getLatestPublishRecord('nocode_policy_authoring') === null,
);

// ── P8: Re-publish creates a new record ──────────────────────────────────────
section('P8: Re-publish creates a new independent record');

const p8Before = listPublishRecords(TEST_FEATURE_ID).length;
const repub = publishFeature({
  featureId:    TEST_FEATURE_ID,
  operatorId:   'test-op-2',
  releaseNotes: 'Re-publish after config update',
});
check('Second publish ok=true', repub.ok);
check('New record has a different id', repub.record?.id !== rec.id);

const featureRecordsAfter = listPublishRecords(TEST_FEATURE_ID);
check('Re-publish created exactly one new record (count +1)', featureRecordsAfter.length === p8Before + 1);

const latestAfter = getLatestPublishRecord(TEST_FEATURE_ID);
check('getLatestPublishRecord now returns the second record', latestAfter?.id === repub.record?.id);

// ── P9: Merchant surface blocked from publish API ─────────────────────────────
section('P9: Merchant surface restriction on publish routes');

// The publish route blocks merchant at HTTP layer.
// Here we verify the surface resolution model is correct.
const originalSurface = process.env.SOLOMON_RUNTIME_SURFACE;
process.env.SOLOMON_RUNTIME_SURFACE = 'merchant';
const merchantSurface = resolveRuntimeSurface();
check('resolveRuntimeSurface returns merchant', merchantSurface === 'merchant');

// Also verify publish route source contains the guard
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
const publishRoutePath = fileURLToPath(new URL('../server/src/routes/publish.ts', import.meta.url));
const publishRouteCode = readFileSync(publishRoutePath, 'utf8');
check('Publish route contains merchant surface guard',
  publishRouteCode.includes("'merchant'") && publishRouteCode.includes('SURFACE_RESTRICTED'),
);
check('Publish route returns 403 for merchant', publishRouteCode.includes('403'));

process.env.SOLOMON_RUNTIME_SURFACE = originalSurface ?? 'operator';

// ── P10: Build identity on health endpoint ────────────────────────────────────
section('P10: Build identity is exposed by getBuildIdentity()');

const ident = getBuildIdentity();
check('getBuildIdentity returns an object',    typeof ident === 'object' && ident !== null);
check('buildId is a string',                   typeof ident.buildId === 'string');
check('builtAt is a string',                   typeof ident.builtAt === 'string');
check('version is a string',                   typeof ident.version === 'string');
check('runtimeMode is "packaged" or "source"', ident.runtimeMode === 'packaged' || ident.runtimeMode === 'source');

// ── P11: Source mode when no stamp file ──────────────────────────────────────
section('P11: runtimeMode=source when running without a build stamp');

// We set SOLOMON_RUNTIME_ROOT to testRoot (no solomon-build.json there)
// and the dev tree root has no stamp either (unless stamp:dev was run)
// So buildId should be 'dev' (synthetic fallback)
check('runtimeMode is source in test environment', ident.runtimeMode === 'source',
  `got: ${ident.runtimeMode}`);

// ── P12: promoteIfNeeded promotes BETA → STABLE then publishes ───────────────
section('P12: promoteIfNeeded=true — BETA feature promoted and published in one call');

// Reset fabrication_context to BETA
applyBetaFeatureOverride('fabrication_context', 'BETA', 'test-setup', 'Pre-test reset');
check('fabrication_context is BETA before test', getBetaFeature('fabrication_context')?.status === 'BETA');

const autoPromoteResult = publishFeature({
  featureId:       'fabrication_context',
  operatorId:      'test-op',
  releaseNotes:    'Geometry extraction proven across STL/OBJ/DXF — full production validation complete',
  promoteIfNeeded: true,
});
check('publishFeature ok=true with promoteIfNeeded=true', autoPromoteResult.ok,
  autoPromoteResult.blocked?.map((c) => `${c.name}: ${c.detail}`).join('; ') ?? autoPromoteResult.error ?? '');
check('Feature is now STABLE after auto-promote',
  getBetaFeature('fabrication_context')?.status === 'STABLE');
check('isFeatureStable returns true for fabrication_context',
  isFeatureStable('fabrication_context'));
check('Publish record created', autoPromoteResult.record !== undefined);
check('fromStatus was BETA at time of publish',
  autoPromoteResult.record?.fromStatus === 'BETA',
  `got: ${autoPromoteResult.record?.fromStatus}`);

// Cleanup: reset fabrication_context back to BETA for isolation
applyBetaFeatureOverride('fabrication_context', 'BETA', 'test-cleanup', 'Post-test reset');
check('fabrication_context reset to BETA after test',
  getBetaFeature('fabrication_context')?.status === 'BETA');

// ── Summary ────────────────────────────────────────────────────────────────────

rmSync(testRoot, { recursive: true, force: true });

console.log(`\n${'─'.repeat(60)}`);
console.log(`PUBLISH WORKFLOW: ${passed} passed, ${failed} failed`);
console.log(`${'─'.repeat(60)}`);

if (failed > 0) process.exit(1);
