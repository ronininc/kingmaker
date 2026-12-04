import type { Connector, ConnectorConfiguration, ConnectorExecution, ConnectorHealth, ConnectorLane, ConnectorManifest, ConnectorResource, ConnectorResult, ConnectorRuntime, ConnectorTransport } from './connector-model.js';
import { connectorBreakerRetryCount } from './capability-readiness.js';
import { assessRisk, evaluatePolicy as evaluatePolicyRuntime, requiredPermissions as requiredPermissionsRuntime } from '../policy/policy-runtime.js';
import type { PolicyEvaluationInput, PolicyScope } from '../policy/policy-model.js';

/**
 * Prefixed onto every demo diagnostic, evidence reference and audit summary. A
 * surface may render only one of those strings, so each has to carry the marker
 * on its own rather than relying on a sibling field being read.
 */
export const DEMO_NO_TRANSPORT_BANNER = 'DEMO CONNECTOR — NO TRANSPORT, NOTHING WAS FETCHED OR SENT';
export const DEMO_NO_TRANSPORT_REASON = 'This is a reference/demo connector: it performs no network or process I/O, so nothing was fetched and no action was performed. Every value it returns is built-in demo data.';

export function now(): string { return new Date().toISOString(); }
export function connectorId(prefix: string): string { return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`; }
export function demoNotice(name: string): string { return `${name} is a DEMO connector. ${DEMO_NO_TRANSPORT_REASON}`; }

/**
 * Health for a demo lane is overridden here rather than trusted from the caller:
 * transport metrics describe a transport, and a demo connector has none. Leaving
 * these to each connector is how "repository reachable: true" got emitted for a
 * repository that was never contacted.
 */
export function createHealth(input: Partial<ConnectorHealth> & { connector_id: string; tenant_id: string; version: string; lane: ConnectorLane; transport: ConnectorTransport }): ConnectorHealth {
  const demo = input.lane === 'demo';
  return {
    connector_id: input.connector_id,
    tenant_id: input.tenant_id,
    lane: input.lane,
    transport: input.transport,
    status: demo ? 'demo_fixture' : input.status ?? 'healthy',
    availability: demo ? 0 : input.availability ?? 1,
    latency_ms: input.latency_ms ?? 0,
    // A demo connector never reads or sends a credential, so reporting auth as
    // 'configured' would imply a wired auth path that does not exist.
    authentication: demo ? 'not_required' : input.authentication ?? 'not_required',
    rate_limit_remaining: demo ? undefined : input.rate_limit_remaining,
    last_sync: demo ? undefined : input.last_sync,
    last_execution: input.last_execution,
    last_failure: input.last_failure,
    // Driven by the connector circuit breaker's consecutive-failure count so the
    // field reflects real probe history instead of staying inert at 0. A demo
    // lane has no transport, so it can never accrue a retry count.
    retry_count: input.retry_count ?? (demo ? 0 : connectorBreakerRetryCount(input.tenant_id, input.connector_id)),
    success_rate: demo ? 0 : input.success_rate ?? 1,
    version: input.version,
    checked_at: input.checked_at ?? now(),
    diagnostics: demo ? [DEMO_NO_TRANSPORT_BANNER, 'credentials are never read or sent by a demo connector', ...(input.diagnostics ?? [])] : input.diagnostics ?? [],
  };
}

/**
 * The single constructor for a demo connector's execute/rollback result. Every
 * no-work field is set here once, so a new demo operation cannot forget to
 * declare that nothing ran. `verified` is hard-coded false: a no-op verifies
 * nothing, and callers derive verification state from it.
 */
export function demoResult(input: { execution: ConnectorExecution; action: string; output?: Record<string, unknown> }): ConnectorResult {
  return {
    connector_execution_id: input.execution.connector_execution_id,
    status: 'demo_no_transport',
    lane: 'demo',
    transport: 'NONE_DEMO_FIXTURE',
    demo: true,
    performed_work: false,
    no_work_reason: DEMO_NO_TRANSPORT_REASON,
    output: { ...input.output, demo: true, performed_work: false, transport: 'NONE_DEMO_FIXTURE', action: input.action, notice: `${DEMO_NO_TRANSPORT_BANNER}. ${DEMO_NO_TRANSPORT_REASON}` },
    evidence_reference: `connector://${input.execution.connector_id}/demo-no-transport/no-work-performed/${input.execution.connector_execution_id}`,
    verified: false,
    timestamp: now(),
  };
}

/** Demo-lane resources carry the marker on the resource itself, because they outlive the discovery call that produced them. */
export function demoResourceFields(): Pick<ConnectorResource, 'lane' | 'transport' | 'demo'> { return { lane: 'demo', transport: 'NONE_DEMO_FIXTURE', demo: true }; }
export function registerConnector(manifest: ConnectorManifest, runtime: Omit<ConnectorRuntime, 'connector_id'>): Connector { return { manifest, runtime: { connector_id: manifest.id, ...runtime } }; }
export function createConfiguration(input: { connector_id: string; tenant_id: string; enabled?: boolean; auth_type?: ConnectorConfiguration['auth_type']; credential_ref?: string; settings?: Record<string, unknown> }): ConnectorConfiguration { const at = now(); return { connector_id: input.connector_id, tenant_id: input.tenant_id, enabled: input.enabled ?? true, auth_type: input.auth_type ?? 'None', credential_ref: input.credential_ref, settings: input.settings ?? {}, created_at: at, updated_at: at }; }
export async function authenticate(connector: Connector, config: ConnectorConfiguration): Promise<ConnectorHealth> { return connector.runtime.authenticate(config); }
export async function discover(connector: Connector, config: ConnectorConfiguration): Promise<ConnectorResource[]> { return connector.runtime.discover(config); }
export async function observe(connector: Connector, config: ConnectorConfiguration): Promise<ConnectorResource[]> { return connector.runtime.observe(config); }
export async function execute(connector: Connector, input: ConnectorExecution): Promise<ConnectorResult> { return connector.runtime.execute(input); }
export async function rollback(connector: Connector, input: ConnectorExecution): Promise<ConnectorResult> { return connector.runtime.rollback(input); }
export async function health(connector: Connector, config: ConnectorConfiguration): Promise<ConnectorHealth> { return connector.runtime.health(config); }
export function manifest(connector: Connector): ConnectorManifest { return connector.manifest; }

export function requiredPermissions(operation: string) { return requiredPermissionsRuntime(operation); }
export function riskAssessment(input: PolicyEvaluationInput) { return assessRisk(input); }
export function approvalRequirements(input: PolicyEvaluationInput) { return assessRisk(input).approval_requirement; }
export function policyScope(connector: Connector): PolicyScope[] { return ['Connector', 'ExternalResource', 'Execution', ...connector.manifest.digital_twin_mappings.map(() => 'DigitalTwin' as PolicyScope)]; }
export function evaluatePolicy(input: PolicyEvaluationInput) { return evaluatePolicyRuntime(input); }
