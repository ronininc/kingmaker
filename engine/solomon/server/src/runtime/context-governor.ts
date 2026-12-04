/**
 * Context Governor — Classifies and governs all decision inputs.
 *
 * Every input is labeled with source, type, confidence, and allowed_influence.
 * The decision engine ONLY uses inputs where allowed_influence === true.
 *
 * Rules:
 *   - financial  → can influence verdict (source: user or crm)
 *   - behavioral → can influence verdict (source: crm)
 *   - inferred   → adjusts confidence ONLY — cannot change verdict direction
 *   - personal   → restricted by default — cannot influence verdict
 *   - unknown    → cannot influence verdict
 *
 * Audit output:
 *   - result.allowed  → list of inputs that influenced the decision
 *   - result.ignored  → list of inputs rejected with reason
 */

import type { DecisionRequest, EnrichedContext } from '../../../contracts/types.js';
import type { NormalizedInput } from './input-normalizer.js';

export type ContextSource = 'user' | 'crm' | 'public' | 'inferred';
export type ContextType   = 'financial' | 'behavioral' | 'inferred' | 'personal';

export interface GovernedContextItem {
  label:             string;
  value:             unknown;
  source:            ContextSource;
  type:              ContextType;
  confidence:        number;
  allowed_influence: boolean;
  ignore_reason?:    string;  // present only when allowed_influence === false
}

export interface ContextGovernanceResult {
  allowed: GovernedContextItem[];  // inputs that may influence decision
  ignored: GovernedContextItem[];  // inputs rejected from decision influence
}

function classifyPdsMetricType(key: string): ContextType {
  if (/(revenue|arr|mrr|cash|spend|budget|cost|expense|profit|margin|cac|ltv|runway|payback)/i.test(key)) {
    return 'financial';
  }
  return 'behavioral';
}

function classifyStorageMetricType(key: string): ContextType {
  return classifyPdsMetricType(key);
}

export function classifyContext(
  request:    DecisionRequest,
  normalized: NormalizedInput,
  enriched:   EnrichedContext,
): ContextGovernanceResult {
  const items: GovernedContextItem[] = [];

  // ── User-provided financial inputs (allowed) ───────────────────────────────
  if (normalized.spend_current !== null) {
    items.push({
      label: 'spend_current',
      value: normalized.spend_current,
      source: 'user',
      type: 'financial',
      confidence: 0.95,
      allowed_influence: true,
    });
  }

  if (normalized.spend_target !== null) {
    items.push({
      label: 'spend_target',
      value: normalized.spend_target,
      source: 'user',
      type: 'financial',
      confidence: 0.95,
      allowed_influence: true,
    });
  }

  if (normalized.payback_days !== null) {
    items.push({
      label: 'payback_days',
      value: normalized.payback_days,
      source: 'user',
      type: 'financial',
      confidence: 0.95,
      allowed_influence: true,
    });
  }

  if (normalized.runway_months !== null) {
    items.push({
      label: 'runway_months',
      value: normalized.runway_months,
      source: 'user',
      type: 'financial',
      confidence: 0.95,
      allowed_influence: true,
    });
  }

  if (normalized.cac_status !== 'unknown') {
    items.push({
      label: 'cac_status',
      value: normalized.cac_status,
      source: 'user',
      type: 'financial',
      confidence: normalized.cac_status === 'validated' ? 0.90 : 0.85,
      allowed_influence: true,
    });
  }

  if (request.declaredValue !== undefined && request.declaredValue > 0) {
    items.push({
      label: 'declared_value',
      value: request.declaredValue,
      source: 'user',
      type: 'financial',
      confidence: 0.99,
      allowed_influence: true,
    });
  }

  if (request.governanceMode) {
    items.push({
      label: 'governance_mode',
      value: request.governanceMode,
      source: 'user',
      type: 'behavioral',
      confidence: 1.0,
      allowed_influence: true,
    });
  }

  if (request.tags && request.tags.length > 0) {
    items.push({
      label: 'request_tags',
      value: request.tags,
      source: 'user',
      type: 'behavioral',
      confidence: 0.90,
      allowed_influence: true,
    });
  }

  // ── CRM-sourced context (allowed when successful) ─────────────────────────
  for (const src of enriched.sources.filter((s) => s.success)) {
    if (src.data.revenue !== undefined) {
      items.push({
        label: `crm_revenue_${src.name}`,
        value: src.data.revenue,
        source: 'crm',
        type: 'financial',
        confidence: 0.80,
        allowed_influence: true,
      });
    }
    if (src.data.riskScore !== undefined) {
      items.push({
        label: `crm_risk_score_${src.name}`,
        value: src.data.riskScore,
        source: 'crm',
        type: 'behavioral',
        confidence: 0.70,
        allowed_influence: true,
      });
    }
    if (src.data.customerTier !== undefined) {
      items.push({
        label: `crm_customer_tier_${src.name}`,
        value: src.data.customerTier,
        source: 'crm',
        type: 'behavioral',
        confidence: 0.75,
        allowed_influence: true,
      });
    }
  }

  // ── Inferred context (ignored from verdict — confidence adjustment only) ───
  // Decision type is inferred from query text — not user-declared.
  // It routes decision logic but cannot override financial hard rules.
  const pdsLatest = enriched.customFields['pds_numeric_latest'];
  if (pdsLatest && typeof pdsLatest === 'object' && !Array.isArray(pdsLatest)) {
    for (const [key, value] of Object.entries(pdsLatest as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b))) {
      if (typeof value !== 'number') continue;
      items.push({
        label: `pds_latest_${key}`,
        value,
        source: 'crm',
        type: classifyPdsMetricType(key),
        confidence: 0.82,
        allowed_influence: true,
      });
    }
  }

  const pdsAverage = enriched.customFields['pds_numeric_average'];
  if (pdsAverage && typeof pdsAverage === 'object' && !Array.isArray(pdsAverage)) {
    for (const [key, value] of Object.entries(pdsAverage as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b))) {
      if (typeof value !== 'number') continue;
      items.push({
        label: `pds_average_${key}`,
        value,
        source: 'crm',
        type: classifyPdsMetricType(key),
        confidence: 0.76,
        allowed_influence: true,
      });
    }
  }

  const pdsMetadataKeys = ['pds_record_count', 'pds_source_labels', 'pds_schema_names', 'pds_latest_ingestion_at'] as const;
  for (const key of pdsMetadataKeys) {
    if (enriched.customFields[key] === undefined) continue;
    items.push({
      label: key,
      value: enriched.customFields[key],
      source: 'crm',
      type: 'inferred',
      confidence: 1.0,
      allowed_influence: false,
      ignore_reason: 'pds_metadata_only_not_direct_decision_signal',
    });
  }

  if (enriched.customFields['pds_recent_records'] !== undefined) {
    items.push({
      label: 'pds_recent_records',
      value: '[structured historical reference]',
      source: 'crm',
      type: 'personal',
      confidence: 0.7,
      allowed_influence: false,
      ignore_reason: 'structured_history_exposed_for_reference_but_not_direct_rule_input',
    });
  }

  for (const [key, value] of Object.entries(enriched.customFields).sort(([a], [b]) => a.localeCompare(b))) {
    const latestMatch = key.match(/^storage_(.+)_latest_numeric$/);
    if (latestMatch && value && typeof value === 'object' && !Array.isArray(value)) {
      const namespace = latestMatch[1];
      for (const [metric, metricValue] of Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b))) {
        if (typeof metricValue !== 'number') continue;
        items.push({
          label: `storage_${namespace}_latest_${metric}`,
          value: metricValue,
          source: 'crm',
          type: classifyStorageMetricType(metric),
          confidence: 0.8,
          allowed_influence: true,
        });
      }
      continue;
    }

    const averageMatch = key.match(/^storage_(.+)_average_numeric$/);
    if (averageMatch && value && typeof value === 'object' && !Array.isArray(value)) {
      const namespace = averageMatch[1];
      for (const [metric, metricValue] of Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b))) {
        if (typeof metricValue !== 'number') continue;
        items.push({
          label: `storage_${namespace}_average_${metric}`,
          value: metricValue,
          source: 'crm',
          type: classifyStorageMetricType(metric),
          confidence: 0.74,
          allowed_influence: true,
        });
      }
      continue;
    }

    const rowCountMatch = key.match(/^storage_(.+)_row_count$/);
    if (rowCountMatch) {
      items.push({
        label: key,
        value,
        source: 'crm',
        type: 'inferred',
        confidence: 1.0,
        allowed_influence: false,
        ignore_reason: 'storage_metadata_only_not_direct_decision_signal',
      });
    }
  }

  items.push({
    label: 'decision_type_inferred',
    value: normalized.decision_type,
    source: 'inferred',
    type: 'inferred',
    confidence: 0.85,
    allowed_influence: false,
    ignore_reason: 'inferred_type_adjusts_routing_only_not_verdict',
  });

  // Missing and ambiguity metadata — informational, not a decision input
  if (normalized.missing_fields.length > 0) {
    items.push({
      label: 'missing_fields',
      value: normalized.missing_fields,
      source: 'inferred',
      type: 'inferred',
      confidence: 1.0,
      allowed_influence: false,
      ignore_reason: 'metadata_only_not_a_decision_input',
    });
  }

  // ── Personal data — restricted from decision influence ────────────────────
  // userId is required for audit and chain integrity but must NOT influence verdict.
  items.push({
    label: 'userId',
    value: '[redacted]',   // value omitted from governance output — audit trail only
    source: 'user',
    type: 'personal',
    confidence: 1.0,
    allowed_influence: false,
    ignore_reason: 'personal_data_restricted_from_decision_influence',
  });

  const allowed = items.filter((i) => i.allowed_influence);
  const ignored = items.filter((i) => !i.allowed_influence);

  return { allowed, ignored };
}

