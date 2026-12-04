import type { CrmDataSourceConfig, EnrichedContext } from '../../../contracts/types.js';
import { assertOutboundChannelAllowed } from '../runtime/network-policy.js';

function resolvePath(obj: unknown, path: string): unknown {
  if (!path || obj === null || obj === undefined) return undefined;
  return path.split('.').reduce((cur: unknown, key: string) => {
    if (cur !== null && cur !== undefined && typeof cur === 'object') {
      return (cur as Record<string, unknown>)[key];
    }
    return undefined;
  }, obj);
}

function interpolate(template: string, vars: Record<string, string>): string {
  return template.replace(/\{(\w+)\}/g, (_, key) => vars[key] ?? `{${key}}`);
}

async function fetchOneSource(
  cfg: CrmDataSourceConfig,
  vars: Record<string, string>,
): Promise<EnrichedContext['sources'][number]> {
  const fetchedAt = new Date().toISOString();
  const url = interpolate(cfg.endpoint, vars);
  const timeout = cfg.timeoutMs ?? 3000;
  assertOutboundChannelAllowed('crm', url);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);

  try {
    const method = cfg.method ?? 'GET';
    const init: RequestInit = {
      method,
      headers: {
        Authorization: cfg.authToken,
        'Content-Type': 'application/json',
      },
      signal: controller.signal,
    };
    if (method === 'POST' && cfg.bodyTemplate) {
      init.body = interpolate(cfg.bodyTemplate, vars);
    }

    const res = await fetch(url, init);
    clearTimeout(timer);

    if (!res.ok) {
      return {
        name: cfg.name,
        fetchedAt,
        success: false,
        data: {},
        errorMessage: `HTTP ${res.status} ${res.statusText}`,
      };
    }

    const data = (await res.json()) as Record<string, unknown>;
    return { name: cfg.name, fetchedAt, success: true, data };
  } catch (err: unknown) {
    clearTimeout(timer);
    const msg = err instanceof Error ? err.message : String(err);
    return {
      name: cfg.name,
      fetchedAt,
      success: false,
      data: {},
      errorMessage: msg.includes('abort') ? 'timeout' : msg,
    };
  }
}

export async function enrichFromCrm(
  dataSources: CrmDataSourceConfig[],
  tenantId: string,
  userId: string,
  query: string,
): Promise<EnrichedContext> {
  if (!dataSources || dataSources.length === 0) {
    return { sources: [], customFields: {} };
  }

  const vars = { tenantId, userId, query: encodeURIComponent(query) };
  const results = await Promise.all(dataSources.map((cfg) => fetchOneSource(cfg, vars)));

  const ctx: EnrichedContext = { sources: results, customFields: {} };

  for (let i = 0; i < dataSources.length; i++) {
    const cfg = dataSources[i];
    const src = results[i];
    if (!src.success) continue;

    const m = cfg.responseMapping;
    if (m.revenue) {
      const v = resolvePath(src.data, m.revenue);
      if (typeof v === 'number') ctx.revenue = v;
    }
    if (m.customerTier) {
      const v = resolvePath(src.data, m.customerTier);
      if (typeof v === 'string') ctx.customerTier = v;
    }
    if (m.riskScore) {
      const v = resolvePath(src.data, m.riskScore);
      if (typeof v === 'number') ctx.riskScore = v;
    }
    if (m.historicalDecisions) {
      const v = resolvePath(src.data, m.historicalDecisions);
      if (typeof v === 'number') ctx.historicalDecisions = v;
    }
    if (m.customFields) {
      for (const [alias, path] of Object.entries(m.customFields)) {
        const v = resolvePath(src.data, path);
        if (v !== undefined) ctx.customFields[alias] = String(v);
      }
    }
  }

  return ctx;
}

