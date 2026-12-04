import type { DecisionRequest, ValidationError } from '../../../contracts/types.js';

const VALID_GOVERNANCE_MODES = ['standard', 'strict', 'restricted'];
const VALID_DOMAINS = [
  'investment', 'compliance', 'security', 'operational',
  'legal', 'hr', 'procurement', 'risk', 'general', 'marketing',
];

export function validateDecisionRequest(req: unknown): ValidationError[] {
  const errors: ValidationError[] = [];
  if (!req || typeof req !== 'object') {
    return [{ field: 'body', message: 'Request body is required and must be an object' }];
  }

  const r = req as Record<string, unknown>;

  if (!r.tenantId || typeof r.tenantId !== 'string' || r.tenantId.trim() === '') {
    errors.push({ field: 'tenantId', message: 'tenantId is required' });
  }
  if (!r.userId || typeof r.userId !== 'string' || r.userId.trim() === '') {
    errors.push({ field: 'userId', message: 'userId is required' });
  }
  // "Time?", "weather?", "pause", and "why?" are complete voice requests, but
  // a single character is neither a usable intent nor a safe decision payload.
  // Reject that transcription fragment here so it cannot create a decision,
  // learning outcome, certificate, or engine activity from incomplete speech.
  if (!r.query || typeof r.query !== 'string' || r.query.trim().length === 0) {
    errors.push({ field: 'query', message: 'query is required' });
  } else if (r.query.trim().length < 2) {
    errors.push({ field: 'query', message: 'query is too short to establish intent' });
  }
  if (r.governanceMode && !VALID_GOVERNANCE_MODES.includes(r.governanceMode as string)) {
    errors.push({ field: 'governanceMode', message: `governanceMode must be one of: ${VALID_GOVERNANCE_MODES.join(', ')}` });
  }
  if (r.domain && !VALID_DOMAINS.includes(r.domain as string)) {
    errors.push({ field: 'domain', message: `domain must be one of: ${VALID_DOMAINS.join(', ')}` });
  }
  if (r.declaredValue !== undefined && (typeof r.declaredValue !== 'number' || r.declaredValue < 0)) {
    errors.push({ field: 'declaredValue', message: 'declaredValue must be a non-negative number' });
  }
  if (r.tags !== undefined && !Array.isArray(r.tags)) {
    errors.push({ field: 'tags', message: 'tags must be an array of strings' });
  }

  return errors;
}

export function inferDomain(query: string, framework?: string): string {
  if (framework) return framework;
  const q = query.toLowerCase();
  if (q.match(/kyc|aml|compliance|regulation|audit|gdpr|sox/)) return 'compliance';
  if (q.match(/access|privilege|credential|password|auth|security|breach/)) return 'security';
  // Marketing: includes growth/acquisition spend context — checked BEFORE procurement
  // so that "customer acquisition", "paid acquisition", "acquisition spend" do not
  // incorrectly route to procurement.
  if (q.match(/\bads\b|ad spend|ads budget|advertising|facebook ads|google ads|ppc|cpm|cpc|paid media|paid social|marketing spend|growth spend|digital marketing|customer\s+acquisition|paid\s+acquisition|user\s+acquisition|lead\s+acquisition|acquisition\s+(?:spend|cost|channel|budget)|scaling\s+(?:spend|acquisition|ads|campaigns?)/)) return 'marketing';
  if (q.match(/invest|fund|portfolio|return|yield|equity|bond/)) return 'investment';
  if (q.match(/legal|lawsuit|liability|dispute|court/)) return 'legal';
  if (q.match(/hire|fire|employee|hr|compensation|termination/)) return 'hr';
  // Procurement: checked BEFORE operational so that explicit procurement signals
  // (rfp, procure, purchase) win over the ambiguous "vendor" keyword in operational.
  // "acquisition" is deliberately excluded — customer/paid/user acquisition = marketing.
  if (q.match(/\bprocure\b|rfp|\bpurchase\b|\bbuy\s+(?:software|hardware|tool|license|equipment|seat|subscription)\b/)) return 'procurement';
  // Operational: vendor/supplier/contract context that is NOT procurement-specific
  if (q.match(/vendor|supplier|contract|operational|outage|failure/)) return 'operational';
  if (q.match(/risk|exposure|threshold|limit|hedge/)) return 'risk';
  return 'general';
}
