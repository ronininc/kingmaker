import { randomUUID } from 'node:crypto';
import type { BrainId } from './external-brain-delegation.js';
import { detectInjectionAttempts } from './web-page-extract.js';
import { openEngineReporter, type EngineReporter } from './engine-pane-reporter.js';
import { hasOpenGoogleBrowserPoll, notifyGoogleBrowserWork } from './google-browser-bridge.js';

const connections = new Map<string, { at: number; helpers: BrainId[] }>();
type Job = { id: string; tenantId: string; brain: BrainId; prompt: string; claimed: boolean; reporter: EngineReporter; resolve: (value: { output: string; url: string }) => void; reject: (error: Error) => void };
const jobs = new Map<string, Job>();
export function browserBrainHeartbeat(tenantId: string, helpers: unknown) {
  if (!Array.isArray(helpers) || helpers.length > 2 || helpers.some(h => h !== 'claude' && h !== 'openai')) throw new Error('INVALID_BROWSER_HELPERS');
  connections.set(tenantId, { at: Date.now(), helpers: [...new Set(helpers)] });
}
export function browserBrainEnabled(tenantId: string | undefined, brain: BrainId) {
  const connection = tenantId ? connections.get(tenantId) : undefined;
  // A connector held in a long-poll is connected even when its last heartbeat is older than 15 s.
  return Boolean(connection && (Date.now() - connection.at < 15000 || hasOpenGoogleBrowserPoll(tenantId!)) && connection.helpers.includes(brain));
}
export async function requestBrowserBrain(tenantId: string, brain: BrainId, prompt: string, deadlineMs = 90000) {
  if (!Number.isFinite(deadlineMs) || deadlineMs <= 0) throw new Error('INVALID_BROWSER_HELPER_DEADLINE');
  if (!browserBrainEnabled(tenantId, brain)) throw new Error('BROWSER_HELPER_DISCONNECTED');
  if (!prompt.trim() || prompt.length > 12000) throw new Error('BROWSER_HELPER_PROMPT_TOO_LARGE');
  if ([...jobs.values()].some(j => j.tenantId === tenantId)) throw new Error('BROWSER_HELPER_BUSY');
  const id = randomUUID();
  // The shared wall gets lifecycle text only, never a private prompt or reply.
  const reporter = openEngineReporter({ engine: 'RESEARCH', title: brain === 'claude' ? 'Claude helper' : 'ChatGPT helper', suffix: id });
  reporter.frame('Waiting for the connected Chrome extension. No reply received yet.');
  return new Promise<{ output: string; url: string }>((resolve, reject) => {
    const timer = setTimeout(() => { jobs.delete(id); reporter.settle(false, 'The helper did not return a complete reply before the deadline.'); reject(new Error('BROWSER_HELPER_TIMED_OUT: no complete reply received; the website may require sign-in or have reached a limit.')); }, Math.max(1000, Math.min(deadlineMs, 90000)));
    jobs.set(id, { id, tenantId, brain, prompt, claimed: false, reporter, resolve: value => { clearTimeout(timer); reporter.settle(true, 'Reply received; Solomon must still verify its content.'); resolve(value); }, reject: error => { clearTimeout(timer); reporter.settle(false, 'Helper reply unavailable or rejected. See the command result for details.'); reject(error); } });
    notifyGoogleBrowserWork(tenantId);
  });
}
export function claimBrowserBrainJob(tenantId: string) {
  const job = [...jobs.values()].find(j => j.tenantId === tenantId && !j.claimed && browserBrainEnabled(tenantId, j.brain));
  if (!job) return null;
  job.claimed = true;
  job.reporter.frame('Chrome is opening a separate helper chat in the background.');
  return { id: job.id, brain: job.brain, prompt: job.prompt };
}
export function finishBrowserBrainJob(tenantId: string, id: string, value: unknown) {
  const job = jobs.get(id);
  if (!job || job.tenantId !== tenantId || !job.claimed) throw new Error('UNKNOWN_BROWSER_HELPER_JOB');
  const result = value as { ok?: unknown; output?: unknown; url?: unknown; reason?: unknown };
  if (!result || result.ok !== true) {
    jobs.delete(id); job.reject(new Error(`BROWSER_HELPER_FAILED: ${String(result?.reason || 'No verified reply').slice(0,250)}`)); return;
  }
  const url = new URL(String(result.url));
  if (url.origin !== (job.brain === 'claude' ? 'https://claude.ai' : 'https://chatgpt.com') || !url.pathname.startsWith(job.brain === 'claude' ? '/chat/' : '/c/') || typeof result.output !== 'string' || !result.output.trim() || result.output.length > 16000) throw new Error('INVALID_BROWSER_HELPER_RESULT');
  if (detectInjectionAttempts(result.output).length) {
    jobs.delete(id); job.reject(new Error('BROWSER_HELPER_UNTRUSTED_INSTRUCTIONS: reply rejected by the local content check.')); return;
  }
  jobs.delete(id); job.resolve({ output: result.output, url: url.href });
}
