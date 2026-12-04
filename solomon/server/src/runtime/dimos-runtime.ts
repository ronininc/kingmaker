import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export type DimosRuntimeState = 'AVAILABLE' | 'CONFIG_HOLD' | 'FAILED';

export interface DimosRuntimeStatus {
  state: DimosRuntimeState;
  cli: string | null;
  python: string | null;
  upstreamSha: string | null;
  scope: 'EXTERNAL_LOCAL_SPATIAL_ADAPTER';
  authority: 'OBSERVATION_AND_PROPOSAL_ONLY';
  reason: string;
}

const managedVenv = path.join(os.homedir(), 'Library', 'Application Support', 'solomon-desktop', 'runtimes', 'dimos-venv');
const cli = () => String(process.env.SOLOMON_DIMOS_CLI ?? '').trim() || path.join(managedVenv, 'bin', 'dimos');
const python = () => String(process.env.SOLOMON_DIMOS_PYTHON ?? '').trim() || path.join(managedVenv, 'bin', 'python');

function boundedRun(args: string[], timeoutMs = 12_000): Promise<{ ok: boolean; stdout: string; stderr: string; reason?: string }> {
  return new Promise((resolve) => {
    const command = cli();
    if (!existsSync(command)) { resolve({ ok: false, stdout: '', stderr: '', reason: 'DIMOS_CLI_NOT_INSTALLED' }); return; }
    const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, env: { ...process.env, NO_COLOR: '1' } });
    let stdout = ''; let stderr = ''; let settled = false;
    const finish = (result: { ok: boolean; reason?: string }) => {
      if (settled) return; settled = true; clearTimeout(timer);
      resolve({ ...result, stdout: stdout.slice(0, 256_000), stderr: stderr.slice(0, 32_000) });
    };
    child.stdout?.on('data', (chunk) => { stdout += String(chunk); });
    child.stderr?.on('data', (chunk) => { stderr += String(chunk); });
    child.on('error', (error) => finish({ ok: false, reason: error.message }));
    child.on('exit', (code) => finish({ ok: code === 0, reason: code === 0 ? undefined : `DIMOS_EXIT_${code ?? 'UNKNOWN'}` }));
    const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* */ } finish({ ok: false, reason: 'DIMOS_TIMEOUT' }); }, timeoutMs);
    timer.unref?.();
  });
}

export function dimosRuntimeStatus(): DimosRuntimeStatus {
  const resolvedCli = cli(); const resolvedPython = python();
  const ready = existsSync(resolvedCli) && existsSync(resolvedPython);
  return {
    state: ready ? 'AVAILABLE' : 'CONFIG_HOLD',
    cli: ready ? resolvedCli : null,
    python: ready ? resolvedPython : null,
    upstreamSha: String(process.env.SOLOMON_DIMOS_UPSTREAM_SHA ?? '').trim() || null,
    scope: 'EXTERNAL_LOCAL_SPATIAL_ADAPTER',
    authority: 'OBSERVATION_AND_PROPOSAL_ONLY',
    reason: ready ? 'Managed DimOS runtime is present. Hardware mutations remain behind Solomon governance and explicit confirmation.' : 'Managed DimOS Python 3.12 runtime is not installed.',
  };
}

export async function dimosBlueprintInventory() {
  const result = await boundedRun(['list']);
  return { ...dimosRuntimeStatus(), ok: result.ok, output: result.stdout, error: result.ok ? null : result.reason ?? result.stderr };
}

export async function dimosMcpStatus() {
  const result = await boundedRun(['mcp', 'status']);
  return { ...dimosRuntimeStatus(), ok: result.ok, output: result.stdout, error: result.ok ? null : result.reason ?? result.stderr };
}

export async function dimosMcpTools() {
  const result = await boundedRun(['mcp', 'list-tools']);
  let tools: unknown = null;
  try { tools = JSON.parse(result.stdout); } catch { tools = result.stdout; }
  return { ...dimosRuntimeStatus(), ok: result.ok, tools, error: result.ok ? null : result.reason ?? result.stderr };
}

/**
 * STATIC skill catalog — the DimOS skills I can SEE without a live robot.
 *
 * `dimos mcp list-tools` only answers when a DimOS instance is actually running ("no running MCP
 * server"), which needs a real blueprint/hardware. This path instead inspects the installed DimOS
 * packages for `__skill__`-tagged methods WITHOUT instantiating any module — enumerating what a
 * robot could do must never open a camera or energise a motor.
 *
 * Authority stays OBSERVATION_AND_PROPOSAL_ONLY: every skill is returned tagged
 * PROPOSE_CONFIRM_EXECUTE. Nothing here can actuate hardware.
 */
// The static catalog changes only when DimOS is reinstalled, and discovery costs ~2 minutes of
// heavy imports — so it is computed once and cached. Pass force=true to re-scan after an upgrade.
let cachedCatalog: Record<string, unknown> | null = null;

export async function dimosSkillCatalog(force = false) {
  if (cachedCatalog && !force) return { ...cachedCatalog, cached: true };
  const status = dimosRuntimeStatus();
  const py = python();
  // cwd differs between `npm --prefix server run dev` (cwd=server/) and a packaged run (repo root),
  // so probe both shapes rather than assuming one.
  const candidates = [
    String(process.env.SOLOMON_DIMOS_SKILLS_SCRIPT ?? '').trim(),
    path.join(process.cwd(), 'voice-sidecar', 'dimos_skills.py'),
    path.join(process.cwd(), 'server', 'voice-sidecar', 'dimos_skills.py'),
    path.join(process.cwd(), '..', 'server', 'voice-sidecar', 'dimos_skills.py'),
  ].filter(Boolean);
  const script = candidates.find((candidate) => existsSync(candidate)) ?? '';
  if (!existsSync(py) || !script) {
    return { ...status, ok: false, skills: [], skillCount: 0, live: false, error: 'DIMOS_SKILL_SCRIPT_UNAVAILABLE' };
  }
  const result = await new Promise<{ ok: boolean; stdout: string; reason?: string }>((resolve) => {
    const child = spawn(py, [script], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true, env: { ...process.env, NO_COLOR: '1' } });
    let stdout = ''; let settled = false;
    const finish = (r: { ok: boolean; reason?: string }) => {
      if (settled) return; settled = true; clearTimeout(timer);
      resolve({ ...r, stdout: stdout.slice(0, 512_000) });
    };
    child.stdout?.on('data', (c) => { stdout += String(c); });
    child.on('error', (e) => finish({ ok: false, reason: e.message }));
    child.on('exit', (code) => finish({ ok: code === 0, reason: code === 0 ? undefined : `DIMOS_EXIT_${code ?? 'UNKNOWN'}` }));
    const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* */ } finish({ ok: false, reason: 'DIMOS_TIMEOUT' }); }, 210_000);
    timer.unref?.();
    try { child.stdin?.write('{"op":"discover"}\n{"op":"shutdown"}\n'); child.stdin?.end(); } catch { /* */ }
  });
  let skills: unknown[] = []; let modules: unknown[] = [];
  for (const line of result.stdout.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const ev = JSON.parse(trimmed) as { event?: string; skills?: unknown[]; modules?: unknown[] };
      if (ev.event === 'dimos.catalog') { skills = ev.skills ?? []; modules = ev.modules ?? []; }
    } catch { /* non-json line */ }
  }
  const payload = {
    ...status,
    ok: result.ok && skills.length > 0,
    live: false,
    discovery: 'STATIC_NO_INSTANTIATION',
    governance: 'PROPOSE_CONFIRM_EXECUTE',
    modules,
    skills,
    skillCount: skills.length,
    error: result.ok ? null : result.reason ?? null,
  };
  if (payload.ok) cachedCatalog = payload; // only cache a real catalog, never a failure
  return { ...payload, cached: false };
}
