import assert from 'node:assert/strict';
import { join } from 'node:path';
import { mkdtempSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';

const root = mkdtempSync(join(tmpdir(), 'solomon-device-enrollment-'));
mkdirSync(join(root, 'data', 'sqlite'), { recursive: true });
process.env.SOLOMON_RUNTIME_ROOT = root;
process.env.SOLOMON_DATA_DIR = join(root, 'data');
process.env.SOLOMON_SECURE_ROOT = join(root, 'secure');
process.env.SOLOMON_ENV_PATH = join(root, '.env');
process.env.NODE_ENV = 'test';

async function main(): Promise<void> {
  const [{ initDb }, { createTenant }, runtime] = await Promise.all([
    import('../../server/src/storage/db.js'),
    import('../../server/src/storage/tenants.js'),
    import('../../server/src/runtime/device-capability-enrollment.js'),
  ]);
  initDb();
  createTenant('primary', 'Primary');
  createTenant('other', 'Other');

  const clover = runtime.discoverDeviceCandidate({
    tenantId: 'primary', userId: 'root', deviceType: 'payment_terminal', displayName: 'Front Clover',
    transport: 'usb', hardwareFingerprint: 'clover-fixture-001', discoveredCapabilities: ['merchant.read', 'payment.status'],
  });
  assert.equal(clover.status, 'PENDING_USER_PERMISSION');
  assert.equal(clover.eligibleConnectors[0]?.connectorId, 'clover');
  assert.equal(clover.eligibleConnectors[0]?.defaultAccess, 'READ_ONLY');
  assert.equal(clover.deviceProfileId, null);
  assert.throws(() => runtime.approveDeviceEnrollment({ enrollmentId: clover.enrollmentId, tenantId: 'primary', operatorConfirmed: false }), /confirmation/i);
  const approvedClover = runtime.approveDeviceEnrollment({
    enrollmentId: clover.enrollmentId, tenantId: 'primary', userId: 'root', operatorConfirmed: true, approvedCapabilities: ['merchant.read'],
  });
  assert.equal(approvedClover.status, 'APPROVED_CONNECTOR_CONFIGURATION_REQUIRED');
  assert.ok(approvedClover.deviceProfileId);
  assert.equal(approvedClover.adapterBuildProposals.length, 0);

  const printer = runtime.discoverDeviceCandidate({
    tenantId: 'primary', userId: 'root', deviceType: 'fabrication_machine', displayName: 'Lab Printer',
    transport: 'lan', hardwareFingerprint: 'printer-fixture-001', discoveredCapabilities: ['octoprint', 'temperature.read', 'job.submit'],
  });
  assert.throws(() => runtime.approveDeviceEnrollment({
    enrollmentId: printer.enrollmentId, tenantId: 'primary', operatorConfirmed: true, approvedCapabilities: ['firmware.flash'],
  }), /did not disclose/i);
  const approvedPrinter = runtime.approveDeviceEnrollment({
    enrollmentId: printer.enrollmentId, tenantId: 'primary', userId: 'root', operatorConfirmed: true, approvedCapabilities: ['octoprint', 'temperature.read'],
  });
  assert.equal(approvedPrinter.status, 'APPROVED_ADAPTER_BUILD_REQUIRED');
  assert.equal(approvedPrinter.adapterBuildProposals[0]?.protocol, 'octoprint');
  assert.equal(approvedPrinter.adapterBuildProposals[0]?.automaticInstallPerformed, false);
  assert.throws(() => runtime.approveDeviceEnrollment({ enrollmentId: printer.enrollmentId, tenantId: 'primary', operatorConfirmed: true }), /pending/i);
  assert.equal(runtime.listDeviceEnrollments('other').length, 0, 'tenant data must remain isolated');
  const revoked = runtime.revokeDeviceEnrollment({ enrollmentId: printer.enrollmentId, tenantId: 'primary', reason: 'Operator disconnected device' });
  assert.equal(revoked.status, 'REVOKED');
  const rediscovered = runtime.discoverDeviceCandidate({
    tenantId: 'primary', userId: 'root', deviceType: 'fabrication_machine', displayName: 'Lab Printer',
    transport: 'lan', hardwareFingerprint: 'printer-fixture-001', discoveredCapabilities: ['octoprint', 'temperature.read'],
  });
  assert.equal(rediscovered.enrollmentId, printer.enrollmentId, 'rediscovery must reuse the durable fingerprint record');
  assert.equal(rediscovered.status, 'PENDING_USER_PERMISSION', 'a revoked device must ask permission again when rediscovered');
  assert.equal(rediscovered.deviceProfileId, null);
  assert.equal(runtime.DEVICE_ENROLLMENT_TRUTH_BOUNDARY.machineControlGrantedByEnrollment, false);
  console.log('Device capability enrollment PASS');
}

main().catch((error) => { console.error(error); process.exit(1); });
