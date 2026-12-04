// Evidence without Solomon's board: when a turn produces something, the Mac's own apps show it — an
// image in Preview, a video in QuickTime, a page in your browser — and the window closes like any other.
//
// Only Solomon's own output is ever opened: files inside its runtime data folder, or pages it serves on
// its own loopback port. A link that merely appears in an answer (a source, model text) is never opened.

import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join, normalize, sep } from 'node:path';

const SERVED_PREFIXES = ['/generated-media/', '/evidence-screenshots/'];
// Folders inside the runtime data dir that hold produced output. Nothing else there is ever opened
// (the database, keys and vault live alongside them).
const ARTIFACT_DIRS = ['generated-media', 'evidence-screenshots', 'artifacts'];
const MAX_WINDOWS = 3;

function* strings(value, depth = 0) {
  if (depth > 8 || value === null || value === undefined) return;
  if (typeof value === 'string') { yield value; return; }
  if (Array.isArray(value)) { for (const v of value) yield* strings(v, depth + 1); return; }
  if (typeof value === 'object') for (const v of Object.values(value)) yield* strings(v, depth + 1);
}

/** Pure: what to open for one turn's response → [{kind:'file'|'url', target}] (deduped, at most 3). */
export function evidenceTargets(raw, { port, runtimeHome, exists = existsSync }) {
  const dataDir = normalize(join(runtimeHome, 'data'));
  const out = [];
  const seen = new Set();
  const add = (kind, target) => { if (!seen.has(target) && out.length < MAX_WINDOWS) { seen.add(target); out.push({ kind, target }); } };
  for (const s of strings(raw?.data ?? raw)) {
    for (const prefix of SERVED_PREFIXES) {
      const at = s.indexOf(prefix);
      if (at < 0) continue;
      // Either a bare served path or a URL on Solomon's own loopback port; anything else is ignored.
      const before = s.slice(0, at);
      if (before && !new RegExp(`^https?://(127\\.0\\.0\\.1|localhost):${port}$`).test(before)) continue;
      const rel = decodeURIComponent(s.slice(at).split(/[?#\s"']/)[0]);
      if (rel.includes('..')) continue;
      const file = normalize(join(dataDir, rel));
      if (ARTIFACT_DIRS.some((d) => file.startsWith(join(dataDir, d) + sep)) && exists(file)) add('file', file);
      else add('url', `http://127.0.0.1:${port}${rel}`);
    }
    // An absolute path Solomon wrote into one of its own output folders.
    if (s.startsWith('/') && !s.includes('\n') && s.length < 1024) {
      const file = normalize(s);
      if (ARTIFACT_DIRS.some((d) => file.startsWith(join(dataDir, d) + sep)) && exists(file)) add('file', file);
    }
  }
  return out;
}

/** Open each target with the Mac's default app (Preview, QuickTime, the browser). */
export function openEvidence(targets, { log = () => {} } = {}) {
  for (const t of targets) {
    const child = spawn('/usr/bin/open', [t.target], { stdio: 'ignore', detached: true });
    child.unref();
    log('evidence_opened', t);
  }
}
