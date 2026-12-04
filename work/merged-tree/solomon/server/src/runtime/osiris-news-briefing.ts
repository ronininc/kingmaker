// OSIRIS NEWS BRIEFING — the agnostic clarify→synthesize shape for a broad news ask.
//
// Operator's spec: "hey Solomon what happened in the news this week" should NOT dump "60% confidence,
// 9 sources". It should say "there are 9 sources on your dashboard — what kind of news?" then, once the
// operator names facets ("politics, public opinion, finance"), give a GROUNDED one-line take per facet
// plus a confidence WITH ITS REASON, then the sources. This module is the pure synthesizer behind that.
//
// Honesty: every per-facet line is grounded in what the sources actually returned (headline text, counts,
// which catalog sources are on the dashboard). It never invents an editorial take — a facet with nothing
// in the pull is reported as quiet. The confidence reason explains the number rather than asserting it.

export interface BriefingObservation {
  operation: string;
  summary: string;
  confidence: number;
  sourceFamily: string;
}

export interface BriefingContextSource {
  id: string;
  name: string;
  category: string;
}

export interface NewsFacet {
  id: string;
  label: string;
  /** Words that both DETECT the facet in the operator's reply and BUCKET headlines into it. */
  keywords: string[];
  /** OSIRIS operations whose observations feed this facet. */
  ops: string[];
  /** open-data catalog categories that count as sources for this facet. */
  categories: string[];
}

// Agnostic + extensible: a new facet is one row. Ordered roughly by how often a news ask names them.
export const NEWS_FACETS: readonly NewsFacet[] = [
  { id: 'politics', label: 'Politics', ops: ['news', 'live-video', 'global-incidents'],
    categories: ['news', 'government', 'geopolitics'],
    keywords: ['politic', 'election', 'senate', 'congress', 'parliament', 'president', 'minister', 'government', 'vote', 'policy', 'geopolit', 'sanction', 'diplomat', 'campaign', 'legislat'] },
  { id: 'finance', label: 'Finance', ops: ['news', 'live-video'],
    categories: ['finance', 'markets', 'economics'],
    keywords: ['market', 'stock', 'econom', 'inflation', ' fed', 'interest rate', 'rate cut', 'bank', 'crypto', 'bitcoin', 'earnings', 'ipo', 'recession', 'bubble', 'nasdaq', 'dow ', 'bond', 'fintech', 'valuation', 'wall street', 'ai bubble'] },
  { id: 'public-opinion', label: 'Public opinion', ops: ['news', 'live-video'],
    categories: ['news', 'social', 'polling'],
    keywords: ['poll', 'survey', 'sentiment', 'approval', 'opinion', 'protest', 'public', 'viral', 'backlash', 'boycott', 'petition', 'demonstrat'] },
  { id: 'tech', label: 'Tech', ops: ['news', 'live-video'],
    categories: ['news', 'technology'],
    keywords: [' ai ', 'a.i.', 'artificial intelligence', 'chip', 'semiconductor', 'software', 'startup', 'openai', 'google', 'apple', 'nvidia', 'model', 'robot', 'quantum', 'tech'] },
  { id: 'world', label: 'World', ops: ['news', 'global-incidents', 'live-video'],
    categories: ['news', 'geopolitics'],
    keywords: ['global', 'world', 'international', 'foreign', 'border', 'migration', 'united nations', ' un ', 'war', 'conflict', 'ceasefire'] },
  { id: 'security', label: 'Security', ops: ['malware', 'cyber-attacks', 'news'],
    categories: ['security', 'cyber'],
    keywords: ['attack', 'breach', 'hack', 'malware', 'ransomware', 'threat', 'military', 'defense', 'cyber', 'intrusion'] },
  { id: 'disasters', label: 'Disasters', ops: ['earthquakes', 'fires', 'global-incidents'],
    categories: ['hazards'],
    keywords: ['earthquake', 'quake', 'fire', 'wildfire', 'flood', 'storm', 'hurricane', 'disaster', 'tornado', 'eruption'] },
];

/** A broad news ask that names no facet and no specific OSIRIS data type — the case that should clarify. */
export function isBroadNewsBriefingRequest(text: string): boolean {
  const t = ` ${text.toLowerCase()} `;
  const aboutNews = /\b(news|headlines?|current events?|news cycle)\b/.test(t)
    || /what.?s (going on|happening)|going on in the world|what happened (in|this)/.test(t);
  if (!aboutNews) return false;
  // Strip broad idioms so an INCIDENTAL "world" / "going on" doesn't read as a named facet ("what's
  // going on in the world" is broad; "world news please" genuinely names the world facet).
  const stripped = t
    .replace(/going on in the world/g, ' ')
    .replace(/in the world/g, ' ')
    .replace(/what.?s going on/g, ' ')
    .replace(/news cycle/g, ' ');
  if (parseRequestedFacets(stripped).length > 0) return false;
  const specificOp = /\b(earthquakes?|fires?|wildfires?|flights?|aircraft|satellites?|maritime|ships?|cables?|cctv|cameras?|malware|cyber ?attacks?|infrastructure|power grid)\b/.test(t);
  return !specificOp;
}

/** Facets named in the operator's reply. Order follows the operator's phrasing where possible. */
export function parseRequestedFacets(text: string): string[] {
  const t = ` ${text.toLowerCase()} `;
  const hits: Array<{ id: string; at: number }> = [];
  for (const facet of NEWS_FACETS) {
    // the facet's own label/id, or any of its keywords, marks it as requested
    const probes = [facet.id.replace('-', ' '), facet.label.toLowerCase(), ...facet.keywords];
    let at = -1;
    for (const p of probes) { const i = t.indexOf(p.trim()); if (i >= 0 && (at < 0 || i < at)) at = i; }
    if (at >= 0) hits.push({ id: facet.id, at });
  }
  return hits.sort((a, b) => a.at - b.at).map((h) => h.id);
}

export function buildClarifyPrompt(sourceCount: number): string {
  const noun = sourceCount === 1 ? 'source' : 'sources';
  const count = sourceCount > 0 ? `${sourceCount} ${noun} are on your dashboard` : 'The sources are landing on your dashboard';
  return `${count} — what kind of news are you after? For example: politics, finance, public opinion, world, tech, or security.`;
}

/** Pull the headline titles OSIRIS embedded in a news/live-video observation summary ("Latest listed: a; b; c."). */
function extractHeadlines(observations: BriefingObservation[]): string[] {
  const titles: string[] = [];
  for (const obs of observations) {
    const m = /(?:latest listed|listed):\s*(.+?)(?:\.\s|\.$|$)/i.exec(obs.summary);
    if (m) for (const part of m[1].split(';')) { const s = part.trim(); if (s) titles.push(s); }
  }
  return titles;
}

export interface FacetLine { id: string; label: string; line: string; grounded: boolean; }

export interface FacetBriefing {
  perFacet: FacetLine[];
  confidencePercent: number;
  confidenceReason: string;
  /** One assembled line Solomon speaks: per-facet takes, then confidence + reason. */
  spoken: string;
  groundedFacetCount: number;
}

/** Explain the confidence number instead of asserting it. Grounded in count, source spread, corroboration. */
export function confidenceReason(observations: BriefingObservation[], sourceCount: number): string {
  const families = new Set(observations.map((o) => o.sourceFamily)).size;
  if (sourceCount === 0) return 'nothing came back on this pull';
  const spread = families <= 1 ? 'a single source family' : `${families} source families`;
  const corr = 'none independently cross-checked';
  return `${sourceCount} live listing${sourceCount === 1 ? '' : 's'} from ${spread}, ${corr}`;
}

/**
 * Grounded per-facet briefing from the cached observations + which catalog sources are on the dashboard.
 * Each facet line names what its sources actually returned; a facet with nothing is reported quiet.
 */
export function buildFacetBriefing(input: {
  observations: BriefingObservation[];
  contextSources: BriefingContextSource[];
  facets: string[];
  confidence: number;
  sourceCount: number;
}): FacetBriefing {
  const requested = input.facets.length ? input.facets : ['world'];
  const headlines = extractHeadlines(input.observations);
  const perFacet: FacetLine[] = [];

  for (const id of requested) {
    const facet = NEWS_FACETS.find((f) => f.id === id);
    if (!facet) continue;
    const matchingHeadlines = headlines.filter((h) => facet.keywords.some((k) => h.toLowerCase().includes(k.trim())));
    const opObs = input.observations.filter((o) => facet.ops.includes(o.operation));
    const catSources = input.contextSources.filter((s) => facet.categories.includes(s.category));

    let line: string;
    let grounded = false;
    if (matchingHeadlines.length) {
      grounded = true;
      const latest = matchingHeadlines[0];
      const more = matchingHeadlines.length > 1 ? ` (+${matchingHeadlines.length - 1} more)` : '';
      const extra = catSources.length ? `; ${catSources.map((s) => s.name).join(', ')} on the dashboard` : '';
      line = `${facet.label}: ${matchingHeadlines.length} headline${matchingHeadlines.length === 1 ? '' : 's'}${more} — latest, "${latest}"${extra}.`;
    } else if (opObs.length) {
      // sources for this facet are present but no headline matched its keywords — honest partial
      grounded = true;
      const cat = catSources.length ? ` plus ${catSources.map((s) => s.name).join(', ')}` : '';
      line = `${facet.label}: ${opObs.length} feed${opObs.length === 1 ? '' : 's'} on the dashboard${cat}, but nothing in this pull is distinctly ${facet.label.toLowerCase()}.`;
    } else if (catSources.length) {
      grounded = true;
      line = `${facet.label}: no live headline, but ${catSources.map((s) => s.name).join(', ')} ${catSources.length === 1 ? 'is' : 'are'} on your dashboard to pull from.`;
    } else {
      line = `${facet.label}: quiet — no source in this pull covers it.`;
    }
    perFacet.push({ id: facet.id, label: facet.label, line, grounded });
  }

  const percent = Math.max(0, Math.min(100, Math.round(input.confidence * 100)));
  const reason = confidenceReason(input.observations, input.sourceCount);
  const grounded = perFacet.filter((f) => f.grounded).length;
  const facetSentence = perFacet.map((f) => f.line).join(' ');
  const spoken = `${facetSentence} ${percent}% confidence — ${reason}. The sources are on your dashboard.`
    .replace(/\s+/g, ' ').trim();
  return { perFacet, confidencePercent: percent, confidenceReason: reason, spoken, groundedFacetCount: grounded };
}
