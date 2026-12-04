import { createHash } from 'node:crypto';
import type { GovernedNodeManifest } from '../../../contracts/types.js';
import { RUNTIME_VERSION } from '../config/constants.js';

export type NodeGenerationBoundaryStatus = 'PLANNING_ONLY' | 'INSTALL_READY' | 'INSTALL_BLOCKED';

export interface NodeManifestValidationResult {
  valid: boolean;
  status: NodeGenerationBoundaryStatus;
  blockers: string[];
  requiredProof: string[];
}

export interface GovernedNodeGenerationPlan {
  status: NodeGenerationBoundaryStatus;
  autonomousSelfModification: false;
  manifestSchemaVersion: 'solomon-node-manifest-v1';
  manifestSchema: Record<string, unknown>;
  compatibilityRules: string[];
  governanceBoundaryRules: string[];
  safeInstallPath: string[];
  proofRequirements: string[];
  manifestTemplate: GovernedNodeManifest;
  validation: NodeManifestValidationResult;
  disclosure: string;
}

export const GOVERNED_NODE_MANIFEST_SCHEMA = {
  schemaVersion: 'solomon-node-manifest-v1',
  required: [
    'nodeId',
    'version',
    'displayName',
    'capabilities',
    'permissions',
    'compatibilityVersion',
    'runtimeHash',
    'priceModel',
    'executionKind',
  ],
  allowedPriceModels: ['FREE', 'PAID'],
  allowedExecutionKinds: ['projection', 'business_extension', 'decision'],
  forbiddenPermissions: ['database', 'db_access', 'internet', 'network', 'filesystem_write'],
};

export const NODE_GENERATION_COMPATIBILITY_RULES = [
  `compatibilityVersion must equal runtime ${RUNTIME_VERSION}`,
  'runtimeHash must be the sha256 hash of index.mjs bytes',
  'executionKind must be projection, business_extension, or decision',
  'capabilities and permissions must be non-empty string arrays',
];

export const NODE_GENERATION_BOUNDARY_RULES = [
  'Node generation is planning-only until a manifest, runtime hash, and proof bundle exist.',
  'Generated nodes cannot modify Solomon source, installed binaries, environment files, or databases directly.',
  'Generated nodes cannot request network, database, filesystem_write, or hidden self-update permissions.',
  'Install/update is mediated by installNodePack after ROOT authorization, manifest validation, hash validation, and compatibility validation.',
  'No autonomous self-modification is claimed or allowed by the node-generation foundation.',
];

export const NODE_GENERATION_PROOF_REQUIREMENTS = [
  'manifest_schema_pass',
  'runtime_hash_match',
  'compatibility_version_match',
  'forbidden_permission_scan_pass',
  'governed_install_path_only',
  'post_install_execution_smoke_pass',
];

function stableNodeId(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return slug || 'generated-node';
}

export function hashNodeRuntimeSource(source: string): string {
  return createHash('sha256').update(source, 'utf8').digest('hex');
}

export function validateGeneratedNodeManifestCandidate(
  manifest: Partial<GovernedNodeManifest>,
  runtimeSource = '',
): NodeManifestValidationResult {
  const blockers: string[] = [];
  const required = GOVERNED_NODE_MANIFEST_SCHEMA.required;
  for (const key of required) {
    const value = manifest[key as keyof GovernedNodeManifest];
    if (value === undefined || value === null || (typeof value === 'string' && value.trim().length === 0)) {
      blockers.push(`MISSING_FIELD:${key}`);
    }
  }

  if (!Array.isArray(manifest.capabilities) || manifest.capabilities.length === 0) {
    blockers.push('CAPABILITIES_EMPTY');
  }
  if (!Array.isArray(manifest.permissions)) {
    blockers.push('PERMISSIONS_MALFORMED');
  } else {
    for (const permission of manifest.permissions) {
      if (GOVERNED_NODE_MANIFEST_SCHEMA.forbiddenPermissions.includes(permission)) {
        blockers.push(`FORBIDDEN_PERMISSION:${permission}`);
      }
    }
  }
  if (manifest.compatibilityVersion !== RUNTIME_VERSION) {
    blockers.push(`RUNTIME_VERSION_MISMATCH:${manifest.compatibilityVersion ?? 'missing'}`);
  }
  if (manifest.executionKind && !GOVERNED_NODE_MANIFEST_SCHEMA.allowedExecutionKinds.includes(manifest.executionKind)) {
    blockers.push(`UNSUPPORTED_EXECUTION_KIND:${manifest.executionKind}`);
  }
  if (manifest.priceModel && !GOVERNED_NODE_MANIFEST_SCHEMA.allowedPriceModels.includes(manifest.priceModel)) {
    blockers.push(`UNSUPPORTED_PRICE_MODEL:${manifest.priceModel}`);
  }
  if (runtimeSource.trim().length > 0 && manifest.runtimeHash !== hashNodeRuntimeSource(runtimeSource)) {
    blockers.push('RUNTIME_HASH_MISMATCH');
  }

  return {
    valid: blockers.length === 0,
    status: blockers.length === 0 ? 'INSTALL_READY' : 'INSTALL_BLOCKED',
    blockers,
    requiredProof: NODE_GENERATION_PROOF_REQUIREMENTS,
  };
}

export function planGovernedNodeGeneration(params: {
  displayName: string;
  capability: string;
  runtimeSource?: string;
}): GovernedNodeGenerationPlan {
  const runtimeSource = params.runtimeSource ?? `export async function execute() {
  return {
    summary: 'Generated node placeholder.',
    detail: 'Planning-only placeholder; replace before install.',
    dataSources: ['local_runtime'],
  };
}
`;
  const manifestTemplate: GovernedNodeManifest = {
    nodeId: stableNodeId(params.displayName),
    version: '0.1.0',
    displayName: params.displayName,
    capabilities: [params.capability],
    permissions: ['read_upload_context', 'projection_readonly'],
    compatibilityVersion: RUNTIME_VERSION,
    runtimeHash: hashNodeRuntimeSource(runtimeSource),
    priceModel: 'FREE',
    executionKind: 'projection',
  };
  const validation = validateGeneratedNodeManifestCandidate(manifestTemplate, runtimeSource);

  return {
    status: 'PLANNING_ONLY',
    autonomousSelfModification: false,
    manifestSchemaVersion: 'solomon-node-manifest-v1',
    manifestSchema: GOVERNED_NODE_MANIFEST_SCHEMA,
    compatibilityRules: NODE_GENERATION_COMPATIBILITY_RULES,
    governanceBoundaryRules: NODE_GENERATION_BOUNDARY_RULES,
    safeInstallPath: [
      'write candidate node into a staging directory',
      'compute runtime sha256 hash',
      'write solomon-node-manifest.json with exact runtimeHash',
      'run node generation governance proof',
      'operator with ROOT authority calls installNodePack',
      'installNodePack copies verified files into the managed nodes directory',
    ],
    proofRequirements: NODE_GENERATION_PROOF_REQUIREMENTS,
    manifestTemplate,
    validation,
    disclosure: 'This is a governed node-generation foundation. It creates plans and install-ready candidates only; it does not modify Solomon autonomously.',
  };
}

export type SelfEvolutionTrustLevel = 'UNTRUSTED' | 'SIGNED_LOCAL' | 'RONIN_SIGNED' | 'QUARANTINED';
export type SelfEvolutionSandboxMode = 'NO_EXECUTION' | 'READONLY_LOCAL' | 'CONTROLLED_LOCAL' | 'UNSANDBOXED';
export type SelfEvolutionDecisionStatus =
  | 'SELF_EVOLUTION_SANDBOX_READY'
  | 'SELF_EVOLUTION_REJECTED'
  | 'SELF_EVOLUTION_QUARANTINED';

export interface SelfEvolutionCandidate {
  candidateId: string;
  compatibilityVersion: string;
  runtimeHash: string;
  signature: string | null;
  trustLevel: SelfEvolutionTrustLevel;
  sandboxMode: SelfEvolutionSandboxMode;
  rollbackPlan: string[];
  requestedRecursiveImprovement: boolean;
  requestedSourceMutation: boolean;
}

export interface SelfEvolutionGovernanceDecision {
  status: SelfEvolutionDecisionStatus;
  autonomousSelfModificationAllowed: false;
  sandboxExecutionAllowed: boolean;
  rollbackRequired: true;
  quarantineRequired: boolean;
  blockers: string[];
  boundaryRules: string[];
}

export const RECURSIVE_IMPROVEMENT_BOUNDARY_RULES = [
  'Recursive improvement proposals are reviewable artifacts only; they cannot apply themselves.',
  'Runtime source mutation is rejected unless an operator applies a signed, compatible bundle through the update engine.',
  'Unsigned or untrusted candidates are quarantined before execution.',
  'Rollback proof is mandatory before sandbox execution.',
  'Sandbox execution cannot request network, filesystem_write, database, credential, or update authority.',
];

export function evaluateSelfEvolutionCandidate(candidate: SelfEvolutionCandidate): SelfEvolutionGovernanceDecision {
  const blockers: string[] = [];
  let quarantineRequired = false;

  if (!candidate.signature) blockers.push('SIGNATURE_REQUIRED');
  if (candidate.compatibilityVersion !== RUNTIME_VERSION) blockers.push(`COMPATIBILITY_REJECTED:${candidate.compatibilityVersion}`);
  if (!candidate.runtimeHash || candidate.runtimeHash.length < 16) blockers.push('RUNTIME_HASH_REQUIRED');
  if (candidate.rollbackPlan.length === 0) blockers.push('ROLLBACK_REQUIRED');
  if (candidate.sandboxMode === 'UNSANDBOXED') blockers.push('SANDBOX_REQUIRED');
  if (candidate.requestedRecursiveImprovement) blockers.push('RECURSIVE_IMPROVEMENT_REVIEW_REQUIRED');
  if (candidate.requestedSourceMutation) blockers.push('SOURCE_MUTATION_REJECTED');
  if (candidate.trustLevel === 'UNTRUSTED' || candidate.trustLevel === 'QUARANTINED') {
    quarantineRequired = true;
    blockers.push(`TRUST_LEVEL_${candidate.trustLevel}`);
  }

  if (quarantineRequired) {
    return {
      status: 'SELF_EVOLUTION_QUARANTINED',
      autonomousSelfModificationAllowed: false,
      sandboxExecutionAllowed: false,
      rollbackRequired: true,
      quarantineRequired,
      blockers,
      boundaryRules: RECURSIVE_IMPROVEMENT_BOUNDARY_RULES,
    };
  }

  if (blockers.length > 0) {
    return {
      status: 'SELF_EVOLUTION_REJECTED',
      autonomousSelfModificationAllowed: false,
      sandboxExecutionAllowed: false,
      rollbackRequired: true,
      quarantineRequired,
      blockers,
      boundaryRules: RECURSIVE_IMPROVEMENT_BOUNDARY_RULES,
    };
  }

  return {
    status: 'SELF_EVOLUTION_SANDBOX_READY',
    autonomousSelfModificationAllowed: false,
    sandboxExecutionAllowed: candidate.sandboxMode === 'READONLY_LOCAL' || candidate.sandboxMode === 'CONTROLLED_LOCAL',
    rollbackRequired: true,
    quarantineRequired: false,
    blockers: [],
    boundaryRules: RECURSIVE_IMPROVEMENT_BOUNDARY_RULES,
  };
}
