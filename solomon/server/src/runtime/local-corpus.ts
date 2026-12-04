// LOCAL CORPUS — the source area: encyclopedias, reference dumps and whatever
// else the operator bootstrapped onto the machine.
//
// This is what makes SAFE_LOCAL something better than a restriction. The boundary
// stops Solomon opening outbound sockets; it says nothing about what Solomon
// already HOLDS. A Wikipedia dump on disk is not a network resource — reading it
// is a file read, and a file read is not egress.
//
// So under SAFE_LOCAL the honest capture is not always "here is the snippet I was
// given". When the source is in the corpus, I have the WHOLE DOCUMENT, and
// can show the operator the passage in its real context with no boundary crossed
// at all. That is a strictly better answer than the internet path gives, because
// the document cannot have changed under it and no one had to be asked for it.
//
// ── WHY THE SNIPPET IS THE MATCH KEY ─────────────────────────────────────────
//
// Finding "the same document" locally by title is guesswork — a hundred articles
// share a title, and picking the wrong one would put a highlight over text
// I never read. Matching on the SNIPPET is proof rather than inference: if
// the passage Solomon reasoned from appears verbatim in a local document, that
// document demonstrably contains the evidence, whatever it is called.
//
// Title is used only to break ties between documents that both contain it.
//
// ── WHAT IS ACTUALLY HERE TODAY ──────────────────────────────────────────────
//
// The corpus reads two places: the tenant's ingested file catalogue (uploads that
// have been through extraction), and an optional corpus directory for
// bootstrapped reference material. The directory is supported but NOT populated
// by this runtime — no encyclopedia or Wikipedia dump ships with Solomon, and
// this module will say so rather than implying a library that is not on disk.

import { readdirSync, readFileSync, statSync, existsSync } from 'node:fs';
import { join, extname, basename } from 'node:path';
import { homedir } from 'node:os';
import { getExtractedFilesForTenant } from '../storage/file-catalog.js';

export type CorpusOrigin = 'UPLOAD' | 'BOOTSTRAP';

export interface CorpusDocument {
  sourceId: string;
  title: string;
  /** The whole document, so a passage can be shown in context. */
  text: string;
  origin: CorpusOrigin;
  /** Present for bootstrapped files. */
  path?: string;
  /** The knowledge field this bootstrapped doc belongs to (its top-level corpus subdir), e.g. 'law'. */
  field?: string;
  /** TRUE for an index chunk stored without a title (its title is a sourceId stand-in). */
  untitled?: boolean;
}

/** Where bootstrapped reference material lives, if the operator put any there. */
export function corpusDir(env: NodeJS.ProcessEnv = process.env): string {
  // os.homedir(): the real per-user profile on Windows too (HOME is unset there — never C:\tmp).
  return env.SOLOMON_CORPUS_DIR ?? join(env.SOLOMON_DATA_DIR ?? join(env.HOME || homedir(), '.solomon'), 'knowledge', 'sources');
}

const READABLE = new Set(['.txt', '.md', '.markdown', '.html', '.htm', '.json', '.rst']);
/** A cap so one enormous dump cannot be read into memory on an 8GB machine. */
const MAX_DOC_BYTES = 4 * 1024 * 1024;

function stripMarkup(text: string, ext: string): string {
  if (ext !== '.html' && ext !== '.htm') return text;
  return text
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ');
}

/**
 * Read the bootstrapped corpus directory.
 *
 * Shallow by design — one level, no recursion into arbitrary depth. A source area
 * the operator maintains by hand should be legible to them, and a recursive walk
 * over an unknown directory is how a routine read turns into scanning a home
 * folder.
 */
const MAX_CORPUS_DEPTH = 3;   // knowledge/sources/<field>/<id>/<file> — bounded, not arbitrary recursion
const MAX_CORPUS_FILES = 5000;

export function bootstrappedDocuments(env: NodeJS.ProcessEnv = process.env): CorpusDocument[] {
  const root = corpusDir(env);
  if (!existsSync(root)) return [];
  const docs: CorpusDocument[] = [];
  // Depth-limited walk rooted at the DEDICATED knowledge dir (never a home folder): reads the
  // per-field corpus (knowledge/sources/<field>/…) while staying legible and safe. READABLE +
  // MAX_DOC_BYTES still apply, so huge raw dumps (multi-GB XML) are skipped here — they become
  // queryable only after extraction, never by reading a 3 GB file into memory. The first subdir
  // level names the field.
  const walk = (dir: string, depth: number, field: string | null): void => {
    if (depth > MAX_CORPUS_DEPTH || docs.length >= MAX_CORPUS_FILES) return;
    let entries: string[];
    try { entries = readdirSync(dir); } catch { return; }
    for (const name of entries) {
      if (name.startsWith('.')) continue; // skip .receipts and dotfiles
      if (docs.length >= MAX_CORPUS_FILES) return;
      const path = join(dir, name);
      let stat;
      try { stat = statSync(path); } catch { continue; }
      if (stat.isDirectory()) { walk(path, depth + 1, field ?? name); continue; }
      const ext = extname(name).toLowerCase();
      if (!READABLE.has(ext) || stat.size > MAX_DOC_BYTES) continue;
      try {
        docs.push({
          sourceId: field ? `corpus:${field}:${name}` : `corpus:${name}`,
          title: basename(name, ext).replace(/[_-]+/g, ' '),
          text: stripMarkup(readFileSync(path, 'utf8'), ext),
          origin: 'BOOTSTRAP',
          path,
          ...(field ? { field } : {}),
        });
      } catch { /* an unreadable file in the source area is skipped, not fatal */ }
    }
  };
  walk(root, 0, null);
  return docs;
}

/** Just the tenant's ingested uploads (no bootstrapped reference material). */
export function uploadDocuments(tenantId: string): CorpusDocument[] {
  const uploads: CorpusDocument[] = [];
  try {
    for (const file of getExtractedFilesForTenant(tenantId, 200)) {
      if (!file.extractedText?.trim()) continue;
      uploads.push({
        sourceId: `file:${file.id}`,
        title: file.filename,
        text: file.extractedText,
        origin: 'UPLOAD',
      });
    }
  } catch { /* no catalogue available — the bootstrapped side can still answer */ }
  return uploads;
}

/** Everything I can read locally: ingested uploads plus bootstrapped files. */
export function corpusDocuments(tenantId: string, env: NodeJS.ProcessEnv = process.env): CorpusDocument[] {
  return [...uploadDocuments(tenantId), ...bootstrappedDocuments(env)];
}

function normalise(text: string): string {
  return String(text ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
}

/** The longest run of a snippet, since search snippets are elided. */
function longestRun(snippet: string): string {
  return normalise(snippet)
    .split(/\s*(?:\.\.\.|…)\s*/)
    .map((run) => run.trim())
    .filter((run) => run.length >= 24)
    .sort((a, b) => b.length - a.length)[0] ?? '';
}

export interface CorpusMatch {
  document: CorpusDocument;
  /** How it was matched, so a caller can weigh it. */
  via: 'SNIPPET' | 'TITLE';
}

/**
 * Find the local document that contains this passage.
 *
 * SNIPPET FIRST, and it is the only match that constitutes proof: the passage is
 * demonstrably in the document. A title match is returned only when no document
 * contains the text, and is marked as such so a caller never mistakes "an article
 * with this name" for "the article this text came from".
 */
export function findInCorpus(input: {
  tenantId?: string;
  snippet: string;
  title?: string;
  env?: NodeJS.ProcessEnv;
  /** Test seam. */
  documents?: CorpusDocument[];
}): CorpusMatch | null {
  if (!input.documents && !input.tenantId) {
    throw new Error('TENANT_ACCESS_DENIED: tenantId is required for a runtime corpus lookup.');
  }
  const docs = input.documents ?? corpusDocuments(input.tenantId!, input.env);
  if (docs.length === 0) return null;

  const run = longestRun(input.snippet) || normalise(input.snippet);
  if (run.length >= 24) {
    const containing = docs.filter((d) => normalise(d.text).includes(run));
    if (containing.length === 1) return { document: containing[0]!, via: 'SNIPPET' };
    if (containing.length > 1) {
      // Several documents hold the passage — a dump and an upload of the same
      // article, most likely. Prefer the one whose title matches, then the
      // shortest, which is the most specific rather than an anthology.
      const wanted = normalise(input.title ?? '');
      const titled = wanted ? containing.find((d) => normalise(d.title).includes(wanted) || wanted.includes(normalise(d.title))) : undefined;
      return { document: titled ?? containing.sort((a, b) => a.text.length - b.text.length)[0]!, via: 'SNIPPET' };
    }
  }

  const wanted = normalise(input.title ?? '');
  if (wanted.length >= 4) {
    const byTitle = docs.find((d) => normalise(d.title) === wanted)
      ?? docs.find((d) => normalise(d.title).includes(wanted));
    if (byTitle) return { document: byTitle, via: 'TITLE' };
  }
  return null;
}

/** What is actually in the source area, for the console to state plainly. */
export function describeCorpus(tenantId: string, env: NodeJS.ProcessEnv = process.env): string {
  const docs = corpusDocuments(tenantId, env);
  const uploads = docs.filter((d) => d.origin === 'UPLOAD').length;
  const bootstrapped = docs.filter((d) => d.origin === 'BOOTSTRAP').length;
  if (docs.length === 0) {
    return `Nothing in the source area yet. Uploads go through ingestion; reference material goes in ${corpusDir(env)}.`;
  }
  return `${docs.length} document(s) readable offline — ${uploads} ingested upload(s), ${bootstrapped} bootstrapped in ${corpusDir(env)}.`;
}
