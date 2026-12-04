import {
  performGovernedInternetAcquisition,
  type SolomonInternetAcquisitionState,
} from './internet-governance.js';
import { listInternetSourceRecords, type InternetSourceRecord } from '../storage/network-proof.js';
import { normalizeTenantId } from './tenant-context.js';

export interface GovernedWorldSourcePack {
  state: SolomonInternetAcquisitionState[];
  internetActuallyUsed: boolean;
  onlineConnectorValidated: boolean;
  sources: InternetSourceRecord[];
  contradictionWarnings: string[];
  replayAvailable: boolean;
  disclosure: string;
}

function trustScoreSource(source: InternetSourceRecord): number {
  if (source.extractionStatus !== 'SOURCE_EXTRACTED') return 0;
  const statusScore = source.statusCode >= 200 && source.statusCode < 300 ? 0.4 : 0.1;
  const lengthScore = Math.min(0.4, source.contentLength / 10000);
  const protocolScore = source.url.startsWith('https://') ? 0.2 : 0.05;
  return Math.min(1, statusScore + lengthScore + protocolScore);
}

function detectSourceContradictions(sources: InternetSourceRecord[]): string[] {
  const warnings: string[] = [];
  const extracted = sources.filter((source) => source.extractionStatus === 'SOURCE_EXTRACTED');
  for (const source of extracted) {
    const sample = source.extractedTextSample.toLowerCase();
    const disagrees = extracted.find((other) => {
      if (other.id === source.id) return false;
      const otherText = other.extractedTextSample.toLowerCase();
      return (
        (sample.includes('not available') && otherText.includes('available')) ||
        (sample.includes('unsupported') && otherText.includes('supported')) ||
        (sample.includes('deprecated') && otherText.includes('recommended'))
      );
    });
    if (disagrees) {
      warnings.push(`Potential contradiction between ${source.url} and ${disagrees.url}.`);
    }
  }
  return [...new Set(warnings)].slice(0, 10);
}

export async function acquireGovernedWorldContext(params: {
  tenantId?: string;
  userId?: string;
  url?: string;
  purpose?: string;
  operatorApproved?: boolean;
}): Promise<GovernedWorldSourcePack> {
  const tenantId = normalizeTenantId(params.tenantId);
  const proof = await performGovernedInternetAcquisition({
    tenantId,
    userId: params.userId || 'world-acquisition',
    url: params.url,
    purpose: params.purpose || 'governed world acquisition',
    operatorApproved: params.operatorApproved === true,
  });
  const sources = proof.sourceRecord ? [proof.sourceRecord] : [];
  return {
    state: proof.state,
    internetActuallyUsed: proof.ok,
    onlineConnectorValidated: proof.ok,
    sources: sources.map((source) => ({
      ...source,
      state: [...source.state, `TRUST_SCORE:${trustScoreSource(source).toFixed(2)}`],
    })),
    contradictionWarnings: detectSourceContradictions(sources),
    replayAvailable: sources.length > 0,
    disclosure: proof.ok
      ? 'Governed acquisition produced real source proof. Internet use is claimed only for the listed source records.'
      : 'No internet use is claimed because source proof was missing, blocked, or failed.',
  };
}

export function replayGovernedWorldSources(tenantIdInput: string, limit = 20): GovernedWorldSourcePack {
  const tenantId = normalizeTenantId(tenantIdInput);
  const sources = listInternetSourceRecords(tenantId, limit);
  const successful = sources.filter((source) => source.extractionStatus === 'SOURCE_EXTRACTED');
  return {
    state: successful.length > 0 ? ['INTERNET_USED', 'SOURCE_EXTRACTED'] : ['LOCAL_ONLY'],
    internetActuallyUsed: successful.length > 0,
    onlineConnectorValidated: successful.length > 0,
    sources,
    contradictionWarnings: detectSourceContradictions(sources),
    replayAvailable: sources.length > 0,
    disclosure: 'Replay returns only stored governed source records; no fabricated citations are generated.',
  };
}
