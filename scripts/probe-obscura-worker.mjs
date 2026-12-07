import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';

const [, , binary, scratch] = process.argv;
if (!binary || !scratch) throw new Error('Pass the signed Worker path and a durable scratch directory.');
const worker = resolve(binary);
const hash = () => createHash('sha256').update(readFileSync(worker)).digest('hex');
const before = hash();
execFileSync('/usr/bin/codesign', ['--verify', '--strict',
  '-R=anchor apple generic and certificate leaf[subject.OU] = "W9DZM3W6QC"', worker]);

const directory = mkdtempSync(join(resolve(scratch), 'worker-probe-'));
const title = 'fr-CA';
const html = "<title>Before script</title><script>document.title = new Intl.Locale('fr-CA').toString()</script>";
const requests = [
  { cmd: 'navigate', url: 'data:text/html,' + encodeURIComponent(html) },
  { cmd: 'title' },
  { cmd: 'shutdown' },
];
try {
  const stdout = execFileSync(worker, {
    encoding: 'utf8',
    env: { HOME: directory, TMPDIR: directory, PATH: '/usr/bin:/bin' },
    input: requests.map(request => JSON.stringify(request) + '\n').join(''),
    timeout: 45_000,
  });
  const events = stdout.trim().split('\n').map(line => JSON.parse(line));
  if (events.length !== 3 || events.some(event => event.ok !== true)
      || events[0].result?.title !== title || events[1].result !== title
      || events[2].result !== 'bye' || hash() !== before) {
    throw new Error('Signed Worker did not pass the page script, title and shutdown checks.');
  }
  console.log(JSON.stringify({ targetSha256: before, requests, events }, null, 2));
} finally {
  rmSync(directory, { recursive: true, force: true });
}
