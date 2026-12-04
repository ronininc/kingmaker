/**
 * Publish Workflow
 *
 * Governed promotion of a feature from internal beta to customer-accessible surface.
 *
 * Architecture:
 *   PROMOTION (beta-features.ts)  — changes feature status in the registry (BETA → STABLE)
 *   PUBLISH   (this module)       — formal act of opening a STABLE feature to customers
 *
 * The two are deliberately separate:
 *   A feature can be STABLE (executes on the stable path) without being published
 *   (not yet formally opened to the merchant surface with a publish receipt).
 *
 * Publish flow:
 *   1. Feature selection — identify target feature by ID
 *   2. Readiness check   — feature must pass all gates before a record is created
 *   3. Stable promotion  — if not yet STABLE, applyBetaFeatureOverride to STABLE
 *   4. Runtime registration — publish record written to DB (immutable)
 *   5. Publish receipt   — full PublishRecord returned to caller
 */

import { randomUUID } from 'node:crypto';
import type { BetaFeatureId, PublishRecord, PublishReadinessCheck } from '../../../contracts/types.js';
import { getBetaFeature, applyBetaFeatureOverride } from './beta-features.js';
import { getDb, withFailClosed } from '../storage/db.js';
import { getBuildIdentity } from '../utils/build-identity.js';

// ── Readiness gates ───────────────────────────────────────────────────────────

function checkFeatureExists(id: BetaFeatureId): PublishReadinessCheck {
  const feature = getBetaFeature(id);
  return {
    name:   'feature_registered',
    passed: feature !== null,
    detail: feature ? `Feature "${feature.name}" found in registry` : `No feature with id="${id}"`,
  };
}

function checkNotPlanningOnly(id: BetaFeatureId): PublishReadinessCheck {
  const feature = getBetaFeature(id);
  const blocked = feature?.status === 'PLANNING_ONLY';
  return {
    name:   'not_planning_only',
    passed: !blocked,
    detail: blocked
      ? `Feature is PLANNING_ONLY — nothing runnable exists yet`
      : `Feature status is ${feature?.status ?? 'unknown'} (not blocked)`,
  };
}

function checkExecutionEnabled(id: BetaFeatureId): PublishReadinessCheck {
  const feature = getBetaFeature(id);
  const enabled = feature?.executionEnabled === true;
  return {
    name:   'execution_enabled',
    passed: enabled,
    detail: enabled
      ? `executionEnabled=true — feature runs on the stable path`
      : `executionEnabled=false — promote to STABLE first`,
  };
}

function checkNotAlreadyPublished(id: BetaFeatureId): PublishReadinessCheck {
  const db = getDb();
  const existing = db.prepare(
    `SELECT id, publishedAt FROM publish_records WHERE featureId = ? ORDER BY publishedAt DESC LIMIT 1`
  ).get(id) as { id: string; publishedAt: string } | undefined;

  if (!existing) {
    return { name: 'publish_history', passed: true, detail: 'No prior publish record — first publish' };
  }
  // Re-publish is allowed (feature may have been updated since last publish)
  return {
    name:   'publish_history',
    passed: true,
    detail: `Previously published at ${existing.publishedAt} — this is a re-publish`,
  };
}

function checkSurfaceAssignment(id: BetaFeatureId): PublishReadinessCheck {
  const feature = getBetaFeature(id);
  const hasSurfaces = (feature?.surfaces?.length ?? 0) > 0;
  return {
    name:   'surface_assignment',
    passed: hasSurfaces,
    detail: hasSurfaces
      ? `Surfaces: ${feature!.surfaces.join(', ')}`
      : `Feature has no surface assignments — add at least one surface`,
  };
}

// ── Core publish logic ────────────────────────────────────────────────────────

export interface PublishOptions {
  featureId:    BetaFeatureId;
  operatorId:   string;
  releaseNotes: string;
  /** If true and feature is not yet STABLE, promote it to STABLE as part of publish. */
  promoteIfNeeded?: boolean;
}

export interface PublishResult {
  ok:      boolean;
  record?: PublishRecord;
  blocked?: PublishReadinessCheck[];
  error?:  string;
}

export function publishFeature(opts: PublishOptions): PublishResult {
  const { featureId, operatorId, releaseNotes, promoteIfNeeded = false } = opts;

  // ── Readiness checks ──────────────────────────────────────────────────────
  const checks: PublishReadinessCheck[] = [
    checkFeatureExists(featureId),
    checkNotPlanningOnly(featureId),
    checkSurfaceAssignment(featureId),
    checkNotAlreadyPublished(featureId),
  ];

  // Promote if allowed and needed, then recheck executionEnabled
  const featureBeforePromotion = getBetaFeature(featureId);
  if (promoteIfNeeded && featureBeforePromotion && featureBeforePromotion.status !== 'STABLE') {
    applyBetaFeatureOverride(featureId, 'STABLE', operatorId, releaseNotes);
  }

  checks.push(checkExecutionEnabled(featureId));

  const failed = checks.filter((c) => !c.passed);
  if (failed.length > 0) {
    return { ok: false, blocked: failed };
  }

  // ── Create publish record ─────────────────────────────────────────────────
  const feature    = getBetaFeature(featureId)!;
  const buildIdent = getBuildIdentity();
  const now        = new Date().toISOString();

  const record: PublishRecord = {
    id:              randomUUID(),
    featureId,
    featureName:     feature.name,
    publishedAt:     now,
    publishedBy:     operatorId,
    fromStatus:      featureBeforePromotion?.status ?? feature.status,
    surfaces:        feature.surfaces as string[],
    readinessChecks: checks,
    releaseNotes,
    buildId:         buildIdent.runtimeMode === 'packaged' ? buildIdent.buildId : null,
  };

  withFailClosed('publishFeature.recordPublishReceipt', () => {
    const db = getDb();
    db.prepare(`
      INSERT INTO publish_records
        (id, featureId, featureName, publishedAt, publishedBy, fromStatus, surfaces, readinessChecks, releaseNotes, buildId)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      record.id,
      record.featureId,
      record.featureName,
      record.publishedAt,
      record.publishedBy,
      record.fromStatus,
      JSON.stringify(record.surfaces),
      JSON.stringify(record.readinessChecks),
      record.releaseNotes,
      record.buildId ?? null,
    );
  });

  return { ok: true, record };
}

// ── Query helpers ──────────────────────────────────────────────────────────────

interface PublishRow {
  id: string; featureId: string; featureName: string; publishedAt: string;
  publishedBy: string; fromStatus: string; surfaces: string;
  readinessChecks: string; releaseNotes: string; buildId: string | null;
}

function rowToRecord(row: PublishRow): PublishRecord {
  return {
    id:              row.id,
    featureId:       row.featureId as BetaFeatureId,
    featureName:     row.featureName,
    publishedAt:     row.publishedAt,
    publishedBy:     row.publishedBy,
    fromStatus:      row.fromStatus as PublishRecord['fromStatus'],
    surfaces:        JSON.parse(row.surfaces),
    readinessChecks: JSON.parse(row.readinessChecks),
    releaseNotes:    row.releaseNotes,
    buildId:         row.buildId,
  };
}

export function listPublishRecords(featureId?: BetaFeatureId): PublishRecord[] {
  const db = getDb();
  const rows = featureId
    ? db.prepare('SELECT * FROM publish_records WHERE featureId = ? ORDER BY publishedAt DESC').all(featureId) as unknown as PublishRow[]
    : db.prepare('SELECT * FROM publish_records ORDER BY publishedAt DESC').all() as unknown as PublishRow[];
  return rows.map(rowToRecord);
}

export function getLatestPublishRecord(featureId: BetaFeatureId): PublishRecord | null {
  const db = getDb();
  const row = db.prepare(
    'SELECT * FROM publish_records WHERE featureId = ? ORDER BY publishedAt DESC LIMIT 1'
  ).get(featureId) as PublishRow | undefined;
  return row ? rowToRecord(row) : null;
}

