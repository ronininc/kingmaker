// MODEL TRIALS — which device a measurement belongs to.
//
// A trial result is only true for the machine it ran on: a 1.5B coder that streams 20 tok/s on this M3/8 GB
// may thrash a 4 GB box and idle on a 64 GB EVO-X2. So every trial row, every dud and every role adoption is
// keyed by the device. The key is a hash of the hardware identity (the platform UUID on a Mac, machine-id on
// Linux), never the raw UUID, plus the class (chip + RAM) so identical machines can be compared later. It does
// NOT use the data folder, because the window app and Sol Ghost keep separate data folders on the same Mac and
// must share one device's results.

import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { arch, cpus, hostname, platform, totalmem } from 'node:os';

export interface DeviceProfile {
  /** Stable per-machine key: `dev-<16 hex>` (a hash, never the raw hardware UUID). */
  deviceId: string;
  /** Hardware class: identical machines share it (`darwin-arm64-apple-m3-8gb`). */
  classKey: string;
  /** For people: "Apple M3 · 8 GB · darwin arm64". */
  label: string;
  platform: NodeJS.Platform;
  arch: string;
  chip: string;
  ramBytes: number;
  ramGb: number;
  /** Where the identity came from: the hardware UUID, machine-id, or the hostname fallback (weaker). */
  identitySource: 'platform-uuid' | 'machine-id' | 'hostname';
}

export interface DeviceProfileDeps {
  platform?: NodeJS.Platform;
  arch?: string;
  chip?: string;
  ramBytes?: number;
  /** Raw hardware identity (tests). */
  hardwareId?: { value: string; source: DeviceProfile['identitySource'] } | null;
}

function slug(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || 'unknown';
}

function readHardwareId(plat: NodeJS.Platform): { value: string; source: DeviceProfile['identitySource'] } {
  try {
    if (plat === 'darwin') {
      const out = execFileSync('/usr/sbin/ioreg', ['-rd1', '-c', 'IOPlatformExpertDevice'], { encoding: 'utf8', timeout: 3_000 });
      const m = /"IOPlatformUUID"\s*=\s*"([0-9A-Fa-f-]{16,})"/.exec(out);
      if (m) return { value: m[1]!, source: 'platform-uuid' };
    } else if (plat === 'linux') {
      for (const path of ['/etc/machine-id', '/var/lib/dbus/machine-id']) {
        if (existsSync(path)) {
          const id = readFileSync(path, 'utf8').trim();
          if (id) return { value: id, source: 'machine-id' };
        }
      }
    }
  } catch { /* fall back below */ }
  return { value: hostname(), source: 'hostname' };
}

let cached: DeviceProfile | null = null;

/** The device this process runs on. Cached: the hardware does not change under a running server. */
export function currentDeviceProfile(deps: DeviceProfileDeps = {}): DeviceProfile {
  const injected = Object.keys(deps).length > 0;
  if (!injected && cached) return cached;
  const plat = deps.platform ?? platform();
  const cpuArch = deps.arch ?? arch();
  const chip = (deps.chip ?? cpus()[0]?.model ?? 'unknown cpu').trim();
  const ramBytes = deps.ramBytes ?? totalmem();
  const ramGb = Math.round(ramBytes / 1024 ** 3);
  const hw = deps.hardwareId === undefined ? readHardwareId(plat) : (deps.hardwareId ?? { value: 'unknown', source: 'hostname' as const });
  const deviceId = `dev-${createHash('sha256').update(`solomon-device-v1\0${plat}\0${hw.value}`).digest('hex').slice(0, 16)}`;
  const profile: DeviceProfile = {
    deviceId,
    classKey: `${plat}-${cpuArch}-${slug(chip)}-${ramGb}gb`,
    label: `${chip} · ${ramGb} GB · ${plat} ${cpuArch}`,
    platform: plat,
    arch: cpuArch,
    chip,
    ramBytes,
    ramGb,
    identitySource: hw.source,
  };
  if (!injected) cached = profile;
  return profile;
}

export function __resetDeviceProfileCache(): void { cached = null; }
