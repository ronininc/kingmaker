import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, mkdtemp, readFile, realpath, rename, stat, writeFile } from 'node:fs/promises';
import { basename, isAbsolute, join } from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { minimalEnv } from './child-env.mjs';
import { resolvePaths } from './paths.mjs';
import { runFilmTool } from './film-production.mjs';
import { buildTwinWebsite } from './twin-website.mjs';
import { storeAdd } from './method-writing.mjs';

const execute = promisify(execFile);
const bindingsAt = state => join(state, 'abilities', 'twin-bindings');

const recipes = Object.freeze({
  'build-animated-website': {
    upstream: 'juliangarnier/anime', title: 'Build an animated website hero', domain: 'website',
    artifact: 'dist/bundles/anime.esm.min.js', program: 'dist/bundles/anime.esm.min.js', output: 'index.html',
  },
  'read-image-text': {
    upstream: 'tesseract-ocr/tesseract', title: 'Read image text with OCR', domain: 'ocr',
    artifact: 'build/bin/tesseract', program: 'build/bin/tesseract', output: 'image-text.txt',
  },
  'remove-image-background': {
    upstream: 'danielgatis/rembg', title: 'Remove image background', domain: 'image',
    artifact: '.kingmaker/models/u2net.onnx', program: '.venv/bin/python', output: 'transparent.png',
  },
  'typeset-pdf': {
    upstream: 'typst/typst', title: 'Typeset a one-page document to PDF', domain: 'pdf',
    artifact: '.kingmaker/artifact/typst.tar.xz', member: 'typst-aarch64-apple-darwin/typst',
    program: '.kingmaker/artifact/typst-aarch64-apple-darwin/typst', output: 'document.pdf',
  },
  'check-site-links': {
    upstream: 'lycheeverse/lychee', title: 'Check website links', domain: 'links',
    artifact: '.kingmaker/artifact/lychee.tar.gz', member: 'lychee-aarch64-apple-darwin/lychee',
    program: '.kingmaker/artifact/lychee-aarch64-apple-darwin/lychee', output: 'link-report.json',
  },
});

async function digest(path) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

async function pinnedFile(path, expected) {
  const info = await stat(path);
  if (!info.isFile() || info.size !== expected?.bytes || await digest(path) !== expected.sha256) {
    throw Error('TWIN_RECEIPT_FILE_MISMATCH');
  }
}

const git = (root, args) => runFilmTool('/usr/bin/git', ['-C', root, ...args], { cwd: root });

async function twinRecord(root, revision, recipe) {
  if (!/^[0-9a-f]{40}$/.test(revision ?? '')) throw Error('TWIN_REVISION_REQUIRED');
  if ((await git(root, ['rev-parse', 'HEAD'])).stdout.trim() !== revision) throw Error('TWIN_HEAD_MISMATCH');
  const record = async path => JSON.parse((await git(root, ['show', revision + ':' + path])).stdout);
  const provenance = await record('.kingmaker/twin-provenance.json');
  if (provenance.upstreamUrl !== 'https://github.com/' + recipe.upstream) throw Error('TWIN_ADAPTER_MISMATCH');
  const trial = await record('.kingmaker/trial-artifact.json');
  if (trial.artifact?.path !== recipe.artifact || !trial.egress) throw Error('TWIN_ARTIFACT_OR_EGRESS_MISSING');
  return { provenance, trial };
}

export async function absorbTwin({ id, twin, revision, receipt, state }) {
  const recipe = Object.hasOwn(recipes, id) && recipes[id];
  if (!recipe) throw Error('TWIN_EXECUTION_ADAPTER_UNRESOLVED');
  const root = await realpath(twin);
  const { provenance, trial } = await twinRecord(root, revision, recipe);
  if (basename(receipt) !== trial.drive.name) throw Error('TWIN_DRIVE_RECEIPT_NAME_MISMATCH');
  await pinnedFile(receipt, trial.drive);
  await pinnedFile(join(root, recipe.artifact), trial.artifact);
  const remote = (await git(root, ['remote', 'get-url', 'origin'])).stdout.trim();
  if (!/^https:\/\/github\.com\/ronininc\/kingmaker-twin-[a-z0-9-]+\.git$/.test(remote)) {
    throw Error('TWIN_CONNECTED_REMOTE_REQUIRED');
  }
  const readback = await git(root, ['ls-remote', '--exit-code', remote, 'refs/heads/main']);
  if (readback.stdout.trim().split(/\s+/)[0] !== revision) throw Error('TWIN_REMOTE_HEAD_MISMATCH');
  const program = join(root, recipe.program);
  const programSha256 = await digest(program);
  if (id === 'build-animated-website') {
    const observed = JSON.parse(await readFile(receipt, 'utf8'));
    if (observed.animationSha256 !== programSha256 || observed.errors?.length !== 0 ||
        observed.externalRequests?.length !== 0 || observed.snapshots?.length !== 2 ||
        observed.snapshots[0].canvasSha256 === observed.snapshots[1].canvasSha256) {
      throw Error('TWIN_ANIMATION_DRIVE_NOT_VERIFIED');
    }
  }
  if (recipe.member) {
    // Compare the executable to the publisher archive without trusting extracted working files.
    const extractor = spawn('/usr/bin/tar', ['-xOf', join(root, recipe.artifact), recipe.member]);
    const ended = new Promise((resolve, reject) => {
      extractor.once('error', reject);
      extractor.once('close', resolve);
    });
    extractor.stderr.resume();
    const hash = createHash('sha256');
    for await (const bytes of extractor.stdout) hash.update(bytes);
    if (await ended !== 0 || hash.digest('hex') !== programSha256) throw Error('TWIN_RELEASE_EXECUTABLE_MISMATCH');
  }
  const method = { id, version: '1.0', title: recipe.title, domain: recipe.domain, inputs: { prompt: '' },
    steps: [{ id: 'drive', type: 'twin-tool', binding: { id, revision }, into: 'answer' }] };
  const file = id + '.method.md';
  const store = join(state, 'abilities', 'methods');
  const text = '# ' + recipe.title + '\n\n' + JSON.stringify({ provenance, revision, remote, drive: trial.drive, egress: trial.egress }) +
    '\n\n```kingmaker-method\n' + JSON.stringify(method, null, 2) + '\n```\n';
  const registry = { id, title: recipe.title, domain: recipe.domain, file, text,
    quality: { tier: 'draft', score: 50, basis: 'Remote twin and local drive receipt verified' } };
  const bindingDir = bindingsAt(state);
  await mkdir(bindingDir, { recursive: true, mode: 0o700 });
  const bindingPath = join(bindingDir, id + '.json');
  const temporary = bindingPath + '.' + randomUUID();
  await writeFile(temporary, JSON.stringify({ root, revision, programSha256 }), { flag: 'wx', mode: 0o600 });
  await rename(temporary, bindingPath);
  await storeAdd(store, registry);
  return { id, revision, remote, method: join(store, file), registry: join(store, 'index.json'), binding: bindingPath,
    route: 'kingmaker ask', driveSha256: trial.drive.sha256, egress: trial.egress };
}

function linkArgs(output, url) {
  return ['--no-progress', '--exclude-all-private', '--scheme', 'http', '--scheme', 'https', '--max-concurrency', '3',
    '--max-retries', '0', '--max-redirects', '0', '--timeout', '12', '--accept', '200..=399',
    '--format', 'json', '--output', output, url];
}

async function drive(binary, args, directory, { linkCheck = false } = {}) {
  try {
    await execute(binary, args, { cwd: directory, timeout: 95_000, maxBuffer: 2 * 1024 * 1024,
      env: minimalEnv({ set: { TMPDIR: directory, NUMBA_CACHE_DIR: directory } }) });
  } catch (error) {
    if (!linkCheck || error.code !== 2) {
      throw Error(`TWIN_ADAPTER_FAILED (${error.code ?? error.signal ?? 'unknown'}): ${String(error.stderr ?? '').trim().slice(-2000)}`);
    }
  }
}

async function imageInput(prompt) {
  const path = /"([^"\r\n]+)"\s*$/.exec(prompt)?.[1];
  if (!path || !isAbsolute(path) || !/\.(png|jpe?g|webp|tiff?)$/i.test(path)) throw Error('QUOTE_AN_ABSOLUTE_IMAGE_PATH');
  const file = await realpath(path);
  const info = await stat(file);
  if (!info.isFile() || info.size > 32 * 1024 * 1024) throw Error('IMAGE_FILE_OUTSIDE_SIZE_LIMIT');
  return file;
}

export async function runTwinTool({ binding, prompt, workDir }) {
  const recipe = Object.hasOwn(recipes, binding?.id) && recipes[binding.id];
  if (!recipe || typeof prompt !== 'string' || prompt.length > 4000) throw Error('TWIN_METHOD_INPUT_INVALID');
  const local = JSON.parse(await readFile(join(bindingsAt(resolvePaths().state), binding.id + '.json'), 'utf8'));
  if (local.revision !== binding.revision) throw Error('TWIN_LOCAL_BINDING_MISMATCH');
  const { trial } = await twinRecord(local.root, local.revision, recipe);
  const program = join(local.root, recipe.program);
  if (await digest(program) !== local.programSha256) throw Error('TWIN_EXECUTABLE_CHANGED');
  await pinnedFile(join(local.root, recipe.artifact), trial.artifact);
  const directory = await mkdtemp(join(workDir, 'twin-'));
  const output = join(directory, recipe.output);
  if (binding.id === 'build-animated-website') {
    await buildTwinWebsite({ animation: program, directory, theme: /\bronin\b/i.test(prompt) ? 'ronin' : 'study' });
    return { output, bytes: (await stat(output)).size, sha256: await digest(output),
      animationSha256: local.programSha256, revision: local.revision };
  }
  const sandbox = '(version 1) (allow default) (deny network*) (deny file-write* (require-not (subpath ' +
    JSON.stringify(directory) + ')))';
  let binary = '/usr/bin/sandbox-exec';
  let args = ['-p', sandbox, program];
  switch (binding.id) {
    case 'read-image-text':
      args.push(await imageInput(prompt), output.slice(0, -4), '--tessdata-dir', '/opt/homebrew/share/tessdata', '--psm', '11');
      break;
    case 'remove-image-background':
      args.push('-B', '-c', [
        'import os,sys', 'os.environ["U2NET_HOME"]=sys.argv[3]',
        'from PIL import Image,ImageChops', 'from rembg import new_session,remove',
        'source=Image.open(sys.argv[1]).convert("RGBA")',
        'image=remove(source,session=new_session("u2net",providers=["CPUExecutionProvider"]))',
        'a=image.getchannel("A")',
        'image.putalpha(ImageChops.lighter(a,ImageChops.multiply(a.point(lambda p:255 if p>=250 else 0),source.getchannel("A"))))',
        'image.save(sys.argv[2])',
      ].join('\n'), await imageInput(prompt), output, join(local.root, '.kingmaker/models'));
      break;
    case 'typeset-pdf': {
      const content = prompt.split(/\bContent:\s*/i)[1]?.trim();
      if (!content) throw Error('DOCUMENT_TEXT_REQUIRED_AFTER_CONTENT_LABEL');
      await writeFile(join(directory, 'content.txt'), content + '\n', { flag: 'wx' });
      await writeFile(join(directory, 'document.typ'), '#set page(paper: "a4", margin: 25mm)\n#text(read("content.txt"))\n', { flag: 'wx' });
      args.push('compile', 'document.typ', output);
      break;
    }
    case 'check-site-links': {
      const url = new URL(prompt.match(/https?:\/\/[^\s]+/i)?.[0] ?? '');
      if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.port ||
          !url.hostname.includes('.') || /^(?:[\d.]+|.*\.local)$/i.test(url.hostname)) throw Error('PUBLIC_HTTP_SITE_REQUIRED');
      binary = program;
      args = linkArgs(output, url.href);
      break;
    }
  }
  const linkCheck = binding.id === 'check-site-links';
  await drive(binary, args, directory, { linkCheck });
  const result = await stat(output);
  if (!result.isFile() || !result.size) throw Error('TWIN_OUTPUT_MISSING');
  const receipt = { output, bytes: result.size, sha256: await digest(output), revision: binding.revision };
  if (linkCheck) {
    const report = JSON.parse(await readFile(output, 'utf8'));
    const failed = [...Object.values(report.error_map ?? {}), ...Object.values(report.timeout_map ?? {})].flat();
    const rechecks = [];
    for (const url of new Set(failed.map(row => row.url))) {
      const stem = join(directory, `recheck-${rechecks.length + 1}`);
      const target = new URL(url);
      if (!['http:', 'https:'].includes(target.protocol)) throw Error('TWIN_RECHECK_URL_INVALID');
      await writeFile(stem + '.md', `<${target.href}>\n`, { flag: 'wx' });
      const path = stem + '.json';
      await drive(binary, linkArgs(path, stem + '.md'), directory, { linkCheck });
      rechecks.push({ url, report: path });
    }
    receipt.rechecks = rechecks;
  }
  return receipt;
}

export async function cmdAbsorbTwin(args, state) {
  const [id, twin, revision, receipt] = args;
  if (args.length !== 4) throw Error('usage: kingmaker absorb-twin <method-id> <twin-path> <revision> <drive-receipt>');
  console.log(JSON.stringify(await absorbTwin({ id, twin, revision, receipt, state })));
  return 0;
}

/** Prepare portable evidence for the mesh. Local binding paths stay on this Mac. */
export async function twinEgressReport(id, state) {
  const recipe = Object.hasOwn(recipes, id) && recipes[id];
  if (!recipe) throw Error('TWIN_EXECUTION_ADAPTER_UNRESOLVED');
  const local = JSON.parse(await readFile(join(bindingsAt(state), id + '.json'), 'utf8'));
  const { provenance, trial } = await twinRecord(local.root, local.revision, recipe);
  const remote = (await git(local.root, ['remote', 'get-url', 'origin'])).stdout.trim();
  if (!/^https:\/\/github\.com\/ronininc\/kingmaker-twin-[a-z0-9-]+\.git$/.test(remote)) {
    throw Error('TWIN_CONNECTED_REMOTE_REQUIRED');
  }
  return { schema: 'kingmaker.twin-egress-report/1', method: id, revision: local.revision,
    remote, upstream: provenance.upstreamUrl, upstreamRevision: provenance.upstreamHead,
    driveSha256: trial.drive.sha256, reaSha256: trial.rea.sha256, scope: trial.egress };
}
