import { LOCAL_PRIMARY_TENANT } from '../runtime/tenant-constants.js';
import type { ConnectorConfiguration, ConnectorResource } from './connector-model.js';
import { googleWorkspaceReadOnlyConnector, buildExecutiveOperationsBrief, buildWorkspaceRelationshipGraph, searchGoogleWorkspace } from './google-workspace-readonly-connector.js';
import { createEvidencePacket } from '../evidence_engine/evidence-engine.js';
import type { EvidencePacket, EvidenceRecord } from '../evidence_engine/evidence-model.js';

export interface GoogleWorkspaceEvidenceBridgeOptions {
  query: string;
  tenantId?: string;
  config?: ConnectorConfiguration;
  resources?: ConnectorResource[];
  maxEvidence?: number;
  storeRawContent?: boolean;
}

export interface GoogleWorkspaceEvidenceBridgeProof {
  connector_id: 'google_workspace_readonly';
  bridge_id: string;
  live_google_ingestion: false;
  raw_content_stored_by_default: false;
  controlled_validation_ready: false;
  resources_observed: number;
  searched_resources: number;
  evidence_packet: EvidencePacket;
  relationship_graph: ReturnType<typeof buildWorkspaceRelationshipGraph>;
  executive_operations_brief: ReturnType<typeof buildExecutiveOperationsBrief>;
  guardrails: string[];
}

function bridgeId(): string {
  return `google_workspace_evidence_bridge_${Date.now().toString(36)}`;
}

function defaultConfig(tenantId: string): ConnectorConfiguration {
  const timestamp = new Date().toISOString();
  return {
    connector_id: 'google_workspace_readonly',
    tenant_id: tenantId,
    enabled: true,
    auth_type: 'None',
    settings: {},
    created_at: timestamp,
    updated_at: timestamp
  };
}

function objectType(resource: ConnectorResource): string {
  if (resource.resource_type.includes('gmail')) return 'email';
  if (resource.resource_type.includes('sheet') || resource.resource_type.includes('worksheet')) return 'spreadsheet';
  if (resource.resource_type === 'google_contact') return 'crm_record';
  if (resource.resource_type === 'calendar_event') return 'calendar_event';
  return 'document';
}

function anchorId(resource: ConnectorResource, index: number): string {
  return `${resource.resource_id}:anchor:${index + 1}`;
}

function excerpt(resource: ConnectorResource, storeRawContent: boolean): string {
  const content = resource.content ?? resource.display_name;
  if (storeRawContent) return content;
  const firstLine = content.split('\n').find((line) => line.trim().length > 0) ?? resource.display_name;
  return firstLine.length > 180 ? `${firstLine.slice(0, 177)}...` : firstLine;
}

export function evidenceFromGoogleWorkspaceResource(resource: ConnectorResource, index = 0, storeRawContent = false): EvidenceRecord {
  const metadataAnchors = Array.isArray(resource.metadata.anchor_blueprints) ? resource.metadata.anchor_blueprints : [];
  return {
    evidence_id: `google_workspace_ev_${resource.resource_id}`,
    source_type: `google_workspace_${resource.resource_type}`,
    source_title: resource.display_name,
    source_uri_or_reference: resource.source_reference,
    excerpt_or_summary: excerpt(resource, storeRawContent),
    relevance_score: 0.82,
    supports_or_conflicts: 'supports',
    freshness: resource.updated_at,
    reliability: 0.78,
    entity_links: [resource.resource_id],
    timestamp: resource.updated_at,
    twin_id: resource.digital_twin_id ?? `${objectType(resource)}:${resource.resource_id}`,
    anchor_id: anchorId(resource, index),
    render_target: `digital-twin://${resource.digital_twin_id ?? resource.resource_id}`,
    highlight_target: `${resource.source_reference}#${anchorId(resource, index)}`,
    retrieval_status: 'fixture_observed_read_only',
    render_status: metadataAnchors.length > 0 ? 'renderable_with_highlights' : 'renderable_without_anchor_blueprints',
    verification_state: 'read_only_connector_observation',
    verification_methods: ['google_workspace_readonly_connector', 'evidence_bridge_mapping']
  };
}

export async function buildGoogleWorkspaceEvidenceBridgeProof(options: GoogleWorkspaceEvidenceBridgeOptions): Promise<GoogleWorkspaceEvidenceBridgeProof> {
  const tenantId = options.tenantId ?? options.config?.tenant_id ?? LOCAL_PRIMARY_TENANT;
  const connector = googleWorkspaceReadOnlyConnector();
  const config = options.config ?? defaultConfig(tenantId);
  const resources = options.resources ?? await connector.runtime.discover(config);
  const matches = searchGoogleWorkspace(resources, options.query).slice(0, options.maxEvidence ?? 8);
  const selected = matches.length > 0 ? matches : resources.slice(0, options.maxEvidence ?? 8);
  const evidence = selected.map((resource, index) => evidenceFromGoogleWorkspaceResource(resource, index, options.storeRawContent === true));
  const packet = createEvidencePacket({
    userQuestion: options.query,
    finalConclusion: 'Google Workspace observations were bridged into a renderable EvidencePacket for Digital Twin Workspace review; this is read-only fixture/proof ingestion, not a live Google ingestion or controlled-validation readiness claim.',
    evidence,
    assumptions: ['Google Workspace resources came from the existing read-only connector runtime.', 'Raw source content is summarized unless storeRawContent is explicitly enabled by the caller.'],
    missingInformation: ['Live Google OAuth retrieval status is not asserted by this bridge proof.', 'Independent controlled validation remains outstanding.'],
    policies: ['google_workspace_readonly_only', 'no_google_writes', 'no_raw_content_storage_by_default', 'no_live_google_ingestion_claim', 'no_controlled_validation_readiness_claim'],
    constraints: ['No send, create, edit, update, upload, share, move, or delete operation is performed.', 'All evidence records preserve source references and highlight targets for Digital Twin rendering.'],
    actions: ['Review highlighted Digital Twin source regions before making operational decisions.', 'Run live Google ingestion validation separately when approved capacity, credentials, and governance are available.'],
    capacity: { requestedWork: 'Google Workspace evidence bridge proof review', owner: 'workspace-owner', resourcesRequired: ['read-only connector fixture', 'Digital Twin Workspace renderer'], resourcesAvailable: ['read-only connector fixture'], currentBottlenecks: ['live Google validation not part of this proof'], demandRisk: 'medium' },
    relatedEntities: selected.map((resource) => resource.resource_id)
  });
  return {
    connector_id: 'google_workspace_readonly',
    bridge_id: bridgeId(),
    live_google_ingestion: false,
    raw_content_stored_by_default: false,
    controlled_validation_ready: false,
    resources_observed: resources.length,
    searched_resources: matches.length,
    evidence_packet: packet,
    relationship_graph: buildWorkspaceRelationshipGraph(resources),
    executive_operations_brief: buildExecutiveOperationsBrief(resources, { reality_graph_id: packet.reality_graph_id, verification_graph_id: packet.verification_graph_id }),
    guardrails: ['read_only_connector_reused', 'google_writes_blocked', 'raw_content_summarized_by_default', 'live_ingestion_not_claimed', 'controlled_validation_not_claimed']
  };
}
