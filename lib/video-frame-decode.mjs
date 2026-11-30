import { createHash } from 'node:crypto';
import { runRuntimeLeash } from './runtime-leash.mjs';

const header = Buffer.from('P6\n320 180\n255\n');
const frameBytes = 320 * 180 * 3;
const stride = header.length + frameBytes;

function readFrames(bytes) {
  if (bytes.length < stride || bytes.length > 5 * stride || bytes.length % stride) return null;
  const frames = [];
  for (let offset = 0; offset < bytes.length; offset += stride) {
    if (!bytes.subarray(offset, offset + header.length).equals(header)) return null;
    const pixels = bytes.subarray(offset + header.length, offset + stride);
    const sha256 = createHash('sha256').update(pixels).digest('hex');
    frames.push({ index: frames.length, pixels, sha256 });
  }
  return { width: 320, height: 180, frames };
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
  const { width, height, frames } = run.result;
  await record({
    id: run.id, lane: 'video-analysis', event: 'decoded-frames', width, height,
    frames: frames.map(({ index, sha256 }) => ({ index, sha256 })),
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
