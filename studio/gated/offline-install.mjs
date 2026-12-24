// Run an installer in an empty home with every common network command replaced by
// a recorder that fails. It proves the installer does not need those commands. It
// is not a network sandbox: a program that opens its own socket is not stopped.
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inventoryTree } from './tree-inventory.mjs';

const network = ['curl', 'wget', 'git', 'gh', 'ssh', 'scp', 'nc', 'npm', 'npx', 'pip', 'pip3', 'brew'];
export function checkOfflineInstall({ script, args = [], installed = '.', timeoutMs = 60_000 }) {
  const box = mkdtempSync(join(tmpdir(), 'km-offline-')), bin = join(box, 'bin'), home = join(box, 'home'), log = join(box, 'network.log');
  try {
    mkdirSync(bin); mkdirSync(home, { mode: 0o700 });
    for (const name of network) { writeFileSync(join(bin, name), `#!/bin/sh\necho ${name} >> "${log}"\nexit 97\n`); chmodSync(join(bin, name), 0o755); }
    const ran = spawnSync('/bin/bash', [script, ...args], { cwd: home, encoding: 'utf8', timeout: timeoutMs, env: { PATH: `${bin}:/usr/bin:/bin`, HOME: home, TMPDIR: box, LANG: 'C' } });
    const attempts = existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : [];
    const target = join(home, installed), tree = existsSync(target) ? inventoryTree(target) : null;
    return { ok: ran.status === 0 && !attempts.length && Boolean(tree?.count), exitCode: ran.status, networkCommands: attempts, tree, socketsContained: false };
  } finally { rmSync(box, { recursive: true, force: true }); }
}
