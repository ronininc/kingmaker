import { createHash } from 'node:crypto';
import { getGovernanceStorage } from '../storage/db.js';
import { appendLedger } from '../storage/ledger.js';
import { generateId } from '../utils/ids.js';
import { createDeviceProfile, type SolomonDeviceType } from './device-ecosystem.js';
import { normalizeTenantId } from './tenant-context.js';

export type DeviceEnrollmentStatus =
  | 'PENDING_USER_PERMISSION'
  | 'APPROVED_CONNECTOR_CONFIGURATION_REQUIRED'
  | 'APPROVED_ADAPTER_BUILD_REQUIRED'
  | 'REVOKED';

export interface EligibleDeviceConnector {
  connectorId: string;
  label: string;
  availableInRuntime: boolean;
  defaultAccess: 'READ_ONLY' | 'PROPOSAL_ONLY';
  requiredPermissionScopes: string[];
  disclosure: string;
}

export interface DeviceAdapterBuildProposal {
  proposalId: string;
  protocol: string;
  requestedCapabilities: string[];
  status: 'PROPOSED_NOT_BUILT';
  requiresOperatorApproval: true;
  requiresSandboxValidation: true;
  automaticInstallPerformed: false;
}

export interface DeviceCapabilityEnrollment {
  enrollmentId: string;
  tenantId: string;
  deviceFingerprintDigest: string;
  deviceType: SolomonDeviceType;
  displayName: string;
  transport: string;
  status: DeviceEnrollmentStatus;
  discoveredCapabilities: string[];
  eligibleConnectors: EligibleDeviceConnector[];
  adapterBuildProposals: DeviceAdapterBuildProposal[];
  deviceProfileId: string | null;
  operatorApprovedAt: string | null;
  revokedAt: string | null;
  createdAt: string;
  updatedAt: string;
  auditEventId: string;
}

interface DeviceRow extends Omit<DeviceCapabilityEnrollment, 'discoveredCapabilities' | 'eligibleConnectors' | 'adapterBuildProposals'> {
  discoveredCapabilitiesJson: string;
  eligibleConnectorsJson: string;
  adapterBuildProposalsJson: string;
}

const TYPES = new Set<SolomonDeviceType>(['vehicle', 'phone', 'laptop', 'wearable', 'sensor', 'room', 'edge_node', 'payment_terminal', 'fabrication_machine', 'automation']);
const AVAILABLE_CONNECTORS = new Set(['browser', 'clover', 'os_terminal']);

function cleanText(value: unknown, label: string, maximum = 120): string {
  const text = String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, '').trim();
  if (!text || text.length > maximum) throw new Error(`FAIL_CLOSED: ${label} is required and must be at most ${maximum} characters.`);
  return text;
}

function cleanCapabilities(values: unknown): string[] {
  if (!Array.isArray(values)) return [];
  return [...new Set(values.map((value) => String(value).trim().toLowerCase()).filter((value) => /^[a-z0-9._:-]{1,80}$/.test(value)))].slice(0, 64);
}

function hydrate(row: DeviceRow): DeviceCapabilityEnrollment {
  const { discoveredCapabilitiesJson, eligibleConnectorsJson, adapterBuildProposalsJson, ...record } = row;
  return {
    ...record,
    discoveredCapabilities: JSON.parse(discoveredCapabilitiesJson || '[]') as string[],
    eligibleConnectors: JSON.parse(eligibleConnectorsJson || '[]') as EligibleDeviceConnector[],
    adapterBuildProposals: JSON.parse(adapterBuildProposalsJson || '[]') as DeviceAdapterBuildProposal[],
  };
}

function connector(connectorId: string, label: string, scopes: string[], disclosure: string): EligibleDeviceConnector {
  return {
    connectorId,
    label,
    availableInRuntime: AVAILABLE_CONNECTORS.has(connectorId),
    defaultAccess: 'READ_ONLY',
    requiredPermissionScopes: scopes,
    disclosure,
  };
}

function eligibleFor(deviceType: SolomonDeviceType, capabilities: string[]): EligibleDeviceConnector[] {
  const entries: EligibleDeviceConnector[] = [];
  if (deviceType === 'phone') {
    entries.push(connector('browser', 'Phone browser evidence capture', ['browser_capture'], 'Screen or browser capture remains read-only until a separately confirmed device-control action exists.'));
    entries.push(connector('ios_native', 'iOS native orchestration', ['device_read', 'device_control'], 'Requires a signed iOS companion and Apple-granted entitlements; no silent device control.'));
  }
  if (deviceType === 'laptop' || deviceType === 'edge_node') {
    entries.push(connector('os_terminal', 'Allowlisted local terminal', ['terminal_diagnostics'], 'Only allowlisted diagnostics are eligible by default; commands remain proposal-and-confirmation gated.'));
    entries.push(connector('browser', 'Browser evidence capture', ['browser_capture'], 'Capture is read-only and tenant scoped.'));
  }
  if (deviceType === 'payment_terminal') {
    entries.push(connector('clover', 'Clover merchant terminal', ['clover_read'], 'Defaults to Clover read-only merchant scopes; financial writes are never granted by enrollment.'));
  }
  if (deviceType === 'fabrication_machine') {
    const protocol = capabilities.find((capability) => ['octoprint', 'prusalink', 'moonraker', 'serial'].includes(capability)) ?? 'fabrication_device';
    entries.push(connector(protocol, `${protocol} fabrication control`, ['fabrication_status_read', 'fabrication_job_proposal'], 'Machine motion and print execution require a validated adapter, safety interlocks, and a separate operator confirmation.'));
  }
  if (deviceType === 'automation') {
    const protocol = capabilities.includes('mqtt') ? 'mqtt' : capabilities.includes('n8n') ? 'n8n' : 'automation_webhook';
    entries.push(connector(protocol, `${protocol} automation`, ['automation_read', 'automation_proposal'], 'Enrollment may discover flows but cannot execute or publish an automation without a confirmed workflow proposal.'));
  }
  if (entries.length === 0) {
    entries.push(connector('device_profile', 'Device profile', ['device_read'], 'This device type is profile-only until a protocol-specific adapter is validated.'));
  }
  return entries;
}

function getEnrollment(enrollmentId: string, tenantIdInput: string): DeviceCapabilityEnrollment {
  const tenantId = normalizeTenantId(tenantIdInput);
  const row = getGovernanceStorage().read('getDeviceCapabilityEnrollment', (db) => db.prepare(`
    SELECT * FROM device_capability_enrollments WHERE enrollmentId = ? AND tenantId = ?
  `).get(enrollmentId, tenantId) as DeviceRow | undefined);
  if (!row) throw new Error('FAIL_CLOSED: Device enrollment was not found in this tenant.');
  return hydrate(row);
}

export function discoverDeviceCandidate(params: {
  tenantId?: string;
  userId?: string;
  deviceType: SolomonDeviceType;
  displayName: string;
  transport: string;
  hardwareFingerprint: string;
  discoveredCapabilities?: string[];
}): DeviceCapabilityEnrollment {
  if (!TYPES.has(params.deviceType)) throw new Error('FAIL_CLOSED: Unsupported device type.');
  const tenantId = normalizeTenantId(params.tenantId);
  const transport = cleanText(params.transport, 'transport', 60).toLowerCase();
  const fingerprint = cleanText(params.hardwareFingerprint, 'hardwareFingerprint', 512);
  const digest = createHash('sha256').update(`${tenantId}\0${transport}\0${fingerprint}`).digest('hex');
  const capabilities = cleanCapabilities(params.discoveredCapabilities);
  const existing = getGovernanceStorage().read('findDeviceCapabilityEnrollment', (db) => db.prepare(`
    SELECT * FROM device_capability_enrollments WHERE tenantId = ? AND deviceFingerprintDigest = ?
  `).get(tenantId, digest) as DeviceRow | undefined);
  if (existing && existing.status !== 'REVOKED') return hydrate(existing);

  const now = new Date().toISOString();
  const eligibleConnectors = eligibleFor(params.deviceType, capabilities);
  if (existing?.status === 'REVOKED') {
    const ledger = appendLedger({
      tenantId,
      userId: params.userId || 'device-discovery',
      requestPayload: { action: 'device.rediscovered', enrollmentId: existing.enrollmentId, deviceType: params.deviceType, transport, capabilities },
      responsePayload: { status: 'PENDING_USER_PERMISSION', controlEnabled: false, priorEnrollmentWasRevoked: true },
      recordType: 'ACTION',
    });
    getGovernanceStorage().write('rediscoverDeviceCapabilityEnrollment', (db) => {
      db.prepare(`
        UPDATE device_capability_enrollments
        SET deviceType = ?, displayName = ?, transport = ?, status = 'PENDING_USER_PERMISSION',
            discoveredCapabilitiesJson = ?, eligibleConnectorsJson = ?, adapterBuildProposalsJson = '[]',
            deviceProfileId = NULL, operatorApprovedAt = NULL, revokedAt = NULL, updatedAt = ?, auditEventId = ?
        WHERE enrollmentId = ? AND tenantId = ? AND status = 'REVOKED'
      `).run(params.deviceType, cleanText(params.displayName, 'displayName'), transport, JSON.stringify(capabilities),
        JSON.stringify(eligibleConnectors), now, ledger.hash, existing.enrollmentId, tenantId);
    });
    return getEnrollment(existing.enrollmentId, tenantId);
  }
  const enrollmentId = generateId('device_enrollment');
  const ledger = appendLedger({
    tenantId,
    userId: params.userId || 'device-discovery',
    requestPayload: { action: 'device.discovered', enrollmentId, deviceType: params.deviceType, transport, capabilities },
    responsePayload: { status: 'PENDING_USER_PERMISSION', controlEnabled: false, eligibleConnectorIds: eligibleConnectors.map((entry) => entry.connectorId) },
    recordType: 'ACTION',
  });
  getGovernanceStorage().write('createDeviceCapabilityEnrollment', (db) => {
    db.prepare(`
      INSERT INTO device_capability_enrollments
        (enrollmentId, tenantId, deviceFingerprintDigest, deviceType, displayName, transport, status,
         discoveredCapabilitiesJson, eligibleConnectorsJson, adapterBuildProposalsJson, deviceProfileId,
         operatorApprovedAt, revokedAt, createdAt, updatedAt, auditEventId)
      VALUES (?, ?, ?, ?, ?, ?, 'PENDING_USER_PERMISSION', ?, ?, '[]', NULL, NULL, NULL, ?, ?, ?)
    `).run(enrollmentId, tenantId, digest, params.deviceType, cleanText(params.displayName, 'displayName'), transport,
      JSON.stringify(capabilities), JSON.stringify(eligibleConnectors), now, now, ledger.hash);
  });
  return getEnrollment(enrollmentId, tenantId);
}

export function approveDeviceEnrollment(params: {
  enrollmentId: string;
  tenantId?: string;
  userId?: string;
  operatorConfirmed: boolean;
  approvedCapabilities?: string[];
}): DeviceCapabilityEnrollment {
  const tenantId = normalizeTenantId(params.tenantId);
  if (params.operatorConfirmed !== true) throw new Error('FAIL_CLOSED: Explicit operator confirmation is required.');
  const enrollment = getEnrollment(params.enrollmentId, tenantId);
  if (enrollment.status !== 'PENDING_USER_PERMISSION') throw new Error('FAIL_CLOSED: Only a pending device enrollment can be approved.');
  const approved = cleanCapabilities(params.approvedCapabilities ?? enrollment.discoveredCapabilities);
  const unauthorized = approved.filter((capability) => !enrollment.discoveredCapabilities.includes(capability));
  if (unauthorized.length) throw new Error('FAIL_CLOSED: Approval cannot add capabilities the device did not disclose.');

  const profile = createDeviceProfile({ tenantId, userId: params.userId, deviceType: enrollment.deviceType, displayName: enrollment.displayName });
  const missing = enrollment.eligibleConnectors.filter((entry) => !entry.availableInRuntime);
  const proposals: DeviceAdapterBuildProposal[] = missing.map((entry) => ({
    proposalId: generateId('adapter_proposal'),
    protocol: entry.connectorId,
    requestedCapabilities: approved,
    status: 'PROPOSED_NOT_BUILT',
    requiresOperatorApproval: true,
    requiresSandboxValidation: true,
    automaticInstallPerformed: false,
  }));
  const status: DeviceEnrollmentStatus = proposals.length > 0 ? 'APPROVED_ADAPTER_BUILD_REQUIRED' : 'APPROVED_CONNECTOR_CONFIGURATION_REQUIRED';
  const now = new Date().toISOString();
  const ledger = appendLedger({
    tenantId,
    userId: params.userId || 'device-enrollment-operator',
    requestPayload: { action: 'device.enrollment.approve', enrollmentId: enrollment.enrollmentId, approvedCapabilities: approved },
    responsePayload: { status, deviceProfileId: profile.deviceId, machineControlAllowed: false, adapterProposals: proposals.length },
    recordType: 'ACTION',
  });
  getGovernanceStorage().write('approveDeviceCapabilityEnrollment', (db) => {
    db.prepare(`
      UPDATE device_capability_enrollments
      SET status = ?, adapterBuildProposalsJson = ?, deviceProfileId = ?, operatorApprovedAt = ?, updatedAt = ?, auditEventId = ?
      WHERE enrollmentId = ? AND tenantId = ? AND status = 'PENDING_USER_PERMISSION'
    `).run(status, JSON.stringify(proposals), profile.deviceId, now, now, ledger.hash, enrollment.enrollmentId, tenantId);
  });
  return getEnrollment(enrollment.enrollmentId, tenantId);
}

export function revokeDeviceEnrollment(params: { enrollmentId: string; tenantId?: string; userId?: string; reason: string }): DeviceCapabilityEnrollment {
  const tenantId = normalizeTenantId(params.tenantId);
  const enrollment = getEnrollment(params.enrollmentId, tenantId);
  const reason = cleanText(params.reason, 'reason', 300);
  const now = new Date().toISOString();
  const ledger = appendLedger({
    tenantId,
    userId: params.userId || 'device-enrollment-operator',
    requestPayload: { action: 'device.enrollment.revoke', enrollmentId: enrollment.enrollmentId, reason },
    responsePayload: { status: 'REVOKED', connectorCredentialsRevokedSeparately: true },
    recordType: 'ACTION',
  });
  getGovernanceStorage().write('revokeDeviceCapabilityEnrollment', (db) => {
    db.prepare(`
      UPDATE device_capability_enrollments SET status = 'REVOKED', revokedAt = ?, updatedAt = ?, auditEventId = ?
      WHERE enrollmentId = ? AND tenantId = ?
    `).run(now, now, ledger.hash, enrollment.enrollmentId, tenantId);
  });
  return getEnrollment(enrollment.enrollmentId, tenantId);
}

export function listDeviceEnrollments(tenantIdInput?: string): DeviceCapabilityEnrollment[] {
  const tenantId = normalizeTenantId(tenantIdInput);
  const rows = getGovernanceStorage().read('listDeviceCapabilityEnrollments', (db) => db.prepare(`
    SELECT * FROM device_capability_enrollments WHERE tenantId = ? ORDER BY updatedAt DESC LIMIT 200
  `).all(tenantId) as unknown as DeviceRow[]);
  return rows.map(hydrate);
}

export const DEVICE_ENROLLMENT_TRUTH_BOUNDARY = Object.freeze({
  discoveryDoesNotGrantControl: true,
  explicitOperatorConfirmationRequired: true,
  financialWritesGrantedByEnrollment: false,
  machineControlGrantedByEnrollment: false,
  missingAdaptersAreProposalsOnly: true,
  automaticInstallPerformed: false,
  connectorExecutionStillRequiresSeparatePermissionAndConfirmation: true,
});
