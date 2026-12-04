export type RuntimeStage =
  | 'session_started' | 'input_received' | 'intent_classified' | 'retrieval_scheduled' | 'retrieval_started'
  | 'retrieval_retrying' | 'retrieval_fallback_started' | 'retrieval_completed' | 'retrieval_failed_visible'
  | 'reality_construction_started' | 'twin_created' | 'anchors_created' | 'observations_extracted'
  | 'reality_graph_updated' | 'evidence_packet_created' | 'capacity_gate_started' | 'capacity_gate_completed'
  | 'repair_plan_created' | 'workspace_updated' | 'narration_started' | 'narration_anchor_highlighted'
  | 'narration_completed' | 'session_recovered' | 'request_completed';

export interface RuntimeRequest {
  tenantId: string;
  userId: string;
  input: string;
  inputMode: 'voice' | 'chat';
  sessionId?: string;
  conversationId?: string;
  sources?: Array<{ source_id: string; source_type: string; source_reference: string; display_name: string; content?: string; retrieval_status?: 'ready' | 'failed'; failure_reason?: string; fallback_sources?: RuntimeRequest['sources']; }>;
  simulateTtsFailure?: boolean;
}
export interface RuntimeEvent { event_id: string; session_id: string; stage: RuntimeStage; message: string; timestamp: string; data?: Record<string, unknown>; }
export interface RuntimeWorkspaceUpdate { update_id: string; session_id: string; active_stage: RuntimeStage; discovered_sources: string[]; retrieval_failures: string[]; fallback_sources: string[]; twins_created: string[]; anchors_created: string[]; observations_extracted: string[]; conflicts_detected: string[]; unknowns_detected: string[]; capacity_decision?: unknown; repair_plan?: unknown; active_narration_segment?: string; active_highlighted_anchor?: string; evidence_packet_id?: string; }
export interface RuntimeNarrationSegment { segment_id: string; text: string; related_claim_ids: string[]; related_observation_ids: string[]; twin_id?: string; anchor_id?: string; highlight_event: 'anchor_highlight_requested'; sequence_index: number; }
export interface RuntimeExecutionTrace { trace_id: string; session_id: string; request: RuntimeRequest; events: RuntimeEvent[]; workspace_updates: RuntimeWorkspaceUpdate[]; narration_segments: RuntimeNarrationSegment[]; reality_graph_id?: string; evidence_packet_id?: string; digital_twin_ids: string[]; anchor_ids: string[]; repair_item_id?: string; capacity_decision_id?: string; created_at: string; updated_at: string; }
export interface RuntimeSession { session_id: string; tenant_id: string; user_id: string; conversation_id?: string; current_stage: RuntimeStage; latest_evidence_packet_id?: string; latest_reality_graph_id?: string; workspace?: RuntimeWorkspaceUpdate; created_at: string; updated_at: string; }
