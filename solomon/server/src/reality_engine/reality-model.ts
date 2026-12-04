export type RealityConstructionStage =
  | 'source_discovered' | 'retrieval_started' | 'retrieval_failed' | 'fallback_started' | 'twin_created'
  | 'anchors_created' | 'observations_extracted' | 'duplicate_group_detected' | 'conflict_detected'
  | 'evidence_graph_updated' | 'packet_ready';

export interface RealityObservation {
  observation_id: string;
  graph_id: string;
  twin_id: string;
  anchor_id: string;
  source_reference: string;
  provenance: string[];
  extraction_method: string;
  observation_type: 'claim' | 'numeric_fact' | 'date' | 'entity' | 'commitment' | 'risk' | 'blocker' | 'opportunity' | 'repair_signal' | 'capacity_signal' | 'unknown' | 'assumption';
  text: string;
  normalized_text: string;
  confidence: number;
  timestamp: string;
  related_operational_objects: string[];
  related_evidence_records: string[];
  origin_group_id?: string;
}

export interface RealityClaim { claim_id: string; observation_id: string; normalized_claim: string; confidence: number; }
export interface RealityConflict { conflict_id: string; observation_ids: string[]; summary: string; severity: 'low' | 'medium' | 'high'; }
export interface RealityUnknown { unknown_id: string; summary: string; related_observation_ids: string[]; }
export interface RealityAssumption { assumption_id: string; summary: string; related_observation_ids: string[]; }
export interface RealityRelationship { relationship_id: string; from_id: string; to_id: string; relationship_type: string; confidence: number; }
export interface RealityGraphEdge { edge_id: string; from_id: string; to_id: string; edge_type: string; confidence: number; }
export interface ObservationOriginGroup { origin_group_id: string; normalized_origin_claim: string; observation_ids: string[]; canonical_observation_id: string; duplicate_count: number; confidence_ceiling: number; }

export interface RealityGraph {
  graph_id: string;
  tenant_id: string;
  question: string;
  observations: RealityObservation[];
  claims: RealityClaim[];
  conflicts: RealityConflict[];
  unknowns: RealityUnknown[];
  assumptions: RealityAssumption[];
  relationships: RealityRelationship[];
  edges: RealityGraphEdge[];
  origin_groups: ObservationOriginGroup[];
  related_twin_ids: string[];
  unavailable_twin_ids: string[];
  construction_events: Array<{ stage: RealityConstructionStage; message: string; timestamp: string; data?: Record<string, unknown> }>;
  created_at: string;
  updated_at: string;
}

export interface RealityConstructSource {
  source_id: string;
  source_type: string;
  source_reference: string;
  display_name: string;
  content?: string;
  retrieval_status?: 'ready' | 'failed';
  failure_reason?: string;
  fallback_sources?: RealityConstructSource[];
  provenance?: string[];
  perception_diagnostics?: import('../perception/adaptive-retrieval.js').PerceptionDiagnostics;
  adapter_confidence?: number;
  anchors?: import('../digital_twin/digital-twin-model.js').DigitalTwinAnchor[];
  object_type?: import('../digital_twin/digital-twin-model.js').DigitalTwinObjectType;
  render_status?: import('../digital_twin/digital-twin-model.js').DigitalTwinStatus;
  normalization_status?: import('../digital_twin/digital-twin-model.js').DigitalTwinStatus;
  related_operational_objects?: string[];
}
