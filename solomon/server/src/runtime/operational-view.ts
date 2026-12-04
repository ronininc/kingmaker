// OPERATIONAL VIEW — "show me my dropshipping store" renders every moving part
// as its own evidence box, live, and says out loud exactly what is on screen.
//
// Founder standard (2026-07-25): full operational context, verbally explained and
// actually real. This module is the general mechanism, not a one-off for the
// store — any domain declares its parts and gets the same treatment.
//
// Three properties make it honest rather than a dashboard mock-up:
//
//  1. EVERY PART IS PROBED LIVE. A part's state comes from a probe that reads the
//     real subsystem. A probe that cannot answer yields UNKNOWN — never a
//     plausible-looking default.
//  2. SPEECH IS DERIVED FROM THE BOXES. narrate() is computed from the same part
//     array the UI renders, so the spoken summary cannot drift from what is on
//     screen. This is the structural fix for spoken/displayed divergence.
//  3. NOTHING UNCONFIGURED IS DRESSED AS WORKING. A part that is not set up says
//     CONFIG_REQUIRED and states the exact unlock.

export type PartState = 'LIVE' | 'READY' | 'CONFIG_REQUIRED' | 'BLOCKED' | 'EMPTY' | 'UNKNOWN';

export interface OperationalPart {
  id: string;
  label: string;
  state: PartState;
  /** One plain sentence a human can act on. */
  detail: string;
  /**
   * The full explanation of this evidence: what the part is, what its current
   * state means, and the business consequence. Always available in the rendered
   * evidence box (and to the backend), but NOT spoken by default — the terse line
   * is the default spoken form; the full spoken walk-through is the opt-in.
   */
  explanation?: string;
  /** Real measured facts. Numbers only, from the live probe. */
  metrics?: Array<{ key: string; value: string }>;
  /** Something the operator can actually open/see for this part. */
  renderUrl?: string;
  /** The exact next action when this part is not live. */
  unlock?: string;
}

export type PartProbe = () => Promise<OperationalPart> | OperationalPart;

/** BRIEF (terse one-liner) is the default spoken form. FULL (the full per-part
 * walk-through) is the opt-in — the detail always lives in parts[] regardless. */
export type NarrationDepth = 'FULL' | 'BRIEF';

export interface OperationalView {
  domain: string;
  parts: OperationalPart[];
  /** Counts derived from the parts, so headline numbers cannot be invented. */
  summary: { live: number; needsAction: number; total: number };
  /** The spoken narration — generated FROM parts, never written separately. */
  spoken: string;
  observedAt: string;
}

const NEEDS_ACTION: PartState[] = ['CONFIG_REQUIRED', 'BLOCKED', 'UNKNOWN'];

/**
 * Run every probe and assemble the view. A probe that throws becomes an UNKNOWN
 * part carrying the real error — a broken probe must be visible, not silently
 * dropped, or the operator would believe they had seen everything.
 */
export async function buildOperationalView(input: {
  domain: string;
  probes: Array<{ id: string; label: string; probe: PartProbe }>;
  now?: () => string;
  /** Defaults to BRIEF (terse). Pass FULL only when the operator asked to be walked
   * through everything; the full per-part detail is always in parts[] regardless. */
  depth?: NarrationDepth;
}): Promise<OperationalView> {
  const parts: OperationalPart[] = [];
  for (const entry of input.probes) {
    try {
      parts.push(await entry.probe());
    } catch (error) {
      parts.push({
        id: entry.id,
        label: entry.label,
        state: 'UNKNOWN',
        detail: `Could not read this part: ${error instanceof Error ? error.message : 'probe failed'}`,
        unlock: 'Fix the probe or the underlying service; I will not guess this part’s state.',
      });
    }
  }
  const live = parts.filter((p) => p.state === 'LIVE' || p.state === 'READY').length;
  const needsAction = parts.filter((p) => NEEDS_ACTION.includes(p.state)).length;
  const observedAt = (input.now ?? (() => new Date().toISOString()))();
  const view: OperationalView = {
    domain: input.domain,
    parts,
    summary: { live, needsAction, total: parts.length },
    spoken: '',
    observedAt,
  };
  // Default to the TERSE spoken line. The full per-part rundown stays in parts[]
  // for the evidence boxes / backend — it must not be fired to the operator as a
  // long spoken wall. A caller wanting the full walk-through opts in with depth:'FULL'.
  view.spoken = narrate(view, input.depth ?? 'BRIEF');
  return view;
}

/**
 * The spoken summary. Computed from the parts array so the words and the boxes
 * are the same fact. It names what is working, then what is blocking, in the
 * order the operator can act on.
 */
export function narrate(view: OperationalView, depth: NarrationDepth = 'BRIEF'): string {
  const { parts, summary, domain } = view;
  if (parts.length === 0) return `There are no parts registered for ${domain}, so there is nothing to show.`;

  const working = parts.filter((p) => p.state === 'LIVE' || p.state === 'READY');
  const blocked = parts.filter((p) => NEEDS_ACTION.includes(p.state));
  const empty = parts.filter((p) => p.state === 'EMPTY');

  // BRIEF (default) — the terse operator-facing line: what's running, what needs you.
  if (depth === 'BRIEF') {
    const head = `Your ${domain}: ${summary.live} of ${summary.total} parts running.`;
    return blocked.length
      ? `${head} ${blocked.length} need${blocked.length === 1 ? 's' : ''} you: ${blocked.map((p) => p.label.toLowerCase()).join(', ')}.`
      : `${head} Nothing is blocked.`;
  }

  // FULL (opt-in) — every box is explained, in the order the operator can act.
  // Reserved for an explicit "walk me through everything" (depth:'FULL'); the same
  // per-part evidence is always present in parts[] for the boxes regardless.
  const lines: string[] = [];
  lines.push(`Here is your ${domain}. ${summary.total} moving parts: ${summary.live} running, ${summary.needsAction} needing you.`);

  for (const part of parts) {
    const metrics = part.metrics?.length
      ? ` ${part.metrics.map((m) => `${m.key} ${m.value}`).join(', ')}.`
      : '';
    const why = part.explanation ? ` ${part.explanation}` : '';
    const next = part.unlock ? ` To fix it: ${part.unlock}` : '';
    lines.push(`${part.label} — ${part.state.replace(/_/g, ' ').toLowerCase()}. ${part.detail}${metrics}${why}${next}`);
  }

  if (!blocked.length && !empty.length) lines.push('Nothing is blocked; the whole line is running.');
  else if (!blocked.length) lines.push('Nothing is blocked.');
  return lines.join(' ');
}

// ── Probe helpers ──────────────────────────────────────────────────────────
// Small constructors so a domain declares parts truthfully with little ceremony.

export function livePart(id: string, label: string, detail: string, metrics?: OperationalPart['metrics'], renderUrl?: string, explanation?: string): OperationalPart {
  return { id, label, state: 'LIVE', detail, metrics, renderUrl, explanation };
}

export function configRequiredPart(id: string, label: string, detail: string, unlock: string, explanation?: string): OperationalPart {
  return { id, label, state: 'CONFIG_REQUIRED', detail, unlock, explanation };
}

export function emptyPart(id: string, label: string, detail: string, unlock?: string, explanation?: string): OperationalPart {
  return { id, label, state: 'EMPTY', detail, unlock, explanation };
}
