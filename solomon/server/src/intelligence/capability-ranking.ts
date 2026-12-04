// ── Need-based fit ranking over the capability scout's observations ───────────────────────────────
// The scout ([[capability-scout]]) produces a standing INVENTORY of scanned capabilities. This ranks
// that inventory against a STATED NEED so the "top-N open-source upgrades for what I'm building" story
// is real — the input to the person-like narration ([[capability-narration]]).
//
// Honesty ([[tss-prove-before-speak]]): `fit` is a HEURISTIC topical-relevance score, NOT evidence
// confidence (that is buildConfidenceReport). It is a transparent function of how many of the need's
// terms match the capability's profile (engine + repo + pros + reason), saturating so more matches help
// with diminishing returns, times a readiness weight from the scout's own status (a vetted STAGED tool
// outranks a REJECTED one on the same topic). Zero term overlap → zero fit; nothing is invented. Every
// ranked item carries `matchedTerms` so the reason is inspectable.

import type { CapabilityObservation } from '../runtime/capability-scout.js';
import { friendlyCapabilityName } from './capability-narration.js';

export interface RankedCapability {
  observation: CapabilityObservation;
  name: string;
  /** 0..1 heuristic topical relevance to the need (NOT evidence confidence). */
  fit: number;
  /** The expanded need-terms that actually matched the capability's profile — the WHY. */
  matchedTerms: string[];
  /** True when Solomon stands behind it for this need: relevant AND vetted/available (never blocked/unscanned). */
  suggested: boolean;
}

type Status = CapabilityObservation['status'];
const READY: Status[] = ['STAGED', 'CURRENT'];
const BLOCKED: Status[] = ['REJECTED', 'SECURITY_REVIEW_REQUIRED', 'UNAVAILABLE'];

function statusWeight(status: Status): number {
  if (READY.includes(status)) return 1;
  if (status === 'WORKER_REQUIRED') return 0.9;
  if (status === 'DISCOVERED') return 0.65;
  return 0.2; // blocked
}

const STOPWORDS = new Set(['the', 'a', 'an', 'and', 'or', 'for', 'to', 'of', 'in', 'on', 'with', 'my', 'me', 'i', 'is', 'it', 'that', 'this', 'need', 'want', 'build', 'building', 'make', 'making', 'use', 'using', 'app', 'tool', 'tools', 'thing', 'combo', 'pipeline', 'system']);

// Compact, GENERAL domain lexicon (data, not per-repo logic): clusters of related capability vocabulary
// so a need term connects to the engine/description words a matching capability actually uses.
const DOMAIN_CLUSTERS: string[][] = [
  ['3d', 'spatial', 'scene', 'mesh', 'geometry', 'render', 'rendering', 'blender', 'godot', 'usd', 'gltf', 'model', 'modeling'],
  ['geo', 'geospatial', 'gis', 'map', 'mapping', 'globe', 'terrain', 'cesium', 'earth', 'spatial', 'location'],
  ['video', 'animation', 'animate', 'motion', 'film', 'clip', 'reel', 'titan', 'animatediff', 'cogvideox', 'ltx', 'controlnet'],
  ['voice', 'audio', 'speech', 'tts', 'stt', 'transcribe', 'transcription', 'speak', 'pipecat', 'fluid'],
  ['code', 'codegen', 'coding', 'program', 'programming', 'compile', 'develop', 'goose', 'agent'],
  ['search', 'research', 'evidence', 'retrieve', 'retrieval', 'index', 'crawl', 'web', 'searxng', 'docling', 'archive', 'archivebox'],
  ['memory', 'recall', 'remember', 'embedding', 'vector', 'mempalace'],
  ['document', 'documents', 'pdf', 'sanitize', 'parse', 'ocr', 'docling', 'dangerzone'],
  ['automation', 'workflow', 'connector', 'connectors', 'integration', 'integrate', 'activepieces'],
  ['quality', 'test', 'testing', 'accessibility', 'audit', 'lighthouse', 'axe', 'telemetry', 'promptfoo', 'dspy'],
  ['robot', 'robotics', 'slam', 'lidar', 'perception', 'sensor', 'dimos'],
  ['learning', 'learn', 'ml', 'machine', 'training', 'train', 'routing', 'river'],
];

function tokenize(text: string): string[] {
  return String(text ?? '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length > 1 && !STOPWORDS.has(t));
}

/** Expand need tokens with any domain clusters they belong to, so synonyms connect. */
export function expandNeedTerms(need: string): Set<string> {
  const tokens = tokenize(need);
  const expanded = new Set(tokens);
  for (const token of tokens) {
    for (const cluster of DOMAIN_CLUSTERS) {
      if (cluster.includes(token)) for (const member of cluster) expanded.add(member);
    }
  }
  return expanded;
}

function profileTokens(obs: CapabilityObservation): Set<string> {
  // For a DISCOVERED repo, `reason` is its real GitHub description — a genuine signal. For an inspected
  // core target it is scout boilerplate ("model weights remain worker-owned"), so exclude it to avoid
  // phantom topical matches; the curated engine + repo name carry that target's domain.
  const description = obs.status === 'DISCOVERED' ? (obs.reason ?? '') : '';
  const text = [obs.engine, obs.repository.replace('/', ' '), (obs.pros ?? []).join(' '), description].join(' ');
  const set = new Set(tokenize(text));
  // the engine is a strong, curated signal — split hyphens so "titan-video" contributes "titan" + "video".
  for (const part of String(obs.engine ?? '').toLowerCase().split(/[^a-z0-9]+/)) if (part.length > 1) set.add(part);
  return set;
}

/**
 * Rank the scout's observations by fit to a stated need. Returns the top-N, best first, each with a
 * transparent fit score and the terms that matched. An empty need yields zero fit for all (nothing is
 * invented); the caller can prompt for a need.
 */
export function rankCapabilitiesForNeed(
  need: string,
  observations: CapabilityObservation[],
  topN = 7,
): RankedCapability[] {
  const wanted = expandNeedTerms(need);
  const ranked: RankedCapability[] = (observations ?? []).map((observation) => {
    const profile = profileTokens(observation);
    const matched = [...wanted].filter((term) => profile.has(term));
    // engine directly named in the need is a strong, curated hit worth an extra point.
    const engineDirect = wanted.has(String(observation.engine ?? '').toLowerCase()) ? 1 : 0;
    const overlap = matched.length + engineDirect;
    const fitBase = overlap === 0 ? 0 : 1 - Math.exp(-0.55 * overlap);
    const fit = Math.round(fitBase * statusWeight(observation.status) * 100) / 100;
    const suggested = fit >= 0.4 && overlap > 0 && (READY.includes(observation.status) || observation.status === 'WORKER_REQUIRED');
    return { observation, name: friendlyCapabilityName(observation), fit, matchedTerms: matched.sort(), suggested };
  });
  ranked.sort((a, b) => (b.fit - a.fit) || (statusWeight(b.observation.status) - statusWeight(a.observation.status)) || a.name.localeCompare(b.name));
  return ranked.slice(0, Math.max(0, topN));
}
