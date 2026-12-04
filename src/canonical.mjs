// Canonical JSON for hashing surfaces: recursively key-sorted stringify so
// a digest computed in one process verifies in another. Same discipline as
// w6-family-armor/src/canonical.mjs — what gets scanned is exactly what
// gets hashed; no re-serialization drift between scanner, approver, pusher.
export function canonicalize(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonicalize).join(',') + ']';
  const keys = Object.keys(value).sort();
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + canonicalize(value[k])).join(',') + '}';
}
