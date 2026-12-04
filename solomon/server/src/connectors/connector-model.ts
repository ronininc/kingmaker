import type { DigitalTwinObjectType } from '../digital_twin/digital-twin-model.js';

export type ConnectorCapability = 'Read' | 'Write' | 'Update' | 'Delete' | 'Observe' | 'Subscribe' | 'Execute' | 'Search' | 'Export' | 'Import' | 'Notify' | 'Schedule' | 'Verify' | 'Rollback';
export type ConnectorAuthType = 'OAuth2' | 'APIKey' | 'BearerToken' | 'BasicAuth' | 'JWT' | 'SessionCookie' | 'LocalCredentials' | 'Custom' | 'None';

/**
 * Where a connector's payload actually came from. Only LIVE_REMOTE means bytes
 * crossed the network; LOCAL_PROCESS is real I/O against this machine; and
 * NONE_DEMO_FIXTURE means the payload is built-in demo data that contacted
 * nothing at all.
 *
 * Callers must gate on this instead of on `status`, because a demo no-op used to
 * be byte-for-byte indistinguishable from a completed live operation. Nothing in
 * server/src/connectors emits LIVE_REMOTE — the real transports live in
 * server/src/runtime/connector-transports.ts.
 */
export type ConnectorTransport = 'LIVE_REMOTE' | 'LOCAL_PROCESS' | 'NONE_DEMO_FIXTURE';
/** `demo` connectors ship fixture data as a reference implementation. */
export type ConnectorLane = 'live' | 'demo';

/** `demo_fixture` is the only status a demo-lane connector may report — it never earns `healthy`. */
export type ConnectorHealthStatus = 'healthy' | 'degraded' | 'unavailable' | 'auth_required' | 'rate_limited' | 'disabled' | 'demo_fixture';
export type ConnectorSubscriptionMode = 'Polling' | 'Webhooks' | 'Streaming' | 'ScheduledSync' | 'ManualRefresh';
/** `demo_no_transport` is deliberately distinct from both `completed` and `failed`: nothing was attempted. */
export type ConnectorOperationState = 'planned' | 'pending_approval' | 'approved' | 'running' | 'completed' | 'verified' | 'failed' | 'rolled_back' | 'blocked' | 'demo_no_transport';

export interface ConnectorPermission { permission_id: string; name: string; description: string; required: boolean; }
export interface ConnectorVersion { version: string; runtime_api_version: string; released_at: string; }
export interface ConnectorSchema { schema_id: string; resource_type: string; fields: Record<string, string>; required_fields: string[]; }
export interface ConnectorConfiguration { connector_id: string; tenant_id: string; enabled: boolean; auth_type: ConnectorAuthType; credential_ref?: string; settings: Record<string, unknown>; created_at: string; updated_at: string; }
export interface ConnectorHealth { connector_id: string; tenant_id: string; lane: ConnectorLane; transport: ConnectorTransport; status: ConnectorHealthStatus; availability: number; latency_ms: number; authentication: 'not_required' | 'configured' | 'missing' | 'failed'; rate_limit_remaining?: number; last_sync?: string; last_execution?: string; last_failure?: string; retry_count: number; success_rate: number; version: string; checked_at: string; diagnostics: string[]; }
export interface ConnectorResource { resource_id: string; connector_id: string; tenant_id: string; lane: ConnectorLane; transport: ConnectorTransport; demo: boolean; resource_type: string; display_name: string; source_reference: string; content?: string; metadata: Record<string, unknown>; discovered_at: string; updated_at: string; digital_twin_id?: string; }
export interface ConnectorOperation { operation_id: string; connector_id: string; operation_type: string; capability: ConnectorCapability; resource_type: string; description: string; requires_approval: boolean; rollback_supported: boolean; verification_required: boolean; }
export interface ConnectorExecution { connector_execution_id: string; connector_id: string; tenant_id: string; execution_graph_id?: string; resource_id?: string; operation_id: string; parameters: Record<string, unknown>; capacity_decision?: string; approval_state: 'pending' | 'approved' | 'rejected'; verification_state: string; rollback_id?: string; state: ConnectorOperationState; started_at?: string; completed_at?: string; }
export interface ConnectorResult { connector_execution_id: string; status: 'ok' | 'blocked' | 'failed' | 'demo_no_transport'; lane: ConnectorLane; transport: ConnectorTransport; demo: boolean; /** The one field to gate on: false means no external system was contacted at all. */ performed_work: boolean; /** Why no work happened, or null once a real transport actually runs. */ no_work_reason: string | null; output: Record<string, unknown>; evidence_reference: string; verified: boolean; timestamp: string; }
export interface ConnectorFailure { failure_id: string; connector_id: string; tenant_id: string; resource_id?: string; operation_id?: string; error_code: string; message: string; recoverable: boolean; retry_after_ms?: number; timestamp: string; }
export interface ConnectorAudit { audit_id: string; tenant_id: string; connector_id: string; lane: ConnectorLane; transport: ConnectorTransport; demo: boolean; performed_work: boolean; resource_id?: string; operation_id?: string; execution_graph_id?: string; approval?: string; verification?: string; rollback?: string; duration_ms: number; result: string; errors: string[]; created_at: string; }
export interface ConnectorSubscription { subscription_id: string; connector_id: string; tenant_id: string; mode: ConnectorSubscriptionMode; resource_type?: string; schedule?: string; callback_url?: string; last_event_at?: string; enabled: boolean; created_at: string; }
export interface ConnectorDigitalTwinMapping { resource_type: string; object_type: DigitalTwinObjectType; source_type: string; content_fields: string[]; anchor_fields: string[]; operational_object_type?: string; }
export interface ConnectorManifest { id: string; name: string; vendor: string; lane: ConnectorLane; transport: ConnectorTransport; demo: boolean; /** Operator-facing sentence stating the connector contacts nothing; null only on a live lane. */ demo_notice: string | null; version: ConnectorVersion; description: string; supported_resources: string[]; supported_operations: ConnectorOperation[]; authentication_types: ConnectorAuthType[]; required_permissions: ConnectorPermission[]; capabilities: ConnectorCapability[]; digital_twin_mappings: ConnectorDigitalTwinMapping[]; verification_hooks: string[]; execution_hooks: string[]; rollback_hooks: string[]; health_checks: string[]; rate_limits: { window: string; max: number }[]; schemas: ConnectorSchema[]; }
export interface Connector { manifest: ConnectorManifest; runtime: ConnectorRuntime; }
export interface ConnectorRuntime { connector_id: string; canHandle(resource: { source_reference?: string; resource_type?: string }): boolean; authenticate(config: ConnectorConfiguration): Promise<ConnectorHealth>; discover(config: ConnectorConfiguration): Promise<ConnectorResource[]>; observe(config: ConnectorConfiguration): Promise<ConnectorResource[]>; execute(input: ConnectorExecution): Promise<ConnectorResult>; rollback(input: ConnectorExecution): Promise<ConnectorResult>; health(config: ConnectorConfiguration): Promise<ConnectorHealth>; }
