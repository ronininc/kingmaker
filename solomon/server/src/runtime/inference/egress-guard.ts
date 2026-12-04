// EGRESS BACKSTOP — a conservative scanner that refuses to let obvious secret/PII material leave
// the machine on the free-NIM fallback lane. This is a BACKSTOP, not the primary control: the
// primary control is that a caller passing potentially-customer data marks it sensitive
// (ReasoningOptions.containsSensitiveData), and that NIM is only ever reached as a fallback for
// NON-customer reasoning (system self-inspection, the operator's own troubleshooting queries).
// This scanner catches the classes that must never egress even by accident. Fail-closed: on any
// match, egress is refused and the local (failed) result stands — nothing leaves the machine.

export interface EgressAssessment {
  safe: boolean;
  /** Name of the rule that tripped, when unsafe. */
  reason?: string;
}

// Pattern rules. Each is deliberately narrow enough to name a concrete secret/PII class; the cost
// of a false positive is only "stay local this turn" (fail-safe), never a wrong answer.
const RULES: Array<{ name: string; re: RegExp }> = [
  { name: 'pem-private-key', re: /-----BEGIN[ A-Z]*PRIVATE KEY-----/ },
  { name: 'aws-access-key-id', re: /\bAKIA[0-9A-Z]{16}\b/ },
  { name: 'openai-style-key', re: /\bsk-(?:ant-)?[A-Za-z0-9_-]{16,}\b/ },
  { name: 'jwt', re: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{6,}\b/ },
  { name: 'bearer-token', re: /\bBearer\s+[A-Za-z0-9._-]{16,}\b/i },
  {
    name: 'labelled-secret',
    re: /\b(?:api[_-]?key|secret|password|passwd|private[_-]?key|access[_-]?token|client[_-]?secret)\b\s*[:=]\s*['"]?[^\s'"]{8,}/i,
  },
  { name: 'us-ssn', re: /\b\d{3}-\d{2}-\d{4}\b/ },
];

// Credit-card detection uses a Luhn check rather than a raw digit-run match, so ordinary long
// numbers in system diagnostics (epoch-ms timestamps, record ids) do NOT trip the guard — only
// genuinely card-shaped, Luhn-valid numbers do.
function luhnValid(digits: string): boolean {
  if (digits.length < 13 || digits.length > 19) return false;
  let sum = 0;
  let alt = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48;
    if (d < 0 || d > 9) return false;
    if (alt) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    alt = !alt;
  }
  return sum % 10 === 0;
}

function hasCreditCard(s: string): boolean {
  const candidates = s.match(/\b(?:\d[ -]?){13,19}\b/g);
  if (!candidates) return false;
  return candidates.some((c) => luhnValid(c.replace(/[ -]/g, '')));
}

/** Assess whether `text` is safe to send to the cloud NIM fallback. Fail-closed on any match. */
export function assessEgressSafety(text: string): EgressAssessment {
  const s = String(text || '');
  if (!s) return { safe: true };
  for (const rule of RULES) {
    if (rule.re.test(s)) return { safe: false, reason: rule.name };
  }
  if (hasCreditCard(s)) return { safe: false, reason: 'credit-card' };
  return { safe: true };
}
