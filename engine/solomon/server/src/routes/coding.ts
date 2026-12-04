/**
 * Solomon Local Coding Sovereignty — capability surface (customer-safe, read-only).
 *
 * Surfaces the truthful coding operating mode and network boundary so the
 * external lane is visibly labeled. No provider token is required; absolute host
 * paths are redacted.
 */

import { Router } from 'express';
import { requireTenantIdFromRequest } from '../runtime/tenant-context.js';
import { getCodingCapabilityReport } from '../runtime/coding/coding-providers.js';

export const codingRouter = Router();

function redactAbsolutePaths<T>(value: T): T {
  if (typeof value === 'string') return value.replace(/(?:\/[^\s"'/]+){2,}/g, (m) => m.slice(m.lastIndexOf('/') + 1)) as unknown as T;
  if (Array.isArray(value)) return value.map((v) => redactAbsolutePaths(v)) as unknown as T;
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) out[k] = redactAbsolutePaths(v);
    return out as unknown as T;
  }
  return value;
}

codingRouter.get('/capability', (req, res) => {
  let tenantId = 'local';
  try { tenantId = requireTenantIdFromRequest(req, { includeQuery: true }); } catch { /* tolerant */ }
  const report = getCodingCapabilityReport();
  res.json({ ok: true, data: { tenantId, coding: redactAbsolutePaths(report), providerTokenRequired: false } });
});
