import type { EnrichedContext } from '../../../contracts/types.js';

function renderValue(value: unknown): string {
  if (value === null || value === undefined) return String(value);
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  return JSON.stringify(value);
}

export function formatEnrichedContext(ctx: EnrichedContext): string {
  if (!ctx || ctx.sources.length === 0) return '';

  const lines: string[] = ['=== BUSINESS CONTEXT (from CRM) ==='];

  if (ctx.revenue !== undefined) {
    lines.push(`Revenue (ARR): $${ctx.revenue.toLocaleString()}`);
  }
  if (ctx.customerTier !== undefined) {
    lines.push(`Customer Tier: ${ctx.customerTier}`);
  }
  if (ctx.riskScore !== undefined) {
    lines.push(`Risk Score: ${ctx.riskScore}`);
  }
  if (ctx.historicalDecisions !== undefined) {
    lines.push(`Historical Decisions: ${ctx.historicalDecisions}`);
  }
  for (const [key, val] of Object.entries(ctx.customFields)) {
    lines.push(`${key}: ${renderValue(val)}`);
  }

  for (const src of ctx.sources) {
    const status = src.success ? 'OK' : `FAILED — ${src.errorMessage ?? 'unknown'}`;
    lines.push(`[Source: ${src.name} — ${status} — ${src.fetchedAt}]`);
  }

  lines.push('=== END BUSINESS CONTEXT ===');
  return lines.join('\n');
}

export function hasMeaningfulContext(ctx: EnrichedContext): boolean {
  return (
    ctx.revenue !== undefined ||
    ctx.customerTier !== undefined ||
    ctx.riskScore !== undefined ||
    ctx.historicalDecisions !== undefined ||
    Object.keys(ctx.customFields).length > 0
  );
}

