import { directCaptureSource, directCaptureId } from './resolver-direct-source.mjs';
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { constants, createReadStream } from 'node:fs';
import { mkdir, open, readFile, realpath, stat, writeFile } from 'node:fs/promises';
import { basename, extname, isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';

import { registerVideoDecodeTool, videoDecodeTool } from './video-frame-decode.mjs';

import { linkedMediaURL, withPinnedLinkedMedia } from './linked-media-fetch.mjs';

import { namedSourceTool, resolveNamedSource, scopedVideo } from './named-source-resolver.mjs';
import { openResolverWindow } from './resolver-window-driver.mjs';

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

async function requestResolverWindow(url, record, resources, resolverLauncher, directory) {
  const source = url.href;
  const videoId = source === directCaptureSource ? directCaptureId : scopedVideo(source);
  await verifyNamedResolver(resources, source, record);
  await record({ event: 'resolver-window-request', source, videoId });
  return openResolverWindow({ source, videoId, record, launcher: resolverLauncher, directory });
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

async function learnIntake({ receipt, decoded, inputSha256, directory, state, record, model }) {
  try {
    const replication = state
      ? (await import('./blender-replication.mjs')).createBlenderReplication({ workDir: directory })
      : {};
    const { learnDecodedDemonstration, observeLocalDemonstration } = await import('./demonstration-learning.mjs');
    const result = await learnDecodedDemonstration({
      id: receipt.id, inputSha256, decoded, directory,
      observe: model ? options => observeLocalDemonstration({ ...options, model }) : undefined,
      userStore: state ? join(state, 'abilities', 'methods') : null, record, ...replication,
    });
    Object.assign(receipt, result);
  } catch (error) {
    receipt.blocker = error.message;
    await record({ event: 'demonstration-learning-unavailable', reason: error.message, inputSha256 });
  }
}

async function intakeLinkedVideo({ reference, runtimeHome, state, resources, resolverLauncher }) {
  const events = [];
  const record = event => events.push(event);
  const receipt = { id: randomUUID(), at: new Date().toISOString(),
    state: 'unverified-candidate', sourceKind: reference.sourceKind ?? 'to-confirm',
    watched: false, distillation: 'not-run', replication: 'not-run', events };
  const directory = join(runtimeHome, 'data', 'artifacts', receipt.id);
  try {
    const youtube = /^(?:https:\/\/)(?:www\.)?youtube\.com(?:[/:?#]|$)/i.test(reference.linked);
    if (youtube) {
      scopedVideo(reference.linked);
      receipt.watch = await requestResolverWindow(new URL(reference.linked), record, resources, resolverLauncher, directory);
      receipt.watched = true;
    } else {
      const decoded = await withPinnedLinkedMedia({ source: reference.linked, record,
        request: reference.linked === directCaptureSource ? url => requestResolverWindow(url, record, resources, resolverLauncher) : undefined,
        consume: async args => ({ decoded: await runNamedDecoder(resources, args, record), inputSha256: args.inputSha256 }) });
      receipt.decodedFrames = decoded.decoded.result.frames.length;
      receipt.inputSha256 = decoded.inputSha256;
      await learnIntake({ receipt, decoded: decoded.decoded.result, inputSha256: decoded.inputSha256, directory, state, record });
    }
  } catch (error) {
    receipt.state = 'failed-intake';
    receipt.blocker = events.find(event => event.event === 'media-intake-failed')?.reason ?? error.message;
  }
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

async function intakeCompactWatch({ id, runtimeHome, state, replay = false }) {
  if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id)) throw Error('COMPACT_WATCH_ID_INVALID');
  const path = join(state, 'compact-watch', id + '.json');
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  let bytes;
  try {
    const info = await file.stat();
    const limit = 1_500_000;
    if (!info.isFile() || info.size > limit) throw Error('COMPACT_WATCH_INPUT_TOO_LARGE');
    bytes = Buffer.alloc(info.size + 1);
    let received = 0;
    while (received < bytes.length) {
      const { bytesRead } = await file.read(bytes, received, bytes.length - received, received);
      if (!bytesRead) break;
      received += bytesRead;
    }
    if (received !== info.size) throw Error('COMPACT_WATCH_INPUT_CHANGED');
    bytes = bytes.subarray(0, received);
  } finally { await file.close(); }
  const input = JSON.parse(bytes);
  if (input?.watched !== true || !['pane-url-drop', 'engine-url-intake'].includes(input.trigger) ||
      !/^https:\/\/www\.youtube\.com\/watch\?v=[A-Za-z0-9_-]{11}$/.test(input.source) ||
      typeof input.result !== 'string' || !input.result.trim() || input.result.length > 300 ||
      !Number.isFinite(input.durationSeconds) || input.durationSeconds <= 0 || input.durationSeconds > 900 ||
      !Array.isArray(input.transcript) || !input.transcript.length || input.transcript.length > 100 ||
      input.transcript.some(row => !row || typeof row.timestamp !== 'string' || !/^\d+(?::[0-5]\d){1,2}$/.test(row.timestamp) ||
        typeof row.text !== 'string' || !row.text.trim() || row.text.length > 1000) ||
      !Array.isArray(input.frames) || !input.frames.length || input.frames.length > 5) {
    throw Error('COMPACT_WATCH_EVIDENCE_INVALID');
  }
  const frames = input.frames.map((frame, index) => {
    const timestampMs = frame?.timestampMs;
    if (!Number.isSafeInteger(timestampMs) || timestampMs < 0 || timestampMs > input.durationSeconds * 1000 ||
        (index > 0 && timestampMs <= input.frames[index - 1].timestampMs) ||
        typeof frame.rgb !== 'string' || frame.rgb.length !== 230400) throw Error('COMPACT_WATCH_FRAME_INVALID');
    const pixels = Buffer.from(frame.rgb, 'base64');
    if (pixels.length !== 320 * 180 * 3 || createHash('sha256').update(pixels).digest('hex') !== frame.sha256) {
      throw Error('COMPACT_WATCH_FRAME_PIN_MISMATCH');
    }
    return { index, timestampMs, sha256: frame.sha256, pixels };
  });
  const runId = replay ? randomUUID() : id;
  const directory = join(runtimeHome, 'data', 'artifacts', runId);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const events = [];
  const receipt = { id: runId, watchId: id, replay, source: input.source, title: input.result, watched: true, trigger: input.trigger,
    transcriptRows: input.transcript.length, frameTimesMs: frames.map(frame => frame.timestampMs),
    targetCaptions: input.learningTargetCaptions ?? [], state: 'unverified-candidate', replication: 'not-run', events };
  const output = join(directory, 'Demonstration receipt.json');
  await writeFile(output, JSON.stringify(receipt, null, 2), { flag: 'wx', mode: 0o600 });
  await learnIntake({ receipt, decoded: { width: 320, height: 180, frames,
    durationMs: Math.round(input.durationSeconds * 1000), transcript: input.transcript, title: input.result },
    inputSha256: createHash('sha256').update(bytes).digest('hex'),
    directory, state, record: event => events.push(event),
    model: process.env.KINGMAKER_LEARNER_VISION_MODEL || 'huihui_ai/qwen3.5-abliterated:2b' });
  if (receipt.blocker && !receipt.methodPath) receipt.state = 'failed-intake';
  await writeFile(output, JSON.stringify(receipt, null, 2), { mode: 0o600 });
  return { ...receipt, output };
}

export async function intakeDemonstration({ reference, runtimeHome, state, resources, resolverLauncher }) {
  if (reference.compactWatchId) return intakeCompactWatch({ id: reference.compactWatchId, runtimeHome, state, replay: reference.replay === true });
  if (reference.linked) return intakeLinkedVideo({ reference, runtimeHome, state, resources, resolverLauncher });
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
      const record = event => events.push(event);
      const decoded = await runNamedDecoder(resources, { input: path, inputSha256: sourceSha256 }, record);
      await learnIntake({ receipt, decoded: decoded.result, inputSha256: sourceSha256, directory, state, record });
    } catch (error) {
      receipt.decodeBlocker = error.code === 'ENOENT' ? 'packaged-video-decoder-missing' : 'leashed-decode-failed';
    }
    receipt.decodeEvents = events;
    receipt.decodedFrames = events.find(event => event.event === 'decoded-frames')?.frames.length ?? 0;
  }
  const safeSource = basename(path).replace(/[\r\n`<>]/g, ' ');
  await writeFile(output, [
    '# Demonstration intake', '', `**Status: ${receipt.state}.**`, '',
    `Source: ${safeSource}`, `SHA-256: ${sourceSha256}`, '', '## Procedure', '',
    receipt.methodPath ? `Method file: ${basename(receipt.methodPath)}` :
      `- 0.000–${duration.toFixed(3)} s — to confirm. Actions, targets, parameters, narration alignment and demonstrated end state are unresolved.`,
    '', `Replication: ${receipt.replication}. Watch evidence: ${receipt.watched ? 'local decoded frames' : 'unavailable'}.`,
    '',
  ].join('\n'), { flag: 'wx', mode: 0o600 });
  await writeFile(join(directory, 'Demonstration receipt.json'), JSON.stringify(receipt, null, 2),
    { flag: 'wx', mode: 0o600 });
  return { ...receipt, output };
}
