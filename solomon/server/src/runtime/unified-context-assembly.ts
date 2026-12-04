import { createHash } from 'node:crypto';
import { searchKnowledge, type KnowledgeEmbeddingProvider } from './sovereign-knowledge-base.js';
import { searchOpenAleph } from './openaleph-runtime.js';
import type { ContextObservation } from './truth-envelope-assembler.js';

export interface UnifiedContextResult {
  observations: ContextObservation[];
  unknowns: Array<{ question: string; blocking: boolean }>;
  sourceStatus: Record<'uploads' | 'knowledge' | 'openaleph' | 'internet' | 'priorEvidence' | 'twinState' | 'runtime', 'USED' | 'EMPTY' | 'UNAVAILABLE' | 'NOT_REQUESTED'>;
}

const receipt = (prefix: string, value: unknown) => `${prefix}-${createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 20)}`;

function openAlephItems(payload: Record<string, unknown>): Record<string, unknown>[] {
  for (const key of ['results','entities','collections']) {
    const value = payload[key];
    if (Array.isArray(value)) return value.filter((entry): entry is Record<string, unknown> => Boolean(entry) && typeof entry === 'object');
  }
  return [];
}

export async function assembleUnifiedContext(input: {
  tenantId: string;
  query: string;
  supplied?: ContextObservation[];
  embeddingProvider?: KnowledgeEmbeddingProvider;
  openAlephSearch?: (query: string) => Promise<Record<string, unknown>>;
  internetResearch?: (query: string) => Promise<Array<{ sourceId: string; statement: string; claimKey?: string; confidence?: number }>>;
  requestInternet?: boolean;
}): Promise<UnifiedContextResult> {
  const observations = [...(input.supplied ?? [])];
  const unknowns: UnifiedContextResult['unknowns'] = [];
  const sourceStatus: UnifiedContextResult['sourceStatus'] = {
    uploads: observations.some((entry) => entry.sourceKind === 'UPLOAD') ? 'USED' : 'EMPTY',
    priorEvidence: observations.some((entry) => entry.sourceKind === 'PRIOR_EVIDENCE') ? 'USED' : 'EMPTY',
    twinState: observations.some((entry) => entry.sourceKind === 'TWIN_STATE') ? 'USED' : 'EMPTY',
    runtime: observations.some((entry) => entry.sourceKind === 'RUNTIME_OBSERVATION') ? 'USED' : 'EMPTY',
    knowledge: 'EMPTY', openaleph: 'EMPTY', internet: input.requestInternet ? 'EMPTY' : 'NOT_REQUESTED',
  };
  try {
    const rows = await searchKnowledge({ tenantId: input.tenantId, query: input.query, embeddingProvider: input.embeddingProvider });
    for (const row of rows) observations.push({ receiptId: receipt('knowledge-receipt', [row.source_sha256,row.chunk_id]), sourceId: `file://${row.source_path}#${row.chunk_id}`, sourceKind: 'KNOWLEDGE_BASE', claimKey: `knowledge:${row.source_id}:${row.chunk_index}`, statement: row.text, confidence: Math.max(.55, Math.min(.95, 1 - (row.distance ?? .2))), verified: true });
    sourceStatus.knowledge = rows.length ? 'USED' : 'EMPTY';
  } catch (error) {
    sourceStatus.knowledge = 'UNAVAILABLE';
    unknowns.push({ question: `Local knowledge retrieval unavailable: ${error instanceof Error ? error.message : 'unknown error'}`, blocking: false });
  }
  try {
    const result = await (input.openAlephSearch ?? searchOpenAleph)(input.query);
    const items = openAlephItems(result).slice(0, 12);
    for (const item of items) {
      const statement = String(item.label ?? item.name ?? item.caption ?? item.summary ?? '').trim();
      if (!statement) continue;
      const sourceId = `openaleph://${String(item.id ?? receipt('entity', item))}`;
      observations.push({ receiptId: receipt('openaleph-receipt', item), sourceId, sourceKind: 'KNOWLEDGE_BASE', claimKey: `openaleph:${String(item.schema ?? item.category ?? 'entity')}:${statement.toLowerCase()}`, statement, confidence: .8, verified: true });
    }
    sourceStatus.openaleph = items.length ? 'USED' : 'EMPTY';
  } catch (error) {
    sourceStatus.openaleph = 'UNAVAILABLE';
    unknowns.push({ question: `OpenAleph retrieval unavailable: ${error instanceof Error ? error.message : 'unknown error'}`, blocking: false });
  }
  if (input.requestInternet) {
    if (!input.internetResearch) {
      sourceStatus.internet = 'UNAVAILABLE';
      unknowns.push({ question: 'Governed internet research was requested but no authorized research adapter was supplied.', blocking: false });
    } else {
      try {
        const sources = await input.internetResearch(input.query);
        for (const source of sources) observations.push({ receiptId: receipt('internet-receipt', source), sourceId: source.sourceId, sourceKind: 'INTERNET', claimKey: source.claimKey ?? `internet:${receipt('claim', source.statement)}`, statement: source.statement, confidence: source.confidence ?? .75, verified: true });
        sourceStatus.internet = sources.length ? 'USED' : 'EMPTY';
      } catch (error) {
        sourceStatus.internet = 'UNAVAILABLE';
        unknowns.push({ question: `Governed internet research failed: ${error instanceof Error ? error.message : 'unknown error'}`, blocking: false });
      }
    }
  }
  return { observations, unknowns, sourceStatus };
}
