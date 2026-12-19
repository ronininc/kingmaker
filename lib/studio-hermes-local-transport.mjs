import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { mkdtemp, mkdir, open, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';
import { join, isAbsolute } from 'node:path';

const exec = promisify(execFile);
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const app = '/Applications/Hermes Agent.app';
const payload = join(app, 'Contents/Resources/agent-payload');
const agent = join(payload, 'hermes-agent');
const python = join(payload, 'tools/python-3.14.9+20261021-darwin-arm64/bin/python3');
const worker = fileURLToPath(new URL('../vendor/studio-hermes/website_draft.py', import.meta.url));
const pin = 'e7dcd05a62c324750c8c50fab07bbe221e907212';
const q = JSON.stringify;
const limit = 256 * 1024;
const env = { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', LC_ALL: 'C' };
const requirement = 'anchor apple generic and identifier "com.nousresearch.hermes-bundled" and certificate leaf[subject.OU] = "763K57MW7Z"';

// Invoke as the trusted transport behind createStudioWebsiteIssuer, not as a
// job API. The separate observer must attest this evidence, using its own key.
export async function runLocalHermesWebsite(request, { signal, witnessSocket } = {}) {
  if (typeof witnessSocket !== 'string' || !isAbsolute(witnessSocket) || !witnessSocket.endsWith('/studio-website/provider.sock') ||
      !signal || signal.aborted || request?.scope !== 'website-draft-only' ||
      !/^kmh_[a-f0-9]{40}$/.test(request.id ?? '') || typeof request.text !== 'string' ||
      !request.text || request.text.length > 4000 || hash(request.text) !== request.requestHash)
    throw Error('INVALID_STUDIO_HERMES_REQUEST');
  const options = { env, timeout: 12000, maxBuffer: 64 * 1024, signal };
  await exec('/usr/bin/codesign', ['--verify', '--deep', '--strict', '-R=' + requirement, app], options);
  const detail = await exec('/usr/bin/codesign', ['-d', '--verbose=4', app], options);
  if (!detail.stderr.split('\n').includes('CDHash=' + pin)) throw Error('HERMES_BUNDLE_PIN_MISMATCH');
  for (const [file, expected] of [
    [join(agent, 'run_agent.py'), '1009174433e4c962171df436ee2ea6620904e77a76040d143a2b47731ffc42c6'],
    [python, 'e8934d867603881f0b05be26809ed59b6d9e581f3aec9f22e3877b65bc69ad3b'],
  ]) if (!(await realpath(file)).startsWith(payload + '/') || hash(await readFile(file)) !== expected)
    throw Error('HERMES_ENGINE_PIN_MISMATCH');

  const run = await mkdtemp('/private/tmp/studio-hermes-website-');
  try {
    const home = join(run, 'home'), work = join(run, 'work');
    await Promise.all([mkdir(home, { mode: 0o700 }), mkdir(work, { mode: 0o700 })]);
    await writeFile(join(home,'config.yaml'),
      'delegation:\n  max_concurrent_children: 1\n  max_spawn_depth: 1\n  orchestrator_enabled: false\n  max_iterations: 1\n  reasoning_effort: false\n',
      { flag:'wx', mode:0o600 });
    await writeFile(join(run, 'request.json'), JSON.stringify(request), { flag:'wx', mode:0o600 });
    const code = await readFile(worker);
    const localWorker = join(run,'website_draft.py');
    await writeFile(localWorker, code, {flag:'wx',mode:0o400});
    const homeRoot = await realpath(homedir());
    const profile = [
      '(version 1)(allow default)(deny network*)(deny file-write*)',
      '(deny file-read-data (subpath "/Users") (subpath "/Volumes") (subpath "/private/var"))',
      '(allow file-read-data (subpath ' + q(run) + '))',
      '(allow file-write* (subpath ' + q(run) + ') (literal "/dev/null"))',
      '(allow network-outbound (remote unix-socket (path ' + q(witnessSocket) + ')))',
    ].join('');
    if (!homeRoot.startsWith('/Users/')) throw Error('UNEXPECTED_STUDIO_HOME');
    await exec('/usr/bin/sandbox-exec', ['-p', profile, python, '-P', localWorker, run], {
      ...options, cwd: work, timeout: 45000,
      env: { ...env, HOME: home, TMPDIR: run, HERMES_HOME: home, XDG_CACHE_HOME: home,
        PYTHONDONTWRITEBYTECODE: '1', PYTHONNOUSERSITE: '1', PYTHONPATH: agent,
        STUDIO_PROVIDER_SOCKET: witnessSocket,
        HERMES_BUNDLED_SITE: join(payload,'venv/lib/python3.14/site-packages'),
        NO_PROXY: '127.0.0.1', OPENAI_API_KEY: 'local-only-placeholder',
        OPENAI_BASE_URL: 'http://studio-witness.invalid/v1' },
    });
    const fd = await open(join(run,'hermes-result.json'), constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const stat = await fd.stat();
      if (!stat.isFile() || stat.size < 2 || stat.size > limit) throw Error('INVALID_HERMES_EVIDENCE_FILE');
      const bytes = Buffer.alloc(limit + 1);
      const { bytesRead } = await fd.read(bytes, 0, bytes.length, 0);
      if (bytesRead !== stat.size) throw Error('HERMES_EVIDENCE_SIZE_CHANGED');
      const output = bytes.subarray(0, bytesRead);
      return { ...JSON.parse(output), transportEvidence: { hermesCDHash: pin, workerSha256: hash(code),
        receiptSha256: hash(output), provider: 'loopback-ollama-11434' } };
    } finally { await fd.close(); }
  } finally { await rm(run, { recursive: true, force: true }); }
}
