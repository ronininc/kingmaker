export type DigitalTwinObjectType =
  | 'web_article' | 'pdf' | 'dissertation' | 'research_paper' | 'spreadsheet' | 'worksheet' | 'spreadsheet_row'
  | 'crm_record' | 'merchant' | 'prospect' | 'project' | 'install' | 'email' | 'note' | 'document'
  | 'code_file' | 'api_reference' | 'repair_item' | 'capacity_decision' | 'executive_brief' | 'acquisition_profile';

export type DigitalTwinStatus = 'pending' | 'ready' | 'partial' | 'failed' | 'unavailable';
export type DigitalTwinAnchorRegionType =
  | 'paragraph' | 'sentence' | 'heading' | 'table' | 'table_cell' | 'spreadsheet_row' | 'crm_field'
  | 'email_thread' | 'code_block' | 'code_symbol' | 'figure' | 'caption' | 'transcript_span'
  | 'policy_region' | 'repair_step' | 'capacity_constraint';

export interface DigitalTwinAnchor {
  anchor_id: string;
  twin_id: string;
  region_type: DigitalTwinAnchorRegionType;
  text_span?: string;
  normalized_text?: string;
  page_number?: number;
  row_index?: number;
  column_name?: string;
  heading_path?: string[];
  code_symbol?: string;
  figure_id?: string;
  table_id?: string;
  bounding_box?: { x: number; y: number; width: number; height: number };
  confidence: number;
  claim_ids: string[];
  evidence_record_ids: string[];
  created_at: string;
}

export interface DigitalTwinRelationship {
  relationship_id: string;
  from_twin_id: string;
  to_twin_id: string;
  relationship_type: string;
  anchor_ids: string[];
  confidence: number;
  created_at: string;
}

export interface DigitalTwinObject {
  twin_id: string;
  tenant_id: string;
  object_type: DigitalTwinObjectType;
  display_name: string;
  source_type: string;
  source_reference: string;
  provenance: string[];
  retrieval_status: DigitalTwinStatus;
  render_status: DigitalTwinStatus;
  normalization_status: DigitalTwinStatus;
  content_hash: string;
  created_at: string;
  updated_at: string;
  semantic_regions: Array<{ region_id: string; region_type: DigitalTwinAnchorRegionType; text: string; anchor_id?: string }>;
  render_regions: Array<{ region_id: string; render_type: 'markdown' | 'html' | 'text'; content: string; anchor_id?: string }>;
  entities: string[];
  relationships: DigitalTwinRelationship[];
  evidence_anchors: DigitalTwinAnchor[];
  linked_operational_objects: string[];
  linked_evidence_packets: string[];
  metadata: Record<string, unknown>;
}

export interface DigitalTwinRenderSnapshot {
  snapshot_id: string;
  twin_id: string;
  tenant_id: string;
  render_status: DigitalTwinStatus;
  surrogate_html: string;
  surrogate_markdown: string;
  highlighted_anchor_id?: string;
  created_at: string;
}
