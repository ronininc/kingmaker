// SELF-INSPECTION ENGINE — lets Solomon answer questions about its OWN build/release state
// out loud, grounded in the real gap report it (or its proof tooling) produces. This is what
// makes voice troubleshooting possible on equal footing: "why is native internet unproven?" is
// answered from .solomon/gap-report.json, not guessed and not researched on the web.
//
// Read-only and file-grounded. The content is SYSTEM-INTERNAL (Solomon's own posture and gaps),
// never customer data — which is why the caller may escalate the spoken composition to the NIM
// fallback tier. When no report exists, this fails honestly rather than inventing a status.

import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { getRuntimeRoot } from '../utils/runtime-paths.js';
import { logger } from '../utils/logging.js';

export interface SolomonGap {
  id: string;
  capability: string;
  classification: string;
  class: string;
  assignee: string;
  operatorGated: boolean;
  backingProof: string;
  reason: string | null;
  nextAction: string;
}

export interface SolomonGapReport {
  schemaVersion: string;
  generatedAt: string;
  posture: string;
  gapCount: number;
  gaps: SolomonGap[];
  resolvedCount: number;
  resolved: string[];
}

// Dev runs from server/, the report lives at the repo root, and a packaged runtime may have none —
// so search a few roots and fail honestly (null) rather than guess a path.
function resolveGapReportPath(): string | null {
  const explicit = (process.env.SOLOMON_GAP_REPORT_PATH ?? '').trim();
  if (explicit) return existsSync(explicit) ? explicit : null;

  const candidates: string[] = [];
  let dir = process.cwd();
  for (let i = 0; i < 4; i++) {
    candidates.push(join(dir, '.solomon', 'gap-report.json'));
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  candidates.push(join(getRuntimeRoot(), '.solomon', 'gap-report.json'));
  for (const c of candidates) if (existsSync(c)) return c;
  return null;
}

export function readGapReport(): SolomonGapReport | null {
  const path = resolveGapReportPath();
  if (!path) return null;
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as SolomonGapReport;
    if (!parsed || !Array.isArray(parsed.gaps)) return null;
    return parsed;
  } catch (e) {
    logger.warn('self-inspection', 'gap-report present but unreadable', { path, error: e instanceof Error ? e.message : String(e) });
    return null;
  }
}

const STOPWORDS = new Set(['the', 'and', 'why', 'what', 'whats', 'is', 'are', 'was', 'were', 'did', 'does', 'the', 'for', 'you', 'your', 'our', 'this', 'that', 'with', 'not', 'still', 'been', 'has', 'have', 'how', 'many', 'which', 'about', 'left', 'blocking', 'failing', 'broken', 'unproven']);

function queryTerms(transcript: string): string[] {
  return String(transcript || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !STOPWORDS.has(w));
}

function gapHaystack(gap: SolomonGap): string {
  return `${gap.id} ${gap.capability} ${gap.class} ${gap.classification} ${gap.assignee} ${gap.reason ?? ''} ${gap.nextAction}`
    .toLowerCase()
    .replace(/[_-]+/g, ' ');
}

function scoreGap(gap: SolomonGap, terms: string[]): number {
  if (terms.length === 0) return 0;
  const hay = gapHaystack(gap);
  let score = 0;
  for (const t of terms) if (hay.includes(t)) score += 1;
  return score;
}

export interface SelfInspectionFacts {
  available: boolean;
  posture?: string;
  gapCount?: number;
  resolvedCount?: number;
  /** The gaps most relevant to the query (or all, as an overview, when nothing matched). */
  focus: SolomonGap[];
  /** Compact grounded text handed to the reasoner — facts only, no invention. */
  factsText: string;
  /** Never-silent deterministic answer, used when no model/NIM is available. */
  deterministicSpoken: string;
}

function humanize(capability: string): string {
  return capability.toLowerCase().replace(/_/g, ' ');
}

export function buildSelfInspectionFacts(transcript: string): SelfInspectionFacts {
  const report = readGapReport();
  if (!report) {
    return {
      available: false,
      focus: [],
      factsText: '',
      deterministicSpoken:
        "I don't have a current gap report to read yet. Run the readiness/gap proof to generate one, and I'll walk you through exactly what's blocking the release.",
    };
  }

  const terms = queryTerms(transcript);
  const scored = report.gaps
    .map((gap) => ({ gap, score: scoreGap(gap, terms) }))
    .sort((a, b) => b.score - a.score);
  const matched = scored.filter((s) => s.score > 0).slice(0, 3).map((s) => s.gap);
  const focus = matched.length > 0 ? matched : report.gaps.slice(0, 3);

  const factLines = focus.map(
    (g) => `- ${humanize(g.capability)} [class=${g.class}, owner=${g.assignee}]: ${g.reason ? g.reason : 'no failure detail'} Next: ${g.nextAction}`,
  );
  const factsText = [
    `Release posture: ${report.posture}.`,
    `Open gaps: ${report.gapCount}. Resolved: ${report.resolvedCount}.`,
    `Report generated: ${report.generatedAt}.`,
    matched.length > 0 ? 'Gaps most relevant to the question:' : 'Current open gaps (overview):',
    ...factLines,
  ].join('\n');

  let deterministicSpoken: string;
  if (matched.length > 0) {
    const g = matched[0];
    deterministicSpoken =
      `Release posture is ${report.posture}. The blocker closest to what you asked is ${humanize(g.capability)} — ` +
      `${g.reason ? g.reason : 'no failure detail was recorded'}. The next action is: ${g.nextAction}`;
  } else {
    const names = report.gaps.map((g) => humanize(g.capability)).slice(0, 6).join(', ');
    deterministicSpoken =
      `Release posture is ${report.posture}, with ${report.gapCount} open gaps and ${report.resolvedCount} resolved. ` +
      `The open blockers are: ${names}. Ask me about any one and I'll give you the failure detail and the next action.`;
  }

  return {
    available: true,
    posture: report.posture,
    gapCount: report.gapCount,
    resolvedCount: report.resolvedCount,
    focus,
    factsText,
    deterministicSpoken,
  };
}
