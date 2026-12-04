// Multi-file model manifest for CodeGen.
//
// The model lane historically produced a SINGLE file swapped into a fixed template
// scaffold -- the core reason CodeGen cannot yet "generate for any purpose." Real
// projects are many files, so the model must be able to emit a whole project. This
// module turns an untrusted model response (a [{path, content}] array, or an object
// {files: [...]}) into a validated, path-safe, bounded file list -- or a structured
// refusal.
//
// It NEVER touches the filesystem and never runs a model: writing files and the
// existing validate/proof/containment pipeline stay in the caller. It is a pure,
// deterministic parser, so it is fully unit-testable WITHOUT a model or hardware --
// exactly the machinery that matures now and plugs into a capable model the day the
// hardware tier arrives.

export interface ManifestFile {
  path: string;
  content: string;
}

/**
 * A localized search/replace edit (the SWE-agent / Aider "str_replace" shape).
 * A weak local model is far more reliable rewriting three lines than re-emitting
 * a whole file, so the manifest also accepts `edits:[{path, old, new}]`. `old`
 * must match the target file EXACTLY ONCE when applied (see coding/aci-tools.ts);
 * an empty `old` means "create this file" and is only honoured when the file does
 * not exist. The parser only validates shape, path and size — applying is the
 * caller's job, against a real file.
 */
export interface ManifestEdit {
  path: string;
  old: string;
  new: string;
}

export type ManifestParse =
  | { ok: true; files: ManifestFile[]; edits: ManifestEdit[] }
  | { ok: false; error: string };

export interface ManifestLimits {
  maxFiles: number;
  maxBytesPerFile: number;
  maxTotalBytes: number;
  maxPathLength: number;
  maxDepth: number;
  /** Bound on search/replace edits in one manifest. Optional so older callers' limit objects stay valid. */
  maxEdits?: number;
}

// Bounded so a runaway or hostile model response can never write an unbounded tree
// or a huge file. Callers can tighten per project type.
export const DEFAULT_MANIFEST_LIMITS: ManifestLimits = {
  maxFiles: 40,
  maxBytesPerFile: 256 * 1024,
  maxTotalBytes: 2 * 1024 * 1024,
  maxPathLength: 200,
  maxDepth: 12,
  maxEdits: 40,
};

// Escape-free helpers (char codes only) so nothing in source can be mangled.
const BACKSLASH = String.fromCharCode(92);
const NEWLINE = String.fromCharCode(10);
const TRIPLE_FENCE = '```';

// Control characters (incl. NUL 0x00 and DEL 0x7f) are never legal in a file path.
function hasControlChar(s: string): boolean {
  for (let i = 0; i < s.length; i += 1) {
    const c = s.charCodeAt(i);
    if (c < 0x20 || c === 0x7f) return true;
  }
  return false;
}

// Pull the first JSON array/object out of a model response that may be wrapped in
// prose or a ```json fence. Deterministic: strip an opening fence line, then take the
// outermost bracketed span. No regex, so no escape can be corrupted.
function extractJsonBlock(raw: string): string | null {
  let text = String(raw ?? '').trim();
  if (!text) return null;
  const fenceStart = text.indexOf(TRIPLE_FENCE);
  if (fenceStart >= 0) {
    const afterLang = text.indexOf(NEWLINE, fenceStart);
    const fenceEnd = text.indexOf(TRIPLE_FENCE, (afterLang >= 0 ? afterLang : fenceStart) + TRIPLE_FENCE.length);
    if (afterLang >= 0 && fenceEnd > afterLang) {
      text = text.slice(afterLang + 1, fenceEnd).trim();
    }
  }
  const firstArr = text.indexOf('[');
  const firstObj = text.indexOf('{');
  let start = -1;
  if (firstArr >= 0 && (firstObj < 0 || firstArr < firstObj)) start = firstArr;
  else if (firstObj >= 0) start = firstObj;
  if (start < 0) return null;
  const close = text[start] === '[' ? ']' : '}';
  const end = text.lastIndexOf(close);
  if (end <= start) return null;
  return text.slice(start, end + 1);
}

// Reject anything that could escape the project directory or is not a plain relative
// path. Returns the normalized relative path, or null if unsafe.
export function safeRelativePath(raw: unknown, limits: ManifestLimits = DEFAULT_MANIFEST_LIMITS): string | null {
  if (typeof raw !== 'string') return null;
  const p = raw.trim().split(BACKSLASH).join('/');
  if (!p || p.length > limits.maxPathLength) return null;
  if (hasControlChar(p)) return null;            // control chars / null bytes
  if (p.startsWith('/')) return null;            // absolute (posix)
  if (/^[a-zA-Z]:/.test(p)) return null;         // windows drive
  if (p.startsWith('~')) return null;            // home expansion
  const segs = p.split('/').filter((s) => s !== '' && s !== '.');
  if (segs.length === 0 || segs.length > limits.maxDepth) return null;
  if (segs.some((s) => s === '..')) return null; // traversal
  return segs.join('/');
}

export function parseModelFileManifest(raw: string, limits: ManifestLimits = DEFAULT_MANIFEST_LIMITS): ManifestParse {
  const block = extractJsonBlock(raw);
  if (!block) return { ok: false, error: 'NO_JSON_MANIFEST_FOUND' };
  let parsed: unknown;
  try { parsed = JSON.parse(block); } catch { return { ok: false, error: 'MANIFEST_NOT_VALID_JSON' }; }

  const record = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as { files?: unknown; edits?: unknown } : null;
  const hasEdits = Boolean(record && Array.isArray(record.edits));
  const arr = Array.isArray(parsed)
    ? parsed
    : (record && Array.isArray(record.files)
        ? record.files
        : (hasEdits ? [] : null));
  if (!arr) return { ok: false, error: 'MANIFEST_NOT_A_FILE_ARRAY' };
  const rawEdits = hasEdits ? (record!.edits as unknown[]) : [];
  if (arr.length === 0 && rawEdits.length === 0) return { ok: false, error: 'MANIFEST_EMPTY' };
  if (arr.length > limits.maxFiles) return { ok: false, error: `MANIFEST_TOO_MANY_FILES:${arr.length}>${limits.maxFiles}` };
  const maxEdits = limits.maxEdits ?? DEFAULT_MANIFEST_LIMITS.maxEdits ?? 40;
  if (rawEdits.length > maxEdits) return { ok: false, error: `MANIFEST_TOO_MANY_EDITS:${rawEdits.length}>${maxEdits}` };

  const files: ManifestFile[] = [];
  const seen = new Set<string>();
  let total = 0;
  for (const entry of arr) {
    if (!entry || typeof entry !== 'object') return { ok: false, error: 'MANIFEST_ENTRY_NOT_OBJECT' };
    const fileRecord = entry as { path?: unknown; content?: unknown };
    const path = safeRelativePath(fileRecord.path, limits);
    if (!path) return { ok: false, error: `MANIFEST_UNSAFE_PATH:${String(fileRecord.path ?? '').slice(0, 60)}` };
    if (seen.has(path.toLowerCase())) return { ok: false, error: `MANIFEST_DUPLICATE_PATH:${path}` };
    if (typeof fileRecord.content !== 'string') return { ok: false, error: `MANIFEST_CONTENT_NOT_STRING:${path}` };
    const bytes = Buffer.byteLength(fileRecord.content, 'utf8');
    if (bytes > limits.maxBytesPerFile) return { ok: false, error: `MANIFEST_FILE_TOO_LARGE:${path}:${bytes}` };
    total += bytes;
    if (total > limits.maxTotalBytes) return { ok: false, error: `MANIFEST_TOTAL_TOO_LARGE:${total}` };
    seen.add(path.toLowerCase());
    files.push({ path, content: fileRecord.content });
  }

  // Edits share the path rules and the byte budget with whole files. Several edits
  // to the same path are legal (applied in order); an edit to a path the same
  // manifest also rewrites wholesale is ambiguous and refused.
  const edits: ManifestEdit[] = [];
  for (const entry of rawEdits) {
    if (!entry || typeof entry !== 'object') return { ok: false, error: 'MANIFEST_EDIT_NOT_OBJECT' };
    const editRecord = entry as { path?: unknown; old?: unknown; new?: unknown };
    const path = safeRelativePath(editRecord.path, limits);
    if (!path) return { ok: false, error: `MANIFEST_UNSAFE_PATH:${String(editRecord.path ?? '').slice(0, 60)}` };
    if (seen.has(path.toLowerCase())) return { ok: false, error: `MANIFEST_EDIT_CONFLICTS_WITH_FILE:${path}` };
    if (typeof editRecord.old !== 'string' || typeof editRecord.new !== 'string') return { ok: false, error: `MANIFEST_EDIT_NOT_STRING:${path}` };
    const bytes = Buffer.byteLength(editRecord.old, 'utf8') + Buffer.byteLength(editRecord.new, 'utf8');
    if (bytes > limits.maxBytesPerFile) return { ok: false, error: `MANIFEST_EDIT_TOO_LARGE:${path}:${bytes}` };
    total += bytes;
    if (total > limits.maxTotalBytes) return { ok: false, error: `MANIFEST_TOTAL_TOO_LARGE:${total}` };
    edits.push({ path, old: editRecord.old, new: editRecord.new });
  }
  return { ok: true, files, edits };
}
