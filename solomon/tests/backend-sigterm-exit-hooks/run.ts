#!/usr/bin/env tsx
/**
 * BACKEND SIGTERM RUNS THE EXIT CLEANUPS (2026-10-05, 8 GB M3): a God's Eye Vite that Solomon started sat
 * orphaned at ~0.5 GB for four days. The desktop stops the backend with a plain SIGTERM; Node's default action
 * for it skips 'exit', and the always-loaded Florence handler re-raises to that default — so gods-eye-host's
 * process.once('exit', stopGodsEyeHost) (and the TTS / Playwright / MCP exit cleanups) never ran.
 *
 *   SEH-01 installSignalExitHooks: SIGTERM → exit(143), SIGINT → exit(130), once each, idempotent
 *   SEH-02 index.ts installs it
 *   SEH-03 control — real Florence handler + real gods-eye-host, NO hook: SIGTERM leaves the detached child alive
 *   SEH-04 with the hook: SIGTERM → backend exits 143 and the detached God's Eye child group is gone
 *
 * Run:  node --experimental-sqlite ./server/node_modules/tsx/dist/cli.mjs tests/backend-sigterm-exit-hooks/run.ts
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { installSignalExitHooks } from '../../server/src/runtime/signal-exit-hooks.js';

const REPO = fileURLToPath(new URL('../../', import.meta.url));
const read = (rel: string) => readFileSync(join(REPO, rel), 'utf8');
let pass = 0;
let fail = 0;
function check(name: string, cond: boolean, detail = ''): void {
  if (cond) { pass += 1; console.log(`  PASS ${name}`); } else { fail += 1; console.log(`  FAIL ${name}${detail ? `\n${detail}` : ''}`); }
}
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// A patched God's Eye install the host accepts (same pieces as tests/gods-eye-fresh-install).
function makeInstalled(root: string): void {
  const bridge = read('tools/gods-eye/solomon-gods-eye.patch').split('+++ b/src/solomon/bridge.js\n')[1].split('diff --git ')[0];
  mkdirSync(join(root, 'node_modules', '.bin'), { recursive: true });
  writeFileSync(join(root, 'node_modules', '.bin', process.platform === 'win32' ? 'vite.cmd' : 'vite'), '');
  mkdirSync(join(root, 'src', 'solomon'), { recursive: true });
  mkdirSync(join(root, 'src', 'voice'), { recursive: true });
  writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'gods-eye-view' }));
  writeFileSync(join(root, 'LICENSE'), 'MIT License\n\nCopyright (c) 2026');
  writeFileSync(join(root, 'src', 'solomon', 'bridge.js'), `${bridge.split('\n').filter((l) => l.startsWith('+')).map((l) => l.slice(1)).join('\n')}\n`);
  writeFileSync(join(root, 'src', 'voice', 'gevActions.js'), '// tool catalog');
}

/** A backend stand-in: the production Florence handler, optionally the hook, then the real God's Eye host starts a
 *  detached child (a shell that records its pid and becomes `sleep`, in place of npm → vite). */
async function backendRun(scratch: string, withHook: boolean): Promise<{ code: number | null; signal: NodeJS.Signals | null; childPid: number; out: string }> {
  const root = join(scratch, 'gods-eye');
  makeInstalled(root);
  const pidFile = join(scratch, `ge-${withHook ? 'hook' : 'control'}.pid`);
  const script = join(scratch, `backend-${withHook ? 'hook' : 'control'}.mts`);
  const mod = (rel: string) => JSON.stringify(pathToFileURL(join(REPO, rel)).href);
  writeFileSync(script, `
await import(${mod('server/src/runtime/vision-grounding-florence.ts')});
${withHook ? `(await import(${mod('server/src/runtime/signal-exit-hooks.ts')})).installSignalExitHooks();` : ''}
const host = await import(${mod('server/src/runtime/gods-eye-host.ts')});
const r = await host.ensureGodsEyeRunning({ waitMs: 1200, policyMode: 'STANDARD',
  spawnSpec: { command: '/bin/sh', args: ['-c', 'echo $$ > ' + ${JSON.stringify(JSON.stringify(pidFile))} + '; exec sleep 300'], shell: false } });
console.log('READY ' + JSON.stringify({ owns: host.godsEyeOwnsChild(), installed: r.installed, reason: r.reason ?? null }));
setInterval(() => {}, 1000);
`);
  const env = { ...process.env, SOLOMON_GODS_EYE_APP_ROOT: root, SOLOMON_GODS_EYE_PORT: String(40000 + (process.pid % 20000)), SOLOMON_DATA_DIR: scratch, SOLOMON_GODS_EYE_IDLE_MINUTES: '0' };
  // tsx's loader in-process (not its CLI, which wraps the script in a second node and reports 143 for a signal death
  // too), so the exit status below is the backend's own.
  const child = spawn(process.execPath, ['--experimental-sqlite', '--import', pathToFileURL(join(REPO, 'server/node_modules/tsx/dist/loader.mjs')).href, script], { cwd: REPO, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  child.stdout.on('data', (d) => { out += String(d); });
  child.stderr.on('data', (d) => { out += String(d); });
  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((done) => child.once('exit', (code, signal) => done({ code, signal })));
  const deadline = Date.now() + 60_000;
  while (!/READY /.test(out) && Date.now() < deadline && child.exitCode === null) await sleep(100);
  const childPid = existsSync(pidFile) ? Number(readFileSync(pidFile, 'utf8').trim()) : 0;
  child.kill('SIGTERM');
  const result = await Promise.race([exited, sleep(15_000).then(() => { child.kill('SIGKILL'); return { code: null, signal: 'SIGKILL' as NodeJS.Signals }; })]);
  for (let i = 0; i < 20 && childPid > 0 && alive(childPid); i += 1) await sleep(100);
  return { ...result, childPid, out };
}

/** Only ever kills the stand-in this test started: its recorded pid must still be running `sleep 300`. */
function reapStandIn(pid: number): void {
  if (!(pid > 0) || !alive(pid)) return;
  const cmd = spawnSync('ps', ['-o', 'command=', '-p', String(pid)], { encoding: 'utf8' }).stdout.trim();
  if (cmd === 'sleep 300') { try { process.kill(-pid, 'SIGKILL'); } catch { process.kill(pid, 'SIGKILL'); } }
}

async function main(): Promise<void> {
  // ── SEH-01 ──
  const calls: Array<[string, unknown]> = [];
  const handlers = new Map<string, () => void>();
  const fake = { once: (s: string, h: () => void) => { calls.push(['once', s]); handlers.set(s, h); return fake; }, exit: (c: number) => { calls.push(['exit', c]); } };
  const first = installSignalExitHooks(fake as never);
  handlers.get('SIGTERM')?.();
  handlers.get('SIGINT')?.();
  const second = installSignalExitHooks(fake as never);
  check('SEH-01 SIGTERM → exit(143), SIGINT → exit(130), registered once; a second install adds nothing',
    first === true && second === false && calls.filter(([k]) => k === 'once').length === 2
      && calls.some(([k, v]) => k === 'exit' && v === 143) && calls.some(([k, v]) => k === 'exit' && v === 130), JSON.stringify(calls));

  // ── SEH-02 ──
  const index = read('server/src/index.ts');
  check('SEH-02 server/src/index.ts imports and calls installSignalExitHooks()',
    /import \{ installSignalExitHooks \} from '\.\/runtime\/signal-exit-hooks\.js';/.test(index) && /^installSignalExitHooks\(\);$/m.test(index));

  if (process.platform === 'win32') {
    console.log('  SKIP SEH-03/04: POSIX signals and process groups');
  } else {
    const scratch = mkdtempSync(join(tmpdir(), 'backend-sigterm-'));
    try {
      const control = await backendRun(scratch, false);
      const orphaned = control.childPid > 0 && alive(control.childPid);
      reapStandIn(control.childPid);
      check('SEH-03 control (production Florence handler, no hook): SIGTERM kills the backend but its detached God\'s Eye child survives — the orphan',
        /READY \{"owns":true/.test(control.out) && control.signal === 'SIGTERM' && orphaned, `${control.out}\nexit=${JSON.stringify(control)}`);
      const fixed = await backendRun(scratch, true);
      const survived = fixed.childPid > 0 && alive(fixed.childPid);
      reapStandIn(fixed.childPid);
      check('SEH-04 with the hook: SIGTERM → backend exits 143 and stopGodsEyeHost() took the detached child group down',
        /READY \{"owns":true/.test(fixed.out) && fixed.code === 143 && fixed.childPid > 0 && !survived, `${fixed.out}\nexit=${JSON.stringify(fixed)}`);
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  }
  console.log(`\n=== BACKEND SIGTERM EXIT HOOKS: ${pass}/${pass + fail} passed | ${fail} failed ===\n`);
  if (fail > 0) process.exit(1);
}

main().catch((e) => { console.error(e); process.exit(1); });
