import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, readFile, realpath, stat, writeFile } from 'node:fs/promises';
import { basename, extname, isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';

import { registerVideoDecodeTool, videoDecodeTool } from './video-frame-decode.mjs';

import { linkedMediaURL, requestMedia, withPinnedLinkedMedia } from './linked-media-fetch.mjs';

import { namedSourceTool, resolveNamedSource, scopedVideo } from './named-source-resolver.mjs';

const run = promisify(execFile);
const extensions = new Set(['.mp4', '.mov', '.m4v', '.webm', '.mkv']);
const learningIntent = /\b(?:watch\b.{0,130}\blearn|learn (?:this|it|how to|from)|pick (?:this|the) skill up|replicate (?:this|the) (?:video|tutorial|demonstration))\b/i;

export function youtubeDemonstrationLink(text) {
  const source = /https:\/\/[^\s<>"]+/i.exec(String(text))?.[0];
  const url = source ? URL.parse(source.replace(/[.)!,]+$/, '')) : null;
  if (!url || url.protocol !== 'https:' || url.port || url.username || url.password) return null;
  let id = null;
  if (url.hostname === 'youtu.be') id = url.pathname.slice(1);
  else if (['youtube.com', 'www.youtube.com', 'm.youtube.com'].includes(url.hostname)) {
    id = url.pathname === '/watch' ? url.searchParams.get('v') : /^\/shorts\/([^/]+)$/.exec(url.pathname)?.[1];
  }
  if (url.hostname === 'www.youtube.com' && (url.searchParams.has('list') || url.pathname === '/playlist')) return url.href;
  if (!id || !/^[a-zA-Z0-9_-]{11}$/.test(id)) return null;
  return `https://www.youtube.com/watch?v=${id}`;
}

export function videoSourceKind(text) {
  if (/\b(?:tutorial|walkthrough|instruction|how to)\b/i.test(text)) return 'instruction';
  if (/\b(?:production|showcase|short film|finished work)\b/i.test(text)) return 'production';
  return 'to-confirm';
}

async function runNamedDecoder(resources, args, record) {
  if (!resources || process.platform !== 'darwin') throw Error('MEDIA_DECODER_UNAVAILABLE');
  const worker = join(resources, 'bin', 'video-decode');
  const workerSha256 = (await readFile(worker + '.sha256', 'utf8')).trim();
  const call = registerVideoDecodeTool({ worker, workerSha256, record });
  return call(videoDecodeTool.name, args);
}

async function requestNamedWatchPage(url, record, resources) {
  const source = url.href;
  scopedVideo(source);
  await verifyNamedResolver(resources, source, record);
  const page = await requestMedia(url, 'text/html');
  try {
    if (page.statusCode >= 300 && page.statusCode < 400) throw Error('MEDIA_REDIRECT_REFUSED');
    if (page.statusCode !== 200) throw Error('MEDIA_WATCH_HTTP_' + page.statusCode);
    const chunks = [];
    let bytes = 0;
    for await (const chunk of page) {
      bytes += chunk.length;
      if (bytes > 4 * 1024 * 1024) throw Error('MEDIA_WATCH_BYTE_LIMIT');
      chunks.push(chunk);
    }
    const stream = resolveNamedSource(namedSourceTool, { source, kind: 'video', content: Buffer.concat(chunks).toString('utf8') });
    await record({ event: 'video-resolved', source, host: stream.hostname });
    return requestMedia(stream);
  } finally {
    page.destroy();
  }
}

async function verifyNamedResolver(resources, source, record) {
  if (!resources) throw Error('MEDIA_RESOLVER_NOT_ADMITTED');
  const moduleBytes = await readFile(new URL('./named-source-resolver.mjs', import.meta.url));
  const admission = JSON.parse(await readFile(join(resources, 'bin', 'named-source-resolver-admission.json'), 'utf8'));
  const hash = createHash('sha256').update(moduleBytes).digest('hex');
  if (admission.version !== '1.2.10' || admission.verdict !== 'pass' || admission.sha256 !== hash ||
      admission.instructionAudit !== 'pass') throw Error('MEDIA_RESOLVER_NOT_ADMITTED');
  await record({ event: 'tool-call', name: namedSourceTool, source, sha256: hash });
}

export async function intakeNamedText({ source, kind, resources, record }) {
  if (!linkedMediaURL(source) || !['article', 'theory'].includes(kind)) throw Error('MEDIA_SOURCE_OUTSIDE_SCOPE');
  await verifyNamedResolver(resources, source, record);
  return withPinnedLinkedMedia({ source, kind, record, consume: async ({ input, inputSha256 }) => {
    const bytes = await readFile(input);
    if (createHash('sha256').update(bytes).digest('hex') !== inputSha256) throw Error('SOURCE_INPUT_PIN_MISMATCH');
    return resolveNamedSource(namedSourceTool, { source, kind, content: bytes.toString('utf8') });
  } });
}

async function intakeLinkedVideo({ reference, runtimeHome, resources }) {
  const events = [];
  const record = event => events.push(event);
  const receipt = { id: randomUUID(), at: new Date().toISOString(),
    state: 'unverified-candidate', sourceKind: reference.sourceKind ?? 'to-confirm',
    watched: false, distillation: 'not-run', replication: 'not-run', events };
  try {
    const youtube = /^(?:https:\/\/)(?:www\.)?youtube\.com(?:[/:?#]|$)/i.test(reference.linked);
    if (youtube) scopedVideo(reference.linked);
    const decoded = await withPinnedLinkedMedia({ source: reference.linked, record,
      request: youtube ? url => requestNamedWatchPage(url, record, resources) : undefined,
      consume: args => runNamedDecoder(resources, args, record) });
    receipt.decodedFrames = decoded.result.frames.length;
    receipt.blocker = 'local-vision-analysis-not-run';
  } catch (error) {
    receipt.state = 'failed-intake';
    receipt.blocker = events.find(event => event.event === 'media-intake-failed')?.reason ?? error.message;
  }
  const directory = join(runtimeHome, 'data', 'artifacts', receipt.id);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const output = join(directory, 'Demonstration receipt.json');
  await writeFile(output, JSON.stringify(receipt, null, 2), { flag: 'wx', mode: 0o600 });
  return { ...receipt, output };
}

export function demonstrationRequest(text, attachments = []) {
  if (!learningIntent.test(text)) return null;
  const inline = [...text.matchAll(/(?:^|\s)(?:"(\/[^"\n]+\.(?:mp4|mov|m4v|webm|mkv))"|(\/\S+\.(?:mp4|mov|m4v|webm|mkv)))(?=$|[\s.!?])/gi)]
    .map(match => match[1] ?? match[2]);
  const references = [...new Set([...attachments, ...inline].filter(path => typeof path === 'string' && isAbsolute(path) &&
    extensions.has(extname(path).toLowerCase())))];
  if (references.length) return { references };
  const linked = /https:\/\/[^\s]+/i.exec(text)?.[0];
  return linked ? { linked } : null;
}

export async function intakeDemonstration({ reference, runtimeHome, resources }) {
  if (reference.linked) return intakeLinkedVideo({ reference, runtimeHome, resources });
  if (reference.references.length !== 1) throw Error('Choose one local instructional video for this acquisition.');
  const path = await realpath(reference.references[0]);
  const before = await stat(path);
  if (!before.isFile() || before.size > 512 * 1024 * 1024 ||
      !extensions.has(extname(path).toLowerCase())) throw Error('The video is outside the local intake file budget');
  const hash = createHash('sha256');
  for await (const bytes of createReadStream(path)) hash.update(bytes);
  const sourceSha256 = hash.digest('hex');
  const { stdout } = await run('/opt/homebrew/bin/ffprobe', [
    '-v', 'error', '-protocol_whitelist', 'file', '-format_whitelist', 'mov,matroska,webm',
    '-show_entries', 'format=duration:stream=codec_name,codec_type,width,height', '-of', 'json', path,
  ], { env: { LC_ALL: 'C', PATH: '/usr/bin:/bin' }, maxBuffer: 32_768, timeout: 15_000 });
  const metadata = JSON.parse(stdout);
  const video = metadata.streams?.find(stream => stream.codec_type === 'video');
  const duration = Number(metadata.format?.duration);
  const after = await stat(path);
  if (before.mtimeMs !== after.mtimeMs || before.size !== after.size || before.ino !== after.ino) {
    throw Error('The source changed during local video intake');
  }
  if (!video || !Number.isFinite(duration) || duration <= 0 || duration > 900) {
    throw Error('The source needs a video track and a duration within the 15-minute intake budget');
  }
  const id = randomUUID();
  const directory = join(runtimeHome, 'data', 'artifacts', id);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const output = join(directory, 'VIDEO.md');
  const receipt = {
    id, source: basename(path), sourceSha256, durationSeconds: duration,
    frame: { width: video.width, height: video.height },
    state: 'not-yet-learned', sentFrames: 0, procedure: [], replication: 'not-run',
    unresolved: ['Actions, targets, parameters and demonstrated end state require streamed local vision analysis.'],
  };
  if (resources && process.platform === 'darwin' && video.codec_name === 'av1' &&
      ['.mp4', '.mov', '.m4v'].includes(extname(path).toLowerCase())) {
    const events = [];
    try {
      await runNamedDecoder(resources, { input: path, inputSha256: sourceSha256 }, event => events.push(event));
    } catch (error) {
      receipt.decodeBlocker = error.code === 'ENOENT' ? 'packaged-video-decoder-missing' : 'leashed-decode-failed';
    }
    receipt.decodeEvents = events;
    receipt.decodedFrames = events.find(event => event.event === 'decoded-frames')?.frames.length ?? 0;
  }
  const safeSource = basename(path).replace(/[\r\n`<>]/g, ' ');
  await writeFile(output, [
    '# Demonstration intake', '', '**Status: Not yet learned.**', '',
    `Source: ${safeSource}`, `SHA-256: ${sourceSha256}`, '', '## Procedure', '',
    `- 0.000–${duration.toFixed(3)} s — to confirm. Actions, targets, parameters, narration alignment and demonstrated end state are unresolved.`,
    '', 'Local metadata intake completed. No frames were sent elsewhere. No replication ran.',
    '',
  ].join('\n'), { flag: 'wx', mode: 0o600 });
  await writeFile(join(directory, 'Demonstration receipt.json'), JSON.stringify(receipt, null, 2),
    { flag: 'wx', mode: 0o600 });
  return { ...receipt, output };
}
