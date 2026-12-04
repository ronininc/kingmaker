// INSTALL — runs ONLY inside the studio-project continuation, after the owner said yes to that exact install.
//
//   brew-cask       `brew install --cask <token>` (Homebrew verifies the cask's own sha256).
//   github-cli-zip  the release asset is fetched with curl (it is larger than governedFetch's 32 MB ceiling),
//                   but only after assertInternetAllowed passes, and it is kept only when its sha256 matches the
//                   digest GitHub publishes for that asset (read through governedFetch) AND Solomon's static
//                   archive scan passes. Then it is unpacked and its binary goes into <data root>/artcraft/bin,
//                   where Solomon's ArtCraft adapter finds it, and must answer --version. Nothing is put on the
//                   PATH or in /Applications.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { getDataRoot } from '../../utils/runtime-paths.js';
import { assertInternetAllowed, governedFetch } from '../internet-governance.js';
import { scanCapabilityArchive } from '../capability-download-security.js';
import { brewBin } from './discovery.js';
import type { StudioToolRecord } from './toolchain-data.js';

export interface InstallResult { ok: boolean; detail: string; bin: string | null }

export const CHILD_PATH = '/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin';
/** The apps never inherit Solomon's environment (it can hold keys): only what a desktop app needs. */
export function childEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  return {
    PATH: CHILD_PATH,
    HOME: process.env.HOME ?? '',
    TMPDIR: process.env.TMPDIR ?? '/tmp',
    LANG: 'en_US.UTF-8',
    USER: process.env.USER ?? '',
    LOGNAME: process.env.LOGNAME ?? process.env.USER ?? '',
    ...extra,
  };
}

function runQuiet(cmd: string, args: string[], timeoutMs: number, env: NodeJS.ProcessEnv, signal?: AbortSignal): Promise<{ code: number | null; out: string }> {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { env, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
    let out = '';
    const keep = (d: Buffer) => { out = (out + d.toString('utf8')).slice(-16_000); };
    child.stdout.on('data', keep);
    child.stderr.on('data', keep);
    const kill = () => { try { if (child.pid) process.kill(-child.pid, 'SIGTERM'); } catch { /* gone */ } };
    const timer = setTimeout(kill, timeoutMs);
    signal?.addEventListener('abort', kill, { once: true });
    child.on('error', (e) => { clearTimeout(timer); resolve({ code: -1, out: String(e.message) }); });
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, out }); });
  });
}

function findFile(dir: string, name: string, depth = 3): string | null {
  if (depth < 0 || !existsSync(dir)) return null;
  for (const entry of readdirSync(dir)) {
    const p = join(dir, entry);
    const st = statSync(p);
    if (st.isFile() && entry === name) return p;
    if (st.isDirectory()) { const hit = findFile(p, name, depth - 1); if (hit) return hit; }
  }
  return null;
}

export async function installStudioTool(tool: StudioToolRecord, signal?: AbortSignal): Promise<InstallResult> {
  const install = tool.install;
  if (install.kind === 'brew-cask') {
    const brew = brewBin();
    if (!brew) return { ok: false, detail: 'Homebrew is not installed on this Mac', bin: null };
    const r = await runQuiet(brew, ['install', '--cask', install.cask], 25 * 60_000,
      childEnv({ HOMEBREW_NO_AUTO_UPDATE: '1', HOMEBREW_NO_ANALYTICS: '1', HOMEBREW_NO_ENV_HINTS: '1' }), signal);
    const bin = tool.detect.bins.find((b) => existsSync(b)) ?? null;
    if (r.code === 0 && (bin || tool.detect.apps.some((a) => existsSync(a)))) return { ok: true, detail: `installed ${tool.name} with Homebrew (cask ${install.cask})`, bin };
    return { ok: false, detail: `brew install --cask ${install.cask} failed: ${r.out.trim().split('\n').slice(-3).join(' ').slice(0, 300)}`, bin: null };
  }
  if (install.kind === 'github-cli-zip') {
    const url = `https://github.com/${install.repo}/releases/download/v${install.version}/${install.asset}`;
    assertInternetAllowed(url, 'studio-project tool install');
    const api = `https://api.github.com/repos/${install.repo}/releases/tags/v${install.version}`;
    // GitHub's API answers 403 to a request without a User-Agent (measured 2026-10-07: empty UA 403, named UA 200).
    const meta = await governedFetch(api, { headers: { accept: 'application/vnd.github+json', 'user-agent': 'Solomon-studio-project' } }, 'studio-project release digest');
    if (meta.status !== 200) {
      const why = await meta.json().then((b: { message?: string }) => b?.message ?? '').catch(() => '');
      return { ok: false, detail: `GitHub did not return release v${install.version} (HTTP ${meta.status}${why ? `: ${String(why).slice(0, 120)}` : ''})`, bin: null };
    }
    const assets = ((await meta.json()) as { assets?: Array<{ name?: string; digest?: string }> }).assets ?? [];
    const digest = assets.find((a) => a.name === install.asset)?.digest ?? '';
    const want = /^sha256:([0-9a-f]{64})$/.exec(digest)?.[1];
    if (!want) return { ok: false, detail: `GitHub publishes no sha256 for ${install.asset}, so it was not downloaded`, bin: null };

    const dest = join(getDataRoot(), 'artcraft', 'downloads', `${tool.id}-${install.version}`);
    rmSync(dest, { recursive: true, force: true });
    mkdirSync(dest, { recursive: true });
    const zip = join(dest, install.asset);
    const curl = await runQuiet('/usr/bin/curl', ['--fail', '--location', '--proto', '=https', '--max-filesize', String(200 * 1024 * 1024), '--silent', '--show-error', '--user-agent', 'Solomon-studio-project', '--output', zip, url], 10 * 60_000, childEnv(), signal);
    if (curl.code !== 0 || !existsSync(zip)) return { ok: false, detail: `download failed: ${curl.out.trim().slice(0, 200)}`, bin: null };
    const got = createHash('sha256').update(readFileSync(zip)).digest('hex');
    if (got !== want) { rmSync(dest, { recursive: true, force: true }); return { ok: false, detail: `sha256 mismatch for ${install.asset} (got ${got.slice(0, 12)}…, GitHub says ${want.slice(0, 12)}…); deleted`, bin: null }; }
    const scan = await scanCapabilityArchive(zip);
    if (!scan.ingestionAllowed) { rmSync(dest, { recursive: true, force: true }); return { ok: false, detail: `the archive scan refused it: ${scan.detections.slice(0, 3).join('; ')}`, bin: null }; }
    const unzip = await runQuiet('/usr/bin/ditto', ['-x', '-k', zip, dest], 2 * 60_000, childEnv(), signal);
    if (unzip.code !== 0) return { ok: false, detail: `unpacking failed: ${unzip.out.trim().slice(0, 200)}`, bin: null };
    const unpacked = findFile(dest, install.binary);
    if (!unpacked) return { ok: false, detail: `${install.binary} was not in the archive`, bin: null };
    const binDir = join(getDataRoot(), 'artcraft', 'bin');
    mkdirSync(binDir, { recursive: true });
    const bin = join(binDir, install.binary);
    copyFileSync(unpacked, bin);
    chmodSync(bin, 0o755);
    const probe = await runQuiet(bin, ['--version'], 30_000, childEnv(), signal);
    if (probe.code !== 0) { rmSync(bin, { force: true }); return { ok: false, detail: `${install.binary} --version failed: ${probe.out.trim().slice(0, 200)}`, bin: null }; }
    rmSync(dest, { recursive: true, force: true });
    return { ok: true, detail: `installed ${tool.name} ${install.version} CLI to ${bin} (sha256 ${got.slice(0, 12)}… matches GitHub's digest; archive scan passed): ${probe.out.trim().split('\n')[0]?.slice(0, 80) ?? ''}`, bin };
  }
  return { ok: false, detail: `${tool.name} has no install route`, bin: null };
}

/** What the install proposal tells the owner, with the exact source and size. */
export function installSummary(tool: StudioToolRecord, version: string | null): string {
  const i = tool.install;
  if (i.kind === 'brew-cask') return `Install ${tool.name}${version ? ` ${version}` : ''} (${tool.license}) with Homebrew: cask "${i.cask}" from ${i.downloadHost}${i.sizeMb ? `, about ${i.sizeMb} MB` : ''}.`;
  if (i.kind === 'github-cli-zip') return `Download the ${tool.name} ${i.version} command-line tool (${tool.license}, alpha) from github.com/${i.repo}: ${i.asset}, ${i.sizeMb} MB, into Solomon's ArtCraft folder after a sha256 and archive check.`;
  return `${tool.name} cannot be installed automatically.`;
}
