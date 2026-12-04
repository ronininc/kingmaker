// DEVICE PROBE — what this Mac can run, so the installer can mark ONE option "Recommended" per node and
// disable anything that will not fit ("too large for this device", with the reason).
// Cheap and read-only: os.* + statfs + a file-existence check for Rosetta. No subprocess, no network.
// GPU class is inferred, not measured: Apple silicon = unified-memory GPU (its budget IS the RAM figure);
// on Intel Macs it is reported as "unknown" rather than guessed.
import { existsSync, statfsSync } from 'node:fs';
import os from 'node:os';

export function probeDevice({ osImpl = os, statfs = statfsSync, exists = existsSync, diskPath = osImpl.homedir(), platform = process.platform, arch = process.arch } = {}) {
  const cpus = osImpl.cpus?.() ?? [];
  const chip = String(cpus[0]?.model ?? 'unknown').trim();
  const appleSilicon = platform === 'darwin' && (arch === 'arm64' || /Apple M\d/i.test(chip));
  const ramBytes = Number(osImpl.totalmem?.() ?? 0);
  let freeDiskBytes = null;
  try { const s = statfs(diskPath); freeDiskBytes = Number(s.bavail) * Number(s.bsize); } catch { /* unknown */ }
  const rosetta = !appleSilicon ? true : exists('/Library/Apple/usr/libexec/oah/libRosettaRuntime');
  return {
    platform, arch, chip, appleSilicon,
    ramBytes, ramGB: Math.round(ramBytes / 2 ** 30),
    freeDiskBytes,
    gpuClass: appleSilicon ? 'apple-unified' : 'unknown',
    cores: cpus.length,
    rosetta,
  };
}

export function describeDevice(d) {
  return `${d.chip} · ${d.arch} · ${d.ramGB} GB RAM · ${d.freeDiskBytes == null ? '? GB' : `${Math.floor(d.freeDiskBytes / 1e9)} GB`} free · GPU ${d.gpuClass}`;
}
