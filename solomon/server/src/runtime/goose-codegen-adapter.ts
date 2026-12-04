import { existsSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { resolve, sep } from 'node:path';
import { guardFloorModelLoad } from './floor-model-load-guard.js';

/** Goose's default local model. On the 8 GB floor its load is guarded (floor-model-load-guard.ts). */
export const GOOSE_DEFAULT_MODEL = 'qwen3:1.7b';

export interface GooseCodegenRequest {
  runId: string;
  workspaceRoot: string;
  instruction: string;
  authorized: boolean;
  sandboxReceiptId: string;
  model?: string;
  timeoutMs?: number;
}

export interface GooseCodegenEvent { runId:string; sequence:number; kind:string; payload:unknown }

function executable(): string | null {
  const resourceRoot = String(process.env.SOLOMON_RESOURCE_ROOT || '').trim();
  const candidates = [
    process.env.SOLOMON_GOOSE_CLI,
    resourceRoot ? `${resourceRoot}/agent-runtime/goose` : '',
    resolve(process.cwd(), 'desktop/build/agent-runtime/goose'),
  ].map((value) => String(value || '').trim()).filter(Boolean);
  return candidates.find((value) => existsSync(value)) ?? null;
}

export function gooseCodegenStatus() {
  const cli = executable();
  return { installed:Boolean(cli), executable:cli, provider:'ollama', authority:'CODEGEN_SANDBOX_ONLY', acpAvailable:Boolean(cli) };
}

/** Goose contributes a bounded coding worker to CodeGen. It cannot select a
 * project, authorize itself, deploy, or write outside the already-authorized
 * sandbox workspace. stream-json events are suitable for the live Evidence
 * Square feed; stdout never becomes an authorization receipt. */
export async function executeGooseCodegen(
  request: GooseCodegenRequest,
  onEvent: (event: GooseCodegenEvent) => void = () => {},
): Promise<{ ok:boolean; exitCode:number|null; events:number; output:string; adapter:'goose-acp-compatible'; model:string; modelNote?:string }> {
  if (!request.authorized || !request.sandboxReceiptId.trim()) throw new Error('GOOSE_CODEGEN_SIGNED_SANDBOX_AUTHORIZATION_REQUIRED');
  const cli = executable();
  if (!cli) throw new Error('GOOSE_CODEGEN_ADAPTER_NOT_INSTALLED');
  const workspace = resolve(request.workspaceRoot);
  const allowedRoot = resolve(process.env.SOLOMON_CODEGEN_WORKSPACE_ROOT || workspace);
  if (workspace !== allowedRoot && !workspace.startsWith(`${allowedRoot}${sep}`)) throw new Error('GOOSE_CODEGEN_WORKSPACE_OUTSIDE_AUTHORIZED_ROOT');
  const instruction = request.instruction.trim();
  if (!instruction || instruction.length > 24_000) throw new Error('GOOSE_CODEGEN_INSTRUCTION_INVALID');
  // 8 GB floor: Goose loads its model through Ollama itself, outside the heavy slot, so the qwen3:1.7b
  // load is guarded here — refused (low headroom, pressure, a heavy job running) it runs on qwen3:0.6b
  // and says so. Ollama's default keep_alive (5 min) unloads it after the run; Goose sets none of its own.
  const floorGuard = await guardFloorModelLoad(request.model || GOOSE_DEFAULT_MODEL);
  const model = floorGuard.model;
  const note = floorGuard.diagnostic ? { modelNote: floorGuard.diagnostic } : {};
  const args = ['run', '--text', instruction, '--no-session', '--no-profile', '--max-turns', '12', '--max-tool-repetitions', '3', '--output-format', 'stream-json', '--provider', 'ollama', '--model', model];
  const safeEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/(?:API_KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL)/i.test(key)));
  safeEnv.GOOSE_PROVIDER = 'ollama'; safeEnv.GOOSE_MODEL = model;
  return new Promise((resolveResult) => {
    let output = ''; let errors = ''; let sequence = 0; let settled = false;
    const child = spawn(cli, args, { cwd:workspace, env:safeEnv, stdio:['ignore','pipe','pipe'] });
    const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* bounded */ } }, Math.min(20 * 60_000, Math.max(5_000, request.timeoutMs ?? 5 * 60_000)));
    child.stdout.on('data', (chunk) => {
      const text = String(chunk); output = `${output}${text}`.slice(-2_000_000);
      for (const line of text.split(/\r?\n/).filter(Boolean)) {
        let payload:unknown = line; try { payload = JSON.parse(line); } catch { /* retain text */ }
        onEvent({ runId:request.runId, sequence:++sequence, kind:'ACP_STREAM_EVENT', payload });
      }
    });
    child.stderr.on('data', (chunk) => { errors = `${errors}${String(chunk)}`.slice(-16_000); });
    child.on('error', (error) => { if (!settled) { settled = true; clearTimeout(timer); resolveResult({ ok:false, exitCode:null, events:sequence, output:error.message, adapter:'goose-acp-compatible', model, ...note }); } });
    child.on('close', (code) => { if (!settled) { settled = true; clearTimeout(timer); resolveResult({ ok:code === 0, exitCode:code, events:sequence, output:(output || errors).trim(), adapter:'goose-acp-compatible', model, ...note }); } });
  });
}
