import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Solomon's MCP CLIENT for the DimOS skill server.
 *
 * Speaks line-delimited JSON-RPC over stdio (the standard MCP transport) to
 * server/voice-sidecar/dimos_mcp_server.py, which serves DimOS skills through DimOS's own
 * `handle_request()` handler.
 *
 * AUTHORITY: OBSERVATION_AND_PROPOSAL_ONLY. `initialize` and `tools/list` are live — Solomon really
 * discovers what a robot could do. `tools/call` is NOT exposed as an autonomous capability: every
 * DimOS skill actuates hardware (move_to_pose, close_gripper), so invoking one is an operator
 * decision, never a model's. `proposeMcpTool()` returns a PROPOSAL for the governed
 * propose → confirm → execute path; it deliberately has no auto-execute counterpart.
 */

export interface DimosMcpTool {
  name: string;
  description?: string;
  inputSchema?: unknown;
  /** Every DimOS skill actuates hardware or sensors — never auto-run. */
  governance: 'PROPOSE_CONFIRM_EXECUTE';
}

export interface DimosMcpToolList {
  ok: boolean;
  live: boolean;
  transport: 'stdio-jsonrpc';
  authority: 'OBSERVATION_AND_PROPOSAL_ONLY';
  serverInfo: Record<string, unknown> | null;
  tools: DimosMcpTool[];
  toolCount: number;
  cached?: boolean;
  error?: string | null;
}

const managedVenv = path.join(os.homedir(), 'Library', 'Application Support', 'solomon-desktop', 'runtimes', 'dimos-venv');
const python = () => String(process.env.SOLOMON_DIMOS_PYTHON ?? '').trim() || path.join(managedVenv, 'bin', 'python');

function serverScript(): string {
  // cwd differs between `npm --prefix server run dev` (cwd=server/) and a packaged run.
  const candidates = [
    String(process.env.SOLOMON_DIMOS_MCP_SCRIPT ?? '').trim(),
    path.join(process.cwd(), 'voice-sidecar', 'dimos_mcp_server.py'),
    path.join(process.cwd(), 'server', 'voice-sidecar', 'dimos_mcp_server.py'),
    path.join(process.cwd(), '..', 'server', 'voice-sidecar', 'dimos_mcp_server.py'),
  ].filter(Boolean);
  return candidates.find((candidate) => existsSync(candidate)) ?? '';
}

/**
 * Run one bounded MCP conversation: spawn, send every request, collect responses, shut down.
 * Stateless by design — the catalog is static, so holding a long-lived robot-facing process open
 * buys nothing and only widens the blast radius.
 */
function mcpConversation(requests: object[], timeoutMs = 210_000): Promise<{ ok: boolean; responses: Record<string, unknown>[]; error?: string }> {
  return new Promise((resolve) => {
    const py = python();
    const script = serverScript();
    if (!existsSync(py) || !script) { resolve({ ok: false, responses: [], error: 'DIMOS_MCP_UNAVAILABLE' }); return; }
    const child = spawn(py, [script], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true, env: { ...process.env, NO_COLOR: '1' } });
    let stdout = ''; let settled = false;
    const finish = (result: { ok: boolean; error?: string }) => {
      if (settled) return; settled = true; clearTimeout(timer);
      const responses: Record<string, unknown>[] = [];
      for (const line of stdout.split('\n')) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        try { responses.push(JSON.parse(trimmed) as Record<string, unknown>); } catch { /* non-json */ }
      }
      resolve({ ...result, responses });
    };
    const expectedIds = new Set(requests.map((request) => (request as { id?: unknown }).id).filter((id) => id !== undefined));
    child.stdout?.on('data', (chunk) => {
      stdout += String(chunk);
      // DimOS imports may leave Python helper threads alive after the MCP server
      // has already answered. Waiting for process exit turned a valid tool list
      // into a 210-second HTTP hang. The protocol responses—not interpreter
      // teardown—complete this bounded conversation.
      const received = new Set<unknown>();
      for (const line of stdout.split('\n')) {
        try { const parsed = JSON.parse(line) as { id?: unknown }; if (parsed.id !== undefined) received.add(parsed.id); } catch { /* partial/non-json line */ }
      }
      if ([...expectedIds].every((id) => received.has(id))) {
        finish({ ok: true });
        try { child.kill('SIGTERM'); } catch { /* already exited */ }
      }
    });
    child.on('error', (error) => finish({ ok: false, error: error.message }));
    child.on('exit', (code) => finish({ ok: code === 0, error: code === 0 ? undefined : `DIMOS_MCP_EXIT_${code ?? 'UNKNOWN'}` }));
    const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* */ } finish({ ok: false, error: 'DIMOS_MCP_TIMEOUT' }); }, timeoutMs);
    timer.unref?.();
    try {
      for (const request of requests) child.stdin?.write(`${JSON.stringify(request)}\n`);
      child.stdin?.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'shutdown' })}\n`);
      child.stdin?.end();
    } catch { /* the exit handler settles this */ }
  });
}

// Static catalog + ~15s of imports per spawn ⇒ cache. force=true re-scans after a DimOS upgrade.
let cachedTools: DimosMcpToolList | null = null;
let catalogLoad: Promise<DimosMcpToolList> | null = null;

const catalogCachePath = path.join(
  os.homedir(), 'Library', 'Application Support', 'solomon-desktop', 'runtime', 'data', 'dimos-mcp-tools.json',
);

function catalogFingerprint(): string {
  const script = serverScript();
  try { return `${python()}:${statSync(python()).mtimeMs}|${script}:${statSync(script).mtimeMs}`; }
  catch { return `${python()}|${script}`; }
}

function readPersistentCatalog(): DimosMcpToolList | null {
  try {
    const stored = JSON.parse(readFileSync(catalogCachePath, 'utf8')) as { fingerprint?: string; catalog?: DimosMcpToolList };
    if (stored.fingerprint !== catalogFingerprint() || !stored.catalog?.ok || !stored.catalog.tools?.length) return null;
    return stored.catalog;
  } catch { return null; }
}

function writePersistentCatalog(catalog: DimosMcpToolList): void {
  try {
    mkdirSync(path.dirname(catalogCachePath), { recursive: true });
    writeFileSync(catalogCachePath, JSON.stringify({ fingerprint: catalogFingerprint(), catalog }), 'utf8');
  } catch { /* a read-only install may still use the in-memory catalog */ }
}

export async function listDimosMcpTools(force = false): Promise<DimosMcpToolList> {
  if (cachedTools && !force) return { ...cachedTools, cached: true };
  if (!force) {
    const persisted = readPersistentCatalog();
    if (persisted) { cachedTools = persisted; return { ...persisted, cached: true }; }
    if (catalogLoad) return catalogLoad;
  }
  const load = loadDimosMcpTools();
  if (!force) catalogLoad = load;
  try { return await load; }
  finally { if (catalogLoad === load) catalogLoad = null; }
}

async function loadDimosMcpTools(): Promise<DimosMcpToolList> {
  const base = { transport: 'stdio-jsonrpc' as const, authority: 'OBSERVATION_AND_PROPOSAL_ONLY' as const };
  const { ok, responses, error } = await mcpConversation([
    { jsonrpc: '2.0', id: 1, method: 'initialize' },
    { jsonrpc: '2.0', id: 2, method: 'tools/list' },
  ]);
  const initResult = responses.find((r) => r.id === 1)?.result as Record<string, unknown> | undefined;
  const listResult = responses.find((r) => r.id === 2)?.result as { tools?: Array<Record<string, unknown>> } | undefined;
  const tools: DimosMcpTool[] = (listResult?.tools ?? []).map((t) => ({
    name: String(t.name ?? ''),
    description: typeof t.description === 'string' ? t.description : undefined,
    inputSchema: t.inputSchema,
    governance: 'PROPOSE_CONFIRM_EXECUTE' as const,
  })).filter((t) => t.name);

  const payload: DimosMcpToolList = {
    ...base,
    ok: ok && tools.length > 0,
    live: tools.length > 0,
    serverInfo: (initResult?.serverInfo as Record<string, unknown>) ?? null,
    tools,
    toolCount: tools.length,
    error: ok ? null : error ?? null,
  };
  if (payload.ok) { cachedTools = payload; writePersistentCatalog(payload); } // never cache a failure
  return { ...payload, cached: false };
}

export interface DimosMcpProposal {
  proposed: true;
  autoExecute: false;
  tool: string;
  arguments: Record<string, unknown>;
  governance: 'PROPOSE_CONFIRM_EXECUTE';
  authority: 'OBSERVATION_AND_PROPOSAL_ONLY';
  reason: string;
}

/**
 * Build a PROPOSAL to run a DimOS skill. This never invokes anything: it hands the governed path a
 * described intent for an operator to confirm. There is intentionally no `executeMcpTool()` here —
 * actuating a robot is not a capability Solomon grants itself.
 */
export function proposeDimosMcpTool(tool: string, args: Record<string, unknown> = {}): DimosMcpProposal {
  return {
    proposed: true,
    autoExecute: false,
    tool,
    arguments: args,
    governance: 'PROPOSE_CONFIRM_EXECUTE',
    authority: 'OBSERVATION_AND_PROPOSAL_ONLY',
    reason: `DimOS skill "${tool}" actuates hardware. Solomon proposes it; an operator confirms before anything moves.`,
  };
}

/** Probe the server without caching — used for readiness/health surfaces. */
export async function dimosMcpHandshake(): Promise<{ ok: boolean; serverInfo: Record<string, unknown> | null; error?: string | null }> {
  const { ok, responses, error } = await mcpConversation([{ jsonrpc: '2.0', id: 1, method: 'initialize' }], 120_000);
  const initResult = responses.find((r) => r.id === 1)?.result as Record<string, unknown> | undefined;
  return { ok: ok && !!initResult, serverInfo: (initResult?.serverInfo as Record<string, unknown>) ?? null, error: ok ? null : error ?? null };
}
