// "Launch Solomon now?" — the question `npm run setup` asks once it has printed READY (fresh-install item d).
//
// Asked ONLY when a person can answer: stdin AND stdout are terminals, not CI, and not under ./install.sh (which sets
// SOLOMON_SETUP_NO_LAUNCH_PROMPT=1 because it still has its voice step to run and asks at its own end). SOLOMON_NO_LAUNCH=1
// turns the question off. The launch itself goes through ./solomon on macOS/Linux — it puts Homebrew + the keg-only
// node@24 on PATH itself — and `npm run desktop:run` on Windows.

import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

/** True when setup should ask "Launch Solomon now?". Pure: every input is passed in. */
export function launchPromptWanted({ env = {}, stdinIsTTY = false, stdoutIsTTY = false } = {}) {
  if (!stdinIsTTY || !stdoutIsTTY) return false;
  if (env.SOLOMON_SETUP_NO_LAUNCH_PROMPT === '1' || env.SOLOMON_NO_LAUNCH === '1') return false;
  if (env.CI && env.CI !== 'false' && env.CI !== '0') return false;
  return true;
}

/** An empty answer (Enter) is Yes; anything starting with n/N is No. */
export function launchAnswerIsYes(answer) {
  return !/^\s*n/i.test(String(answer ?? ''));
}

/** The command that launches Solomon from `repo`: ./solomon (sets PATH itself) where it exists, else npm run desktop:run. */
export function launcherCommand({ repo, os, exists = existsSync }) {
  const launcher = join(repo, 'solomon');
  if (os !== 'win32' && exists(launcher)) return { cmd: launcher, args: [], shell: false, display: './solomon' };
  return { cmd: 'npm run desktop:run', args: [], shell: true, display: 'npm run desktop:run' };
}

/**
 * Ask, and launch on Yes. Returns 'launched' | 'declined' | 'not-asked'. The app runs in the foreground (this call
 * returns when it quits). `endpoint` (from OLLAMA_HOST) is passed as SOLOMON_OLLAMA_ENDPOINT, as the launch line says.
 */
export async function offerLaunch({ repo, os, env = process.env, stdin = process.stdin, stdout = process.stdout, endpoint = null, spawn = spawnSync } = {}) {
  if (!launchPromptWanted({ env, stdinIsTTY: Boolean(stdin.isTTY), stdoutIsTTY: Boolean(stdout.isTTY) })) return 'not-asked';
  const rl = createInterface({ input: stdin, output: stdout });
  const answer = await new Promise((resolve) => {
    rl.question('\nLaunch Solomon now? [Y/n] ', resolve);
    rl.once('close', () => resolve(''));
  });
  rl.close();
  if (!launchAnswerIsYes(answer)) {
    stdout.write(`Later: ${launcherCommand({ repo, os }).display}   (from the Solomon folder)\n`);
    return 'declined';
  }
  const how = launcherCommand({ repo, os });
  stdout.write(`\nLaunching Solomon (${how.display})…\n`);
  spawn(how.cmd, how.args, { cwd: repo, stdio: 'inherit', shell: how.shell, env: endpoint ? { ...env, SOLOMON_OLLAMA_ENDPOINT: endpoint } : env });
  return 'launched';
}
