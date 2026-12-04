// EVIDENCE REPORT — the headless evidence wall (operator 2026-10-07).
//
// A headless BACKGROUND TASK's written-up read (a decision that finished later, with no board to land on) goes into
// one self-contained HTML page in the reports folder (SOLOMON_REPORTS_DIR, else <data>/reports). A research TURN
// writes nothing: Sol Ghost opens the answer's own verified source pages in Chrome while Solomon explains it
// (operator 2026-10-07: "it's making html files instead of actually doing research … it's writing an extra log it
// doesn't need to").
//
// The page is a document, not an app: every value is escaped, it carries a CSP that allows no script, no fetch and
// no form, sources link only to http(s) pages, and images come only from Solomon's own loopback server (evidence
// screenshots). Page text is untrusted data and is shown as text.

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { getDataRoot } from '../utils/runtime-paths.js';

export interface EvidenceReportSource {
  label?: string | null;
  url?: string | null;
  /** The passage the answer stood on. */
  excerpt?: string | null;
  /** Why it was kept (accepted-because / explanation). */
  why?: string | null;
  /** LOCAL_PROVEN / ONLINE_PROVEN / UNVERIFIED … shown as-is. */
  state?: string | null;
  /** A screenshot of the page on Solomon's own server (http://127.0.0.1:<port>/evidence-screenshots/…). */
  image?: string | null;
}

export interface EvidenceReportInput {
  /** The heading: the question, or the background task's title. */
  title: string;
  /** What the operator asked, when it differs from the title. */
  question?: string | null;
  /** The conclusion. Text after a [[WHY]] marker is moved to the reasoning section. */
  synopsis: string;
  /** "72% confident (MEDIUM): …" — the turn's own confidence line. */
  confidence?: string | null;
  /** The reasoning record ([[WHY]]); merged with any found in the synopsis. */
  reasoning?: string | null;
  sources?: EvidenceReportSource[];
  /** A model-written read: labelled advisory on the page. */
  advisory?: boolean;
  createdAt?: Date;
}

export interface WrittenEvidenceReport {
  path: string;
  title: string;
  sourceCount: number;
}

const MAX_TEXT = 20_000;
const MAX_SOURCES = 24;
const MAX_EXCERPT = 1_500;

export function reportsDir(): string {
  const configured = String(process.env.SOLOMON_REPORTS_DIR ?? '').trim();
  return configured || join(getDataRoot(), 'reports');
}

function esc(value: unknown, max = MAX_TEXT): string {
  return String(value ?? '').slice(0, max)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/** Only a plain http(s) page is linked; anything else is shown as text. */
function safeHref(url: unknown): string | null {
  const raw = String(url ?? '').trim();
  if (!/^https?:\/\//i.test(raw)) return null;
  try { const u = new URL(raw); return u.protocol === 'http:' || u.protocol === 'https:' ? u.href : null; } catch { return null; }
}

/** Only Solomon's own loopback server may supply an image. */
function safeImage(url: unknown): string | null {
  const href = safeHref(url);
  if (!href) return null;
  const u = new URL(href);
  return u.protocol === 'http:' && (u.hostname === '127.0.0.1' || u.hostname === 'localhost') ? u.href : null;
}

function paragraphs(text: string): string {
  return String(text || '').split(/\n{2,}/).map((p) => p.trim()).filter(Boolean)
    .map((p) => `<p>${esc(p).replace(/\n/g, '<br>')}</p>`).join('\n');
}

export function splitWhy(text: string): { synopsis: string; why: string } {
  const [head, ...rest] = String(text ?? '').split(/\n*\[\[WHY\]\]\n?/);
  return { synopsis: (head ?? '').trim(), why: rest.join('\n').trim() };
}

function slug(title: string): string {
  return String(title || 'report').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'report';
}

function stamp(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

/** Pure: the report page. */
export function renderEvidenceReportHtml(input: EvidenceReportInput): string {
  const created = input.createdAt ?? new Date();
  const split = splitWhy(input.synopsis);
  const why = [split.why, String(input.reasoning ?? '').trim()].filter(Boolean).join('\n\n');
  const sources = (input.sources ?? []).slice(0, MAX_SOURCES);
  const sourceItems = sources.map((s, i) => {
    const href = safeHref(s.url);
    const label = esc(s.label || s.url || `Source ${i + 1}`, 300);
    const head = href ? `<a href="${esc(href)}" rel="noopener noreferrer" target="_blank">${label}</a>` : label;
    const img = safeImage(s.image);
    return `<li>
  <div class="src">${head}${s.state ? ` <span class="state">${esc(s.state, 40)}</span>` : ''}</div>
  ${href ? `<div class="url">${esc(href, 400)}</div>` : ''}
  ${s.excerpt ? `<blockquote>${esc(s.excerpt, MAX_EXCERPT)}</blockquote>` : ''}
  ${s.why ? `<div class="why">${esc(s.why, 600)}</div>` : ''}
  ${img ? `<img src="${esc(img)}" alt="Screenshot of ${label}" loading="lazy">` : ''}
</li>`;
  }).join('\n');
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src http://127.0.0.1:* http://localhost:*; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<meta name="referrer" content="no-referrer">
<title>${esc(input.title, 200)}</title>
<style>
:root { color-scheme: light dark; --fg: #1d1d1f; --muted: #6e6e73; --bg: #fbfbfd; --card: #fff; --line: #e5e5ea; --accent: #0a64d8; }
@media (prefers-color-scheme: dark) { :root { --fg: #f2f2f7; --muted: #a1a1a6; --bg: #111113; --card: #1c1c1f; --line: #2c2c30; --accent: #5aa2ff; } }
body { margin: 0; background: var(--bg); color: var(--fg); font: 16px/1.55 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
main { max-width: 760px; margin: 0 auto; padding: 32px 16px 64px; }
h1 { font-size: 24px; line-height: 1.25; margin: 0 0 4px; }
h2 { font-size: 14px; letter-spacing: .06em; text-transform: uppercase; color: var(--muted); margin: 32px 0 8px; }
.meta { color: var(--muted); font-size: 13px; }
.card { background: var(--card); border: 1px solid var(--line); border-radius: 12px; padding: 16px 18px; }
.advisory { color: var(--muted); font-size: 13px; margin-top: 8px; }
ol { padding-left: 20px; }
li { margin: 0 0 18px; }
.src a { color: var(--accent); text-decoration: none; font-weight: 600; }
.state { font-size: 11px; color: var(--muted); border: 1px solid var(--line); border-radius: 6px; padding: 1px 6px; margin-left: 6px; }
.url { color: var(--muted); font-size: 12px; word-break: break-all; }
blockquote { margin: 8px 0; padding: 8px 12px; border-left: 3px solid var(--line); color: var(--fg); white-space: pre-wrap; }
.why { color: var(--muted); font-size: 14px; }
img { max-width: 100%; border: 1px solid var(--line); border-radius: 8px; margin-top: 8px; }
pre { white-space: pre-wrap; font: 13px/1.5 ui-monospace, Menlo, monospace; }
</style>
</head>
<body>
<main>
<h1>${esc(input.title, 300)}</h1>
<div class="meta">${esc(created.toLocaleString())}${input.question && input.question !== input.title ? ` · asked: “${esc(input.question, 400)}”` : ''}</div>
<h2>Synopsis</h2>
<div class="card">
${paragraphs(split.synopsis) || '<p>No conclusion was reached.</p>'}
${input.confidence ? `<p class="meta">${esc(input.confidence, 400)}</p>` : ''}
${input.advisory ? '<p class="advisory">Advisory: this read was written by a local model. Check it against the sources before you act on it.</p>' : ''}
</div>
${sources.length ? `<h2>Sources (${sources.length})</h2>\n<ol>\n${sourceItems}\n</ol>` : ''}
${why ? `<h2>Reasoning record</h2>\n<div class="card"><pre>${esc(why)}</pre></div>` : ''}
</main>
</body>
</html>
`;
}

/** Write the report into the reports folder. Null when it could not be written (the caller says nothing about it). */
export function writeEvidenceReport(input: EvidenceReportInput): WrittenEvidenceReport | null {
  try {
    const created = input.createdAt ?? new Date();
    const dir = reportsDir();
    mkdirSync(dir, { recursive: true });
    const path = join(dir, `${stamp(created)} ${slug(input.title)}.html`);
    writeFileSync(path, renderEvidenceReportHtml({ ...input, createdAt: created }), { encoding: 'utf8', mode: 0o600 });
    return { path, title: input.title, sourceCount: Math.min(MAX_SOURCES, input.sources?.length ?? 0) };
  } catch {
    return null;
  }
}
