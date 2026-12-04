import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { ArtifactReference, CodeGenBuildBundle, TitanStackRun } from '../../../contracts/solomon-runtime-architecture.js';
import type { TitanStackAdapter, TitanStackMemberResult } from './titan-stack-coordinator.js';

export interface OpenAlephRuntimeConfig {
  baseUrl: string;
  healthApiKey?: string;
  timeoutMs: number;
  apiKey?: string;
  collectionId?: string;
}

export interface OpenAlephStatus {
  installed: boolean;
  reachable: boolean;
  healthy: boolean;
  baseUrl: string;
  version?: string;
  capabilities: string[];
  reason: string;
}

const CAPABILITIES = [
  'document-ingestion', 'ocr', 'structured-data-import', 'full-text-search',
  'entity-extraction', 'entity-resolution', 'cross-referencing', 'relationship-graph',
  'collections', 'investigative-research', 'osint-evidence',
];

export function getOpenAlephConfig(env: NodeJS.ProcessEnv = process.env): OpenAlephRuntimeConfig {
  return {
    baseUrl: String(env.SOLOMON_OPENALEPH_URL ?? 'http://127.0.0.1:8080').replace(/\/$/, ''),
    healthApiKey: String(env.SOLOMON_OPENALEPH_HEALTH_KEY ?? 'solomon-local-health-2026-07-28'),
    timeoutMs: Math.max(1000, Number(env.SOLOMON_OPENALEPH_TIMEOUT_MS ?? 10_000)),
    apiKey: String(env.SOLOMON_OPENALEPH_API_KEY ?? '').trim() || undefined,
    collectionId: String(env.SOLOMON_OPENALEPH_COLLECTION_ID ?? '').trim() || undefined,
  };
}

async function requestJson(config: OpenAlephRuntimeConfig, path: string, init: RequestInit = {}): Promise<Record<string, unknown>> {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), config.timeoutMs);
  try {
    const headers = new Headers(init.headers);
    if (config.apiKey && !headers.has('authorization')) headers.set('authorization', config.apiKey);
    const response = await fetch(`${config.baseUrl}${path}`, { ...init, headers, signal: abort.signal });
    if (!response.ok) throw new Error(`OPENALEPH_HTTP_${response.status}`);
    return await response.json() as Record<string, unknown>;
  } finally { clearTimeout(timer); }
}

export async function inspectOpenAleph(config = getOpenAlephConfig()): Promise<OpenAlephStatus> {
  const root = String(process.env.SOLOMON_OPENALEPH_ROOT ?? join(process.cwd(), 'engines', 'openaleph'));
  const installed = existsSync(join(root, 'docker-compose.example.yml'));
  try {
    const metadata = await requestJson(config, '/api/2/metadata');
    let healthy = true;
    if (config.healthApiKey) {
      try { await requestJson(config, `/api/2/healthz?api_key=${encodeURIComponent(config.healthApiKey)}`); }
      catch { healthy = false; }
    }
    const system = metadata.system && typeof metadata.system === 'object' ? metadata.system as Record<string, unknown> : {};
    return { installed: true, reachable: true, healthy, baseUrl: config.baseUrl, version: String(system.version ?? metadata.version ?? 'unknown'), capabilities: [...CAPABILITIES], reason: healthy ? 'OpenAleph API, database, search index, archive, and queue health checks passed.' : 'OpenAleph API responds, but a dependency health check failed.' };
  } catch (error) {
    return { installed, reachable: false, healthy: false, baseUrl: config.baseUrl, capabilities: [...CAPABILITIES], reason: error instanceof Error ? error.message : 'OpenAleph is unreachable.' };
  }
}

export async function searchOpenAleph(query: string, config = getOpenAlephConfig()): Promise<Record<string, unknown>> {
  const normalized = query.trim();
  if (!normalized) throw new Error('OPENALEPH_QUERY_REQUIRED');
  return requestJson(config, `/api/2/search?q=${encodeURIComponent(normalized)}`);
}

export async function ingestOpenAlephFile(filePath: string, config = getOpenAlephConfig()): Promise<string> {
  if (!config.apiKey || !config.collectionId) throw new Error('OPENALEPH_INGEST_IDENTITY_NOT_CONFIGURED');
  const bytes = await readFile(filePath);
  const form = new FormData();
  form.set('file', new Blob([bytes]), filePath.split('/').pop() ?? 'knowledge-source');
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), config.timeoutMs);
  try {
    const response = await fetch(`${config.baseUrl}/api/2/collections/${encodeURIComponent(config.collectionId)}/ingest`, { method: 'POST', headers: { Authorization: config.apiKey }, body: form, signal: abort.signal });
    if (!response.ok) throw new Error(`OPENALEPH_INGEST_HTTP_${response.status}`);
    const result = await response.json() as { id?: string };
    if (!result.id) throw new Error('OPENALEPH_INGEST_RECEIPT_MISSING');
    return `openaleph:${config.collectionId}:${result.id}`;
  } finally { clearTimeout(timer); }
}

function receipt(runId: string, payload: unknown): ArtifactReference {
  const digest = createHash('sha256').update(JSON.stringify(payload)).digest('hex');
  return { artifactId: `openaleph-${digest.slice(0, 20)}`, kind: 'DATASET', uri: `openaleph://runs/${runId}/evidence`, contentHash: digest };
}

export async function createOpenAlephTitanAdapter(config = getOpenAlephConfig()): Promise<TitanStackAdapter> {
  let lastStatus = await inspectOpenAleph(config);
  return {
    status: () => ({ member: 'OPENALEPH', available: lastStatus.healthy, runtimeId: lastStatus.version, capabilities: [...CAPABILITIES], reason: lastStatus.reason }),
    execute: async ({ stackRun, bundle }: { stackRun: TitanStackRun; bundle: CodeGenBuildBundle }): Promise<TitanStackMemberResult> => {
      lastStatus = await inspectOpenAleph(config);
      if (!lastStatus.healthy) return { member: 'OPENALEPH', status: 'UNAVAILABLE', artifacts: [], observations: [], suggestions: [], reason: lastStatus.reason };
      const evidence = { runId: stackRun.runId, bundleId: bundle.bundleId, capabilities: bundle.targetCapabilityIds, runtime: lastStatus };
      return {
        member: 'OPENALEPH', status: 'PRODUCED', artifacts: [receipt(stackRun.runId, evidence)],
        observations: ['OpenAleph investigative graph service is healthy and available to ground this run.'],
        suggestions: ['Ingest relevant uploads into a run-scoped collection.', 'Cross-reference extracted entities before final truth-envelope confidence is assigned.'],
      };
    },
  };
}
