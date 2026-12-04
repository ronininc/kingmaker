// TOOL SELECTION — "find open source tools to help you make a website" is answered with the BEST tools for
// the job, not a page of search results: first what this Mac already has (Solomon's own engines, the ArtCraft
// apps, installed Mac apps, connected connectors), then what the web turned up when nothing local fits.
// The ranking is pure and deterministic; gatherLocalToolInventory reads the machine best-effort (every source
// is optional and a failing one is skipped, never fatal). Nothing here installs or opens anything.
//
// Spoken form is ONE sentence about the outcome (operator: "described as an outcome, I don't want a whole
// codebase read to me"); the list rides the written answer.

import { ARTCRAFT_APPS, resolveArtcraftApp } from './artcraft/artcraft-apps.js';
import { BROWSER_TOOL_SEEDS, repositoryFromUrl, type ComputeCapability } from './open-tool-research.js';
import { listToolIntegrations } from './capability-tool-integrations.js';

export type ToolJob = 'website' | 'video' | 'game' | 'logo' | 'photo' | '3d' | 'music' | 'print' | 'app' | 'transcription' | 'image-generation' | 'code';
export type ToolOrigin = 'local' | 'connected' | 'online';
export interface ToolCandidate { name: string; purpose: string; origin: ToolOrigin; jobs: ToolJob[]; url?: string }
export interface RankedTool extends ToolCandidate { marker: string }

export const MAX_TOOLS = 5;
const MARKER: Record<ToolOrigin, string> = { local: 'already on this Mac', connected: 'connected', online: 'found online' };

const JOB_PATTERNS: Array<[ToolJob, RegExp, string]> = [
  ['website', /\b(?:web\s*sites?|sites?|web\s*pages?|landing\s+pages?|html|blog)\b/i, 'making a website'],
  ['video', /\b(?:videos?|films?|movies?|clips?|reels?|footage)\b/i, 'editing video'],
  ['game', /\b(?:games?|gaming)\b/i, 'building a game'],
  ['logo', /\b(?:logos?|vectors?|branding|icons?|svg)\b/i, 'making logos'],
  ['photo', /\b(?:photos?|pictures?|images?|retouch\w*)\b/i, 'editing photos'],
  ['3d', /\b(?:3d|three[- ]d|models?|modell?ing|render\w*)\b/i, '3D work'],
  ['music', /\b(?:music|songs?|beats?|audio|podcasts?)\b/i, 'making music and audio'],
  ['print', /\b(?:print\w*|posters?|flyers?|pdfs?|brochures?|one[- ]pagers?)\b/i, 'print and documents'],
  ['app', /\b(?:apps?|applications?|mobile)\b(?!\s+(?:could|can|would|that|to))/i, 'building apps'],
  ['transcription', /\b(?:transcri\w+|speech[- ]to[- ]text|captions?|subtitles?)\b/i, 'transcription'],
  ['code', /\b(?:cod(?:e|ing)|programming|scripts?)\b/i, 'coding'],
];
/** The jobs a request is about, most specific first. "apps" alone is how he names software, not the job. */
export function jobsFor(text: string): ToolJob[] {
  const t = String(text || '');
  const purposeTail = /\b(?:to|that|for|could|can|would)\b(.*)$/i.exec(t)?.[1] ?? t;
  const jobs = JOB_PATTERNS.filter(([, re]) => re.test(purposeTail)).map(([job]) => job);
  return jobs.length ? jobs : JOB_PATTERNS.filter(([, re]) => re.test(t)).map(([job]) => job).filter((j) => j !== 'app');
}
export function jobLabel(jobs: ToolJob[]): string {
  return JOB_PATTERNS.find(([job]) => job === jobs[0])?.[2] ?? 'this job';
}

// Solomon's own engines: always on this machine.
const ENGINES: ToolCandidate[] = [
  { name: 'Solomon CodeGen', purpose: 'writes and previews the site or app locally', origin: 'local', jobs: ['website', 'app', 'code'] },
  { name: 'Solomon Titan', purpose: 'Blender and Godot rendering for 3D scenes, games and rendered video', origin: 'local', jobs: ['3d', 'game', 'video'] },
  { name: 'Solomon design engine', purpose: 'posters, flyers and logo drafts', origin: 'local', jobs: ['logo', 'print'] },
];
const ARTCRAFT_JOBS: Record<string, ToolJob[]> = {
  photocraft: ['photo'], vectorcraft: ['logo', 'print'], filmcraft: ['video'], lightcraft: ['photo'],
  effectcraft: ['video'], printcraft: ['print'], designcraft: ['print', 'website', 'logo'],
};
// Known Mac apps by what they are for; only the ones the device scan actually finds are offered.
const MAC_APPS: Array<[RegExp, ToolJob[], string]> = [
  [/^imovie$/i, ['video'], 'quick video edits'],
  [/^final cut pro$/i, ['video'], 'professional video editing'],
  [/^davinci resolve$/i, ['video'], 'video editing and colour grading'],
  [/^(?:capcut|shotcut|kdenlive)$/i, ['video'], 'video editing'],
  [/^blender$/i, ['3d', 'video', 'game'], '3D modelling, animation and rendering'],
  [/^godot\b/i, ['game'], 'open source game engine'],
  [/^(?:unity|unity hub|unreal engine)$/i, ['game'], 'game engine'],
  [/^(?:garageband|logic pro)$/i, ['music'], 'music production'],
  [/^(?:audacity)$/i, ['music'], 'audio recording and editing'],
  [/^(?:pixelmator pro|adobe photoshop.*|affinity photo.*|gimp.*|photomator)$/i, ['photo'], 'photo editing'],
  [/^(?:affinity designer.*|adobe illustrator.*|inkscape|sketch)$/i, ['logo', 'print'], 'vector and logo design'],
  [/^figma$/i, ['logo', 'website', 'app'], 'interface and graphic design'],
  [/^(?:visual studio code|cursor|zed|sublime text)$/i, ['website', 'code'], 'code editor'],
  [/^xcode$/i, ['app', 'code'], 'Apple app development'],
  [/^(?:pages|keynote|affinity publisher.*)$/i, ['print'], 'documents and layouts'],
  [/^macwhisper$/i, ['transcription'], 'local transcription'],
];
const SEED_JOBS: Partial<Record<ComputeCapability, ToolJob[]>> = {
  'video-editing': ['video'], 'video-generation': ['video'], 'image-generation': ['image-generation', 'photo'],
  'render-3d': ['3d'], transcription: ['transcription'], codegen: ['code', 'website'],
};

export interface LocalInventoryDeps {
  installedApps?: () => Promise<string[]>;
  artcraftInstalled?: (id: string) => boolean;
  connectors?: () => Array<{ name: string; description: string; healthy: boolean }>;
}
/** Everything this machine already has that could do a job. Each source is best-effort. */
export async function gatherLocalToolInventory(deps: LocalInventoryDeps = {}): Promise<ToolCandidate[]> {
  const out: ToolCandidate[] = [...ENGINES];
  for (const app of ARTCRAFT_APPS) {
    let ok = false;
    try { ok = deps.artcraftInstalled ? deps.artcraftInstalled(app.id) : resolveArtcraftApp(app.id).ok; } catch { ok = false; }
    if (ok) out.push({ name: app.name, purpose: app.serves, origin: 'local', jobs: ARTCRAFT_JOBS[app.id] ?? [] });
  }
  try {
    const apps = deps.installedApps ? await deps.installedApps() : [];
    for (const raw of apps) {
      const name = raw.replace(/\.app$/i, '').trim();
      const known = MAC_APPS.find(([re]) => re.test(name));
      if (known) out.push({ name, purpose: known[2], origin: 'local', jobs: known[1] });
    }
  } catch { /* the device scan is optional */ }
  try {
    for (const c of deps.connectors?.() ?? []) {
      if (!c.healthy) continue;
      const jobs = jobsFor(`${c.name} ${c.description}`);
      if (jobs.length) out.push({ name: c.name, purpose: c.description.split(/[.;]/)[0]!.slice(0, 90), origin: 'connected', jobs });
    }
  } catch { /* connector registry is optional */ }
  return out;
}

/** Known open-source tools Solomon tracks but has not installed, plus what the web search turned up. */
export function onlineCandidates(sources: Array<{ url?: string; title?: string; relevantPassage?: string }>, jobs: ToolJob[]): ToolCandidate[] {
  const out: ToolCandidate[] = [];
  for (const s of sources) {
    const repo = repositoryFromUrl(String(s.url || ''));
    const title = String(s.title || '').replace(/\s*[-|·:–—].*$/, '').trim();
    const name = repo ? repo.split('/')[1]! : title;
    if (!name || name.split(/\s+/).length > 5) continue;
    const blurb = String(s.relevantPassage || s.title || '').replace(/\s+/g, ' ').trim();
    const purpose = (blurb.split(/(?<=[.!?])\s/)[0] ?? '').slice(0, 100) || 'open source project';
    out.push({ name, purpose, origin: 'online', jobs: jobs.length ? jobs : [], url: s.url });
  }
  for (const seed of BROWSER_TOOL_SEEDS) {
    const seedJobs = seed.capabilities.flatMap((c) => SEED_JOBS[c] ?? []);
    if (seedJobs.some((j) => jobs.includes(j))) out.push({ name: seed.repository.split('/')[1]!, purpose: seed.purpose, origin: 'online', jobs: seedJobs, url: `https://github.com/${seed.repository}` });
  }
  for (const t of listToolIntegrations()) {
    const tJobs = jobsFor(t.whatItImproves);
    if (tJobs.some((j) => jobs.includes(j))) out.push({ name: t.repository.split('/')[1]!, purpose: t.whatItImproves, origin: 'online', jobs: tJobs, url: `https://github.com/${t.repository}` });
  }
  return out;
}

const ORIGIN_RANK: Record<ToolOrigin, number> = { local: 0, connected: 1, online: 2 };
/** Best tools for the job: fitting local/connected ones first (by how directly they fit), then online, max 5. */
export function rankToolsForJob(jobs: ToolJob[], local: ToolCandidate[], online: ToolCandidate[], max = MAX_TOOLS): RankedTool[] {
  const fit = (c: ToolCandidate) => {
    const i = Math.min(...jobs.map((j) => { const k = c.jobs.indexOf(j); return k < 0 ? 99 : k + jobs.indexOf(j); }));
    return i;
  };
  const seen = new Set<string>();
  return [...local, ...online]
    .filter((c) => jobs.length > 0 && fit(c) < 99)
    .sort((a, b) => ORIGIN_RANK[a.origin] - ORIGIN_RANK[b.origin] || fit(a) - fit(b))
    .filter((c) => { const k = c.name.toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true; })
    .slice(0, max)
    .map((c) => ({ ...c, marker: MARKER[c.origin] }));
}

/** The written answer: one line per tool. */
export function composeToolList(ranked: RankedTool[]): string {
  return ranked.map((t, i) => `${i + 1}. ${t.name} — ${t.purpose} (${t.marker})`).join('\n');
}
/** The spoken answer: ONE sentence about the outcome, never the list read out. */
export function composeToolSummary(ranked: RankedTool[], jobs: ToolJob[]): string {
  const label = jobLabel(jobs);
  if (!ranked.length) return `I couldn't find a tool that fits ${label} on this Mac or online.`;
  const top = ranked[0]!;
  const localCount = ranked.filter((t) => t.origin !== 'online').length;
  const rest = ranked.length - 1;
  const where = top.origin === 'online' ? 'which I found online' : top.origin === 'connected' ? "which is already connected" : "which is already on this Mac";
  const tail = rest ? `, with ${rest} more option${rest === 1 ? '' : 's'} on screen${localCount > 1 ? ` (${localCount} of them local)` : ''}` : '';
  return `For ${label}, the best fit is ${top.name}, ${where}${tail}.`;
}
