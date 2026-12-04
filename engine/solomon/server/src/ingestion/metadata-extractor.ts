/**
 * Metadata Extractor — extracts useful structured metadata from binary files
 * without requiring full text extraction.
 *
 * Covers: PNG/JPEG/WEBP/GIF images, STL/OBJ/DXF/STEP fabrication files,
 * video/audio files, ZIP containers.
 *
 * All functions are synchronous and safe — they never throw; they return
 * whatever they can read from the buffer and fall back gracefully.
 *
 * HONESTY CLAUSE:
 *   - Nothing is invented. Values come directly from the buffer.
 *   - If a field cannot be read, it is omitted rather than fabricated.
 *   - Output is intended for PARTIALLY_EXTRACTED status and shared context.
 */

export interface MetadataResult {
  /** Short human-readable summary for context injection. */
  summary: string;
  /** Structured data for storage and UI display. */
  metadata: Record<string, unknown>;
  /** Parse notes explaining what was and was not read. */
  parseNotes: string;
  /** Whether extraction produced anything useful. */
  hasUsefulMetadata: boolean;
}

// ── PNG ──────────────────────────────────────────────────────────────────────
// Magic: 89 50 4E 47 0D 0A 1A 0A — width at offset 16, height at offset 20

function extractPngMetadata(buf: Buffer): MetadataResult {
  const isPng = buf.length >= 8 &&
    buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4E && buf[3] === 0x47;

  if (!isPng || buf.length < 24) {
    return { summary: 'PNG file (dimensions unreadable)', metadata: { format: 'PNG' }, parseNotes: 'PNG magic valid but IHDR chunk unreadable', hasUsefulMetadata: true };
  }
  const width  = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  const bitDepth    = buf[24] ?? 0;
  const colorType   = buf[25] ?? 0;
  const colorLabel  = ['Grayscale', '', 'RGB', 'Indexed', 'Grayscale+Alpha', '', 'RGBA'][colorType] ?? 'Unknown';
  const summary = `PNG image: ${width}×${height}px, ${colorLabel}, ${bitDepth}-bit`;
  return { summary, metadata: { format: 'PNG', width, height, bitDepth, colorType: colorLabel }, parseNotes: `PNG IHDR read: ${width}×${height}`, hasUsefulMetadata: true };
}

// ── JPEG ─────────────────────────────────────────────────────────────────────
// Magic: FF D8 — scan for SOF markers (FF C0, FF C1, FF C2)

function extractJpegMetadata(buf: Buffer): MetadataResult {
  const isJpeg = buf.length >= 2 && buf[0] === 0xFF && buf[1] === 0xD8;
  if (!isJpeg) {
    return { summary: 'JPEG file (header unreadable)', metadata: { format: 'JPEG' }, parseNotes: 'Invalid JPEG magic bytes', hasUsefulMetadata: true };
  }

  let i = 2;
  while (i < buf.length - 1) {
    if (buf[i] !== 0xFF) break;
    const marker = buf[i + 1];
    if (marker >= 0xC0 && marker <= 0xC3) {
      // SOF0/SOF1/SOF2/SOF3: precision(1) height(2) width(2)
      if (i + 9 < buf.length) {
        const height = buf.readUInt16BE(i + 5);
        const width  = buf.readUInt16BE(i + 7);
        const components = buf[i + 9] ?? 0;
        const colorLabel = components === 1 ? 'Grayscale' : components === 3 ? 'RGB/YCbCr' : components === 4 ? 'CMYK' : 'Unknown';
        const summary = `JPEG image: ${width}×${height}px, ${colorLabel}`;
        return { summary, metadata: { format: 'JPEG', width, height, colorSpace: colorLabel }, parseNotes: `JPEG SOF read: ${width}×${height}`, hasUsefulMetadata: true };
      }
    }
    // Advance past this segment
    if (i + 3 >= buf.length) break;
    const segLen = buf.readUInt16BE(i + 2);
    i += 2 + segLen;
  }
  return { summary: 'JPEG image (dimensions unavailable)', metadata: { format: 'JPEG' }, parseNotes: 'JPEG SOF marker not found in scan', hasUsefulMetadata: true };
}

// ── WEBP ─────────────────────────────────────────────────────────────────────
// Magic: 52 49 46 46 .... 57 45 42 50 (RIFF....WEBP)

function extractWebpMetadata(buf: Buffer): MetadataResult {
  const isWebp = buf.length >= 12 &&
    buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46 &&
    buf[8] === 0x57 && buf[9] === 0x45 && buf[10] === 0x42 && buf[11] === 0x50;
  if (!isWebp || buf.length < 30) {
    return { summary: 'WEBP image (header unreadable)', metadata: { format: 'WEBP' }, parseNotes: 'WEBP RIFF header truncated', hasUsefulMetadata: true };
  }

  const chunkType = buf.slice(12, 16).toString('ascii');
  let width = 0; let height = 0;

  if (chunkType === 'VP8X' && buf.length >= 30) {
    // VP8X extended: width-1 at 24 (3 bytes LE), height-1 at 27 (3 bytes LE)
    width  = (buf[24] | (buf[25] << 8) | (buf[26] << 16)) + 1;
    height = (buf[27] | (buf[28] << 8) | (buf[29] << 16)) + 1;
  } else if (chunkType === 'VP8 ' && buf.length >= 30) {
    // VP8 lossy: bitstream at offset 20; width/height at 26/28 (14-bit each, LE)
    if (buf[20] === 0x9D && buf[21] === 0x01 && buf[22] === 0x2A) {
      width  = (buf[23] | (buf[24] << 8)) & 0x3FFF;
      height = (buf[25] | (buf[26] << 8)) & 0x3FFF;
    }
  } else if (chunkType === 'VP8L' && buf.length >= 25) {
    // VP8L lossless: 4 bytes at offset 21, bits 0-13 = width-1, bits 14-27 = height-1
    const bits = buf.readUInt32LE(21);
    width  = (bits & 0x3FFF) + 1;
    height = ((bits >> 14) & 0x3FFF) + 1;
  }

  if (width > 0 && height > 0) {
    const summary = `WEBP image: ${width}×${height}px (${chunkType.trim()})`;
    return { summary, metadata: { format: 'WEBP', width, height, variant: chunkType.trim() }, parseNotes: `WEBP ${chunkType} header read: ${width}×${height}`, hasUsefulMetadata: true };
  }
  return { summary: 'WEBP image (dimensions unavailable)', metadata: { format: 'WEBP' }, parseNotes: `WEBP chunk type ${chunkType} — dimensions not extracted`, hasUsefulMetadata: true };
}

// ── GIF ──────────────────────────────────────────────────────────────────────
// Magic: GIF87a or GIF89a — width at offset 6 (LE), height at 8 (LE)

function extractGifMetadata(buf: Buffer): MetadataResult {
  const isGif = buf.length >= 10 && buf.slice(0, 3).toString('ascii') === 'GIF';
  if (!isGif) {
    return { summary: 'GIF image (header unreadable)', metadata: { format: 'GIF' }, parseNotes: 'Invalid GIF magic', hasUsefulMetadata: true };
  }
  const version = buf.slice(0, 6).toString('ascii');
  const width  = buf.readUInt16LE(6);
  const height = buf.readUInt16LE(8);
  const summary = `GIF image (${version}): ${width}×${height}px`;
  return { summary, metadata: { format: 'GIF', version, width, height }, parseNotes: `GIF header read: ${width}×${height}`, hasUsefulMetadata: true };
}

// ── STL ──────────────────────────────────────────────────────────────────────
// ASCII STL: starts with "solid"
// Binary STL: 80-byte header + uint32 triangle count + (triangleCount * 50) bytes

function extractStlMetadata(buf: Buffer): MetadataResult {
  if (buf.length < 5) {
    return { summary: 'STL geometry file (too small to parse)', metadata: { format: 'STL', fabricationRelevant: true }, parseNotes: 'STL buffer too small', hasUsefulMetadata: true };
  }

  const header5 = buf.slice(0, 5).toString('ascii').toLowerCase();
  const isAscii = header5 === 'solid';

  if (isAscii) {
    // Count "facet" occurrences as triangle proxy
    const content = buf.slice(0, Math.min(buf.length, 200_000)).toString('utf8');
    const triangleCount = (content.match(/\bfacet\b/gi) ?? []).length;
    const summary = `STL geometry (ASCII): ~${triangleCount.toLocaleString()} triangles`;
    return { summary, metadata: { format: 'STL', variant: 'ASCII', triangleCount, fabricationRelevant: true, fileClass: 'geometry' }, parseNotes: `ASCII STL scanned: ${triangleCount} facets found`, hasUsefulMetadata: true };
  }

  // Binary STL
  if (buf.length >= 84) {
    const triangleCount = buf.readUInt32LE(80);
    const expectedBytes = 84 + triangleCount * 50;
    const consistent = Math.abs(buf.length - expectedBytes) <= 4;
    const summary = `STL geometry (binary): ${triangleCount.toLocaleString()} triangles${consistent ? '' : ' (size mismatch — may be corrupt)'}`;
    return { summary, metadata: { format: 'STL', variant: 'binary', triangleCount, sizeConsistent: consistent, fabricationRelevant: true, fileClass: 'geometry' }, parseNotes: `Binary STL: ${triangleCount} triangles, expected ${expectedBytes} bytes, actual ${buf.length}`, hasUsefulMetadata: true };
  }

  return { summary: 'STL geometry file (binary, too small to read triangle count)', metadata: { format: 'STL', variant: 'binary', fabricationRelevant: true, fileClass: 'geometry' }, parseNotes: 'Binary STL: buffer too small for triangle count', hasUsefulMetadata: true };
}

// ── OBJ ──────────────────────────────────────────────────────────────────────

function extractObjMetadata(buf: Buffer): MetadataResult {
  const content = buf.slice(0, Math.min(buf.length, 300_000)).toString('utf8');
  const vertexLines = (content.match(/^v\s/gm) ?? []).length;
  const faceLines   = (content.match(/^f\s/gm) ?? []).length;
  const objects     = (content.match(/^o\s/gm) ?? []).length;
  const groups      = (content.match(/^g\s/gm) ?? []).length;
  const summary = `OBJ mesh: ${vertexLines.toLocaleString()} vertices, ${faceLines.toLocaleString()} faces${objects > 0 ? `, ${objects} object(s)` : ''}`;
  return { summary, metadata: { format: 'OBJ', vertexCount: vertexLines, faceCount: faceLines, objectCount: objects, groupCount: groups, fabricationRelevant: true, fileClass: 'geometry' }, parseNotes: `OBJ scanned: ${vertexLines} vertices, ${faceLines} faces`, hasUsefulMetadata: true };
}

// ── DXF / STEP ───────────────────────────────────────────────────────────────

function extractDxfMetadata(buf: Buffer): MetadataResult {
  const preview = buf.slice(0, Math.min(buf.length, 4_000)).toString('utf8');
  const isDxf = preview.includes('SECTION') && preview.includes('HEADER');
  const entities = (preview.match(/\bLINE\b|\bARC\b|\bCIRCLE\b|\bPOLYLINE\b|\bINSERT\b/g) ?? []).length;
  const summary = `DXF CAD file${isDxf ? ' (AutoCAD format detected)' : ''}${entities > 0 ? `, ${entities} entities in header area` : ''}`;
  return { summary, metadata: { format: 'DXF', hasDxfHeader: isDxf, fabricationRelevant: true, fileClass: 'cad_drawing' }, parseNotes: 'DXF header section scanned', hasUsefulMetadata: true };
}

function extractStepMetadata(buf: Buffer): MetadataResult {
  const preview = buf.slice(0, Math.min(buf.length, 2_000)).toString('utf8');
  const isStep = preview.startsWith('ISO-10303-21');
  const schema = preview.match(/FILE_SCHEMA\s*\(\s*\(\s*'([^']+)'/)?.[1] ?? 'unknown';
  const summary = `STEP CAD file${isStep ? ' (ISO-10303-21)' : ''}, schema: ${schema}`;
  return { summary, metadata: { format: 'STEP', isStep, schema, fabricationRelevant: true, fileClass: 'cad_model' }, parseNotes: 'STEP file header scanned', hasUsefulMetadata: true };
}

// ── Video / Audio ─────────────────────────────────────────────────────────────

function extractVideoAudioMetadata(sizeBytes: number, ext: string, mimeType: string): MetadataResult {
  const label = mimeType.startsWith('audio/') ? 'Audio' : 'Video';
  const sizeMb = (sizeBytes / (1024 * 1024)).toFixed(1);
  const summary = `${label} file: ${ext.toUpperCase()}, ${sizeMb}MB — stored, no transcription`;
  return {
    summary,
    metadata: { format: ext.toUpperCase(), mediaType: label.toLowerCase(), sizeBytes },
    parseNotes: `${label} file accepted and stored. Transcription/frame extraction not implemented in current build.`,
    hasUsefulMetadata: true,
  };
}

// ── ZIP ───────────────────────────────────────────────────────────────────────
// Read central directory end record to get file count and comment

function extractZipMetadata(buf: Buffer): MetadataResult {
  const isZip = buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4B && (buf[2] === 0x03 || buf[2] === 0x05 || buf[2] === 0x07);
  if (!isZip) {
    return { summary: 'Archive file (not a valid ZIP)', metadata: { format: 'ZIP' }, parseNotes: 'ZIP magic bytes invalid', hasUsefulMetadata: false };
  }

  // Scan backwards for end-of-central-directory record (PK\x05\x06)
  let fileCount = 0;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65558); i--) {
    if (buf[i] === 0x50 && buf[i + 1] === 0x4B && buf[i + 2] === 0x05 && buf[i + 3] === 0x06) {
      fileCount = buf.readUInt16LE(i + 10);
      break;
    }
  }

  const summary = `ZIP archive: ${fileCount > 0 ? `${fileCount} file(s)` : 'file count unreadable'} — contents not extracted (security policy)`;
  return { summary, metadata: { format: 'ZIP', fileCount }, parseNotes: 'ZIP central directory scanned for file count. Contents not extracted per security policy.', hasUsefulMetadata: fileCount > 0 };
}

// ── Main dispatcher ───────────────────────────────────────────────────────────

export function extractBinaryMetadata(
  buf: Buffer,
  filename: string,
  mimeType: string,
  sizeBytes: number,
): MetadataResult {
  const lower = filename.toLowerCase();
  const ext = (lower.lastIndexOf('.') >= 0 ? lower.slice(lower.lastIndexOf('.')) : '');

  // Images
  if (ext === '.png' || mimeType === 'image/png') return extractPngMetadata(buf);
  if (ext === '.jpg' || ext === '.jpeg' || mimeType === 'image/jpeg') return extractJpegMetadata(buf);
  if (ext === '.webp' || mimeType === 'image/webp') return extractWebpMetadata(buf);
  if (ext === '.gif'  || mimeType === 'image/gif')  return extractGifMetadata(buf);

  // Fabrication / CAD
  if (ext === '.stl') return extractStlMetadata(buf);
  if (ext === '.obj') return extractObjMetadata(buf);
  if (ext === '.dxf') return extractDxfMetadata(buf);
  if (ext === '.step' || ext === '.stp') return extractStepMetadata(buf);

  // Archives
  if (ext === '.zip') return extractZipMetadata(buf);

  // Video / Audio
  if (mimeType.startsWith('video/') || mimeType.startsWith('audio/') ||
    ['.mp4', '.mov', '.avi', '.mkv', '.wav', '.mp3', '.aac', '.m4a', '.flac'].includes(ext)) {
    return extractVideoAudioMetadata(sizeBytes, ext.slice(1) || 'unknown', mimeType);
  }

  // Generic fallback
  const sizeMb = (sizeBytes / (1024 * 1024)).toFixed(2);
  return {
    summary: `${filename} — binary file, ${sizeMb}MB, format: ${mimeType}`,
    metadata: { format: ext.slice(1).toUpperCase() || 'unknown', mimeType },
    parseNotes: `No metadata extractor for extension "${ext}" — file cataloged with size and MIME type only`,
    hasUsefulMetadata: true,
  };
}

