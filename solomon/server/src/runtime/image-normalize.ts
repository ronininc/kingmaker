// sharp is a native module (a libvips addon). It is loaded lazily and
// fail-soft: if the packaged runtime is missing its platform binary, a failed
// require here must degrade the image-normalisation feature to a no-op rather
// than crash the whole backend at boot. The import is resolved once and cached.
type SharpFactory = (input: Buffer, options?: { failOn?: string }) => {
  rotate(): ReturnType<SharpFactory>;
  resize(options: Record<string, unknown>): ReturnType<SharpFactory>;
  jpeg(options: Record<string, unknown>): ReturnType<SharpFactory>;
  toBuffer(): Promise<Buffer>;
};
let sharpFactoryPromise: Promise<SharpFactory | null> | null = null;

function loadSharp(): Promise<SharpFactory | null> {
  if (!sharpFactoryPromise) {
    sharpFactoryPromise = import('sharp')
      .then((mod) => ((mod as { default?: SharpFactory }).default ?? (mod as unknown as SharpFactory)))
      .catch((error) => {
        console.warn(
          '[image-normalize] sharp native module unavailable; image normalisation disabled:',
          error instanceof Error ? error.message : error,
        );
        return null;
      });
  }
  return sharpFactoryPromise;
}

/**
 * Normalise any bounded image frame to JPEG. Measured 2026-08-03: moondream
 * (Apache-2.0) via Ollama returns garbage on PNG base64 input but reads JPEG
 * correctly, so an un-normalised PNG upload silently yields a useless local-VLM
 * description. Transcoding here makes the vision lane format-independent and keeps
 * the frame bounded (<=1024px, quality 82). Returns null for non-decodable bytes
 * (or when sharp's native binary is unavailable) so the caller can fail closed.
 */
export async function normalizeToJpegBase64(rawBase64: string): Promise<string | null> {
  try {
    const sharp = await loadSharp();
    if (!sharp) return null;
    const input = Buffer.from(rawBase64, 'base64');
    if (input.length === 0) return null;
    const jpeg = await sharp(input, { failOn: 'none' })
      .rotate()
      .resize({ width: 1024, height: 1024, fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 82 })
      .toBuffer();
    return jpeg.toString('base64');
  } catch {
    return null;
  }
}
