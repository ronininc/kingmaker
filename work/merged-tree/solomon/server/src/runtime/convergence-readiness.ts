import { getConnectivityStatus } from './internet-governance.js';
import { getVectorReadiness } from './local-vector-engine.js';
import { getSovereignOllamaReadiness } from './sovereign-ollama-orchestrator.js';
import { getSpatialEngineReadiness } from './spatial-engine.js';
import { getDistributedInfrastructureStatus } from './distributed-infrastructure.js';
import { getDeviceEcosystemStatus } from './device-ecosystem.js';
import { replayGovernedWorldSources } from './world-acquisition-engine.js';
import { normalizeTenantId } from './tenant-context.js';

export interface UnifiedProofObject {
  runtime: {
    localOnly: boolean;
    internetActuallyUsed: boolean;
    onlineConnectorValidated: boolean;
    contradiction: string | null;
  };
  memory: {
    ready: boolean;
    proof: string;
  };
  vector: ReturnType<typeof getVectorReadiness>;
  acquisition: {
    sourceProofCount: number;
    replayAvailable: boolean;
    contradictionWarnings: string[];
  };
  fabrication: {
    status: 'FABRICATION_PREVIEW_READY/NOT_CAD';
    proof: string;
  };
  codegen: {
    status: 'CODEGEN_ARTIFACT_READY/PARTIAL';
    proof: string;
  };
  deployment: {
    status: 'DEPLOYMENT_NOT_PERFORMED';
    proof: string;
  };
}

export interface ConvergenceReadinessReport {
  status: 'CONVERGENCE_SCAFFOLD_READY' | 'CONVERGENCE_BLOCKED';
  blockers: string[];
  proof: UnifiedProofObject;
  ollama: Awaited<ReturnType<typeof getSovereignOllamaReadiness>>;
  spatial: ReturnType<typeof getSpatialEngineReadiness>;
  distributed: ReturnType<typeof getDistributedInfrastructureStatus>;
  devices: ReturnType<typeof getDeviceEcosystemStatus>;
  disclosure: string;
}

export async function buildConvergenceReadinessReport(tenantIdInput: string): Promise<ConvergenceReadinessReport> {
  const tenantId = normalizeTenantId(tenantIdInput);
  const connectivity = getConnectivityStatus(tenantId);
  const worldReplay = replayGovernedWorldSources(tenantId, 20);
  const vector = getVectorReadiness();
  const ollama = await getSovereignOllamaReadiness();
  const runtimeContradiction = connectivity.onlineMode === 'GOVERNED_ONLINE' && !connectivity.onlineConnectorValidated
    ? 'ONLINE mode appeared without connector/source validation.'
    : null;
  const blockers = [
    ...(runtimeContradiction ? [runtimeContradiction] : []),
    ...(ollama.states.includes('OLLAMA_UNAVAILABLE') ? ['Ollama local reasoning is unavailable or unproven.'] : []),
    ...(vector.state === 'VECTOR_UNAVAILABLE' ? ['Local vector index has no records yet.'] : []),
    'Security audit must pass or be explicitly risk-accepted before release.',
    'Clean installer validation is still required before customer-release readiness.',
  ];

  return {
    status: blockers.length > 0 ? 'CONVERGENCE_BLOCKED' : 'CONVERGENCE_SCAFFOLD_READY',
    blockers,
    proof: {
      runtime: {
        localOnly: connectivity.onlineMode === 'LOCAL_ONLY',
        internetActuallyUsed: connectivity.internetActuallyUsed,
        onlineConnectorValidated: connectivity.onlineConnectorValidated,
        contradiction: runtimeContradiction,
      },
      memory: {
        ready: true,
        proof: 'Governed memory records use ledger-linked storage; missing memories are not invented.',
      },
      vector,
      acquisition: {
        sourceProofCount: worldReplay.sources.length,
        replayAvailable: worldReplay.replayAvailable,
        contradictionWarnings: worldReplay.contradictionWarnings,
      },
      fabrication: {
        status: 'FABRICATION_PREVIEW_READY/NOT_CAD',
        proof: 'Estimated preview artifacts may be generated; CAD/render/manufacturing readiness are withheld until real artifacts validate.',
      },
      codegen: {
        status: 'CODEGEN_ARTIFACT_READY/PARTIAL',
        proof: 'CodeGen can create project artifacts and launchers; deployment and launcher execution are not claimed without proof.',
      },
      deployment: {
        status: 'DEPLOYMENT_NOT_PERFORMED',
        proof: 'No release promotion or hosted deployment is claimed by convergence readiness.',
      },
    },
    ollama,
    spatial: getSpatialEngineReadiness(),
    distributed: getDistributedInfrastructureStatus(tenantId),
    devices: getDeviceEcosystemStatus(),
    disclosure: 'Convergence report unifies runtime truth and blockers. Scaffolded systems are not promoted to production claims.',
  };
}
