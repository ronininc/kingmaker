// "Stopped, verified gone" is checked, never assumed (lib/kill-tree.mjs): what still runs is named, and a process that is
// dead but not yet collected by its parent (a zombie: launchd collects at once, a container in its own time) does not.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { pidAlive, stillRunning } from '../lib/kill-tree.mjs';

test('a killed process its parent has not collected yet counts as gone; one that runs is named', async (t) => {
  // The shell starts a child that ends at once, then becomes `sleep`, which never collects it: a zombie for certain.
  const parent = spawn('/bin/sh', ['-c', '(exit 0) & echo $!; exec sleep 60'], { stdio: ['ignore', 'pipe', 'ignore'] });
  t.after(() => parent.kill('SIGKILL'));
  const zombie = await new Promise((resolve) => parent.stdout.once('data', (chunk) => resolve(Number(String(chunk).trim()))));
  while (stillRunning([zombie]).length) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(pidAlive(zombie), true, 'the system still lists it');
  assert.deepEqual(stillRunning([zombie, parent.pid]), [parent.pid]);
  assert.deepEqual(stillRunning([2 ** 22 + 1]), [], 'a pid nobody has');
});
