/**
 * Constants — Centralised named values extracted from across the codebase.
 * Import from here rather than embedding magic values inline.
 * Do NOT change these values without verifying all downstream behavior.
 */

// ── Runtime version ───────────────────────────────────────────────────────────

export const RUNTIME_VERSION = '1.4.0';

// ── Escalation thresholds ─────────────────────────────────────────────────────
// Internal only — never surfaced to clients. Used by escalation-engine.ts.

export const HOLD_CONFIDENCE_THRESHOLD   = 0.55;
export const REVIEW_CONFIDENCE_THRESHOLD = 0.75;
export const STRICT_REVIEW_THRESHOLD     = 0.85;
export const RESTRICTED_HOLD_THRESHOLD   = 0.80;

// ── License mode strings ──────────────────────────────────────────────────────
// Canonical string values for SOLOMON_LICENSE_MODE env var.

export const LICENSE_MODE_DEMO       = 'DEMO_MODE'       as const;
export const LICENSE_MODE_EVALUATION = 'EVALUATION_MODE' as const;
export const LICENSE_MODE_FULL       = 'FULL_MODE'       as const;

// ── Update class / policy strings ────────────────────────────────────────────
// Canonical strings for UpdateClass and UpdatePolicy types.

export const UPDATE_CLASS_A = 'CLASS_A_SAFE'     as const;
export const UPDATE_CLASS_B = 'CLASS_B_GOVERNED' as const;
export const UPDATE_CLASS_C = 'CLASS_C_CORE'     as const;

export const UPDATE_POLICY_AUTO_APPLY       = 'AUTO_APPLY'       as const;
export const UPDATE_POLICY_NOTIFY_ONLY      = 'NOTIFY_ONLY'      as const;
export const UPDATE_POLICY_MANUAL_APPROVAL  = 'MANUAL_APPROVAL'  as const;

// ── Session limits (decisions per tenant per server run) ──────────────────────
// Used by entitlement-engine.ts. FULL_MODE is effectively unlimited (Infinity).

export const SESSION_LIMIT_DEMO       = 5;
export const SESSION_LIMIT_EVALUATION = 20;
export const SESSION_LIMIT_FULL       = Infinity;

