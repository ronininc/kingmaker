import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BrainId, BrainRunResult, TaskPacket } from '../runtime/external-brain-delegation.js';

// Use the vendors' signed-in runtimes. Never copy session tokens or fall back to an API key.
export function membershipEnvironment(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const key of ['HOME', 'PATH', 'TMPDIR', 'LANG', 'LC_ALL', 'SYSTEMROOT', 'CODEX_HOME', 'USER', 'LOGNAME', 'SHELL']) {
    if (process.env[key]) env[key] = process.env[key];
  }
  return env;
}
function binary(brain: BrainId): string {
  const name = brain === 'openai' ? 'codex' : 'claude';
  const installed = join(homedir(), '.local', 'bin', name);
  return existsSync(installed) ? installed : name;
}
export function membershipInstalled(brain: BrainId): boolean {
  return [join(homedir(), '.local', 'bin'), ...(process.env.PATH ?? '').split(':')].some(dir => existsSync(join(dir, brain === 'openai' ? 'codex' : 'claude')));
}
const membershipStatusCache = new Map<BrainId, { expiresAt:number; value:{installed:boolean;signedIn:boolean;method:string} }>();
export function membershipCommand(brain: BrainId): string[] {
  return brain === 'openai' ? [
    'exec', '--ignore-user-config', '--skip-git-repo-check', '--ephemeral', '--json', '--color', 'never', '--sandbox', 'read-only',
    '-c', 'forced_login_method="chatgpt"', '-c', 'approval_policy="never"',
    '-c', 'features.shell_tool=false', '-c', 'features.apply_patch_freeform=false',
    '-c', 'features.apps=false', '-c', 'features.remote_plugin=false', '-c', 'features.multi_agent=false',
    '-c', 'web_search="disabled"', '-c', 'mcp_servers={}', '-c', 'hooks={}', '-c', 'project_doc_max_bytes=0', '-'
  ] : ['-p', '--output-format', 'json', '--tools', '', '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}',
    '--setting-sources', '', '--safe-mode', '--disable-slash-commands', '--no-session-persistence', '--max-turns', '1'];
}
function invoke(brain: BrainId, args: string[], input: string, cwd: string, timeout: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(binary(brain), args, { cwd, env: membershipEnvironment(), stdio: ['pipe', 'pipe', 'pipe'], detached: process.platform !== 'win32' });
    let stdout = '', stderr = '', failure = '';
    const stop = () => { try { if (child.pid && process.platform !== 'win32') process.kill(-child.pid, 'SIGKILL'); else child.kill('SIGKILL'); } catch {} };
    const timer = setTimeout(() => { failure = 'MEMBERSHIP_TIMED_OUT'; stop(); }, timeout);
    const collect = (chunk: Buffer, err: boolean) => {
      if (err) stderr += chunk.toString(); else stdout += chunk.toString();
      if (stdout.length + stderr.length > 262144) { failure = 'MEMBERSHIP_OUTPUT_LIMIT'; stop(); }
    };
    child.stdout.on('data', c => collect(c, false)); child.stderr.on('data', c => collect(c, true));
    child.stdin.on('error', () => {});
    child.on('error', () => { clearTimeout(timer); reject(new Error('MEMBERSHIP_RUNTIME_UNAVAILABLE')); });
    child.on('close', code => {
      clearTimeout(timer);
      if (failure) return reject(new Error(failure));
      if (code !== 0) {
        const all = `${stdout}\n${stderr}`;
        const reason = /usage.limit|rate.limit|quota|limit.reached/i.test(all) ? 'MEMBERSHIP_LIMIT_REACHED' : /login|log.in|sign.in|unauth|authenticat/i.test(all) ? 'MEMBERSHIP_LOGIN_REQUIRED' : 'MEMBERSHIP_RUNTIME_FAILED';
        return reject(new Error(reason)); // Vendor stderr can include private paths; never return it.
      }
      resolve(stdout || stderr);
    });
    child.stdin.end(input);
  });
}
export async function membershipStatus(brain: BrainId): Promise<{installed:boolean; signedIn:boolean; method:string}> {
  const cached=membershipStatusCache.get(brain);
  if(cached && cached.expiresAt>Date.now()) return cached.value;
  if (!membershipInstalled(brain)) return { installed:false, signedIn:false, method:'none' };
  try {
    const output = await invoke(brain, brain === 'openai' ? ['login', 'status'] : ['auth', 'status'], '', tmpdir(), 8000);
    if (brain === 'openai') {
      const value={ installed:true, signedIn:/Logged in using ChatGPT/i.test(output), method:/Logged in using ChatGPT/i.test(output) ? 'chatgpt-membership' : 'not-membership' };
      if(value.signedIn) membershipStatusCache.set(brain,{value,expiresAt:Date.now()+60_000});
      return value;
    }
    const status = JSON.parse(output);
    const signedIn = status.loggedIn === true && /oauth|claude.ai/i.test(String(status.authMethod));
    const value={ installed:true, signedIn, method:signedIn ? 'claude-membership' : 'not-membership' };
    if(value.signedIn) membershipStatusCache.set(brain,{value,expiresAt:Date.now()+60_000});
    return value;
  } catch { return { installed:true, signedIn:false, method:'unavailable' }; }
}
export function parseMembershipOutput(brain: BrainId, stdout: string): BrainRunResult {
  if (brain === 'claude') {
    const result = JSON.parse(stdout);
    if (result.is_error || result.subtype !== 'success' || typeof result.result !== 'string' || !result.result.trim()) {
      throw new Error(/limit|quota/i.test(String(result.result)) ? 'MEMBERSHIP_LIMIT_REACHED' : 'MEMBERSHIP_NO_COMPLETE_REPLY');
    }
    return { brain, output:result.result, usage:{totalTokens:(result.usage?.input_tokens ?? 0)+(result.usage?.output_tokens ?? 0)} };
  }
  const events = stdout.split('\n').filter(Boolean).map(line => JSON.parse(line));
  if (events.some(e => ['turn.failed','error'].includes(e.type))) throw new Error(/limit|quota/i.test(stdout) ? 'MEMBERSHIP_LIMIT_REACHED' : 'MEMBERSHIP_NO_COMPLETE_REPLY');
  // A proposed/executed tool operation is not an advisory reply. Reject it, even on exit 0.
  if (events.some(e => e.item && /command_execution|mcp_tool_call|web_search|file_change/.test(e.item.type))) throw new Error('MEMBERSHIP_UNEXPECTED_TOOL');
  const messages = events.filter(e => e.type === 'item.completed' && e.item?.type === 'agent_message');
  const output = messages.at(-1)?.item?.text;
  if (!events.some(e => e.type === 'turn.completed') || typeof output !== 'string' || !output.trim()) throw new Error('MEMBERSHIP_NO_COMPLETE_REPLY');
  const usage = events.find(e => e.type === 'turn.completed')?.usage;
  return { brain, output, usage:{totalTokens:(usage?.input_tokens ?? 0)+(usage?.output_tokens ?? 0)} };
}
let busy = false;
export async function runMembershipBrain(brain: BrainId, packet: TaskPacket, prompt: string): Promise<BrainRunResult> {
  if (busy) throw new Error('MEMBERSHIP_BUSY');
  busy = true;
  const started=Date.now();
  let cwd: string | undefined;
  try {
    const status = await membershipStatus(brain);
    if (!status.signedIn) throw new Error('MEMBERSHIP_LOGIN_REQUIRED');
    cwd = mkdtempSync(join(tmpdir(), 'solomon-helper-'));
    const remaining=Math.min(packet.deadlineMs ?? 60000,90000)-(Date.now()-started);
    if(remaining<=0) throw new Error('MEMBERSHIP_TIMED_OUT');
    const output = await invoke(brain, membershipCommand(brain), prompt, cwd, remaining);
    return parseMembershipOutput(brain, output);
  } finally { if (cwd) rmSync(cwd, {recursive:true,force:true}); busy = false; }
}
