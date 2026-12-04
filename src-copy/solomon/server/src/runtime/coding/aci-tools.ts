/**
 * Solomon Local Coding — AGENT-COMPUTER INTERFACE (ACI) tools.
 *
 * The SWE-agent finding, applied to an 8GB box: a weak model does far better
 * through a few small, forgiving, INFORMATIVE tools than through "rewrite the
 * whole file". So:
 *   - viewFile     — a numbered window of a file (never the whole 5,000 lines);
 *   - searchRepo   — bounded literal/regex search with path:line hits;
 *   - strReplaceEdit — replace text that must match EXACTLY ONCE, and when it
 *                    does not, say why in a way the model can act on (no match →
 *                    the closest line; several → every line number);
 *   - applyEditsToSession — apply a batch of such edits to a repo edit session's
 *                    WORKING COPY through stageRepoEdit, all-or-nothing, audited.
 *
 * Every path is confined to the given root (lexically AND through realpath), .git
 * is never read or written, and symlinks are never followed. Nothing here runs
 * code; the original attached repository is never touched (edit sessions work on
 * a copy — see repo-edit-runtime.ts).
 */

import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, resolve, sep } from 'node:path';
import { appendLedger } from '../../storage/ledger.js';
import { getRepoEditSession, stageRepoEdit, type RepoFileEdit } from '../repo-edit-runtime.js';
import type { ManifestEdit } from '../codegen-file-manifest.js';
import { walkRepoFiles, type RepoWalkLimits } from './repo-map.js';

// ── Confinement ────────────────────────────────────────────────────────────────

export type ConfinedPath = { ok: true; absolute: string; rel: string } | { ok: false; error: 'PATH_ESCAPE' | 'PROTECTED_PATH' | 'SYMLINK' | 'INVALID_PATH'; message: string };

/** Resolve `rel` inside `root`, refusing traversal, .git, and symlink escapes. The target need not exist. */
export function confineToRoot(root: string, rel: string): ConfinedPath {
  const cleaned = String(rel ?? '').trim().split('\\').join('/');
  if (!cleaned || cleaned.includes('\0')) return { ok: false, error: 'INVALID_PATH', message: 'A relative file path is required.' };
  const base = resolve(root);
  const target = resolve(base, cleaned);
  if (target !== base && !target.startsWith(base + sep)) return { ok: false, error: 'PATH_ESCAPE', message: `${cleaned} escapes the working tree.` };
  if (target.split(sep).includes('.git')) return { ok: false, error: 'PROTECTED_PATH', message: `${cleaned} is inside .git.` };
  let realBase: string;
  try { realBase = realpathSync(base); } catch { return { ok: false, error: 'INVALID_PATH', message: 'The working tree does not exist.' }; }
  let ancestor = target;
  while (!existsSync(ancestor)) ancestor = dirname(ancestor);
  const realAncestor = realpathSync(ancestor);
  if (realAncestor !== realBase && !realAncestor.startsWith(realBase + sep)) return { ok: false, error: 'PATH_ESCAPE', message: `${cleaned} resolves outside the working tree through a symlink.` };
  if (existsSync(target) && lstatSync(target).isSymbolicLink()) return { ok: false, error: 'SYMLINK', message: `${cleaned} is a symlink; ACI tools do not follow symlinks.` };
  return { ok: true, absolute: target, rel: target === base ? '.' : target.slice(base.length + 1).split(sep).join('/') };
}

// ── viewFile ───────────────────────────────────────────────────────────────────

export const DEFAULT_VIEW_WINDOW = 100;
const MAX_VIEW_WINDOW = 400;
const MAX_VIEW_FILE_BYTES = 1024 * 1024;

export type ViewFileResult =
  | { ok: true; path: string; startLine: number; endLine: number; totalLines: number; text: string; moreAbove: boolean; moreBelow: boolean }
  | { ok: false; error: string; message: string };

/**
 * A numbered window of a file: lines [startLine, startLine+window). Line numbers
 * are 1-based and printed, so the model can cite them back and so a no-match
 * error can point at them.
 */
export function viewFile(input: { root: string; path: string; startLine?: number; window?: number }): ViewFileResult {
  const confined = confineToRoot(input.root, input.path);
  if (!confined.ok) return { ok: false, error: confined.error, message: confined.message };
  if (!existsSync(confined.absolute) || !lstatSync(confined.absolute).isFile()) return { ok: false, error: 'NOT_FOUND', message: `${confined.rel} does not exist.` };
  if (lstatSync(confined.absolute).size > MAX_VIEW_FILE_BYTES) return { ok: false, error: 'TOO_LARGE', message: `${confined.rel} is larger than ${MAX_VIEW_FILE_BYTES} bytes; search it instead.` };
  const lines = readFileSync(confined.absolute, 'utf8').split(/\r?\n/);
  const totalLines = lines.length;
  const window = Math.max(1, Math.min(MAX_VIEW_WINDOW, Math.floor(input.window ?? DEFAULT_VIEW_WINDOW)));
  const startLine = Math.max(1, Math.min(totalLines, Math.floor(input.startLine ?? 1)));
  const endLine = Math.min(totalLines, startLine + window - 1);
  const width = String(endLine).length;
  const text = lines.slice(startLine - 1, endLine).map((line, offset) => `${String(startLine + offset).padStart(width, ' ')}| ${line}`).join('\n');
  return { ok: true, path: confined.rel, startLine, endLine, totalLines, text, moreAbove: startLine > 1, moreBelow: endLine < totalLines };
}

// ── searchRepo ─────────────────────────────────────────────────────────────────

export interface SearchHit { path: string; line: number; text: string }

export type SearchRepoResult =
  | { ok: true; hits: SearchHit[]; filesScanned: number; truncated: boolean }
  | { ok: false; error: 'EMPTY_QUERY' | 'BAD_REGEX'; message: string };

/**
 * Bounded search over the working tree (same walker and skip list as the repo
 * map). Literal by default; `regex: true` compiles the query (invalid → error,
 * never a throw). Hits are path:line with the trimmed line text.
 */
export function searchRepo(input: { root: string; query: string; regex?: boolean; caseSensitive?: boolean; maxResults?: number; pathIncludes?: string; walkLimits?: Partial<RepoWalkLimits> }): SearchRepoResult {
  const query = String(input.query ?? '');
  if (!query.trim()) return { ok: false, error: 'EMPTY_QUERY', message: 'A search query is required.' };
  let matcher: (line: string) => boolean;
  if (input.regex) {
    let re: RegExp;
    try { re = new RegExp(query, input.caseSensitive ? '' : 'i'); } catch (error) {
      return { ok: false, error: 'BAD_REGEX', message: `Invalid regular expression: ${error instanceof Error ? error.message : String(error)}` };
    }
    matcher = (line) => re.test(line);
  } else if (input.caseSensitive) {
    matcher = (line) => line.includes(query);
  } else {
    const lowered = query.toLowerCase();
    matcher = (line) => line.toLowerCase().includes(lowered);
  }
  const maxResults = Math.max(1, Math.min(500, Math.floor(input.maxResults ?? 50)));
  const walk = walkRepoFiles(resolve(input.root), input.walkLimits);
  const hits: SearchHit[] = [];
  let truncated = walk.truncated;
  for (const file of walk.files) {
    if (input.pathIncludes && !file.path.includes(input.pathIncludes)) continue;
    let content: string;
    try { content = readFileSync(resolve(input.root, file.path), 'utf8'); } catch { continue; }
    const lines = content.split(/\r?\n/);
    for (let index = 0; index < lines.length; index += 1) {
      if (!matcher(lines[index])) continue;
      if (hits.length >= maxResults) { truncated = true; break; }
      hits.push({ path: file.path, line: index + 1, text: lines[index].trim().slice(0, 200) });
    }
    if (hits.length >= maxResults && truncated) break;
  }
  return { ok: true, hits, filesScanned: walk.files.length, truncated };
}

// ── strReplaceEdit ─────────────────────────────────────────────────────────────

export type StrReplaceResult =
  | { ok: true; content: string; line: number }
  | { ok: false; error: 'EMPTY_OLD' | 'NO_MATCH' | 'MULTIPLE_MATCHES' | 'NO_CHANGE'; message: string; occurrences: number; lines: number[] };

function lineOfOffset(content: string, offset: number): number {
  let line = 1;
  for (let index = 0; index < offset; index += 1) if (content.charCodeAt(index) === 10) line += 1;
  return line;
}

/** Shared-character similarity of two trimmed lines (0..1), cheap and deterministic. */
function lineSimilarity(a: string, b: string): number {
  const left = a.trim();
  const right = b.trim();
  if (!left || !right) return 0;
  const shorter = left.length <= right.length ? left : right;
  const longer = left.length <= right.length ? right : left;
  let common = 0;
  let cursor = 0;
  for (const char of shorter) {
    const found = longer.indexOf(char, cursor);
    if (found >= 0) { common += 1; cursor = found + 1; }
  }
  return common / longer.length;
}

/**
 * Replace `oldText` with `newText` in `content`, requiring EXACTLY ONE match. The
 * failure messages are written for a small model to act on in its next attempt:
 * a miss names the closest existing line (and whether it only differs in
 * whitespace); an ambiguous match lists every line it occurs on.
 */
export function strReplaceEdit(content: string, oldText: string, newText: string, path = 'the file'): StrReplaceResult {
  if (!oldText) return { ok: false, error: 'EMPTY_OLD', message: `The "old" text for ${path} is empty; copy the exact existing lines to replace.`, occurrences: 0, lines: [] };
  const offsets: number[] = [];
  let from = content.indexOf(oldText);
  while (from >= 0) {
    offsets.push(from);
    from = content.indexOf(oldText, from + Math.max(1, oldText.length));
  }
  if (offsets.length === 1) {
    if (oldText === newText) return { ok: false, error: 'NO_CHANGE', message: `The edit to ${path} replaces text with identical text; nothing would change.`, occurrences: 1, lines: [lineOfOffset(content, offsets[0])] };
    return { ok: true, content: content.slice(0, offsets[0]) + newText + content.slice(offsets[0] + oldText.length), line: lineOfOffset(content, offsets[0]) };
  }
  if (offsets.length > 1) {
    const lines = offsets.map((offset) => lineOfOffset(content, offset));
    return {
      ok: false, error: 'MULTIPLE_MATCHES', occurrences: offsets.length, lines,
      message: `The "old" text occurs ${offsets.length} times in ${path} (lines ${lines.join(', ')}). Include more surrounding lines so it matches exactly once.`,
    };
  }
  // No match: find the first line of `old` that does not exist verbatim in the
  // file (that is where the model's copy diverged) and point at its closest line.
  const fileLines = content.split(/\r?\n/);
  const verbatim = new Set(fileLines);
  const oldLines = oldText.split(/\r?\n/).filter((line) => line.trim());
  const probe = oldLines.find((line) => !verbatim.has(line)) ?? oldLines[0] ?? oldText;
  let bestLine = 0;
  let bestScore = 0;
  for (let index = 0; index < fileLines.length; index += 1) {
    const score = lineSimilarity(probe, fileLines[index]);
    if (score > bestScore) { bestScore = score; bestLine = index + 1; }
  }
  const whitespaceOnly = bestLine > 0 && fileLines[bestLine - 1].trim() === probe.trim() && fileLines[bestLine - 1] !== probe;
  const hint = bestLine > 0 && bestScore >= 0.5
    ? ` The closest existing line is ${bestLine}: ${JSON.stringify(fileLines[bestLine - 1].trim().slice(0, 160))}${whitespaceOnly ? ' (it differs only in indentation/whitespace — copy it exactly)' : ''}.`
    : ' No similar line exists; view the file and copy the text verbatim.';
  return { ok: false, error: 'NO_MATCH', occurrences: 0, lines: bestLine ? [bestLine] : [], message: `The "old" text was not found in ${path}.${hint}` };
}

// ── applyEditsToSession ────────────────────────────────────────────────────────

export interface EditFailure {
  index: number;
  path: string;
  error: string;
  message: string;
}

export type ApplyEditsResult =
  | { ok: true; written: string[]; created: string[]; applied: number }
  | { ok: false; reason: 'session_not_found' | 'not_open' | 'invalid_input' | 'edit_failed' | 'path_escape' | 'protected_path'; message: string; failures: EditFailure[] };

/**
 * Apply a batch of search/replace edits to an edit session's WORKING COPY. The
 * whole batch is computed in memory first; if ANY edit fails nothing is written
 * (the failures come back, each with its actionable message). Several edits to
 * one file apply in order. An empty `old` creates a file, only when it does not
 * already exist. The write goes through stageRepoEdit, so its confinement holds.
 */
export function applyEditsToSession(input: { tenantId: string; userId?: string; sessionId: string; edits: ManifestEdit[] }): ApplyEditsResult {
  const session = getRepoEditSession(input.tenantId, input.sessionId);
  if (!session) return { ok: false, reason: 'session_not_found', message: 'No edit session with that id for this tenant.', failures: [] };
  if (session.status !== 'OPEN') return { ok: false, reason: 'not_open', message: `This session is ${session.status}; open a new one to edit again.`, failures: [] };
  if (!Array.isArray(input.edits) || input.edits.length === 0) return { ok: false, reason: 'invalid_input', message: 'No edits were provided.', failures: [] };

  const working = new Map<string, string>();
  const created = new Set<string>();
  const failures: EditFailure[] = [];
  input.edits.forEach((edit, index) => {
    const confined = confineToRoot(session.copyPath, edit.path);
    if (!confined.ok) {
      failures.push({ index, path: String(edit.path ?? ''), error: confined.error, message: confined.message });
      return;
    }
    const key = confined.rel;
    let current = working.get(key);
    if (current === undefined) {
      if (existsSync(confined.absolute)) {
        if (!lstatSync(confined.absolute).isFile()) {
          failures.push({ index, path: key, error: 'NOT_A_FILE', message: `${key} is not a regular file.` });
          return;
        }
        current = readFileSync(confined.absolute, 'utf8');
      }
    }
    if (current === undefined) {
      if (edit.old === '') {
        working.set(key, edit.new);
        created.add(key);
        return;
      }
      failures.push({ index, path: key, error: 'NOT_FOUND', message: `${key} does not exist. To create it, send "old":"" with the full contents as "new".` });
      return;
    }
    if (edit.old === '') {
      failures.push({ index, path: key, error: 'EMPTY_OLD', message: `${key} already exists; an empty "old" only creates new files. Copy the exact lines to replace.` });
      return;
    }
    const replaced = strReplaceEdit(current, edit.old, edit.new, key);
    if (!replaced.ok) {
      failures.push({ index, path: key, error: replaced.error, message: replaced.message });
      return;
    }
    working.set(key, replaced.content);
  });

  if (failures.length) {
    const first = failures[0];
    const pathFailure = failures.find((failure) => failure.error === 'PATH_ESCAPE' || failure.error === 'SYMLINK');
    const protectedFailure = failures.find((failure) => failure.error === 'PROTECTED_PATH');
    return {
      ok: false,
      reason: pathFailure ? 'path_escape' : protectedFailure ? 'protected_path' : 'edit_failed',
      message: failures.map((failure) => `edit ${failure.index + 1} (${failure.path}): ${failure.message}`).join(' ') || first.message,
      failures,
    };
  }

  const files: RepoFileEdit[] = Array.from(working.entries()).map(([path, content]) => ({ path, content }));
  const staged = stageRepoEdit({ tenantId: input.tenantId, sessionId: input.sessionId, files });
  if (!staged.ok) {
    const reason = staged.reason === 'path_escape' || staged.reason === 'protected_path' || staged.reason === 'not_open' || staged.reason === 'session_not_found' ? staged.reason : 'invalid_input';
    return { ok: false, reason, message: staged.message, failures: [] };
  }
  appendLedger({
    tenantId: session.tenantId,
    userId: String(input.userId ?? '').trim() || 'solomon-aci',
    requestPayload: { action: 'repo.edit.aci_apply', sessionId: session.id, edits: input.edits.length },
    responsePayload: { written: staged.written, created: Array.from(created) },
    recordType: 'ACTION',
  });
  return { ok: true, written: staged.written, created: Array.from(created), applied: input.edits.length };
}
