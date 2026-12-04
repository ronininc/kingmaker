import { performGovernedInternetAcquisition } from './internet-governance.js';
import { runOllamaStructuredGeneration } from './ollama-local-provider.js';
import type { InternetSourceRecord } from '../storage/network-proof.js';

export interface CommerceResearchCandidate {
  name: string;
  rationale: string;
  demandSignals: string[];
  evidenceSourceIds: string[];
  unknowns: string[];
  saturationRisk: 'LOW' | 'MEDIUM' | 'HIGH' | 'UNKNOWN';
}

export interface CommerceMarketResearchRun {
  id: string;
  tenantId: string;
  storeId: string;
  objective: string;
  region: string;
  generatedAt: string;
  freshUntil: string;
  status: 'EVIDENCE_READY' | 'INSUFFICIENT_EVIDENCE' | 'SYNTHESIS_UNAVAILABLE';
  selectedProduct: null;
  profitGuaranteed: false;
  externalActionTaken: false;
  sources: Array<{
    id: string;
    url: string;
    domain: string;
    capturedAt: string;
    excerpt: string;
    extractionStatus: string;
    auditReference: string;
  }>;
  candidates: CommerceResearchCandidate[];
  rejectedCandidates: Array<{ name: string; reason: string }>;
  acquisitionFailures: string[];
  model: { used: boolean; provider: 'LOCAL_OLLAMA' | 'NONE'; model?: string; error?: string };
  nextAction: string;
}

interface AcquisitionResult {
  ok: boolean;
  sourceRecord: InternetSourceRecord | null;
  sourceRecords?: InternetSourceRecord[];
  error?: string;
}

export interface CommerceMarketResearchDependencies {
  acquire?: typeof performGovernedInternetAcquisition;
  synthesize?: typeof runOllamaStructuredGeneration;
  now?: () => Date;
}

const candidateSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['candidates'],
  properties: {
    candidates: {
      type: 'array',
      maxItems: 8,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['name', 'rationale', 'demandSignals', 'evidenceSourceIds', 'unknowns', 'saturationRisk'],
        properties: {
          name: { type: 'string', minLength: 2, maxLength: 120 },
          rationale: { type: 'string', minLength: 10, maxLength: 800 },
          demandSignals: { type: 'array', maxItems: 8, items: { type: 'string', minLength: 2, maxLength: 300 } },
          evidenceSourceIds: { type: 'array', minItems: 2, maxItems: 8, items: { type: 'string', minLength: 2, maxLength: 120 } },
          unknowns: { type: 'array', maxItems: 8, items: { type: 'string', minLength: 2, maxLength: 300 } },
          saturationRisk: { type: 'string', enum: ['LOW', 'MEDIUM', 'HIGH', 'UNKNOWN'] },
        },
      },
    },
  },
} satisfies Record<string, unknown>;

function boundedText(value: unknown, max: number): string {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '';
}

function sourceDomain(url: string): string {
  try { return new URL(url).hostname.toLowerCase().replace(/^www\./, ''); } catch { return 'invalid'; }
}

function uniqueSources(results: AcquisitionResult[]): InternetSourceRecord[] {
  const candidates = results.flatMap((result) => [...(result.sourceRecords ?? []), ...(result.sourceRecord ? [result.sourceRecord] : [])]);
  const seen = new Set<string>();
  return candidates.filter((source) => {
    if (source.extractionStatus !== 'SOURCE_EXTRACTED' || seen.has(source.url)) return false;
    seen.add(source.url);
    return true;
  }).slice(0, 16);
}

function validatedCandidates(value: unknown, sources: InternetSourceRecord[]): {
  accepted: CommerceResearchCandidate[];
  rejected: Array<{ name: string; reason: string }>;
} {
  const raw = value && typeof value === 'object' && Array.isArray((value as { candidates?: unknown }).candidates)
    ? (value as { candidates: unknown[] }).candidates
    : [];
  const sourceById = new Map(sources.map((source) => [source.id, source]));
  const accepted: CommerceResearchCandidate[] = [];
  const rejected: Array<{ name: string; reason: string }> = [];
  for (const item of raw.slice(0, 8)) {
    const record = item && typeof item === 'object' ? item as Record<string, unknown> : {};
    const name = boundedText(record.name, 120) || 'Unnamed candidate';
    const sourceIds = Array.isArray(record.evidenceSourceIds) ? [...new Set(record.evidenceSourceIds.map((id) => boundedText(id, 120)).filter(Boolean))] : [];
    const cited = sourceIds.map((id) => sourceById.get(id)).filter((source): source is InternetSourceRecord => Boolean(source));
    const domains = new Set(cited.map((source) => sourceDomain(source.url)));
    if (cited.length < 2 || domains.size < 2) {
      rejected.push({ name, reason: 'Candidate did not cite at least two independently hosted extracted sources.' });
      continue;
    }
    const rationale = boundedText(record.rationale, 800);
    if (!rationale) {
      rejected.push({ name, reason: 'Candidate did not include a bounded evidence rationale.' });
      continue;
    }
    const risk = boundedText(record.saturationRisk, 16).toUpperCase();
    accepted.push({
      name,
      rationale,
      demandSignals: Array.isArray(record.demandSignals) ? record.demandSignals.map((signal) => boundedText(signal, 300)).filter(Boolean).slice(0, 8) : [],
      evidenceSourceIds: cited.map((source) => source.id),
      unknowns: Array.isArray(record.unknowns) ? record.unknowns.map((unknown) => boundedText(unknown, 300)).filter(Boolean).slice(0, 8) : [],
      saturationRisk: ['LOW', 'MEDIUM', 'HIGH'].includes(risk) ? risk as CommerceResearchCandidate['saturationRisk'] : 'UNKNOWN',
    });
  }
  return { accepted, rejected };
}

export async function runCommerceMarketResearch(
  input: {
    tenantId: string;
    userId: string;
    storeId?: string;
    objective: string;
    region?: string;
    operatorApproved: boolean;
  },
  dependencies: CommerceMarketResearchDependencies = {},
): Promise<CommerceMarketResearchRun> {
  const acquire = dependencies.acquire ?? performGovernedInternetAcquisition;
  const synthesize = dependencies.synthesize ?? runOllamaStructuredGeneration;
  const now = dependencies.now?.() ?? new Date();
  const objective = boundedText(input.objective, 1_000);
  if (!objective) throw new Error('Commerce market research requires an objective.');
  if (input.operatorApproved !== true) throw new Error('Operator confirmation is required for current internet market research.');
  const region = boundedText(input.region, 80) || 'US';
  const storeId = boundedText(input.storeId, 80) || 'store_primary';
  const date = now.toISOString().slice(0, 10);
  const queries = [
    `current ${region} ecommerce product demand trends ${objective} ${date}`,
    `current ${region} social shopping product trend signals ${objective} ${date}`,
  ];
  const results: AcquisitionResult[] = [];
  for (const [index, query] of queries.entries()) {
    results.push(await acquire({
      tenantId: input.tenantId,
      userId: input.userId,
      url: `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`,
      purpose: `commerce market refresh lane ${index + 1} for ${storeId}`,
      operatorApproved: true,
      timeoutMs: 6_000,
      globalTimeoutMs: 12_000,
      candidateDiscoveryLimit: 12,
      fetchLimit: 8,
      targetAcceptedEvidence: 4,
    }));
  }
  const extracted = uniqueSources(results);
  const uniqueDomains = new Set(extracted.map((source) => sourceDomain(source.url)));
  const sources = extracted.map((source) => ({
    id: source.id,
    url: source.url,
    domain: sourceDomain(source.url),
    capturedAt: source.timestamp,
    excerpt: boundedText(source.extractedTextSample, 1_500),
    extractionStatus: source.extractionStatus,
    auditReference: source.auditEventId ?? source.auditHash,
  }));
  const failures = results.filter((result) => !result.ok).map((result) => boundedText(result.error, 500) || 'Native acquisition did not produce accepted source proof.');
  const base = {
    id: `commerce-research-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    tenantId: input.tenantId,
    storeId,
    objective,
    region,
    generatedAt: now.toISOString(),
    freshUntil: new Date(now.getTime() + 6 * 60 * 60 * 1000).toISOString(),
    selectedProduct: null as null,
    profitGuaranteed: false as const,
    externalActionTaken: false as const,
    sources,
    acquisitionFailures: failures,
  };
  if (extracted.length < 2 || uniqueDomains.size < 2) {
    return {
      ...base,
      status: 'INSUFFICIENT_EVIDENCE',
      candidates: [],
      rejectedCandidates: [],
      model: { used: false, provider: 'NONE' },
      nextAction: 'Retry current research or provide primary source URLs. I will not select a product from one source or one publisher.',
    };
  }
  const synthesis = await synthesize({
    prompt: JSON.stringify({
      task: 'Propose bounded product theses using only the source excerpts. Cite source IDs exactly. Do not claim sales, profit, or product safety. Unknowns stay unknown.',
      objective,
      region,
      sources: sources.map(({ id, domain, capturedAt, excerpt }) => ({ id, domain, capturedAt, excerpt })),
    }),
    schema: candidateSchema,
    system: 'You are Solomon local commerce synthesis. Sources are observations, not truth. Every candidate needs two independently hosted source IDs. Never invent citations or guarantee demand/profit.',
    timeoutMs: 20_000,
  });
  if (!synthesis.ok) {
    return {
      ...base,
      status: 'SYNTHESIS_UNAVAILABLE',
      candidates: [],
      rejectedCandidates: [],
      model: { used: false, provider: 'NONE', error: boundedText(synthesis.error, 500) || 'Local structured synthesis unavailable.' },
      nextAction: 'The source pack is ready, but the local synthesis model is unavailable. Review the sources or retry after the local model is ready.',
    };
  }
  const validated = validatedCandidates(synthesis.value, extracted);
  return {
    ...base,
    status: validated.accepted.length ? 'EVIDENCE_READY' : 'INSUFFICIENT_EVIDENCE',
    candidates: validated.accepted,
    rejectedCandidates: validated.rejected,
    model: { used: true, provider: 'LOCAL_OLLAMA', model: synthesis.model },
    nextAction: validated.accepted.length
      ? 'Choose candidates for supplier, margin, compliance, and sample qualification. Nothing has been published, ordered, or advertised.'
      : 'No candidate survived the two-independent-source citation gate. Narrow the objective or refresh the evidence.',
  };
}
