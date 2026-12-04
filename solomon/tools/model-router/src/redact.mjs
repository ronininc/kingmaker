// Redaction for anything that leaves a process as text: logs, errors, doctor
// output, audit fields. Two layers: exact values a process knows are secret
// (registered at runtime, never persisted), and shape patterns for credentials
// it has never seen (a key pasted into a model name, a bearer in an error).

const knownSecrets = new Set();

const PATTERNS = [
  /sk-ant-[A-Za-z0-9_\-]{8,}/g,
  /sk-(?:proj-|or-v1-|or-)?[A-Za-z0-9_\-]{16,}/g,
  /xai-[A-Za-z0-9]{16,}/g,
  /gsk_[A-Za-z0-9]{16,}/g,
  /AIza[0-9A-Za-z_\-]{30,}/g,
  /ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}/g,
  /(?<=[Bb]earer\s)[A-Za-z0-9._\-+/=]{12,}/g,
  /(?<=\/smr\/)[A-Za-z0-9_\-]{20,}(?=\/|$)/g,
  /(?<=x-api-key["':\s]+)[A-Za-z0-9._\-]{12,}/gi,
];

export function registerSecret(value) {
  const text = typeof value === "string" ? value : value?.toString?.("utf8");
  if (text && text.length >= 8) knownSecrets.add(text);
}

export function forgetSecret(value) {
  knownSecrets.delete(value);
}

export function redact(input) {
  let text = typeof input === "string" ? input : String(input ?? "");
  for (const secret of knownSecrets) {
    if (text.includes(secret)) text = text.split(secret).join("[REDACTED]");
  }
  for (const pattern of PATTERNS) text = text.replace(pattern, "[REDACTED]");
  return text;
}

// Errors crossing a network boundary are reduced to a fixed vocabulary; the
// raw exception text stays inside the process (and is redacted when logged).
export function safeErrorMessage(error) {
  return redact(error instanceof Error ? error.message : String(error)).slice(0, 400);
}
