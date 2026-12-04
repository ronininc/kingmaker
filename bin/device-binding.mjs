// device-binding.mjs — the two-key install, npm half (K Office edition).
//
// The house design (Robbie, 2026-10-28 22:56), proven by the @ronininc/kingmaker shim and
// carried here unchanged in shape: the two-key system is the LAUNCHER + the NPM COMMANDS.
// Key one: the Launcher carries the matching hash for that device — at activation it writes
// the device record (~/.kingmaker/device.json, or $K_OFFICE_DEVICE_RECORD):
//   { schema: 'kingmaker.device/1', deviceId, deviceHash, signerFp, issuedAt }
// The record is the Launcher's, in the Launcher's schema — K Office consumes it as-is, which
// is exactly the interop: one activation, one record, every Ronin install command reads it.
// deviceHash is computed at activation from the device's own identity material; this shim
// only ever COMPARES it — it holds no key material and computes nothing from secrets.
//
// Key two: this command downloads and verifies in one process. When a K Office release is
// cut for ONE device (manifest.deviceBinding.deviceHash), the gate below refuses the install
// unless the launcher-carried hash matches — before a single part is fetched. A command
// pasted on the wrong machine dies here. A release with no deviceBinding is release-wide and
// installs anywhere, and the gate says so out loud (never silently).
//
// SIGNING: the shim never signs and never fakes a signature. The signed copy is sealed at
// activation by the installation's signer (owner-held key). installReceipt() states the
// receipt that signer seals; the signer is an injected seam — null in production, in which
// case the receipt is written unsigned and LABELED unsigned.

export const DEVICE_SCHEMA = 'kingmaker.device/1';
export const RECEIPT_SCHEMA = 'k-office.install-receipt/1';
const SHA256_HEX = /^[0-9a-f]{64}$/;

export class BindingError extends Error {}

export function parseDeviceRecord(json, source = 'device record') {
  if (!json || typeof json !== 'object') {
    throw new BindingError(`${source}: not a JSON object`);
  }
  if (json.schema !== DEVICE_SCHEMA) {
    throw new BindingError(`${source}: unexpected schema ${JSON.stringify(json.schema)} (want ${DEVICE_SCHEMA})`);
  }
  if (typeof json.deviceId !== 'string' || json.deviceId.length === 0) {
    throw new BindingError(`${source}: deviceId missing`);
  }
  if (typeof json.deviceHash !== 'string' || !SHA256_HEX.test(json.deviceHash)) {
    throw new BindingError(`${source}: deviceHash must be a sha256 hex digest`);
  }
  return {
    schema: DEVICE_SCHEMA,
    deviceId: json.deviceId,
    deviceHash: json.deviceHash,
    signerFp: typeof json.signerFp === 'string' ? json.signerFp : null,
    issuedAt: typeof json.issuedAt === 'string' ? json.issuedAt : null,
  };
}

// The gate. Throws BindingError (fail-closed) or returns the binding mode.
export function bindingGate({ deviceRecord, manifest }) {
  const bound = manifest?.deviceBinding?.deviceHash;
  if (bound !== undefined && bound !== null) {
    if (typeof bound !== 'string' || !SHA256_HEX.test(bound)) {
      throw new BindingError('the release manifest carries a malformed deviceBinding hash — refusing. Nothing installed.');
    }
    if (!deviceRecord) {
      throw new BindingError('this K Office release is bound to one device, but this machine carries no launcher device record. Nothing installed.');
    }
    if (deviceRecord.deviceHash !== bound) {
      throw new BindingError('device hash mismatch: this copy was cut for another device. Nothing installed.');
    }
    return { mode: 'device', deviceId: deviceRecord.deviceId };
  }
  return { mode: 'release', deviceId: deviceRecord?.deviceId ?? null };
}

// The receipt the activation signer seals. Field order is fixed so the
// payload string is stable for signing/verification.
export function receiptPayload(receipt) {
  return [
    receipt.schema, receipt.tag, receipt.version, receipt.unit,
    receipt.deviceId ?? '', receipt.deviceHash ?? '', receipt.installedAt,
  ].join('\n');
}

export function installReceipt({ deviceRecord, manifest, unitKey, at, signer = null }) {
  const base = {
    schema: RECEIPT_SCHEMA,
    tag: manifest.tag ?? `v${manifest.version}`,
    version: manifest.version,
    unit: unitKey,
    deviceId: deviceRecord?.deviceId ?? null,
    deviceHash: deviceRecord?.deviceHash ?? null,
    installedAt: at,
  };
  if (!signer) {
    return {
      ...base, signature: null,
      signatureNote: 'unsigned — sealed by the installation signer at activation; the shim never fakes a signature',
    };
  }
  return { ...base, signature: signer(receiptPayload(base)) };
}
