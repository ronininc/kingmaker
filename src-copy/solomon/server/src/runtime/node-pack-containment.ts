// ── Node-pack containment ─────────────────────────────────────────────────────
// A node pack is third-party code. Before this module it was handed to a plain
// dynamic import() straight into the server process, which made installing a pack
// equivalent to arbitrary code execution holding the server's filesystem handles,
// its network, and every secret in process.env.
//
// Two layers, both enforced, neither claiming more than it delivers:
//   1. STATIC SCREEN — the pack source is matched against the behavioral markers in
//      twin-execution-sandbox BEFORE it is ever loaded. Any hit is a hard refusal.
//      Packs are bounded projections — the manifest already forbids database,
//      network and filesystem-write permissions — so a dangerous API in the source
//      is a contract violation, not a false positive.
//   2. CHILD PROCESS — whatever survives the screen still runs OUT of the server
//      process: a fresh node with a scrubbed env, cwd pinned to the pack's own
//      directory, code generation from strings disabled, and a hard kill timeout.
//   3. NODE PERMISSION MODEL (when the runtime supports it) — the child starts with
//      --permission and ONLY --allow-fs-read=<the pack's own directory>: reading
//      anything else (e.g. /etc/hosts, ~/.ssh, the Solomon data dir) and ANY
//      filesystem write fail with ERR_ACCESS_DENIED; spawning child processes,
//      worker threads, native addons and WASI are denied outright. Reported as
//      CHILD_PROCESS_FS_SCOPED. When the executable does not support --permission
//      (older Node, some packaged runtimes) the run is reported as the weaker
//      CHILD_PROCESS_ISOLATED — never as the stronger level.
//
// What this does NOT contain: the child runs as the SAME OS user, and Node's
// permission model does not gate the network (no --allow-net on this Node line),
// so outbound network remains reachable by a pack that slips the static screen.
// Node documents the permission model as a seat belt for trusted code, not a
// security boundary against malicious code. Containing those needs an OS sandbox
// (seatbelt/landlock/container) and is NOT implemented. That is why the
// containment level is reported verbatim to the caller and into the audit ledger
// instead of being summarised as "sandboxed".
import { spawn, spawnSync } from 'node:child_process';
import { dirname } from 'node:path';
import { pathToFileURL } from 'node:url';
import { analyzeSuspectCode } from './twin-execution-sandbox.js';

/**
 * CHILD_PROCESS_FS_SCOPED — child process + Node permission model: fs reads scoped to
 *   the pack directory, no fs writes, no child processes / workers / addons.
 * CHILD_PROCESS_ISOLATED — child process only (the runtime lacked --permission).
 * Neither is an OS sandbox; neither isolates the network.
 */
export type NodePackContainmentLevel = 'CHILD_PROCESS_FS_SCOPED' | 'CHILD_PROCESS_ISOLATED';

const permissionSupportCache = new Map<string, boolean>();

/**
 * Whether `executable` honours Node's --permission flag. For the running binary this
 * is read from Node itself; for any other executable it is PROBED (a real spawn),
 * never assumed, and cached per path.
 */
export function nodePermissionModelSupported(executable: string): boolean {
  const cached = permissionSupportCache.get(executable);
  if (cached !== undefined) return cached;
  let supported = false;
  if (executable === process.execPath && !process.versions.electron) {
    supported = process.allowedNodeEnvironmentFlags.has('--permission');
  } else {
    try {
      const probe = spawnSync(executable, ['--permission', '-e', 'process.exit(process.permission && process.permission.has("fs.write") === false ? 0 : 3)'], {
        env: { ELECTRON_RUN_AS_NODE: '1' }, stdio: 'ignore', timeout: 5_000,
      });
      supported = probe.status === 0;
    } catch {
      supported = false;
    }
  }
  permissionSupportCache.set(executable, supported);
  return supported;
}

export interface NodePackContainment {
  level: NodePackContainmentLevel;
  /** Boundaries this execution actually crossed, derived from the spawn parameters used. */
  isolatedFrom: string[];
  /** Boundaries this execution did NOT establish. Stated so no caller can infer more. */
  notIsolatedFrom: string[];
  staticScreenPassed: boolean;
  codeGenerationDisabled: boolean;
  timeoutMs: number;
  envKeysExposed: string[];
  cwd: string;
  advisory: string;
}

export interface NodePackScreening {
  refused: boolean;
  markers: Array<{ id: string; surface: string; severity: string }>;
  highest: 'high' | 'medium' | 'low' | 'none';
}

// A pack gets one wall-clock budget; past it the child is SIGKILLed rather than waited on,
// so a spin loop in a pack cannot pin a core indefinitely.
const NODE_PACK_TIMEOUT_MS = 10_000;
// A pack that floods stdout must not be able to exhaust server memory through the pipe.
const NODE_PACK_MAX_OUTPUT_BYTES = 4 * 1024 * 1024;

/**
 * Static screen run before a pack's source is loaded, at install and again at execute.
 * Refuses on ANY behavioral marker, not just high severity: node packs are declared as
 * bounded projections, so there is no legitimate reason for one to reach a dangerous API.
 */
export function screenNodePackSource(source: string): NodePackScreening {
  const analysis = analyzeSuspectCode(source);
  return {
    refused: analysis.malicious,
    markers: analysis.markers,
    highest: analysis.highest,
  };
}

export function describeScreening(screening: NodePackScreening): string {
  return screening.markers.map((marker) => `${marker.id} (${marker.surface}, ${marker.severity})`).join('; ');
}

// Runs inside the child. Kept as an inline string rather than a shipped script file because
// the packaged-app extraResources override silently drops files that are not re-declared
// there, and a missing runner would fail open into whatever the caller did next.
const CHILD_RUNNER_SOURCE = `
const chunks = [];
process.stdin.on('data', (chunk) => chunks.push(chunk));
process.stdin.on('end', async () => {
  let request;
  try {
    request = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch (error) {
    process.stdout.write(JSON.stringify({ ok: false, error: 'REQUEST_UNREADABLE' }));
    return;
  }
  try {
    const runtimeModule = await import(request.entryUrl);
    if (typeof runtimeModule.execute !== 'function') {
      process.stdout.write(JSON.stringify({ ok: false, error: 'NO_EXECUTE_EXPORT' }));
      return;
    }
    const value = await runtimeModule.execute(request.payload);
    process.stdout.write(JSON.stringify({ ok: true, value: value === undefined ? null : value }));
  } catch (error) {
    process.stdout.write(JSON.stringify({ ok: false, error: error && error.message ? String(error.message) : String(error) }));
  }
});
`;

export interface ContainedRunOutcome {
  value: unknown;
  containment: NodePackContainment;
}

/**
 * Executes a node pack's execute() out of process. Preserves the in-process contract —
 * execute({ capability, input, uploadedContext, internetMode }) resolving to a summary /
 * detail / dataSources object — because that payload and result are both JSON-shaped.
 *
 * There is deliberately NO in-process fallback. If the child cannot be spawned this throws,
 * so the returned containment record can never describe a boundary that was not established.
 */
export async function runNodePackContained(input: {
  entryPath: string;
  payload: Record<string, unknown>;
  screening: NodePackScreening;
  timeoutMs?: number;
}): Promise<ContainedRunOutcome> {
  if (input.screening.refused) {
    throw new Error('FAIL_CLOSED: Node pack source was refused by the static screen and must not be executed.');
  }
  const timeoutMs = input.timeoutMs ?? NODE_PACK_TIMEOUT_MS;
  const cwd = dirname(input.entryPath);
  // Nothing from the server's environment is inherited: process.env is where the API keys,
  // tokens and database paths live, and a pack has no declared permission to read any of it.
  const childEnv: NodeJS.ProcessEnv = { NODE_ENV: process.env.NODE_ENV === 'test' ? 'test' : 'production' };
  // Inside a packaged desktop runtime process.execPath is the Electron binary,
  // not a standalone Node executable. This controlled flag makes that same
  // signed binary honor the Node CLI arguments below instead of recursively
  // launching another Solomon window. No host environment is inherited.
  // Always set this: it is ignored by standalone Node, while packaged builds
  // use the signed Electron executable as process.execPath even when the
  // bundled server runtime does not expose process.versions.electron.
  childEnv.ELECTRON_RUN_AS_NODE = '1';
  const nodeExecutable = String(process.env.SOLOMON_NODE_EXECUTABLE ?? '').trim() || process.execPath;
  // Filesystem scoping: the pack may read its OWN directory (its entry and any sibling
  // modules) and nothing else; it may write nothing; it may not spawn, thread, or load addons.
  const fsScoped = nodePermissionModelSupported(nodeExecutable);
  const childArgs = [
    ...(fsScoped ? ['--permission', `--allow-fs-read=${cwd}`] : []),
    '--input-type=module', '--disallow-code-generation-from-strings', '-e', CHILD_RUNNER_SOURCE,
  ];

  const raw = await new Promise<unknown>((resolvePromise, rejectPromise) => {
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(nodeExecutable, childArgs, { cwd, env: childEnv, stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (error) {
      rejectPromise(new Error(`FAIL_CLOSED: Node pack could not be started in a contained child process: ${error instanceof Error ? error.message : String(error)}`));
      return;
    }

    const stdout: Buffer[] = [];
    let stdoutBytes = 0;
    let timedOut = false;
    let overflowed = false;
    let settled = false;

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, timeoutMs);

    const settle = (fn: () => void): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn();
    };

    child.stdout?.on('data', (chunk: Buffer) => {
      stdoutBytes += chunk.length;
      if (stdoutBytes > NODE_PACK_MAX_OUTPUT_BYTES) {
        overflowed = true;
        child.kill('SIGKILL');
        return;
      }
      stdout.push(chunk);
    });
    // stderr is drained but not forwarded: a pack must not be able to write into the
    // server's own log stream, and an unread pipe would stall the child once it filled.
    child.stderr?.resume();

    child.on('error', (error) => {
      settle(() => rejectPromise(new Error(`FAIL_CLOSED: Node pack child process failed to run: ${error.message}`)));
    });

    child.on('close', () => {
      settle(() => {
        if (timedOut) {
          rejectPromise(new Error(`FAIL_CLOSED: Node pack exceeded its ${timeoutMs}ms execution budget and was terminated.`));
          return;
        }
        if (overflowed) {
          rejectPromise(new Error('FAIL_CLOSED: Node pack exceeded its output budget and was terminated.'));
          return;
        }
        const text = Buffer.concat(stdout).toString('utf8');
        let envelope: { ok?: boolean; value?: unknown; error?: string };
        try {
          envelope = JSON.parse(text) as { ok?: boolean; value?: unknown; error?: string };
        } catch {
          rejectPromise(new Error('FAIL_CLOSED: Node pack did not return a readable result from its contained process.'));
          return;
        }
        if (envelope.ok !== true) {
          rejectPromise(new Error(`FAIL_CLOSED: Node pack execution failed inside containment: ${envelope.error ?? 'unknown error'}`));
          return;
        }
        resolvePromise(envelope.value);
      });
    });

    child.stdin?.end(JSON.stringify({ entryUrl: pathToFileURL(input.entryPath).href, payload: input.payload }));
  });

  return {
    value: raw,
    containment: {
      level: fsScoped ? 'CHILD_PROCESS_FS_SCOPED' : 'CHILD_PROCESS_ISOLATED',
      isolatedFrom: [
        'server process memory and module graph',
        'server environment variables and secrets',
        'server working directory',
        'unbounded runtime (hard kill timeout)',
        'code generation from strings (eval / new Function)',
        ...(fsScoped ? [
          'filesystem reads outside the pack directory (Node permission model → ERR_ACCESS_DENIED)',
          'all filesystem writes (Node permission model)',
          'spawning child processes, worker threads, native addons and WASI (Node permission model)',
        ] : []),
      ],
      notIsolatedFrom: [
        ...(fsScoped ? [] : ['filesystem readable by the Solomon OS user']),
        'outbound network reachable by the Solomon OS user',
        fsScoped
          ? 'signals to other processes owned by the Solomon OS user (process.kill is not gated by the Node permission model)'
          : 'other processes owned by the Solomon OS user',
      ],
      staticScreenPassed: !input.screening.refused,
      codeGenerationDisabled: childArgs.includes('--disallow-code-generation-from-strings'),
      timeoutMs,
      envKeysExposed: Object.keys(childEnv),
      cwd,
      advisory: fsScoped
        ? 'Process-level containment plus Node\'s permission model (filesystem scoped to the pack directory, no writes, no subprocesses). This is NOT an OS sandbox: Node documents the permission model as a seat belt, not a boundary against malicious code, and the network is NOT isolated.'
        : 'Process-level containment only. This is NOT an OS sandbox: a pack that slips the static screen can still read the filesystem and reach the network as the Solomon OS user.',
    },
  };
}
