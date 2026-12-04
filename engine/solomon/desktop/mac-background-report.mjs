// MAC BACKGROUND REPORT — what is holding memory on the 8 GB Mac right now, grouped into apps (Chrome and its
// helpers, the Docker VM, Electron apps, …), the background items macOS lets a script read without a prompt,
// and the exact quit option for each — for the operator to choose. READ-ONLY by construction: it runs `ps`,
// `vm_stat` and `sysctl vm.swapusage` (all read-only) and lists LaunchAgents folders. It never sends a signal,
// never runs AppleScript, never unloads a launch item. Quitting is the operator's own tap or command.
//
// Sizes are resident memory (ps RSS). Shared pages can be counted in more than one process, so a group total
// is an upper bound — good for "what is heavy", not an exact bill.
//
//   node desktop/mac-background-report.mjs            the report as text
//   node desktop/mac-background-report.mjs --json     the same report as JSON
//
// macOS first; Linux lists processes by name; anywhere `ps` is missing (Windows) it says so and returns.

import { execFile } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { homedir, totalmem, platform as osPlatform } from 'node:os';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseSwapUsage } from './voice-make-room.mjs';

const GIB = 1024 ** 3;
const MIB = 1024 ** 2;
export const READ_ONLY_NOTE = 'Read-only: nothing was quit, killed or unloaded. Every quit option below is yours to use or not.';

/** The only programs this report ever runs — each one read-only. */
export const READ_ONLY_PROGRAMS = Object.freeze(['ps', 'vm_stat', 'sysctl']);

const defaultExec = (file, args) => new Promise((resolve) => {
  execFile(file, args, { timeout: 3000, maxBuffer: 8 * MIB }, (err, stdout) => resolve(err ? '' : String(stdout)));
});

/** `ps -axww -o pid=,ppid=,rss=,comm=` → rows. rss is KB; comm is the executable path on macOS (a name on Linux). */
export function parsePsOutput(text) {
  const rows = [];
  for (const line of String(text || '').split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.+?)\s*$/.exec(line);
    if (!m) continue;
    rows.push({ pid: Number(m[1]), ppid: Number(m[2]), rssBytes: Number(m[3]) * 1024, command: m[4] });
  }
  return rows;
}

/** `vm_stat` → bytes per page class (null when the page size is missing). */
export function parseVmStat(text) {
  const t = String(text || '');
  const pageSize = Number(/page size of (\d+) bytes/.exec(t)?.[1]);
  if (!Number.isFinite(pageSize) || pageSize <= 0) return null;
  const pages = (label) => { const m = new RegExp(`${label}:\\s+(\\d+)`).exec(t); return m ? Number(m[1]) * pageSize : 0; };
  return {
    free: pages('Pages free'), active: pages('Pages active'), inactive: pages('Pages inactive'),
    speculative: pages('Pages speculative'), wired: pages('Pages wired down'), compressed: pages('Pages occupied by compressor'),
  };
}

const SYSTEM_PREFIXES = ['/System/Library/', '/usr/', '/sbin/', '/bin/', '/Library/Apple/', '/System/iOSSupport/'];
const USER_APP_DIRS = ['/System/Applications/', '/System/Volumes/Preboot/Cryptexes/App/System/Applications/', '/System/Cryptexes/App/System/Applications/'];
const VIRTUALIZATION_VM = /com\.apple\.Virtualization\.VirtualMachine/;
const DOCKER_CLI = /^(com\.docker\.|docker|vpnkit|hyperkit|qemu-system-)/;

/**
 * One process → the group it belongs to. The OUTERMOST .app bundle in the path names the app, so Chrome's
 * renderer/GPU helpers (nested .app bundles) land in "Google Chrome". `isElectron(bundlePath)` is a read-only
 * existence check for the Electron framework inside the bundle.
 */
export function classifyProcess(command, { platform = osPlatform(), isElectron = () => false } = {}) {
  const cmd = String(command || '');
  if (platform === 'darwin' || cmd.startsWith('/')) {
    if (VIRTUALIZATION_VM.test(cmd)) return { key: 'vm', name: 'Virtual machine', kind: 'vm' };
    const bundle = /^(.*?\/([^/]+)\.app)(?:\/|$)/.exec(cmd);
    if (bundle) {
      const [, bundlePath, appName] = bundle;
      const userApp = USER_APP_DIRS.some((d) => bundlePath.startsWith(d));
      if (!userApp && SYSTEM_PREFIXES.some((p) => bundlePath.startsWith(p))) return { key: `system:${appName}`, name: appName, kind: 'system' };
      if (appName === 'Docker' || appName === 'Docker Desktop') return { key: 'docker', name: 'Docker Desktop', kind: 'docker', appName, bundlePath };
      if (appName === 'Solomon') return { key: 'solomon', name: 'Solomon', kind: 'solomon', appName, bundlePath };
      if (appName === 'Ollama') return { key: 'ollama', name: 'Ollama', kind: 'solomon-dep', appName, bundlePath };
      return { key: `app:${bundlePath}`, name: appName, kind: isElectron(bundlePath) ? 'electron' : 'app', appName, bundlePath };
    }
    if (SYSTEM_PREFIXES.some((p) => cmd.startsWith(p))) return { key: `system:${basename(cmd)}`, name: basename(cmd), kind: 'system' };
  }
  const name = basename(cmd);
  if (DOCKER_CLI.test(name)) return { key: 'docker', name: 'Docker Desktop', kind: 'docker' };
  if (name === 'ollama') return { key: 'ollama', name: 'Ollama', kind: 'solomon-dep' };
  if (/\.solomon\//.test(cmd)) return { key: 'solomon', name: 'Solomon', kind: 'solomon' };
  if (platform === 'linux' && /^(kthreadd|kworker|ksoftirqd|migration|rcu_|systemd|dbus|init$)/.test(name)) return { key: `system:${name}`, name, kind: 'system' };
  return { key: `cli:${name}`, name, kind: 'cli' };
}

/** The exact quit option for a group — shown, never run. Null for macOS itself and for Solomon. */
export function quitOption(group) {
  switch (group.kind) {
    case 'app':
    case 'electron':
      return { how: `${group.name} ▸ Quit (⌘Q)`, command: `osascript -e 'quit app "${group.appName}"'`, effect: 'asks it to quit like ⌘Q — it can save your work first' };
    case 'docker':
      return { how: 'Docker menu ▸ Quit Docker Desktop', command: `osascript -e 'quit app "Docker"'`, effect: 'stops Docker and its VM while you are not using them; images and containers stay' };
    case 'vm':
      return { how: 'Quit the app that started the virtual machine', command: null, effect: 'a VM ends with its app' };
    case 'cli':
      return { how: 'Stop it where it was started (Ctrl-C in its terminal)', command: `kill ${group.pids.slice(0, 5).join(' ')}`, effect: 'asks it to exit (SIGTERM); save its work first' };
    default:
      return null; // macOS itself, Solomon and Solomon's model server: nothing to suggest
  }
}

const NOTES = {
  system: 'Part of macOS — not something to quit.',
  solomon: 'Solomon itself.',
  'solomon-dep': 'Runs Solomon\'s local models — quitting it stops Solomon\'s answers.',
  vm: 'A virtual machine (Docker Desktop or another VM app) — its memory is held for the whole VM.',
  electron: 'An Electron app: each window is a full browser engine.',
};

/** Group processes into apps and sort by resident memory, biggest first. */
export function groupProcesses(rows, { platform = osPlatform(), isElectron = () => false, excludePids = [] } = {}) {
  const skip = new Set(excludePids);
  const groups = new Map();
  for (const row of rows) {
    if (skip.has(row.pid) || skip.has(row.ppid) || !(row.rssBytes > 0)) continue;
    // pid 1 is the OS's own init (launchd / systemd): never a quit candidate.
    const c = row.pid <= 1 ? { key: 'system:init', name: basename(row.command), kind: 'system' } : classifyProcess(row.command, { platform, isElectron });
    const g = groups.get(c.key) ?? { ...c, rssBytes: 0, processes: 0, pids: [] };
    g.rssBytes += row.rssBytes;
    g.processes += 1;
    g.pids.push(row.pid);
    groups.set(c.key, g);
  }
  // The Apple Virtualization process IS Docker's VM when Docker Desktop is running.
  const vm = groups.get('vm');
  const docker = groups.get('docker');
  if (vm && docker) {
    docker.rssBytes += vm.rssBytes; docker.processes += vm.processes; docker.pids.push(...vm.pids); docker.includesVm = true;
    groups.delete('vm');
  }
  const list = [...groups.values()].sort((a, b) => b.rssBytes - a.rssBytes);
  for (const g of list) {
    g.gb = Math.round((g.rssBytes / GIB) * 100) / 100;
    g.note = g.kind === 'cli' && g.name === 'node' ? 'May include Solomon\'s own server — check before stopping.' : (NOTES[g.kind] ?? null);
    g.quit = quitOption(g);
  }
  return list;
}

/** Background items readable without any prompt: the LaunchAgents/LaunchDaemons folders (file names only). */
export function readLoginItems({ home = homedir(), readdir = (p) => readdirSync(p) } = {}) {
  const list = (dir) => { try { return readdir(dir).map(String).filter((n) => n.endsWith('.plist')).map((n) => n.slice(0, -'.plist'.length)).sort(); } catch { return null; } };
  const user = list(join(home, 'Library', 'LaunchAgents'));
  return {
    userAgents: (user ?? []).map((label) => ({ label, stopForThisSession: `launchctl bootout gui/$(id -u)/${label}` })),
    systemAgents: list('/Library/LaunchAgents') ?? [],
    systemDaemons: list('/Library/LaunchDaemons') ?? [],
    manage: 'System Settings ▸ General ▸ Login Items (& Extensions on macOS 15) — turn off "Allow in the Background" for the ones you do not need.',
    note: 'Apps that open at login are listed in that same Settings pane; reading that list from a script needs an Automation prompt, so this report does not.',
  };
}

/**
 * Build the report. `exec(file, args)` → stdout text is the only way it runs anything, and it is only ever
 * called with READ_ONLY_PROGRAMS; tests inject it. Never throws.
 */
export async function backgroundReport(opts = {}) {
  const platform = opts.platform ?? osPlatform();
  const exec = opts.exec ?? defaultExec;
  const home = opts.home ?? process.env.HOME ?? homedir();
  const totalMemBytes = opts.totalMemBytes ?? totalmem();
  const top = opts.top ?? 12;
  const isElectron = opts.isElectron ?? ((bundlePath) => existsSync(join(bundlePath, 'Contents', 'Frameworks', 'Electron Framework.framework')));
  const report = {
    generatedAt: new Date().toISOString(), platform, readOnly: true, note: READ_ONLY_NOTE,
    ramGB: Math.round(totalMemBytes / GIB), memory: null, swap: null, groups: [], loginItems: null, supported: true, reason: null,
  };
  if (platform === 'win32') {
    report.supported = false;
    report.reason = 'This report reads ps/vm_stat (macOS, Linux). On Windows, Task Manager ▸ Processes sorted by Memory shows the same.';
    return report;
  }
  // -ww: never cut the executable path at the terminal width (the .app bundle in it names the app).
  const psArgs = platform === 'darwin' ? ['-axww', '-o', 'pid=,ppid=,rss=,comm='] : ['-eo', 'pid=,ppid=,rss=,comm='];
  const rows = parsePsOutput(await exec('ps', psArgs));
  if (!rows.length) { report.supported = false; report.reason = 'ps returned nothing readable.'; return report; }
  const all = groupProcesses(rows, { platform, isElectron, excludePids: [process.pid] });
  report.groups = all.slice(0, top);
  report.otherGroups = Math.max(0, all.length - top);
  if (platform === 'darwin') {
    const vm = parseVmStat(await exec('vm_stat', []));
    if (vm) report.memory = { wiredBytes: vm.wired, compressedBytes: vm.compressed, activeBytes: vm.active, availableBytes: vm.free + vm.inactive };
    const swap = parseSwapUsage(await exec('sysctl', ['-n', 'vm.swapusage']));
    if (Number.isFinite(swap.usedMB)) report.swap = { usedBytes: Math.round(swap.usedMB * MIB), totalBytes: Math.round(swap.totalMB * MIB) };
    report.loginItems = readLoginItems({ home, readdir: opts.readdir });
  }
  return report;
}

// ── text ─────────────────────────────────────────────────────────────────────────────────────────────
const fmt = (bytes) => (bytes >= GIB ? `${(bytes / GIB).toFixed(1)} GB` : `${Math.round(bytes / MIB)} MB`);

export function formatBackgroundReport(r) {
  const out = ['Solomon background report', r.note, ''];
  if (!r.supported) { out.push(r.reason); return out.join('\n'); }
  const mem = r.memory ? ` · wired ${fmt(r.memory.wiredBytes)} · compressed ${fmt(r.memory.compressedBytes)} · available ${fmt(r.memory.availableBytes)}` : '';
  const swap = r.swap ? ` · swap used ${fmt(r.swap.usedBytes)} of ${fmt(r.swap.totalBytes)}` : '';
  out.push(`Memory: ${r.ramGB} GB${mem}${swap}`);
  out.push('');
  out.push('Heaviest first (resident memory; shared pages can count twice):');
  for (const g of r.groups) {
    out.push(`  ${fmt(g.rssBytes).padStart(8)}  ${g.name}${g.processes > 1 ? ` (${g.processes} processes${g.includesVm ? ', incl. its VM' : ''})` : ''}${g.kind === 'electron' ? ' · Electron' : ''}`);
    if (g.note) out.push(`            ${g.note}`);
    if (g.quit) out.push(`            Quit (your call): ${g.quit.how}${g.quit.command ? ` — or: ${g.quit.command}` : ''} — ${g.quit.effect}`);
  }
  if (r.otherGroups) out.push(`  … ${r.otherGroups} smaller groups not shown`);
  if (r.loginItems) {
    out.push('');
    out.push('Background items (read without any permission prompt):');
    for (const a of r.loginItems.userAgents) out.push(`  ${a.label}  — to stop it until next login (your call): ${a.stopForThisSession}`);
    if (!r.loginItems.userAgents.length) out.push('  (none in ~/Library/LaunchAgents)');
    if (r.loginItems.systemAgents.length) out.push(`  System-wide agents: ${r.loginItems.systemAgents.join(', ')}`);
    if (r.loginItems.systemDaemons.length) out.push(`  System-wide daemons: ${r.loginItems.systemDaemons.join(', ')}`);
    out.push(`  ${r.loginItems.manage}`);
    out.push(`  ${r.loginItems.note}`);
  }
  return out.join('\n');
}

// ── CLI ──────────────────────────────────────────────────────────────────────────────────────────────
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  backgroundReport().then((report) => {
    console.log(process.argv.includes('--json') ? JSON.stringify(report, null, 2) : formatBackgroundReport(report));
  });
}
