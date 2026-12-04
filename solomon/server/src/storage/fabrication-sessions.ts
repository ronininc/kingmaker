/**
 * Fabrication Sessions — SQLite persistence layer for fabrication beta workflow.
 *
 * Each session is a stateful planning engagement: concept → files → plan → execution.
 * Sessions survive server restarts and can span multiple user interactions.
 */
import { getDb, withFailClosed } from './db.js';
import { randomUUID } from 'crypto';
import type {
  FabricationPreviewAdapterSlot,
  FabricationSpatialPreviewState,
  FabricationPreviewState,
  GovernedFabricationPreview,
} from '../runtime/fabrication-preview-engine.js';

export type FabricationSessionState =
  | 'CONCEPT_RECEIVED'
  | 'FILES_AWAITED'
  | 'PLANNING_READY'
  | 'MARKET_SEARCH_PENDING'
  | 'EXECUTION_PENDING'
  | 'PLANNING'
  | 'BLOCKED_MISSING_RESOURCES'
  | 'PREVIEW_UNSUPPORTED'
  | 'DONE';

export type FabricationType =
  | 'MECHANICAL_PART'
  | 'PCB_ELECTRONICS'
  | 'TEXTILE_GARMENT'
  | 'STRUCTURAL_FABRICATION'
  | 'GENERAL_MANUFACTURING';

export type FabricationIntent = 'PLAN_ONLY' | 'BUILD_READY';
export type FabricationExecutionBoundaryStatus = 'PLANNING_ONLY' | 'EXECUTION_READY' | 'EXECUTION_BLOCKED';

export interface RequiredFile {
  label:       string;
  description: string;
  examples:    string;
  priority:    'REQUIRED' | 'RECOMMENDED';
}

export interface FabricationOutput {
  fabrication_plan: string;
  bom:              string;
  sourcing_matrix:  string;
  risk_register:    string;
  readiness_report: string;
  fabrication_program_stub: string;
  previewStatus:    FabricationPreviewState;
  conceptPreview:   GovernedFabricationPreview;
  cadStatus:        'UNSUPPORTED' | 'NOT_GENERATED' | 'MISSING_CAD_ENGINE' | 'GENERATED';
  renderStatus:     'UNSUPPORTED' | 'NOT_GENERATED' | 'MISSING_RENDER_ENGINE' | 'GENERATED';
  holographicPreviewStatus: FabricationSpatialPreviewState;
  spatialPreviewStatus: FabricationSpatialPreviewState;
  interactionStatus: FabricationSpatialPreviewState;
  voiceFeedbackStatus: FabricationSpatialPreviewState;
  voiceFeedbackDisclosure: string;
  handSensorStatus: FabricationSpatialPreviewState;
  cadEngineStatus: FabricationSpatialPreviewState;
  renderEngineStatus: FabricationSpatialPreviewState;
  readinessState: FabricationSpatialPreviewState;
  missingHardware: string[];
  missingSpecs: string[];
  nextBuildStep: string;
  artifactProof: {
    verifiedArtifactExists: boolean;
    artifactPaths: string[];
    validationPerformed: string[];
    validationNotPerformed: string[];
  };
  executionBoundary: {
    status: FabricationExecutionBoundaryStatus;
    physicalExecutionClaimed: false;
    uploadedContextIngested: boolean;
    bomReported: boolean;
    resourceRequirementsReported: boolean;
    machineRequirementsReported: boolean;
    missingResources: string[];
    missingMachines: string[];
    requiredProofForExecution: string[];
    disclosure: string;
  };
  validationStatus: 'PLANNING_ONLY' | 'ESTIMATED_VISUAL_ONLY' | 'PARTIAL' | 'VERIFIED_ARTIFACT';
  missingCapabilities: string[];
  requiredSpecsForTrueCad: string[];
  futureAdapterSlots: FabricationPreviewAdapterSlot[];
  missing_inputs:   string | null;
  generatedAt:      string;
}

export interface FabricationSession {
  id:                   string;
  tenantId:             string;
  userId:               string;
  concept:              string;
  fabricationType:      FabricationType;
  sessionState:         FabricationSessionState;
  requiredFiles:        RequiredFile[];
  linkedFileIds:        string[];
  marketSearchApproved: boolean | null;
  executionApproved:    boolean | null;
  outputs:              FabricationOutput | null;
  assessmentNotes:      string;
  missingFileLabels:    string[];
  intent:               FabricationIntent;
  intentReason:         string;
  safetyCritical:       boolean;
  safetyCategory:       string | null;
  createdAt:            string;
  updatedAt:            string;
}

interface RawSessionRow {
  id:                   string;
  tenantId:             string;
  userId:               string;
  concept:              string;
  fabricationType:      string;
  sessionState:         string;
  requiredFiles:        string;
  linkedFileIds:        string;
  marketSearchApproved: number | null;
  executionApproved:    number | null;
  outputs:              string | null;
  assessmentNotes:      string;
  missingFileLabels:    string;
  intent:               string | null;
  intentReason:         string | null;
  safetyCritical:       number | null;
  safetyCategory:       string | null;
  createdAt:            string;
  updatedAt:            string;
}

function parseRow(row: RawSessionRow): FabricationSession {
  const rawIntent = (row.intent ?? 'BUILD_READY') as FabricationIntent;
  const intent: FabricationIntent = rawIntent === 'PLAN_ONLY' ? 'PLAN_ONLY' : 'BUILD_READY';
  return {
    id:                   row.id,
    tenantId:             row.tenantId,
    userId:               row.userId,
    concept:              row.concept,
    fabricationType:      row.fabricationType as FabricationType,
    sessionState:         row.sessionState as FabricationSessionState,
    requiredFiles:        JSON.parse(row.requiredFiles) as RequiredFile[],
    linkedFileIds:        JSON.parse(row.linkedFileIds) as string[],
    marketSearchApproved: row.marketSearchApproved === null ? null : row.marketSearchApproved === 1,
    executionApproved:    row.executionApproved === null ? null : row.executionApproved === 1,
    outputs:              row.outputs ? JSON.parse(row.outputs) as FabricationOutput : null,
    assessmentNotes:      row.assessmentNotes,
    missingFileLabels:    JSON.parse(row.missingFileLabels) as string[],
    intent,
    intentReason:         row.intentReason ?? '',
    safetyCritical:       row.safetyCritical === 1,
    safetyCategory:       row.safetyCategory,
    createdAt:            row.createdAt,
    updatedAt:            row.updatedAt,
  };
}

export function createFabricationSession(params: {
  tenantId:          string;
  userId:            string;
  concept:           string;
  fabricationType:   FabricationType;
  sessionState:      FabricationSessionState;
  requiredFiles:     RequiredFile[];
  linkedFileIds:     string[];
  assessmentNotes:   string;
  missingFileLabels: string[];
  intent:            FabricationIntent;
  intentReason:      string;
  safetyCritical:    boolean;
  safetyCategory:    string | null;
}): FabricationSession {
  return withFailClosed('createFabricationSession', () => {
    const db  = getDb();
    const id  = randomUUID();
    const now = new Date().toISOString();

    db.prepare(`
      INSERT INTO fabrication_sessions
        (id, tenantId, userId, concept, fabricationType, sessionState, requiredFiles, linkedFileIds,
         marketSearchApproved, executionApproved, outputs, assessmentNotes, missingFileLabels,
         intent, intentReason, safetyCritical, safetyCategory,
         createdAt, updatedAt)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id,
      params.tenantId,
      params.userId,
      params.concept,
      params.fabricationType,
      params.sessionState,
      JSON.stringify(params.requiredFiles),
      JSON.stringify(params.linkedFileIds),
      params.assessmentNotes,
      JSON.stringify(params.missingFileLabels),
      params.intent,
      params.intentReason,
      params.safetyCritical ? 1 : 0,
      params.safetyCategory,
      now,
      now,
    );

    return getFabricationSession(id)!;
  });
}

export function getFabricationSession(id: string): FabricationSession | null {
  const db  = getDb();
  const row = db.prepare('SELECT * FROM fabrication_sessions WHERE id = ?').get(id) as RawSessionRow | undefined;
  if (!row) return null;
  return parseRow(row);
}

export function updateFabricationSession(
  id:      string,
  updates: Partial<{
    sessionState:         FabricationSessionState;
    linkedFileIds:        string[];
    marketSearchApproved: boolean | null;
    executionApproved:    boolean | null;
    outputs:              FabricationOutput;
    missingFileLabels:    string[];
  }>,
): FabricationSession {
  return withFailClosed('updateFabricationSession', () => {
    const db  = getDb();
    const now = new Date().toISOString();
    const current = getFabricationSession(id);
    if (!current) throw new Error(`Fabrication session not found: ${id}`);

    const merged = { ...current, ...updates };

    db.prepare(`
      UPDATE fabrication_sessions SET
        sessionState         = ?,
        linkedFileIds        = ?,
        marketSearchApproved = ?,
        executionApproved    = ?,
        outputs              = ?,
        missingFileLabels    = ?,
        updatedAt            = ?
      WHERE id = ?
    `).run(
      merged.sessionState,
      JSON.stringify(merged.linkedFileIds),
      merged.marketSearchApproved === null ? null : (merged.marketSearchApproved ? 1 : 0),
      merged.executionApproved    === null ? null : (merged.executionApproved    ? 1 : 0),
      merged.outputs ? JSON.stringify(merged.outputs) : null,
      JSON.stringify(merged.missingFileLabels),
      now,
      id,
    );

    return getFabricationSession(id)!;
  });
}

export function listFabricationSessions(tenantId: string): FabricationSession[] {
  const db   = getDb();
  const rows = db.prepare(
    'SELECT * FROM fabrication_sessions WHERE tenantId = ? ORDER BY createdAt DESC',
  ).all(tenantId) as unknown as RawSessionRow[];
  return rows.map(parseRow);
}

