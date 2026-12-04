/**
 * Canonical JSON serialization for deterministic hashing.
 * Keys are sorted recursively; arrays preserve order.
 * This guarantees the same string regardless of insertion order.
 */
export function canonicalJson(value: unknown): string {
  const serialized = serializeCanonical(value, false);
  return serialized ?? 'null';
}

function serializeCanonical(value: unknown, inArray: boolean): string | undefined {
  if (value === undefined || typeof value === 'function' || typeof value === 'symbol') {
    return inArray ? 'null' : undefined;
  }
  if (value === null) return 'null';
  if (typeof value !== 'object') return JSON.stringify(value);

  if (Array.isArray(value)) {
    const items = value.map((entry) => serializeCanonical(entry, true) ?? 'null');
    return '[' + items.join(',') + ']';
  }

  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  const pairs: string[] = [];
  for (const key of keys) {
    const serialized = serializeCanonical(obj[key], false);
    if (serialized === undefined) continue;
    pairs.push(JSON.stringify(key) + ':' + serialized);
  }
  return '{' + pairs.join(',') + '}';
}

