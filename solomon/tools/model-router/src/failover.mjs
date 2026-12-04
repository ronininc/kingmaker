// Which upstream failures move a turn to the next approved provider.
//
// Narrow on purpose. Running out (no credit, plan or weekly limit reached, a
// long rate-limit wait) is a reason to switch. A rejected key, an unknown model,
// a malformed request, or a provider outage is not: every other provider would
// either fail the same way or hide the one fact the operator needs to fix. A
// transport failure before any byte reached the caller is also safe to retry
// elsewhere. A swap is only ever attempted before the first byte is relayed.

const QUOTA_PATTERNS = [
  /insufficient[_\s-]?quota/i,
  /usage[_\s-]?limit[_\s-]?(reached|exceeded)/i,
  /exceeded (your|the) (current )?(quota|usage|limit)/i,
  /quota (has been )?(exceeded|exhausted|reached)/i,
  /credit balance is too low/i,
  /insufficient[_\s-]?(balance|credits?|funds)/i,
  /out of (credits?|usage|tokens)/i,
  /(weekly|daily|monthly) (usage )?limit/i,
  /billing (hard )?limit/i,
  /payment required/i,
];

const ENTITLEMENT_PATTERNS = [
  /not (available|included) (on|in) your (plan|tier|subscription)/i,
  /does not have access to (the )?model/i,
  /model[_\s-]?not[_\s-]?(found|available)/i,
];

export const TRANSPORT_MARKER = "smr_transport_error";

function parseRetryAfter(value, now) {
  if (value == null || value === "") return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return seconds;
  const at = Date.parse(value);
  return Number.isFinite(at) ? Math.max(0, (at - now) / 1000) : undefined;
}

// Providers that say when they will be back in the body rather than a header.
function bodyResetSeconds(bodyText, now) {
  try {
    const parsed = JSON.parse(bodyText);
    const error = parsed?.error || parsed;
    if (Number.isFinite(Number(error?.resets_in_seconds))) return Number(error.resets_in_seconds);
    if (error?.resets_at) {
      const at = typeof error.resets_at === "number" ? error.resets_at * 1000 : Date.parse(error.resets_at);
      if (Number.isFinite(at)) return Math.max(0, (at - now) / 1000);
    }
  } catch {
    // Not JSON; fall through to the sentence form.
  }
  const match = /reset(?:s)?\s+(?:at|on)\s+(\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2})?(?:Z|[+-]\d{2}:?\d{2})?)/i.exec(bodyText);
  if (match) {
    const at = Date.parse(match[1].replace(" ", "T"));
    if (Number.isFinite(at)) return Math.max(0, (at - now) / 1000);
  }
  return undefined;
}

export function classifyFailure({ status, bodyText = "", retryAfter, transport = false, now = Date.now(), policy = {} }) {
  const maxHold = Number(policy.maxHoldSeconds ?? 21_600);
  const hold = (seconds, source) => {
    const capped = Math.min(Math.max(0, seconds), maxHold);
    return { holdUntil: new Date(now + capped * 1000).toISOString(), holdSource: source };
  };
  if (transport || bodyText.includes(TRANSPORT_MARKER)) return { failover: true, reason: "transport" };
  const code = Number(status);
  if (!Number.isFinite(code) || code < 400) return { failover: false };
  if (ENTITLEMENT_PATTERNS.some((pattern) => pattern.test(bodyText))) {
    return { failover: false, reason: "entitlement_or_model" };
  }
  const retry = parseRetryAfter(retryAfter, now);
  const quota = code === 402 || QUOTA_PATTERNS.some((pattern) => pattern.test(bodyText));
  if (quota && (code === 402 || code === 429 || code === 403 || code === 400)) {
    const fromBody = bodyResetSeconds(bodyText, now);
    if (Number.isFinite(retry) && retry > 0) return { failover: true, reason: "quota_exhausted", ...hold(retry, "retry-after") };
    if (Number.isFinite(fromBody)) return { failover: true, reason: "quota_exhausted", ...hold(fromBody, "provider-body") };
    return {
      failover: true,
      reason: "quota_exhausted",
      ...hold(Number(policy.defaultQuotaHoldSeconds ?? 300), "router-default"),
    };
  }
  if (code === 429 && Number.isFinite(retry) && retry > Number(policy.minRateLimitWaitSeconds ?? 60)) {
    return { failover: true, reason: "rate_limited_long", ...hold(retry, "retry-after") };
  }
  return { failover: false, reason: code === 429 ? "rate_limited_short" : `http_${code}` };
}
