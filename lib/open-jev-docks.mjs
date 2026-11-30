import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, open, readFile, realpath, stat, writeFile } from 'node:fs/promises';
import { extname, isAbsolute, join, relative, sep } from 'node:path';
import { promisify } from 'node:util';
import { createReadStream } from 'node:fs';

const run = promisify(execFile);
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const slug = /^[a-z][a-z0-9-]{0,59}$/;
const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

async function hashFile(path) {
  const hash = createHash('sha256');
  for await (const bytes of createReadStream(path)) hash.update(bytes);
  return hash.digest('hex');
}

/** This entry point consumes packaged, release-reviewed declarations only. */
export async function registerPackagedOpenJevDock(name, state) {
  if (!slug.test(name)) throw Error('Invalid dock name');
  const bytes = await readFile(new URL(`../catalog/docks/${name}.json`, import.meta.url));
  const manifest = JSON.parse(bytes);
  if (manifest.schema !== 'kingmaker.open-jev-dock/1' || manifest.id !== name ||
      !/^[a-zA-Z0-9.-]+$/.test(manifest.identity) ||
      manifest.endpoint?.type !== 'cli' || !isAbsolute(manifest.endpoint.bundle) ||
      !/^[A-Z0-9]{10}$/.test(manifest.health?.team ?? '') ||
      !Array.isArray(manifest.actions) || manifest.actions.length === 0) throw Error('Invalid packaged dock declaration');
  const requirement = `anchor apple generic and certificate leaf[subject.OU] = "${manifest.health.team}" and identifier "${manifest.identity}"`;
  const directory = join(state, 'dock-receipts');
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const receipt = async detail => {
    const id = randomUUID();
    const path = join(directory, id + '.json');
    await writeFile(path, JSON.stringify({ id, dock: name, at: new Date().toISOString(), ...detail }, null, 2), { mode: 0o600, flag: 'wx' });
    return path;
  };
  const probe = async () => {
    try {
      const bundle = await realpath(manifest.endpoint.bundle);
      const binary = await realpath(join(bundle, manifest.endpoint.executable));
      if (!binary.startsWith(bundle + sep)) throw Error('Dock executable is outside its declared bundle');
      await run('/usr/bin/codesign', ['--verify', '--strict', '-R', '=' + requirement, bundle], { timeout: 25_000 });
      await receipt({ stage: 'health', state: 'signature-verified' });
      return binary;
    } catch (error) {
      const path = await receipt({ stage: 'health', state: 'unavailable', reason: (error.stderr || error.message).trim().slice(0, 400) });
      throw Error('The dock is currently unavailable. Integrity probe: ' + path);
    }
  };
  await probe();

  return {
    identity: manifest.identity,
    actions: manifest.actions.map(({ id, purpose, parameters }) => ({ id, purpose, parameters })),
    async invoke(id, args, artifactRoot) {
      try {
        return await invoke(id, args, artifactRoot);
      } catch (error) {
        const path = await receipt({ stage: 'invoke', action: id, state: 'refused', reason: error.message.split('\n')[0].slice(0, 500) });
        throw Error(error.message.split('\n')[0] + '. Refusal receipt: ' + path);
      }
    },
  };

  async function invoke(id, args, artifactRoot) {
      const action = manifest.actions.find(row => row.id === id);
      if (!slug.test(id) || !action || !Array.isArray(action.argv) ||
          action.argv.some(arg => typeof arg !== 'string') ||
          !/^[a-z0-9-]+\.png$/i.test(action.output) ||
          !Number.isSafeInteger(action.timeoutMs) || action.timeoutMs < 1000 || action.timeoutMs > 120_000 ||
          !args || Object.keys(args).sort().join() !== Object.keys(action.parameters).sort().join()) {
        throw Error('Invocation does not match the declared action');
      }
      const inputs = Object.create(null);
      const hashes = Object.create(null);
      for (const [key, spec] of Object.entries(action.parameters)) {
        const value = args[key];
        if (spec.type !== 'local-file' || typeof value !== 'string' || !isAbsolute(value) ||
            extname(value).toLowerCase() !== spec.extension) throw Error('Use an absolute path to a named ' + spec.extension + ' file');
        const file = await realpath(value);
        const info = await stat(file);
        if (!info.isFile() || info.size > 512 * 1024 * 1024 || extname(file).toLowerCase() !== spec.extension) {
          throw Error('Selected input does not match the declared file scope');
        }
        inputs[key] = file;
        hashes[key] = await hashFile(file);
      }
      const receiptId = randomUUID();
      const job = join(artifactRoot, receiptId);
      await mkdir(job, { recursive: true, mode: 0o700 });
      const cwd = await realpath(job);
      const argv = action.argv.map(arg => {
        const key = /^\{([a-z]+)\}$/.exec(arg)?.[1];
        if (!key) return arg;
        if (key === 'output') return join(cwd, 'still-####');
        if (inputs[key]) return inputs[key];
        throw Error('Unknown declaration argument ' + key);
      });
      const binary = await probe();
      const started = performance.now();
      await run(binary, argv, { cwd, env: { PATH: '/usr/bin:/bin', HOME: cwd, TMPDIR: cwd, LC_ALL: 'C' },
        maxBuffer: 2 * 1024 * 1024, timeout: action.timeoutMs });
      const output = await realpath(join(cwd, action.output));
      if (relative(cwd, output) !== action.output) throw Error('Output escaped its declared scope');
      const fd = await open(output, 'r');
      try {
        const bytes = Buffer.alloc(png.length);
        await fd.read(bytes, 0, bytes.length, 0);
        if (!bytes.equals(png)) throw Error('Program did not return a PNG');
      } finally { await fd.close(); }
      for (const [key, path] of Object.entries(inputs)) {
        if (await hashFile(path) !== hashes[key]) throw Error('An input changed during the invocation');
      }
      const receipt = {
        id: receiptId, dock: name, action: id, declarationSha256: sha(bytes),
        inputSha256: hashes, output, outputSha256: await hashFile(output), ms: Math.round(performance.now() - started),
      };
      await writeFile(join(cwd, 'Dock execution receipt.json'), JSON.stringify(receipt, null, 2), { mode: 0o600, flag: 'wx' });
      return receipt;
  }
}

export function blenderStillRequest(text) {
  if (!/\b(?:render|make)\b/i.test(text) || !/\b(?:still|frame|image)\b/i.test(text)) return null;
  return /(?:^|\s)(?:"(\/[^"\n]+\.blend)"|(\/\S+\.blend))(?=$|[\s.!?])/i.exec(text)?.slice(1).find(Boolean) ?? null;
}
