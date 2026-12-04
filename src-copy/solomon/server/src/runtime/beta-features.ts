/**
 * Beta Feature Registry
 *
 * Single source of truth for every feature in Solomon — stable and in-development.
 *
 * Architecture:
 *   CANONICAL DEFINITION  — static TypeScript objects here (what a feature IS)
 *   MUTABLE STATUS        — beta_feature_overrides DB table (what a feature IS NOW)
 *
 * Promotion model:
 *   Feature status moves from BETA → STABLE via applyBetaFeatureOverride().
 *   This is a DB row update — no rebuild, no repo split, no second binary.
 *
 * Surfaces:
 *   - merchant: packaged customer runtime — stable features only
 *   - operator: internal ops runtime — stable + beta portal visible
 *   - root:     authority surface — stable + beta portal + promotion controls
 */

import type { BetaFeatureId, BetaFeatureRecord, BetaFeatureStatus } from '../../../contracts/types.js';
import { getDb, withFailClosed } from '../storage/db.js';

// ── Canonical feature catalog ─────────────────────────────────────────────────
// Add new features here. Status here is the DEFAULT — overrides come from the DB.

const FEATURE_CATALOG: Omit<BetaFeatureRecord, 'promotedAt' | 'overriddenAt' | 'overriddenBy'>[] = [
  // ── Fully stable production systems ────────────────────────────────────────
  {
    id:               'core_decision_engine',
    name:             'Core Decision Engine',
    description:      'Governed decision evaluation pipeline: policy engine, verdict, doctrine, escalation, audit ledger, and certificate generation.',
    status:           'STABLE',
    category:         'governance',
    surfaces:         ['merchant', 'operator', 'root'],
    releaseNotes:     'Foundational runtime. All governance, audit, and compliance flows run through this.',
    executionEnabled: true,
  },
  {
    id:               'review_queue',
    name:             'Review Queue',
    description:      'Escalated decisions waiting for human approval before execution. Operator-only interface.',
    status:           'STABLE',
    category:         'governance',
    surfaces:         ['operator', 'root'],
    releaseNotes:     'Full approval chain: escalation detection, reviewer assignment, ledger-anchored approval events.',
    executionEnabled: true,
  },
  {
    id:               'replay_engine',
    name:             'Replay Engine',
    description:      'Deterministic replay of past decisions for audit, drift detection, and regression testing.',
    status:           'STABLE',
    category:         'governance',
    surfaces:         ['operator', 'root'],
    releaseNotes:     'Compares framework and policyStatus across replay runs. Verdict excluded (enforcement layers differ).',
    executionEnabled: true,
  },
  {
    id:               'certificate_export',
    name:             'Certificate Export',
    description:      'Signed decision certificates in JSON, CSV, and PDF formats for audit and compliance delivery.',
    status:           'STABLE',
    category:         'governance',
    surfaces:         ['operator', 'root'],
    releaseNotes:     'PDFKit-generated reports with hash-chained integrity verification.',
    executionEnabled: true,
  },
  {
    id:               'upload_context_analysis',
    name:             'Upload Context Analysis',
    description:      'Uploaded spreadsheet/document business analysis. Routes to UPLOADED_CONTEXT_ANALYSIS, bypasses informational boilerplate.',
    status:           'STABLE',
    category:         'routing',
    surfaces:         ['merchant', 'operator', 'root'],
    releaseNotes:     'detectUploadAnalysisIntent + pre-routing override in evaluate.ts. 5-section structured business analysis with honest missing-data path.',
    executionEnabled: true,
  },
  {
    id:               'universal_ingestion',
    name:             'Universal File Ingestion',
    description:      'Three-capability ingestion pipeline: TEXT_EXTRACTABLE (CSV, XLSX, JSON, TXT, MD, PDF, DOCX, XML, RTF), METADATA_EXTRACTABLE (PNG, JPG, STL, OBJ, DXF, STEP), CATALOGED_ONLY (everything else).',
    status:           'STABLE',
    category:         'ingestion',
    surfaces:         ['merchant', 'operator', 'root'],
    releaseNotes:     'SHA-256 duplicate detection, async extraction, structuredMetadata JSON column, PARTIALLY_EXTRACTED status for binary metadata.',
    executionEnabled: true,
  },

  // ── Beta — built and working, gated from stable customer path ──────────────
  {
    id:               'fabrication_workflow',
    name:             'Fabrication Beta Workflow',
    description:      'Stateful, multi-gate enterprise fabrication planning. Receives a concept, checks file sufficiency, gates market search permission, gates execution, and produces structured output artifacts (plan, BOM, sourcing matrix, risk register, readiness report).',
    status:           'BETA',
    category:         'fabrication',
    surfaces:         ['operator', 'root'],
    releaseNotes:     'Three-gate state machine: file sufficiency → market search approval → execution gate. Outputs derived from uploaded files only — no fabricated values where data is absent.',
    executionEnabled: false,
  },
  {
    id:               'fabrication_context',
    name:             'Fabrication File Context',
    description:      'Geometry metadata extraction from manufacturing files (STL, OBJ, DXF, STEP). Extracts triangle counts, dimensions, and fabrication-relevant signals. Contributes to shared context block.',
    status:           'BETA',
    category:         'fabrication',
    surfaces:         ['operator', 'root'],
    releaseNotes:     'Binary header scan extracts useful metadata even when full text extraction is not possible. structuredMetadata.fabricationRelevant=true triggers dedicated context block.',
    executionEnabled: false,
  },
  {
    id:               'multi_connector_synthesis',
    name:             'Multi-Connector Synthesis',
    description:      'Route the same decision query to multiple configured providers simultaneously and synthesize a composite response with divergence detection.',
    status:           'BETA',
    category:         'connector',
    surfaces:         ['operator', 'root'],
    releaseNotes:     'Infrastructure and provider abstraction exists. Synthesis and divergence scoring are under development.',
    executionEnabled: false,
  },

  // ── Preview — UI scaffolded, logic not yet wired to stable path ─────────────
  {
    id:               'visual_replay_ui',
    name:             'Visual Replay Timeline',
    description:      'Interactive timeline view of decision replay runs — shows divergence points, framework changes, and verdict drift across time.',
    status:           'PREVIEW_ONLY',
    category:         'ui',
    surfaces:         ['operator', 'root'],
    releaseNotes:     'Replay API exists. Visual timeline component is in development.',
    executionEnabled: false,
  },

  // ── Planning — documented intent, nothing runnable yet ─────────────────────
  {
    id:               'nocode_policy_authoring',
    name:             'No-Code Policy Authoring',
    description:      'Visual policy editor for governance rules — build and modify policy sets without writing TypeScript.',
    status:           'PLANNING_ONLY',
    category:         'governance',
    surfaces:         ['operator', 'root'],
    releaseNotes:     null,
    executionEnabled: false,
  },
  {
    id:               'enterprise_audit_export',
    name:             'Enterprise Audit Export',
    description:      'Bulk export of full audit trails in enterprise-compatible formats (SOC2, ISO 27001 ready).',
    status:           'PLANNING_ONLY',
    category:         'governance',
    surfaces:         ['operator', 'root'],
    releaseNotes:     null,
    executionEnabled: false,
  },
  {
    id:               'institutional_api',
    name:             'Institutional API Layer',
    description:      'B2B API surface for institutional customers — programmatic decision intake, outcome recording, and audit trail access.',
    status:           'PLANNING_ONLY',
    category:         'connector',
    surfaces:         ['operator', 'root'],
    releaseNotes:     null,
    executionEnabled: false,
  },
  {
    id:               'local_model_inference',
    name:             'On-Device Private Inference',
    description:      'Run decision reasoning fully on-device with a local model — no data leaves the machine. Zero-dependency safe-local operation.',
    status:           'PLANNING_ONLY',
    category:         'inference',
    surfaces:         ['operator', 'root'],  // will open to merchant surface on promotion
    releaseNotes:     null,
    executionEnabled: false,
  },
  {
    id:               'fabrication_execution_adapter',
    name:             'Fabrication Execution Adapter',
    description:      'Direct execution adapter for CNC controllers, ERP systems, and manufacturing execution systems under fabrication-core governance.',
    status:           'PLANNING_ONLY',
    category:         'fabrication',
    surfaces:         ['operator', 'root'],
    releaseNotes:     null,
    executionEnabled: false,
  },
  {
    id:               'multi_model_comparison',
    name:             'Multi-Model Decision Comparison',
    description:      'Side-by-side comparison of decision outputs across different AI models — highlights reasoning divergence and confidence differences.',
    status:           'PLANNING_ONLY',
    category:         'inference',
    surfaces:         ['operator', 'root'],
    releaseNotes:     null,
    executionEnabled: false,
  },
];

// ── DB override layer ─────────────────────────────────────────────────────────

interface OverrideRow {
  featureId:    string;
  status:       string;
  overriddenAt: string;
  overriddenBy: string;
  promotedAt:   string | null;
  releaseNotes: string | null;
}

function loadOverrides(): Map<string, OverrideRow> {
  const db = getDb();
  const rows = db.prepare('SELECT * FROM beta_feature_overrides').all() as unknown as OverrideRow[];
  const map = new Map<string, OverrideRow>();
  for (const row of rows) map.set(row.featureId, row);
  return map;
}

// ── Public API ────────────────────────────────────────────────────────────────

/**
 * Returns all features with DB overrides merged in.
 * STABLE features come first, then by status severity, then alphabetically.
 */
export function listBetaFeatures(): BetaFeatureRecord[] {
  const overrides = loadOverrides();

  const features: BetaFeatureRecord[] = FEATURE_CATALOG.map((canonical) => {
    const override = overrides.get(canonical.id);
    return {
      ...canonical,
      status:       (override?.status as BetaFeatureStatus) ?? canonical.status,
      promotedAt:   override?.promotedAt ?? null,
      overriddenAt: override?.overriddenAt ?? null,
      overriddenBy: override?.overriddenBy ?? null,
      releaseNotes: override?.releaseNotes ?? canonical.releaseNotes ?? null,
      executionEnabled: override
        ? override.status === 'STABLE'
        : canonical.executionEnabled,
    };
  });

  const ORDER: Record<BetaFeatureStatus, number> = {
    STABLE:               0,
    READY_FOR_PROMOTION:  1,
    BETA:                 2,
    PREVIEW_ONLY:         3,
    NOT_PRODUCTION_READY: 4,
    EXECUTION_BLOCKED:    5,
    PLANNING_ONLY:        6,
  };

  return features.sort((a, b) => {
    const diff = ORDER[a.status] - ORDER[b.status];
    return diff !== 0 ? diff : a.name.localeCompare(b.name);
  });
}

/**
 * Returns a single feature record by ID, or null if not found.
 */
export function getBetaFeature(id: BetaFeatureId): BetaFeatureRecord | null {
  return listBetaFeatures().find((f) => f.id === id) ?? null;
}

/**
 * Apply a status override to a feature.
 *
 * Promotion to STABLE:  sets executionEnabled=true, records promotedAt.
 * Any other transition: records overriddenAt without touching promotedAt.
 *
 * This is the ONLY mechanism for changing feature status — no env vars, no config files.
 */
export function applyBetaFeatureOverride(
  featureId: BetaFeatureId,
  newStatus: BetaFeatureStatus,
  operatorId: string,
  releaseNotes?: string,
): BetaFeatureRecord {
  return withFailClosed('applyBetaFeatureOverride', () => {
    const canonical = FEATURE_CATALOG.find((f) => f.id === featureId);
    if (!canonical) {
      throw new Error(`FAIL_CLOSED: Unknown beta feature: ${featureId}`);
    }

    const db   = getDb();
    const now  = new Date().toISOString();
    const isPromotion = newStatus === 'STABLE';

    db.prepare(`
      INSERT INTO beta_feature_overrides
        (featureId, status, overriddenAt, overriddenBy, promotedAt, releaseNotes)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(featureId) DO UPDATE SET
        status       = excluded.status,
        overriddenAt = excluded.overriddenAt,
        overriddenBy = excluded.overriddenBy,
        promotedAt   = CASE WHEN excluded.status = 'STABLE' THEN excluded.promotedAt ELSE promotedAt END,
        releaseNotes = COALESCE(excluded.releaseNotes, releaseNotes)
    `).run(
      featureId,
      newStatus,
      now,
      operatorId,
      isPromotion ? now : null,
      releaseNotes ?? null,
    );

    return getBetaFeature(featureId)!;
  });
}

/**
 * Returns true if a feature is currently active on the stable execution path.
 * Safe to call from routing/evaluation code — fast single-row DB lookup.
 */
export function isFeatureStable(id: BetaFeatureId): boolean {
  const feature = getBetaFeature(id);
  return feature?.executionEnabled === true;
}

