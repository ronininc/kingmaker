// HOST READINGS — "without cooking my laptop", made concrete for the 8 GB M3, with no ceiling.
//
// Operator (2026-10-07): no budget; work like a download on a metered network, scaling back to keep the Mac
// responsive rather than hitting a ceiling. So these readings never refuse or fail a step. They choose how gently
// an app STARTS (a lighter quality tier, a lower starting duty cycle); while it runs, adaptive-pacer.ts scales it
// back and up from the live pressure signals. One heavy app at a time still holds (the heavy-job slot).
//
//   • thermal  — `pmset -g therm`: a recorded thermal or performance warning level above 0, or a CPU speed
//                limit under 100.
//   • load     — the 1-minute load average against the core count. macOS counts threads waiting on I/O and
//                swap in it, so on this swapping 8 GB Mac a load near the core count is normal (measured 10 on 8).
//   • memory   — swap nearly full with too little free RAM for the app.
//
// Read once, when a step starts (never on a timer). Every app runs at background QoS (`taskpolicy -c
// background`): efficiency cores, throttled I/O.
import { execFile } from 'node:child_process';
import { cpus, freemem, loadavg, platform } from 'node:os';
import { readDarwinAvailableBytes } from '../memory-pressure-guardrail.js';

export interface HostReading {
  at: string;
  availableMb: number | null;
  swapUsedMb: number | null;
  swapTotalMb: number | null;
  thermal: 'nominal' | 'hot' | 'unknown';
  thermalDetail: string;
  load1: number;
  cores: number;
}

function run(cmd: string, args: string[], timeoutMs = 2_000): Promise<string> {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout: timeoutMs, encoding: 'utf8' }, (error, stdout) => resolve(error ? '' : String(stdout ?? '')));
  });
}

/** Pure: `pmset -g therm` text → thermal state. */
export function parsePmsetTherm(text: string): { thermal: HostReading['thermal']; detail: string } {
  const t = String(text ?? '');
  if (!t.trim()) return { thermal: 'unknown', detail: 'no thermal reading' };
  const level = (rx: RegExp) => { const m = rx.exec(t); return m ? Number(m[1]) : null; };
  const thermalLevel = level(/thermal\s+warning\s+level\s*[:=]\s*(\d+)/i);
  const perfLevel = level(/performance\s+warning\s+level\s*[:=]\s*(\d+)/i);
  const speedLimit = level(/CPU_Speed_Limit\s*=\s*(\d+)/i);
  if ((thermalLevel ?? 0) > 0) return { thermal: 'hot', detail: `thermal warning level ${thermalLevel}` };
  if ((perfLevel ?? 0) > 0) return { thermal: 'hot', detail: `performance warning level ${perfLevel}` };
  if (speedLimit !== null && speedLimit < 100) return { thermal: 'hot', detail: `CPU speed limited to ${speedLimit}%` };
  return { thermal: 'nominal', detail: 'no thermal warning recorded' };
}

/** Pure: `sysctl vm.swapusage` text → MB used/total. */
export function parseSwapUsage(text: string): { usedMb: number | null; totalMb: number | null } {
  const num = (key: string) => { const m = new RegExp(`${key}\\s*=\\s*([\\d.]+)M`, 'i').exec(String(text ?? '')); return m ? Math.round(Number(m[1])) : null; };
  return { usedMb: num('used'), totalMb: num('total') };
}

export interface HostReaders {
  pmsetTherm(): Promise<string>;
  swapUsage(): Promise<string>;
  availableBytes(): Promise<number | null>;
  load1(): number;
  cores(): number;
  now(): number;
}

const darwin = platform() === 'darwin';
export const LIVE_HOST_READERS: HostReaders = {
  pmsetTherm: () => (darwin ? run('/usr/bin/pmset', ['-g', 'therm']) : Promise.resolve('')),
  swapUsage: () => (darwin ? run('/usr/sbin/sysctl', ['vm.swapusage']) : Promise.resolve('')),
  availableBytes: async () => (darwin ? readDarwinAvailableBytes() : freemem()),
  load1: () => loadavg()[0] ?? 0,
  cores: () => Math.max(1, cpus().length),
  now: () => Date.now(),
};

export async function readHost(readers: HostReaders = LIVE_HOST_READERS): Promise<HostReading> {
  const [therm, swap, avail] = await Promise.all([readers.pmsetTherm(), readers.swapUsage(), readers.availableBytes()]);
  const t = parsePmsetTherm(therm);
  const s = parseSwapUsage(swap);
  return {
    at: new Date(readers.now()).toISOString(),
    availableMb: avail == null ? null : Math.round(avail / 1_048_576),
    swapUsedMb: s.usedMb,
    swapTotalMb: s.totalMb,
    thermal: t.thermal,
    thermalDetail: t.detail,
    load1: Math.round(readers.load1() * 100) / 100,
    cores: readers.cores(),
  };
}

/** Starting duty cycle per tier: full speed, half, a quarter. The pacer moves it from there. */
export const TIER_START_DUTY: readonly number[] = [1, 0.5, 0.25];

/** Pure: how gently an app needing `needMb` should start. Tier 0 = full quality; 1 = lighter; 2 = lightest. */
export function chooseTier(r: HostReading, needMb: number): { tier: 0 | 1 | 2; why: string } {
  const why: string[] = [];
  let tier: 0 | 1 | 2 = 0;
  const bump = (t: 1 | 2, reason: string) => { if (t > tier) tier = t; why.push(reason); };
  if (r.thermal === 'hot') bump(2, `the Mac is hot (${r.thermalDetail})`);
  if (r.load1 > r.cores * 2) bump(2, `load ${r.load1} on ${r.cores} cores`);
  else if (r.load1 > r.cores) bump(1, `load ${r.load1} on ${r.cores} cores`);
  if (r.availableMb !== null && r.availableMb < needMb) bump(2, `${r.availableMb} MB free for a ${needMb} MB app`);
  else if (r.availableMb !== null && r.availableMb < needMb * 2) bump(1, `${r.availableMb} MB free`);
  if (r.swapTotalMb && r.swapUsedMb !== null && r.swapUsedMb / r.swapTotalMb > 0.9) bump(1, `swap ${r.swapUsedMb} of ${r.swapTotalMb} MB`);
  return { tier, why: why.length ? why.join(', ') : `clear: ${r.availableMb ?? '?'} MB free, ${r.thermalDetail}, load ${r.load1}` };
}

/** Waits for room in the shared heavy-job door: 1, 2, 4, then every 8 minutes, as long as it takes. */
export const COOLDOWN_WAITS_MS: readonly number[] = [60_000, 120_000, 240_000, 480_000];

/** The prefix that runs a child at background QoS (efficiency cores, throttled I/O) and reports its peak RSS. */
export function coolPrefix(): string[] {
  if (!darwin) return ['nice', '-n', '15'];
  return ['/usr/bin/time', '-l', '/usr/sbin/taskpolicy', '-c', 'background'];
}

/** Pure: peak RSS in MB from `/usr/bin/time -l` stderr ("  123456789  maximum resident set size"). */
export function parsePeakRssMb(stderr: string): number | null {
  const m = /(\d+)\s+maximum resident set size/i.exec(String(stderr ?? ''));
  return m ? Math.round(Number(m[1]) / 1_048_576) : null;
}
