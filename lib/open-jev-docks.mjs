import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, open, readFile, realpath, stat, writeFile } from 'node:fs/promises';
import { extname, isAbsolute, join, relative, sep } from 'node:path';
import { promisify } from 'node:util';
import { createReadStream } from 'node:fs';
import { parseMethodFile } from './method-conductor.mjs';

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

  async function constructSphere(action, args, artifactRoot) {
    if (!args || Object.keys(args).length || action.timeoutMs !== 120000) {
      throw Error('Sphere construction takes no arguments');
    }
    const methodBytes = await readFile(new URL('../catalog/methods/blender-smooth-uv-sphere.method.md', import.meta.url));
    const method = parseMethodFile(methodBytes.toString('utf8'));
    const recipe = method.steps.find(step => step.id === 'write-replication');
    const verifier = method.steps.find(step => step.id === 'write-verifier');
    if (method.id !== action.method || recipe?.type !== 'render' || verifier?.type !== 'render') {
      throw Error('Packaged sphere method does not match the dock declaration');
    }
    const id = randomUUID();
    const job = join(artifactRoot, id);
    await mkdir(job, { recursive: true, mode: 0o700 });
    const cwd = await realpath(job);
    await writeFile(join(cwd, 'replicate.py'), recipe.template, { mode: 0o600, flag: 'wx' });
    await writeFile(join(cwd, 'verify.py'), verifier.template, { mode: 0o600, flag: 'wx' });
    const binary = await probe();
    const options = { cwd, env: { PATH: '/usr/bin:/bin', HOME: cwd, TMPDIR: cwd, LC_ALL: 'C' },
      maxBuffer: 2 * 1024 * 1024, timeout: action.timeoutMs };
    const flags = ['--background', '--factory-startup', '--disable-autoexec', '--threads', '2', '--python-exit-code', '7'];
    const started = performance.now();
    await run(binary, [...flags, '--python', 'replicate.py'], options);
    const output = await realpath(join(cwd, 'smooth-sphere.blend'));
    if (relative(cwd, output) !== 'smooth-sphere.blend') throw Error('Scene escaped its declared scope');
    const outputSha256 = await hashFile(output);
    await run(binary, [...flags, output, '--python', 'verify.py'], options);
    const stats = JSON.parse(await readFile(join(cwd, 'scene-verification.json'), 'utf8'));
    if (!stats.verified || !stats.closed || stats.objects !== 1 || stats.vertices !== 31746 ||
        stats.faces !== 31744 || stats.modifiers_remaining !== 0 || await hashFile(output) !== outputSha256) {
      throw Error('Saved scene does not match the verified sphere method');
    }
    // The camera belongs only to a preview copy. The delivered mesh stays unchanged.
    const previewScene = join(cwd, 'preview-scene.blend');
    await writeFile(join(cwd, 'preview.py'), `import bpy

scene = bpy.context.scene
bpy.ops.object.camera_add(location=(3.6, -4.5, 2.8))
camera = bpy.context.object
camera.rotation_euler = (-camera.location).to_track_quat('-Z', 'Y').to_euler()
camera.data.type = 'ORTHO'
camera.data.ortho_scale = 2.8
scene.camera = camera
scene.render.engine = 'BLENDER_WORKBENCH'
scene.display.shading.light = 'STUDIO'
scene.display.shading.show_cavity = True
scene.render.resolution_x = 640
scene.render.resolution_y = 640
scene.render.resolution_percentage = 100
bpy.ops.wm.save_as_mainfile(filepath=${JSON.stringify(previewScene)})
`, { mode: 0o600, flag: 'wx' });
    await run(binary, [...flags, output, '--python', 'preview.py'], options);
    const rendered = await invoke('still-render', { scene: previewScene }, job);
    const result = { id, dock: name, action: action.id, method: method.id, methodSha256: sha(methodBytes),
      declarationSha256: sha(bytes), output, outputSha256, preview: rendered.output, previewSha256: rendered.outputSha256, stats, ms: Math.round(performance.now() - started) };
    await writeFile(join(cwd, 'Dock execution receipt.json'), JSON.stringify(result, null, 2), { mode: 0o600, flag: 'wx' });
    return result;
  }

  async function invoke(id, args, artifactRoot) {
      const action = manifest.actions.find(row => row.id === id);
      if (id === 'scene-construction' && name === 'blender' && action?.method === 'blender-smooth-uv-sphere') {
      return constructSphere(action, args, artifactRoot);
    }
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

export function blenderSceneRequest(text) {
  return /^\s*(?:make|create)\s+(?:a\s+)?smooth\s+sphere\s+in\s+blender[.!]?\s*$/i.test(text)
    ? 'scene-construction' : null;
}
