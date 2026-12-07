import { createHash, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { lstat, mkdir, mkdtemp, readFile, realpath, rename, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';
import { resolvePaths } from './paths.mjs';
import { storeAdd } from './method-writing.mjs';

const run = promisify(execFile);
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const revision = '08e2151fa02de28a5d6a312b3d575692bf147ad7';
// These are the complete Python import closure of this reviewed dock recipe.
const approvedSources = Object.freeze({
  'tools/__init__.py': 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
  'tools/base_tool.py': 'eb7e1041c2924aa21c42117ac3ca9f702208e95fc7f12616e93ff0115d1aa88e',
  'tools/video/__init__.py': 'ce5d78c741ffedef2be0c7cb467777befcb258e6dd88a79a878e48b5a1e08c98',
  'tools/video/video_trimmer.py': 'e8eb72e968c63d2ada8610cba7d2fd5889fd2520c0fa0d587f677113aa3c3b8e',
});
const sourcePaths = Object.keys(approvedSources);
const tools = { python: '/opt/homebrew/bin/python3', ffmpeg: '/opt/homebrew/bin/ffmpeg', ffprobe: '/opt/homebrew/bin/ffprobe' };
const dockDir = state => join(state, 'abilities', 'repository-docks');
const env = { PATH: '/opt/homebrew/bin:/usr/bin:/bin', LANG: 'C', LC_ALL: 'C', GIT_TERMINAL_PROMPT: '0' };
const sha256Pattern = /^[a-f0-9]{64}$/;
const bindingIdPattern = /^openmontage-video-[a-f0-9]{24}$/;
const runner = [
  'import json, sys',
  'sys.path.insert(0, sys.argv[1])',
  'from tools.video.video_trimmer import VideoTrimmer',
  'result = VideoTrimmer().execute(json.loads(sys.argv[2]))',
  'if not result.success: raise RuntimeError(result.error or "OpenMontage video_trimmer failed")',
  'print(json.dumps({"tool": "video_trimmer", "version": VideoTrimmer.version, "artifacts": result.artifacts}))',
].join('\n');

function filmTask(prompt) {
  if (typeof prompt !== 'string' || prompt.length > 1000 ||
      !/\b(blue|red|green)\s+(circle|square)\b/i.test(prompt) ||
      !/\b(left to right|right to left)\b/i.test(prompt) ||
      !/\b(white|black) background\b/i.test(prompt) ||
      !/\b(silent|no (?:audio|sound))\b/i.test(prompt)) {
    throw Error('OPENMONTAGE_UNSERVED: this dock renders a silent red, green, or blue circle or square moving horizontally on a white or black background');
  }
  const [,color,shape] = /\b(blue|red|green)\s+(circle|square)\b/i.exec(prompt);
  const [,direction] = /\b(left to right|right to left)\b/i.exec(prompt);
  const [,background] = /\b(white|black) background\b/i.exec(prompt);
  return { color: color.toLowerCase(), shape: shape.toLowerCase(), direction: direction.toLowerCase(),
    background: background.toLowerCase() };
}

async function exactSource(root, path, pin) {
  const file = join(root, path);
  if (file !== await realpath(file) || !(await lstat(file)).isFile()) throw Error('OPENMONTAGE_DOCK_SOURCE_PATH_CHANGED');
  const bytes = await readFile(file);
  if (pin !== approvedSources[path] || bytes.length > 256 * 1024 || hash(bytes) !== pin) {
    throw Error(`OPENMONTAGE_DOCK_SOURCE_DRIFT: ${path}`);
  }
  return bytes;
}

async function assertRevision(repository) {
  const { stdout } = await run('/usr/bin/git', ['-C', repository, 'rev-parse', '--verify', 'HEAD'],
    { env, timeout: 5000, maxBuffer: 4096 });
  if (stdout.trim() !== revision) throw Error('OPENMONTAGE_DOCK_REVISION_CHANGED');
}

async function toolPins() {
  const pins = {};
  for (const [name, binary] of Object.entries(tools)) {
    try { pins[name] = hash(await readFile(binary)); }
    catch (error) {
      if (error.code === 'ENOENT') throw Error(`OPENMONTAGE_DOCK_DEPENDENCY_MISSING: ${binary}`);
      throw error;
    }
  }
  return pins;
}

function sandbox(root) {
  return '(version 1) (allow default) (deny network*) ' +
    `(deny file-write* (require-not (subpath ${JSON.stringify(root)}))) ` +
    `(deny file-read* (require-all (subpath ${JSON.stringify(homedir())}) (require-not (subpath ${JSON.stringify(root)}))))`;
}

function offline(binary, args, directory, encoding = 'utf8') {
  return run('/usr/bin/sandbox-exec', ['-p', sandbox(directory), binary, ...args], {
    cwd: directory, timeout: 45_000, maxBuffer: 512 * 1024, encoding,
    env: { ...env, HOME: directory, TMPDIR: directory },
  });
}

async function verifyMotion({ output, directory, width, height, rgb, task }) {
  const { stdout } = await offline(tools.ffmpeg, ['-v', 'error', '-nostdin', '-i', output,
    '-vf', 'select=eq(n\\,2)+eq(n\\,45)', '-fps_mode', 'passthrough', '-f', 'rawvideo',
    '-pix_fmt', 'rgb24', 'pipe:1'], directory, 'buffer');
  const frameBytes = width * height * 3;
  if (stdout.length !== frameBytes * 2) throw Error('OPENMONTAGE_DOCK_MOTION_FRAMES_MISSING');
  const bg = task.background === 'white' ? 255 : 0;
  const centers = [];
  for (let frame = 0; frame < 2; frame++) {
    let totalX = 0, area = 0;
    const offset = frame * frameBytes;
    if ([0, 1, 2].some(channel => Math.abs(stdout[offset + channel] - bg) > 20)) {
      throw Error('OPENMONTAGE_DOCK_BACKGROUND_MISMATCH');
    }
    for (let i = 0; i < width * height; i++) {
      const color = offset + i * 3;
      if (rgb.every((sample, channel) => Math.abs(stdout[color + channel] - sample) < 45)) {
        totalX += i % width;
        area++;
      }
    }
    const expectedArea = task.shape === 'circle' ? Math.PI * 18 ** 2 : 37 ** 2;
    if (Math.abs(area - expectedArea) > expectedArea * 0.2) throw Error('OPENMONTAGE_DOCK_SHAPE_MISMATCH');
    centers.push(Math.round(totalX / area));
  }
  const delta = centers[1] - centers[0];
  const expectedSign = task.direction === 'left to right' ? 1 : -1;
  if (delta * expectedSign < width / 2) throw Error('OPENMONTAGE_DOCK_DIRECTION_MISMATCH');
  return { decodedFrames: [2, 45], horizontalCenters: centers };
}

async function drive({ binding, prompt, workDir }) {
  const task = filmTask(prompt);
  await assertRevision(binding.repository);
  const actualToolPins = await toolPins();
  if (Object.keys(tools).some(name => actualToolPins[name] !== binding.runtimePins[name])) {
    throw Error('OPENMONTAGE_DOCK_RUNTIME_CHANGED');
  }
  await mkdir(workDir, { recursive: true, mode: 0o700 });
  const directory = await realpath(await mkdtemp(join(workDir, 'openmontage-')));
  const source = join(directory, 'source');
  for (const path of sourcePaths) {
    const bytes = await exactSource(binding.repository, path, binding.sourcePins[path]);
    const target = join(source, path);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, bytes, { flag: 'wx', mode: 0o400 });
  }

  const width = 320, height = 180, fps = 24, frameCount = 48;
  const rgb = { blue: [0, 72, 245], red: [232, 18, 35], green: [10, 138, 67] }[task.color];
  const bitmap = Buffer.alloc(width * height * 3 * frameCount, task.background === 'white' ? 255 : 0);
  for (let frame = 0; frame < frameCount; frame++) {
    const progress = frame / (frameCount - 1);
    const x = 42 + Math.round((width - 84) * (task.direction === 'left to right' ? progress : 1 - progress));
    for (let dy = -18; dy <= 18; dy++) {
      for (let dx = -18; dx <= 18; dx++) {
        if (task.shape === 'circle' && dx * dx + dy * dy > 18 * 18) continue;
        const offset = (frame * width * height + (height / 2 + dy) * width + x + dx) * 3;
        bitmap.set(rgb, offset);
      }
    }
  }
  const bitmapPath = join(directory, 'animation.rgb');
  const input = join(directory, 'composition.mp4');
  const output = join(directory, 'video.mp4');
  await writeFile(bitmapPath, bitmap, { flag: 'wx', mode: 0o600 });
  await offline(tools.ffmpeg, ['-v', 'error', '-nostdin', '-f', 'rawvideo', '-pixel_format', 'rgb24',
    '-video_size', `${width}x${height}`, '-framerate', String(fps), '-i', bitmapPath, '-an',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', input], directory);
  const args = { operation: 'cut', input_path: input, output_path: output,
    start_seconds: 0, end_seconds: frameCount / fps, codec: 'libx264' };
  const result = JSON.parse((await offline(tools.python, ['-I', '-B', '-S', '-c', runner, source, JSON.stringify(args)], directory)).stdout);
  if (result.tool !== 'video_trimmer' || result.artifacts?.[0] !== output) throw Error('OPENMONTAGE_DOCK_TOOL_OUTPUT_MISMATCH');
  const { streams, format } = JSON.parse((await offline(tools.ffprobe, ['-v', 'error', '-show_streams', '-show_format',
    '-of', 'json', output], directory)).stdout);
  if (streams.length !== 1 || streams[0].codec_type !== 'video' || streams[0].width !== width ||
      streams[0].height !== height || Number(format.duration) !== frameCount / fps) {
    throw Error('OPENMONTAGE_DOCK_OUTPUT_NOT_VERIFIED');
  }
  const motion = await verifyMotion({ output, directory, width, height, rgb, task });
  const bytes = await readFile(output);
  const receipt = { schema: 'kingmaker.repository-dock-invocation/1', repository: binding.repository, revision,
    egressSha256: binding.egressSha256, tool: result.tool, toolVersion: result.version,
    sourcePins: binding.sourcePins, runtimePins: binding.runtimePins, task, motion, output,
    bytes: bytes.length, sha256: hash(bytes), video: { width, height, codec: streams[0].codec_name,
      audioStreams: 0, durationSeconds: Number(format.duration) } };
  const receiptPath = join(directory, 'invocation.json');
  await writeFile(receiptPath, JSON.stringify(receipt, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  return { ...receipt, receiptPath };
}

export async function runRepositoryTool({ binding, prompt, workDir, state = resolvePaths().state }) {
  if (!bindingIdPattern.test(binding?.id) || binding.revision !== revision) throw Error('OPENMONTAGE_DOCK_BINDING_INVALID');
  const local = JSON.parse(await readFile(join(dockDir(state), binding.id + '.json'), 'utf8'));
  if (local.id !== binding.id || local.revision !== binding.revision || !sha256Pattern.test(local.egressSha256)) {
    throw Error('OPENMONTAGE_DOCK_BINDING_MISMATCH');
  }
  return drive({ binding: local, prompt, workDir });
}

export async function runRepositoryDistiller({ state, runtimeHome, repository, scan, receiptPath, prompt }) {
  const source = await realpath(repository);
  if (!isAbsolute(repository) || !scan?.output || scan.integrity?.state !== 'official' ||
      scan.schema !== 'kingmaker.openmontage-egress/1' || scan.repository !== source || scan.baseRevision !== revision ||
      scan.verdict !== 'pass' || scan.counts?.held !== 0 || scan.counts?.refused !== 0 ||
      !Array.isArray(scan.files) || scan.files.length !== 747 || !isAbsolute(receiptPath)) {
    throw Error('OPENMONTAGE_DOCK_OFFICIAL_EGRESS_RECEIPT_REQUIRED');
  }
  const egressBytes = await readFile(scan.output);
  const egress = JSON.parse(egressBytes);
  const { output: _output, ...admitted } = scan;
  if (JSON.stringify(egress) !== JSON.stringify(admitted)) throw Error('OPENMONTAGE_DOCK_EGRESS_RECEIPT_CHANGED');
  const rows = new Map(egress.files.map(row => [row.path, row]));
  if (rows.size !== 747 || [...rows.values()].some(row => !['pass', 'exempt'].includes(row.verdict))) {
    throw Error('OPENMONTAGE_DOCK_EGRESS_INVENTORY_INVALID');
  }
  const sourcePins = Object.fromEntries(sourcePaths.map(path => [path, rows.get(path)?.sha256]));
  for (const path of sourcePaths) await exactSource(source, path, sourcePins[path]);
  const runtimePins = await toolPins();
  const id = 'openmontage-video-' + hash(JSON.stringify({ source, revision, sourcePins, runtimePins })).slice(0, 24);
  const local = { id, revision, repository: source, sourcePins, runtimePins, egressSha256: hash(egressBytes) };
  const artifactRoot = join(runtimeHome, 'data', 'artifacts');
  const invocation = await drive({ binding: local, prompt, workDir: artifactRoot });
  const title = 'Create an OpenMontage silent moving-shape video';
  const domain = 'video';
  const spec = { id, version: '1.0', title, domain, inputs: { prompt },
    steps: [
      { id: 'drive', type: 'repository-tool', binding: { id, revision }, into: 'answer' },
      { id: 'verify', type: 'verify', objective: true, assertions: [
        { var: 'answer', field: 'tool', equals: 'video_trimmer' },
        { var: 'answer', field: 'video.audioStreams', equals: 0 },
        { var: 'answer', field: 'motion.horizontalCenters', exists: true },
        { var: 'answer', field: 'sha256', exists: true },
      ] },
    ] };
  const provenance = { repository: source, revision, egressReceipt: scan.output, egressSha256: local.egressSha256,
    intakeReceipt: receiptPath, invocationReceipt: invocation.receiptPath, artifactSha256: invocation.sha256 };
  const text = ['# ' + title, '', JSON.stringify(provenance), '', '```kingmaker-method', JSON.stringify(spec, null, 2), '```', ''].join('\n');
  const file = id + '.method.md';
  const proofMethodPath = join(dirname(invocation.receiptPath), file);
  await writeFile(proofMethodPath, text, { flag: 'wx', mode: 0o600 });
  await mkdir(dockDir(state), { recursive: true, mode: 0o700 });
  const bindingPath = join(dockDir(state), id + '.json');
  const temp = bindingPath + '.' + randomUUID();
  await writeFile(temp, JSON.stringify(local, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  await rename(temp, bindingPath);
  const store = join(state, 'abilities', 'methods');
  await storeAdd(store, { id, file, text, title, domain,
    quality: { tier: 'draft', score: 50, basis: 'Pinned offline OpenMontage tool execution and verified media' } });
  const output = join(dirname(invocation.receiptPath), 'repository-distillation.json');
  const result = { id, status: 'acquired', checkerStatus: 'passed', revision,
    methodPath: join(store, file), proofMethodPath, methodSha256: hash(text),
    output, artifactPath: invocation.output, invocation };
  await writeFile(output, JSON.stringify(result, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  return result;
}
