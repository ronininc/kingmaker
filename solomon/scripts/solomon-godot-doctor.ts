#!/usr/bin/env tsx
/**
 * solomon:godot:doctor — truthful Godot toolchain report.
 * Never claims AVAILABLE from config alone; it invokes the executable and checks
 * the reported version against the pin.
 */
import { getGodotToolchainReport } from '../server/src/runtime/godot/godot-toolchain.js';

const report = getGodotToolchainReport();
// Redact absolute paths for console friendliness while keeping the basename.
const redact = (s: string | null) => (s ? s.replace(/(?:\/[^\s/]+){2,}/g, (m) => '…/' + m.slice(m.lastIndexOf('/') + 1)) : s);

console.log('\n=== SOLOMON TWIN RENDERER — GODOT DOCTOR ===');
console.log('status            :', report.status);
console.log('binary            :', redact(report.binary));
console.log('reportedVersion   :', report.reportedVersion);
console.log('pinnedVersion     :', report.pinnedVersion, `(accept major ${report.acceptedMajor}, min minor ${report.minMinor})`);
console.log('compatible        :', report.compatible);
console.log('rendererProject   :', report.projectPath ? 'found' : 'MISSING');
console.log('contractSchema    :', report.contractSchemaVersion);
console.log('reason            :', report.reason);
console.log('captureMode       :', report.captureModeNote);
console.log('');

// Doctor is informational and always exits 0 — the truthful status is the payload.
process.exit(0);
