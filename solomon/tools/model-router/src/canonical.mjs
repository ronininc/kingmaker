// Hashing helpers. The chain format matches Solomon's governed ledger
// (server/src/utils/hashing.ts): chainedHash(prev, payload) =
// sha256(prev + "|" + canonicalJson(payload)), genesis = 64 zeros. Keeping the
// same shape means Solomon's own verifier can read the router's audit trail.

import { createHash } from "node:crypto";

export const GENESIS_HASH = "0".repeat(64);

export function canonicalJson(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value ?? null);
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  const keys = Object.keys(value)
    .filter((key) => value[key] !== undefined)
    .sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(",")}}`;
}

export function sha256(data) {
  return createHash("sha256").update(data).digest("hex");
}

export function chainedHash(previousHash, payload) {
  return sha256(`${previousHash}|${canonicalJson(payload)}`);
}
