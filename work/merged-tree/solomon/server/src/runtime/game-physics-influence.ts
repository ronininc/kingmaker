import { createHash } from 'node:crypto';
import {
  buildWellExternalVerificationPlan,
  inspectTheWellProvider,
  recommendWellDatasets,
  type WellExternalVerificationPlan,
} from './the-well-provider.js';

export const GAME_PHYSICS_INFLUENCE_SCHEMA_VERSION = 'solomon-game-physics-influence-v1' as const;

export type GamePhysicsEngine =
  | 'THE_WELL'
  | 'EXTERNAL_VERIFY'
  | 'CODEGEN'
  | 'GODOT'
  | 'BLENDER'
  | 'TITAN_VISUAL'
  | 'VOICE'
  | 'GRAPH_EVIDENCE';

export interface GamePhysicsReceipt {
  engine: GamePhysicsEngine;
  active: boolean;
  consumes: GamePhysicsEngine[];
  datasetIds: string[];
  inputDigest: string;
  output: Record<string, unknown>;
  authority: 'REFERENCE_CONTEXT' | 'GENERATED_PLAN' | 'UNVERIFIED_RETRIEVAL_PLAN' | 'EVIDENCE_INDEX';
  truthBoundary: string;
}

export interface GamePhysicsEvidenceEdge {
  from: GamePhysicsEngine;
  to: GamePhysicsEngine;
  relation: 'INFORMS' | 'VERIFIES' | 'GENERATES' | 'VISUALIZES' | 'NARRATES' | 'RECORDS';
}

export interface GamePhysicsInfluencePlan {
  schemaVersion: typeof GAME_PHYSICS_INFLUENCE_SCHEMA_VERSION;
  intent: string;
  sourceRevision: string | null;
  sourceCatalogDigest: string;
  datasetIds: string[];
  activation: Record<GamePhysicsEngine, boolean>;
  receipts: GamePhysicsReceipt[];
  edges: GamePhysicsEvidenceEdge[];
  externalVerification: WellExternalVerificationPlan & { complete: false; evidenceReceipts: [] };
  designSimulationPassed: false;
  truthBoundary: string;
}

function digest(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

/**
 * Builds the binary engine graph and concrete handoff payloads. It does not run the
 * engines and cannot turn a reference trajectory into a design-validation claim.
 */
export function buildGamePhysicsInfluencePlan(intent: string): GamePhysicsInfluencePlan {
  const cleanIntent = String(intent || '').trim().replace(/\s+/g, ' ');
  if (!cleanIntent) throw new Error('GAME_PHYSICS_INTENT_REQUIRED');
  const inspection = inspectTheWellProvider();
  const selected = recommendWellDatasets(cleanIntent, inspection, 4);
  const datasetIds = selected.map((dataset) => dataset.datasetId);
  const verification = buildWellExternalVerificationPlan(cleanIntent, selected);
  const sourceInput = { intent: cleanIntent, datasetIds, catalogDigest: inspection.catalogDigest };
  const referenceBoundary = 'Reference trajectories inform mechanics and test design; they do not prove the generated game or its parameters are physically valid.';
  const generatedBoundary = 'Generated engine instructions require execution receipts before their outputs can be called rendered, simulated, spoken, or validated.';

  const receipts: GamePhysicsReceipt[] = [
    {
      engine: 'THE_WELL', active: inspection.available && datasetIds.length > 0, consumes: [], datasetIds,
      inputDigest: digest(sourceInput), authority: 'REFERENCE_CONTEXT', truthBoundary: referenceBoundary,
      output: { roles: ['GAME_PHYSICS_PRIOR', 'CODEGEN_PHYSICS_CONTEXT'], manifests: selected.map((item) => item.manifestPath), suggestedUse: ['field behavior prior', 'scenario selection', 'regression benchmark', 'visual comparison'] },
    },
    {
      engine: 'EXTERNAL_VERIFY', active: true, consumes: ['THE_WELL'], datasetIds,
      inputDigest: digest({ sourceInput, verification }), authority: 'UNVERIFIED_RETRIEVAL_PLAN',
      truthBoundary: 'Queries are queued as a narrow verification plan. No claim is verified until authoritative evidence receipts are attached.',
      output: { queries: verification.queries, requiredEvidence: verification.requiredEvidence, complete: false },
    },
    {
      engine: 'CODEGEN', active: true, consumes: ['THE_WELL', 'EXTERNAL_VERIFY'], datasetIds,
      inputDigest: digest({ sourceInput, lane: 'codegen' }), authority: 'GENERATED_PLAN', truthBoundary: generatedBoundary,
      output: { deliverables: ['typed mechanics component', 'fixed-timestep integration', 'parameter configuration', 'unit and regression tests'], constraints: ['cite dataset IDs in generated-code manifest', 'keep reference and design-validation truth states separate', 'never hard-code an unverified physical constant'] },
    },
    {
      engine: 'GODOT', active: true, consumes: ['CODEGEN', 'THE_WELL'], datasetIds,
      inputDigest: digest({ sourceInput, lane: 'godot' }), authority: 'GENERATED_PLAN', truthBoundary: generatedBoundary,
      output: { deliverables: ['PhysicsServer-compatible runtime configuration', 'fixed physics tick', 'collision layers', 'replayable validation scene'], receiptRequired: 'godot run artifact and measured scenario output' },
    },
    {
      engine: 'BLENDER', active: true, consumes: ['THE_WELL', 'CODEGEN'], datasetIds,
      inputDigest: digest({ sourceInput, lane: 'blender' }), authority: 'GENERATED_PLAN', truthBoundary: generatedBoundary,
      output: { deliverables: ['collision-mesh preparation', 'rig and animation preparation', 'scale/unit audit', 'GLB handoff'], excludes: ['claiming Blender geometry proves runtime physics'] },
    },
    {
      engine: 'TITAN_VISUAL', active: true, consumes: ['GODOT', 'BLENDER', 'THE_WELL'], datasetIds,
      inputDigest: digest({ sourceInput, lane: 'titan-visual' }), authority: 'GENERATED_PLAN', truthBoundary: generatedBoundary,
      output: { deliverables: ['live evidence-square feed', 'field/trajectory overlays', 'reference-versus-runtime comparison', 'manipulatable camera and layer state'] },
    },
    {
      engine: 'VOICE', active: true, consumes: ['GRAPH_EVIDENCE', 'TITAN_VISUAL'], datasetIds,
      inputDigest: digest({ sourceInput, lane: 'voice' }), authority: 'GENERATED_PLAN', truthBoundary: generatedBoundary,
      output: { deliverables: ['brief engine-state narration', 'selected-object physics explanation', 'verification warning when receipts are absent'], interaction: ['barge-in', 'pause', 'resume', 'stop'] },
    },
    {
      engine: 'GRAPH_EVIDENCE', active: true, consumes: ['THE_WELL', 'EXTERNAL_VERIFY', 'CODEGEN', 'GODOT', 'BLENDER', 'TITAN_VISUAL'], datasetIds,
      inputDigest: digest({ sourceInput, lane: 'graph-evidence' }), authority: 'EVIDENCE_INDEX',
      truthBoundary: 'The graph records lineage and missing receipts; inclusion in the graph is not proof of execution.',
      output: { indexedStates: ['reference context', 'verification pending', 'generated plan', 'execution receipt', 'design validation'], designSimulationPassed: false },
    },
  ];

  const edges: GamePhysicsEvidenceEdge[] = [
    { from: 'THE_WELL', to: 'EXTERNAL_VERIFY', relation: 'VERIFIES' },
    { from: 'THE_WELL', to: 'CODEGEN', relation: 'INFORMS' },
    { from: 'EXTERNAL_VERIFY', to: 'CODEGEN', relation: 'INFORMS' },
    { from: 'CODEGEN', to: 'GODOT', relation: 'GENERATES' },
    { from: 'CODEGEN', to: 'BLENDER', relation: 'GENERATES' },
    { from: 'GODOT', to: 'TITAN_VISUAL', relation: 'VISUALIZES' },
    { from: 'BLENDER', to: 'TITAN_VISUAL', relation: 'VISUALIZES' },
    { from: 'TITAN_VISUAL', to: 'VOICE', relation: 'NARRATES' },
    { from: 'THE_WELL', to: 'GRAPH_EVIDENCE', relation: 'RECORDS' },
    { from: 'EXTERNAL_VERIFY', to: 'GRAPH_EVIDENCE', relation: 'RECORDS' },
    { from: 'CODEGEN', to: 'GRAPH_EVIDENCE', relation: 'RECORDS' },
    { from: 'GODOT', to: 'GRAPH_EVIDENCE', relation: 'RECORDS' },
    { from: 'BLENDER', to: 'GRAPH_EVIDENCE', relation: 'RECORDS' },
    { from: 'TITAN_VISUAL', to: 'GRAPH_EVIDENCE', relation: 'RECORDS' },
    { from: 'GRAPH_EVIDENCE', to: 'VOICE', relation: 'NARRATES' },
  ];
  return {
    schemaVersion: GAME_PHYSICS_INFLUENCE_SCHEMA_VERSION, intent: cleanIntent,
    sourceRevision: inspection.revision, sourceCatalogDigest: inspection.catalogDigest, datasetIds,
    activation: Object.fromEntries(receipts.map((receipt) => [receipt.engine, receipt.active])) as Record<GamePhysicsEngine, boolean>,
    receipts, edges,
    externalVerification: { ...verification, complete: false, evidenceReceipts: [] },
    designSimulationPassed: false,
    truthBoundary: 'The Well influences game physics, code, runtime scenarios, geometry preparation, visuals, voice, and evidence through one traceable graph. Only attached authoritative verification and engine execution receipts can advance truth state.',
  };
}
