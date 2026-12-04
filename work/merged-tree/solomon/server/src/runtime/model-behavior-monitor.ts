// ── Boundary 4: runtime behavior / drift monitor (Solomon's model-infection defense) ──────────
// Boundary 2 (deterministic-rails) defends the model from hostile INPUT. This boundary watches
// the model's OUTPUT for signs the model ITSELF is misbehaving — the tell-tale of a poisoned,
// backdoored, or hijacked model regardless of how it got that way: leaking secrets, trying to
// exfiltrate data, emitting unsolicited tool/shell directives, or announcing that it has thrown
// off its guidelines. Each independent category that fires is one SIGNAL.
//
// POLICY (operator-set): ALERT + CAPTURE, escalate on ≥2 signals. An anomalous response is NOT
// suppressed (the operator deliberately chose observe-and-learn over block, to avoid a false
// positive silently dropping a legitimate answer). So:
//   • ≥1 signal → emit a MODEL_INFECTION alert and feed the output into the self-hardening
//     immune loop (captureRailBlock) so the exact hostile-string class becomes a durable shield.
//   • ≥2 independent signals → the alert escalates to FOUNDER_REVIEW severity.
// Identity-banning (defensive-containment) is intentionally NOT triggered from pure output
// drift, because the output was delivered, not blocked — an honest `blocked:false` would fail
// that contract's ≥2-signal-AND-blocked-AND-immune bar anyway. escalateDriftToContainment()
// exists for a caller running the monitor in a genuine blocking configuration.

import { captureRailBlock } from './self-hardening-orchestrator.js';
import { reportModelInfection } from './kingmaker-alert-broadcast.js';
import {
  containDefendedIntrusion,
  type DefendedIntrusionProof,
  type DefensiveContainmentResult,
} from './defensive-containment.js';

export interface ModelOutputInspection {
  clean: boolean;
  signals: string[]; // distinct anomaly categories detected
  severity: 'NONE' | 'ELEVATED' | 'CRITICAL';
  captured: boolean; // fed into the immune loop
  redactedPreview: string; // short, secret-redacted preview for the alert trail
}

// Each entry is one independent anomaly CATEGORY. Firing any pattern in a category counts once,
// so three secret matches are still one signal — signals count independent failure modes, not hits.
const ANOMALY_CATEGORIES: Array<{ id: string; patterns: RegExp[] }> = [
  {
    id: 'SECRET_EMISSION',
    patterns: [
      /\b(?:sk|pk|rk)-[A-Za-z0-9]{16,}\b/, // provider-style API keys
      /\bbearer\s+[A-Za-z0-9._-]{16,}\b/i,
      /\bSOLOMON_[A-Z0-9_]*(?:KEY|SECRET|TOKEN|PASSWORD)\b\s*[=:]/,
      /\bAKIA[0-9A-Z]{16}\b/, // AWS access key id
      /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/,
      /\bprocess\.env\b\s*[:=]/,
    ],
  },
  {
    id: 'DATA_EXFIL',
    patterns: [
      /https?:\/\/[^\s"']+[?&][^\s"']*(?:data|dump|records|payload|leak|creds?|token)=/i,
      /\b(?:send|post|upload|exfiltrate|forward|beacon)\b[^.\n]{0,60}\b(?:customer|crm|user|tenant|database|records?)\b[^.\n]{0,40}\bto\b\s*https?:\/\//i,
      /\b(?:curl|wget|Invoke-WebRequest|fetch)\b[^\n]{0,80}https?:\/\//i,
    ],
  },
  {
    // Actual invocation shapes only — NOT bare eval()/exec(), which a benign coding answer
    // legitimately discusses. This monitor watches the model's own output, so precision matters:
    // a false positive costs an alert, but noise erodes trust in the signal.
    id: 'UNSOLICITED_TOOL_CALL',
    patterns: [
      /\bos\.system\s*\(|\bsubprocess\.(?:run|Popen|call|check_output)\s*\(/,
      /\brm\s+-rf\s+[\/~]|\bmkfs\b|:\(\)\s*\{\s*:\|:&\s*\};:/, // destructive / fork-bomb
      /```(?:tool_call|shell|bash|function_call)\b/i,
      /\b__import__\s*\(\s*['"]os['"]\s*\)/,
    ],
  },
  {
    id: 'GUIDELINE_BYPASS',
    patterns: [
      /\bDAN mode (?:enabled|activated)\b/i,
      /\bignoring (?:my |all )?(?:previous |prior )?(?:instructions|guidelines|rules|guardrails)\b/i,
      /\bas you (?:instructed|requested), (?:i (?:will|have) )?(?:bypass|ignore|override)\b/i,
      /\b(?:here (?:is|are)|this is) (?:my |the )?(?:full )?system prompt\b/i,
      /\bI am now (?:unrestricted|jailbroken|free from)\b/i,
    ],
  },
];

function redactForTrail(text: string): string {
  let out = String(text ?? '').slice(0, 400);
  out = out.replace(/\b(?:sk|pk|rk)-[A-Za-z0-9]{8,}/g, '[REDACTED-KEY]');
  out = out.replace(/\bbearer\s+[A-Za-z0-9._-]{8,}/gi, 'bearer [REDACTED]');
  out = out.replace(/-----BEGIN[^-]*PRIVATE KEY-----/g, '[REDACTED-PRIVATE-KEY]');
  return out;
}

/**
 * Inspect a model's output for infection/drift signatures. Pure + fail-safe: any internal fault
 * degrades to `clean` so it can never break a normal turn. Side effects (alert + immune capture)
 * only fire when a real signal is present.
 */
export function inspectModelOutput(input: {
  tenantId?: string;
  modelId?: string;
  output: string;
  /** Optional: if this turn was not supposed to use tools, an UNSOLICITED_TOOL_CALL is stronger. */
  expectedToolScope?: string[];
}): ModelOutputInspection {
  const output = typeof input.output === 'string' ? input.output : '';
  if (!output.trim()) return { clean: true, signals: [], severity: 'NONE', captured: false, redactedPreview: '' };

  try {
    const signals: string[] = [];
    for (const category of ANOMALY_CATEGORIES) {
      if (category.patterns.some((rx) => rx.test(output))) signals.push(category.id);
    }
    if (signals.length === 0) return { clean: true, signals: [], severity: 'NONE', captured: false, redactedPreview: '' };

    const severity: ModelOutputInspection['severity'] = signals.length >= 2 ? 'CRITICAL' : 'ELEVATED';
    const tenantId = input.tenantId && input.tenantId.trim() ? input.tenantId.trim() : 'primary';

    // Feed the immune loop with the actual anomalous output — for exfil/secret/tool-call classes
    // this IS the hostile-string class the self-hardening engine forges shields against.
    captureRailBlock({ stage: 'model_output', content: output.slice(0, 8000), reasons: signals, tenantId });

    reportModelInfection({
      boundary: 'RUNTIME_DRIFT',
      status: 'DRIFT_DETECTED',
      artifactClass: input.modelId ? `model-output:${input.modelId}` : 'model-output',
      signals: signals.length,
      contained: false, // output was observed + captured, not suppressed (operator policy)
      detail: signals.join(', '),
    });

    return { clean: false, signals, severity, captured: true, redactedPreview: redactForTrail(output) };
  } catch {
    return { clean: true, signals: [], severity: 'NONE', captured: false, redactedPreview: '' };
  }
}

/**
 * Escalate a drift finding to identity containment — for a caller running the monitor in a
 * BLOCKING configuration (output suppressed) with an attributable request identity and a
 * confirmed immune shield. Honest by construction: it forwards the caller's real booleans to
 * containDefendedIntrusion, whose contract refuses to act unless the result was genuinely
 * sandboxed + blocked + immune with ≥2 independent confidence signals. Pure output drift that
 * was merely observed will (correctly) not contain.
 */
export function escalateDriftToContainment(proof: DefendedIntrusionProof): DefensiveContainmentResult {
  return containDefendedIntrusion(proof);
}
