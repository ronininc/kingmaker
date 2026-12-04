export type EvidenceSupport = 'supports' | 'conflicts';
export type ConfidenceLabel = 'low' | 'medium' | 'high';
export type CapacityDecision = 'proceed' | 'defer' | 'refuse' | 'reroute';

export interface EvidenceRecord {
  evidence_id: string;
  source_type: string;
  source_title: string;
  source_uri_or_reference: string;
  excerpt_or_summary: string;
  relevance_score: number;
  supports_or_conflicts: EvidenceSupport;
  freshness: string;
  reliability: number;
  entity_links: string[];
  timestamp: string;
  twin_id?: string;
  anchor_id?: string;
  claim_id?: string;
  render_target?: string;
  highlight_target?: string;
  retrieval_status?: string;
  render_status?: string;
  verification_state?: string;
  verification_graph_id?: string;
  verification_node_id?: string;
  verification_methods?: string[];
  verification_confidence?: number;
  verification_notes?: string[];
}

export interface RepairPlan {
  problem_statement: string;
  root_cause_analysis: string[];
  affected_components: string[];
  dependency_blockers: string[];
  repair_sequence: string[];
  validation_steps: string[];
  success_criteria: string[];
  rollback_plan: string[];
  risk_level: 'low' | 'medium' | 'high' | 'critical';
  owner_or_required_role: string;
  capacity_required: string[];
  capacity_available: boolean;
  defer_or_execute_decision: CapacityDecision;
}

export interface EvidencePacket {
  conclusion_id: string;
  user_question: string;
  final_conclusion: string;
  supporting_evidence: EvidenceRecord[];
  conflicting_evidence: EvidenceRecord[];
  confidence_score: number;
  confidence_label: ConfidenceLabel;
  source_traceability: Array<{ claim: string; evidence_id: string; source_type: string; timestamp: string; freshness: string; reliability: number }>;
  governed_policies: string[];
  assumptions: string[];
  missing_information: string[];
  operational_constraints: string[];
  recommended_actions: string[];
  repair_plan?: RepairPlan;
  validation_steps: string[];
  success_criteria: string[];
  created_at: string;
  related_entities: string[];
  related_digital_twins: string[];
  highlighted_anchors: string[];
  unavailable_twins: string[];
  render_failures: string[];
  evidence_graph_edges: Array<{ from: string; to: string; relationship: string }>;
  reality_graph_id?: string;
  observation_ids?: string[];
  claim_ids?: string[];
  conflict_ids?: string[];
  unknown_ids?: string[];
  origin_group_ids?: string[];
  retrieval_failures?: string[];
  verification_graph_id?: string;
  verified_claims?: string[];
  hypotheses?: string[];
  derived_claims?: string[];
  contradicted_claims?: string[];
  reproduced_claims?: string[];
  verification_failures?: string[];
  verification_dependencies?: string[];
  verification_summary?: string;
  verification_confidence?: number;
  uncertainty_score?: number;
  confidence_interval?: { lower: number; upper: number };
  knowledge_completeness?: number;
  verification_completeness?: number;
  evidence_gaps?: Array<{ gap_id: string; gap_type: string; description: string; importance: number; estimated_confidence_improvement: number; related_entities: string[]; related_digital_twins: string[] }>;
  information_gain_candidates?: Array<{ candidate_id: string; action: string; expected_information_gain: number; estimated_latency_ms: number; estimated_cost: number; verification_value: number; risk: string; priority: number; connector_id?: string; digital_twin_id?: string; operational_object_id?: string; evidence_gap_id: string }>;
  retrieval_plan?: { plan_id: string; ordered_actions: unknown[]; expected_gain: number; stop_criteria: string[]; fallback_plan: string[]; connector_requirements: string[]; estimated_runtime_ms: number; capacity_impact: string };
  twin_evidence_contributions?: Array<{ twin_id: string; knowledge_contribution: number; verification_contribution: number; retrieval_cost: number; information_gain: number; observation_count: number; claim_count: number; gap_coverage: string[] }>;
  executive_uncertainty_summary?: { highest_uncertainty: number; highest_value_missing_evidence: string[]; biggest_operational_blind_spots: string[]; recommended_next_retrieval?: string; expected_confidence_improvement: number; evidence_acquisition_progress: number };
}


export function confidenceLabel(score: number): ConfidenceLabel {
  if (score >= 0.75) return 'high';
  if (score >= 0.45) return 'medium';
  return 'low';
}
