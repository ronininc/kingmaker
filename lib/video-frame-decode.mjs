import { createHash } from 'node:crypto';
import { runRuntimeLeash } from './runtime-leash.mjs';

const header = Buffer.from('P6\n320 180\n255\n');
const frameBytes = 320 * 180 * 3;
const timestampPrefix = 'P6\n# km-time-ms=';
const maxHeaderBytes = 64;
const durationLimitMs = 900_000;

function readFrames(bytes) {
  if (bytes.length < header.length + frameBytes || bytes.length > 5 * (maxHeaderBytes + frameBytes)) return null;
  const frames = [];
  let durationMs;
  for (let offset = 0; offset < bytes.length;) {
    if (frames.length === 5) return null;
    let headerBytes = header.length;
    let timestampMs;
    if (bytes.subarray(offset, offset + timestampPrefix.length).toString('ascii') === timestampPrefix) {
      const prefix = bytes.subarray(offset, offset + maxHeaderBytes).toString('latin1');
      const match = /^P6\n# km-time-ms=(\d{1,6})\/(\d{1,6})\n320 180\n255\n/.exec(prefix);
      if (!match) return null;
      headerBytes = match[0].length;
      timestampMs = Number(match[1]);
      const declaredDuration = Number(match[2]);
      if (declaredDuration < 1 || declaredDuration > durationLimitMs || timestampMs > declaredDuration ||
          (frames.length && (durationMs !== declaredDuration || timestampMs <= frames.at(-1).timestampMs))) return null;
      durationMs = declaredDuration;
    } else if (durationMs !== undefined || !bytes.subarray(offset, offset + header.length).equals(header)) {
      return null;
    }
    const start = offset + headerBytes;
    const end = start + frameBytes;
    if (end > bytes.length) return null;
    const pixels = bytes.subarray(start, end);
    const sha256 = createHash('sha256').update(pixels).digest('hex');
    frames.push({ index: frames.length, pixels, sha256, ...(timestampMs === undefined ? {} : { timestampMs }) });
    offset = end;
  }
  return { width: 320, height: 180, frames, ...(durationMs === undefined ? {} : { durationMs }) };
}

// Only the local analysis caller receives pixel buffers. Journal callbacks
// receive frame metadata and hashes, never the video or decoded pixels.
export async function decodeVideoFrames({ worker, workerSha256, input, inputSha256, record }) {
  const run = await runRuntimeLeash({
    declaration: { lane: 'video-analysis', backend: 'software-video', workerSha256, inputSha256 },
    worker,
    input,
    record,
    validate: readFrames,
  });
  const { width, height, frames, durationMs } = run.result;
  await record({
    id: run.id, lane: 'video-analysis', event: 'decoded-frames', width, height,
    ...(durationMs === undefined ? {} : { durationMs }),
    frames: frames.map(({ index, sha256, timestampMs }) => ({ index, sha256, ...(timestampMs === undefined ? {} : { timestampMs }) })),
  });
  return run;
}

export const videoDecodeTool = Object.freeze({
  name: 'video_decode_frames',
  purpose: 'Extract local frames from a hash-pinned AV1 MP4 under the video-analysis leash.',
  inputSchema: Object.freeze({ type: 'object', required: ['input', 'inputSha256'],
    additionalProperties: false, properties: { input: { type: 'string' }, inputSha256: { type: 'string', pattern: '^[a-f0-9]{64}$' } } }),
});

export function registerVideoDecodeTool({ worker, workerSha256, record }) {
  return async (name, args) => {
    if (name !== videoDecodeTool.name || typeof args?.input !== 'string' ||
        !/^[a-f0-9]{64}$/.test(args.inputSha256 ?? '') || Object.keys(args).length !== 2) {
      throw Error('VIDEO_TOOL_CALL_REFUSED');
    }
    await record({ event: 'tool-call', name, lane: 'video-analysis', inputSha256: args.inputSha256 });
    return decodeVideoFrames({ worker, workerSha256, record, input: args.input, inputSha256: args.inputSha256 });
  };
}
