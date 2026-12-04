// Canonical JSON for signing/verification surfaces: recursively key-sorted
// stringify so a record signed in one process verifies in another.
// Estate discipline: what gets signed is exactly what gets hashed — no
// re-serialization drift between signer and verifier.
export function canonicalize(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonicalize).join(',') + ']';
  const keys = Object.keys(value).sort();
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + canonicalize(value[k])).join(',') + '}';
}
