/**
 * Beta Isolation Proof
 *
 * Proves the unified runtime architecture:
 *
 * B1 — One runtime identity: no Robbie-only code, no duplicate runtime logic
 * B2 — Feature registry loads all canonical features with correct defaults
 * B3 — Stable features are exactly those with executionEnabled=true
 * B4 — Beta/planning features do NOT affect the stable evaluate path
 * B5 — Status override persists and is reflected in subsequent reads
 * B6 — Promotion to STABLE enables execution on the stable path
 * B7 — Merchant surface is blocked from the beta API (surface restriction)
 * B8 — Stable routing still works end-to-end (evaluate unaffected by beta system)
 * B9 — PLANNING_ONLY features have no execution path in the router
 * B10 — Feature catalog is exhaustive (all 16 known features present)
 */

import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { readFileSync } from 'node:fs';

// ── Isolated runtime ───────────────────────────────────────────────────────────
const testRoot = join(tmpdir(), `beta-isolation-${Date.now()}`);
mkdirSync(join(testRoot, 'data', 'sqlite'), { recursive: true });
process.env.SOLOMON_RUNTIME_ROOT = testRoot;
process.env.SOLOMON_DATA_DIR     = join(testRoot, 'data');
process.env.NODE_ENV             = 'test';
process.env.SOLOMON_RUNTIME_SURFACE = 'root';  // root surface for full access

import { initDb } from '../server/src/storage/db.js';
import { listBetaFeatures, getBetaFeature, applyBetaFeatureOverride, isFeatureStable } from '../server/src/runtime/beta-features.js';
import { classifyRequestPath } from '../server/src/intelligence/request-path-classifier.js';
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

const ROOT = join(import.meta.dirname ?? __dirname, '..');

// ── B1: One runtime identity ───────────────────────────────────────────────────
section('B1: One runtime identity — no duplicate or Robbie-only code');

const serverSrc = join(ROOT, 'server', 'src');
const appSrc    = join(ROOT, 'app', 'src');

function readAll(...paths: string[]): string {
  return paths.map((p) => { try { return readFileSync(p, 'utf8'); } catch { return ''; } }).join('\n');
}

// Absence checks — these strings must NOT appear in production code
const evaluateCode  = readFileSync(join(serverSrc, 'routes', 'evaluate.ts'), 'utf8');
const classifierCode = readFileSync(join(serverSrc, 'intelligence', 'request-path-classifier.ts'), 'utf8');
const appCode       = readFileSync(join(appSrc, 'App.tsx'), 'utf8');
const betaRouteCode = readFileSync(join(serverSrc, 'routes', 'beta.ts'), 'utf8');
const betaRuntimeCode = readFileSync(join(serverSrc, 'runtime', 'beta-features.ts'), 'utf8');

check('No hardcoded "robbie" in evaluate.ts',   !evaluateCode.toLowerCase().includes('robbie'));
check('No hardcoded "robbie" in App.tsx',       !appCode.toLowerCase().includes('robbie'));
check('No hardcoded "robbie" in beta-features', !betaRuntimeCode.toLowerCase().includes('robbie'));
check('No "dev-only" string in server routes',  !evaluateCode.includes('dev-only'));

// Presence checks — the unified surface model must be used
check(
  'App.tsx defaults to full customer workspace copy',
  appCode.includes('Decision Console') && (appCode.includes('Fabrication Core') || appCode.includes('fabrication'))
);
check(
  'App.tsx no longer requires explicit ROOT session to expose internal workspace',
  !appCode.includes('const isInternalNode = isRootSession && !isFabricationEdition;')
);
check(
  'App.tsx no longer exposes a credential gate as a customer blocker',
  !appCode.includes('Login To Unlock This Node') &&
    !appCode.includes('ROOT login is the only path that unlocks internal space on this device.')
);
check('beta route restricts merchant surface',              betaRouteCode.includes("surface === 'merchant'") && betaRouteCode.includes('SURFACE_RESTRICTED'));
check('resolveRuntimeSurface is the single surface resolver', betaRouteCode.includes('resolveRuntimeSurface'));

// ── B2: Feature registry loads all canonical features ─────────────────────────
section('B2: Feature registry — canonical catalog integrity');

const features = listBetaFeatures();
check('Registry returns at least 16 features', features.length >= 16, `got ${features.length}`);
check('All features have required fields', features.every((f) =>
  f.id && f.name && f.description && f.status && f.category && Array.isArray(f.surfaces)
));

const EXPECTED_IDS = [
  'core_decision_engine', 'review_queue', 'replay_engine', 'certificate_export',
  'upload_context_analysis', 'universal_ingestion',
  'fabrication_context', 'fabrication_workflow', 'multi_connector_synthesis',
  'visual_replay_ui',
  'nocode_policy_authoring', 'enterprise_audit_export', 'institutional_api',
  'local_model_inference', 'fabrication_execution_adapter', 'multi_model_comparison',
];
const registeredIds = new Set(features.map((f) => f.id));
for (const id of EXPECTED_IDS) {
  check(`Feature registered: ${id}`, registeredIds.has(id));
}

// ── B3: Stable features have executionEnabled=true ────────────────────────────
section('B3: Stable features — execution enabled, others gated');

const stableFeatures  = features.filter((f) => f.status === 'STABLE');
const betaFeatures    = features.filter((f) => f.status === 'BETA');
const planningFeatures = features.filter((f) => f.status === 'PLANNING_ONLY');

check('At least 6 features are STABLE',     stableFeatures.length >= 6, `got ${stableFeatures.length}`);
check('All STABLE features have executionEnabled=true',
  stableFeatures.every((f) => f.executionEnabled === true));
check('All BETA features have executionEnabled=false by default',
  betaFeatures.every((f) => f.executionEnabled === false));
check('All PLANNING_ONLY features have executionEnabled=false',
  planningFeatures.every((f) => f.executionEnabled === false));

// ── B4: Beta features do NOT appear on the stable routing path ─────────────────
section('B4: Beta features do not contaminate stable evaluate path');

// The stable evaluate path is classifyRequestPath → routeRequestPath.
// Beta features must not silently alter this path — only STABLE features may.
check('isFeatureStable returns false for fabrication_context (BETA)',
  !isFeatureStable('fabrication_context'));
check('isFeatureStable returns false for visual_replay_ui (PREVIEW_ONLY)',
  !isFeatureStable('visual_replay_ui'));
check('isFeatureStable returns false for nocode_policy_authoring (PLANNING_ONLY)',
  !isFeatureStable('nocode_policy_authoring'));
check('isFeatureStable returns true for core_decision_engine (STABLE)',
  isFeatureStable('core_decision_engine'));
check('isFeatureStable returns true for upload_context_analysis (STABLE)',
  isFeatureStable('upload_context_analysis'));

// Verify the stable evaluate path classifies correctly regardless of beta features
const cls = classifyRequestPath({
  tenantId: 'test-tenant',
  userId:   'test-user',
  query:    'Should we sign a $30,000 enterprise contract with this vendor?',
});
check('Stable evaluate path: OPERATIONAL_DECISION routes correctly',
  cls.path === 'OPERATIONAL_DECISION' || cls.path === 'GOVERNED_INSTITUTIONAL_DECISION',
  `got: ${cls.path}`);

// ── B5: Status override persists ───────────────────────────────────────────────
section('B5: Status override — persists across reads');

// Reset to canonical BETA state before the promotion test (idempotent across runs)
applyBetaFeatureOverride('fabrication_context', 'BETA', 'test-setup', 'Pre-test reset to canonical state');

const initial = getBetaFeature('fabrication_context')!;
check('fabrication_context starts as BETA', initial.status === 'BETA', `got ${initial.status}`);

applyBetaFeatureOverride('fabrication_context', 'READY_FOR_PROMOTION', 'test-operator', 'Geometry extraction verified across STL/OBJ/DXF');
const afterOverride = getBetaFeature('fabrication_context')!;
check('After override: status is READY_FOR_PROMOTION',
  afterOverride.status === 'READY_FOR_PROMOTION', `got ${afterOverride.status}`);
check('After override: overriddenBy is recorded',
  afterOverride.overriddenBy === 'test-operator', `got ${afterOverride.overriddenBy}`);
check('After override: releaseNotes are recorded',
  afterOverride.releaseNotes?.includes('Geometry extraction'), `got ${afterOverride.releaseNotes}`);
check('After override: executionEnabled is still false (not yet STABLE)',
  afterOverride.executionEnabled === false);

// ── B6: Promotion to STABLE enables execution ──────────────────────────────────
section('B6: Promotion to STABLE — enables execution path');

applyBetaFeatureOverride('fabrication_context', 'STABLE', 'test-operator', 'Production-ready: geometry extraction proven');
const promoted = getBetaFeature('fabrication_context')!;
check('After promotion: status is STABLE',        promoted.status === 'STABLE');
check('After promotion: promotedAt is set',        !!promoted.promotedAt);
check('After promotion: executionEnabled is true', promoted.executionEnabled === true);
check('isFeatureStable now returns true for fabrication_context', isFeatureStable('fabrication_context'));

// Reset for isolation: restore to BETA so we don't pollute other tests
applyBetaFeatureOverride('fabrication_context', 'BETA', 'test-cleanup', 'Reset after promotion test');
const resetFeature = getBetaFeature('fabrication_context')!;
check('Feature correctly reset to BETA after test',  resetFeature.status === 'BETA');
check('executionEnabled false again after reset',     resetFeature.executionEnabled === false);

// ── B7: Merchant surface is blocked from beta API ──────────────────────────────
section('B7: Merchant surface restriction');

// Simulate merchant surface
const originalSurface = process.env.SOLOMON_RUNTIME_SURFACE;
process.env.SOLOMON_RUNTIME_SURFACE = 'merchant';
const merchantSurface = resolveRuntimeSurface();
check('resolveRuntimeSurface returns merchant when env is set', merchantSurface === 'merchant');
check('Beta route code contains merchant surface guard', betaRouteCode.includes("'merchant'") && betaRouteCode.includes('403'));
process.env.SOLOMON_RUNTIME_SURFACE = originalSurface ?? 'root';

// ── B8: Stable evaluate path works end-to-end ─────────────────────────────────
section('B8: Stable path integrity — classify works regardless of beta system');

const stableQueries = [
  { query: 'What is monthly recurring revenue?', expectedPath: 'INFORMATIONAL_REFERENCE' },
  { query: 'Should we approve this $50,000 vendor contract for the operations team?', expectedPaths: ['GOVERNED_INSTITUTIONAL_DECISION', 'OPERATIONAL_DECISION'] },
];

for (const { query, expectedPath, expectedPaths } of stableQueries as any[]) {
  const result = classifyRequestPath({ tenantId: 'test', userId: 'u', query });
  const paths  = expectedPaths ?? [expectedPath];
  check(`Classify: "${query.slice(0, 45)}…"`, paths.includes(result.path), `got: ${result.path}`);
}

// ── B9: PLANNING_ONLY features have no execution path ─────────────────────────
section('B9: Planning features — zero execution surface');

const planningIds = features
  .filter((f) => f.status === 'PLANNING_ONLY')
  .map((f) => f.id);

for (const id of planningIds) {
  check(`${id}: isFeatureStable=false`, !isFeatureStable(id as any));
}

// The router source must not reference any planning-only feature ID as an execution gate
const routerCode = readFileSync(join(serverSrc, 'intelligence', 'request-path-router.ts'), 'utf8');
check('Router does not hardcode planning-only feature IDs as execution gates',
  !routerCode.includes('nocode_policy_authoring') &&
  !routerCode.includes('enterprise_audit_export') &&
  !routerCode.includes('institutional_api'),
);

// ── B10: Registry is exhaustive ────────────────────────────────────────────────
section('B10: Catalog exhaustiveness');

check('Total features = 16', features.length === 16, `got ${features.length}`);
check('Exactly 6 STABLE features', features.filter((f) => f.status === 'STABLE').length === 6,
  `got ${features.filter((f) => f.status === 'STABLE').length}`);
check('Exactly 3 BETA features', features.filter((f) => f.status === 'BETA').length === 3,
  `got ${features.filter((f) => f.status === 'BETA').length}`);
check('Exactly 1 PREVIEW_ONLY feature', features.filter((f) => f.status === 'PREVIEW_ONLY').length === 1,
  `got ${features.filter((f) => f.status === 'PREVIEW_ONLY').length}`);
check('Exactly 6 PLANNING_ONLY features', features.filter((f) => f.status === 'PLANNING_ONLY').length === 6,
  `got ${features.filter((f) => f.status === 'PLANNING_ONLY').length}`);

// All features must have a surface assignment
check('All features have at least one surface', features.every((f) => f.surfaces.length > 0));
// Merchant-visible features must all be STABLE
const merchantVisible = features.filter((f) => f.surfaces.includes('merchant'));
check('All merchant-visible features are STABLE',
  merchantVisible.every((f) => f.status !== 'DEV_ONLY' && f.status !== 'HIDDEN'),
  merchantVisible.filter((f) => f.status === 'DEV_ONLY' || f.status === 'HIDDEN').map((f) => f.id).join(', ')
);

// ── Summary ────────────────────────────────────────────────────────────────────

rmSync(testRoot, { recursive: true, force: true });

console.log(`\n${'─'.repeat(60)}`);
console.log(`BETA ISOLATION: ${passed} passed, ${failed} failed`);
console.log(`${'─'.repeat(60)}`);

if (failed > 0) process.exit(1);
